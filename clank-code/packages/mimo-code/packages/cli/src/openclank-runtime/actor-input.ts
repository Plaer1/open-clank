import z from "zod"
import { Actor as ActorRunner } from "@/actor/spawn"
import { ActorRegistry } from "@/actor/registry"
import type { Actor } from "@/actor/schema"
import { AppRuntime } from "@/effect/app-runtime"
import { Question } from "@/question"
import { detachedNativeWorkers, nativeIngressForActor } from "@/provider/native-driver-ingress"
import type { SessionID } from "@/session/schema"
import { Database, sql } from "@/storage"
import { inspectTranscript, workerSlicePath } from "@/session/actor-inspection"
import * as UserInput from "@/session/user-input"
import { compactMainContext } from "./native-context-trim"
import type { DriverEnvelope } from "./protocol"

const id = z.string().min(1).max(200)
const revision = z.number().int().nonnegative().safe()
const binding = z.strictObject({ mapRevision: revision, mappingRevision: revision, workspaceRevision: revision })
const page = z.strictObject({ limit: z.number().int().min(1).max(20), before: id.optional(), requestID: id.optional() })
const answer = z.strictObject({ requestID: id, questionRevision: revision.positive(),
  disposition: z.enum(["answered", "dismissed"]), answers: z.array(z.array(z.string().max(4096)).max(32)).max(16).optional() })
const admission = z.strictObject({ requestID: id, executionRevision: revision,
  originTurnID: id, questionAnswers: z.array(answer).min(1).max(32), mode: z.enum(["steer", "after-turn"]) })
const common = z.strictObject({ actorID: id, binding })
const command = z.discriminatedUnion("action", [
  common.extend({ action: z.literal("compact_context"), arguments: z.strictObject({}) }),
  common.extend({ action: z.literal("list_workers"), arguments: page.omit({ requestID: true }) }),
  common.extend({ action: z.literal("inspect_worker"), arguments: z.strictObject({
    sessionID: id, executionRevision: revision, before: id.optional(),
  }) }),
  common.extend({ action: z.literal("steer_worker"), arguments: z.union([z.strictObject({
    sessionID: id, executionRevision: revision.positive(), requestID: id, text: z.string().trim().min(1).max(8192),
  }), z.strictObject({rootOperationID:id, requestID:id, text:z.string().trim().min(1).max(8192)})]) }),
  common.extend({ action: z.literal("cancel_execution"), arguments: z.strictObject({ rootOperationID: id, innerTurnID: id, executionRevision: revision.positive() }) }),
  common.extend({ action: z.literal("list_questions"), arguments: page }),
  common.extend({ action: z.literal("list_receipts"), arguments: page.omit({ requestID: true }) }),
  common.extend({ action: z.literal("admit"), arguments: admission }),
  common.extend({ action: z.literal("cancel"), arguments: z.strictObject({ requestID: id }) }),
  common.extend({ action: z.literal("resume"), arguments: z.strictObject({ requestID: id,
    expectedExecutionRevision: revision, handoffID: id, rootOperationID: id }) }),
])

async function cancelExecution(sessionID: SessionID, actorID: string, expected: {
  rootOperationID: string; innerTurnID: string; executionRevision: number
}) {
  if (actorID === "main") throw new Error("Delegated execution required")
  const exact = (revision: number) => {
    const identity = nativeIngressForActor(sessionID, actorID)?.o08?.identity
    return identity?.rootOperationID === expected.rootOperationID && identity.innerTurnID === expected.innerTurnID &&
      identity.executionRevision === expected.executionRevision && revision === identity.executionRevision
  }
  if (exact(expected.executionRevision)) {
    await AppRuntime.runPromise(ActorRunner.Service.use(service => service.cancel(sessionID, actorID, "forced", undefined, exact)))
  }
  return { stopped: !exact(expected.executionRevision) }
}

export async function stopDetachedWorkers(sessionID: SessionID) {
  for (const worker of detachedNativeWorkers(sessionID)) {
    if (!(await cancelExecution(sessionID, worker.actorID, worker)).stopped) throw new Error("Worker stop was not confirmed")
  }
}

// Only text admitted on this exact live worker ingress may enter its model context.
const steerInputs = new WeakMap<object, Map<string, string>>()

function workerSummary(actor: Actor) {
  const tasks = Database.use(db => db.all<{taskId: string; summary: string}>(sql`
    SELECT id AS taskId, substr(summary,1,320) AS summary FROM task
    WHERE session_id=${actor.sessionID} AND owner=${actor.actorID} ORDER BY last_event_at DESC LIMIT 8`))
  return { actorID: actor.actorID, sessionID: actor.sessionID, parentActorID: actor.parentActorID ?? null,
    executionRevision: actor.executionRevision, label: actor.display?.label ?? actor.actorID,
    description: actor.description.slice(0, 512), slicePath:workerSlicePath(actor.sessionID,actor.actorID,actor.executionRevision), status: actor.status, outcome: actor.lastOutcome ?? null, tasks }
}

export async function nativeActorInput(request: Pick<DriverEnvelope, "owner_subject_id" | "session_id" | "payload">, sessionID: SessionID, turnActive: () => boolean = () => true) {
  const op = command.parse(request.payload)
  const scope = { owner: request.owner_subject_id, stableChatID: request.session_id,
    sessionID, actorID: op.actorID, ...op.binding }
  if (op.action === "compact_context") {
    if (scope.actorID !== "main") throw new Error("Compaction requires a root session")
    if (turnActive() || detachedNativeWorkers(sessionID).length) return {busy:true}
    return compactMainContext(sessionID)
  }
  if (op.action === "cancel_execution") {
    return cancelExecution(sessionID, scope.actorID, op.arguments)
  }
  // Session resolution is owned by the authenticated driver. Older actors can
  // predate a chat_id on their registry row, but cannot escape this session.
  const workerInChat = (actor: Actor) => actor.mode === "subagent" && actor.actorID !== "main" &&
    actor.sessionID === sessionID && (!actor.hostContext?.chatID || actor.hostContext.chatID === scope.stableChatID) &&
    (!actor.hostContext?.accountID || actor.hostContext.accountID === scope.owner)
  if (op.action === "list_workers") {
    if (scope.actorID !== "main") throw new Error("Invalid worker roster")
    const page = await AppRuntime.runPromise(ActorRegistry.Service.use(service =>
      service.pageBySession!({sessionID, limit: op.arguments.limit, after: op.arguments.before})))
    const roster = { items: page.items.filter(workerInChat).map(workerSummary), nextCursor: page.nextCursor ?? null }
    if (op.arguments.before) return roster
    const tasks = Database.use(db => db.all<{title:string; status:string; id:string; session_id:string; owner:string | null;
      cleanup_after:number | null; ended_at:number | null; assignment_event_id:number | null}>(sql`
      SELECT substr(summary,1,512) AS title, status, id, session_id, owner, cleanup_after, ended_at,
        (SELECT MAX(event.id) FROM task_event event
          WHERE event.session_id=task.session_id AND event.task_id=task.id AND event.kind='started') AS assignment_event_id
      FROM task WHERE session_id=${sessionID}
      ORDER BY last_event_at DESC, id LIMIT 51`))
    const todos = Database.use(db => db.all<{title:string; status:string}>(sql`
      SELECT substr(content,1,512) AS title, status FROM todo WHERE session_id=${sessionID}
      ORDER BY position LIMIT 51`))
    return {...roster, tasks: tasks.slice(0,50), todos: todos.slice(0,50), tasksPartial: tasks.length > 50 || todos.length > 50}
  }
  const actor = await AppRuntime.runPromise(ActorRegistry.Service.use(service => service.get(sessionID, op.actorID)))
  if (op.action === "inspect_worker" || op.action === "steer_worker") {
    if (!actor) throw new Error("Actor selection changed")
    const ingress = nativeIngressForActor(sessionID, actor.actorID)
    const bridge = ingress?.o08
    if ("rootOperationID" in op.arguments) {
      if (actor.actorID !== "main" || bridge?.identity.rootOperationID !== op.arguments.rootOperationID)
        throw new Error("The selected chat turn is no longer active")
    } else if (!workerInChat(actor) || op.arguments.sessionID !== sessionID ||
        actor.executionRevision !== op.arguments.executionRevision) throw new Error("Worker selection changed")
    const current = !!ingress && !!bridge && !ingress.signal.aborted && actor.status === "running" &&
      bridge.identity.executionRevision === actor.executionRevision && bridge.questionScope?.owner === scope.owner &&
      bridge.questionScope.stableChatID === scope.stableChatID
    if (op.action === "inspect_worker") {
      const parts = inspectTranscript(sessionID, actor.actorID, op.arguments.before)
      const messages = parts.slice(0, 20)
      return {...workerSummary(actor), messages, messageCursor: parts.length > messages.length ? messages.at(-1)!.id : null,
        canSend: current }
    }
    if (!current || !bridge || !ingress) throw new Error("This actor is no longer accepting input")
    const { requestID, text } = op.arguments
    const executionRevision = actor.executionRevision
    const receipt = Database.transaction(db => {
      // Old native workers may have no host chat recorded. Pin a live actor
      // using the independently admitted child ingress before queuing input.
      const liveModel = JSON.stringify({providerID:ingress.model.providerID, modelID:ingress.model.id})
      const row = db.get(sql`UPDATE actor_registry SET chat_id=${scope.stableChatID}, effective_model=COALESCE(effective_model,${liveModel})
        WHERE session_id=${sessionID} AND actor_id=${actor.actorID} AND execution_revision=${executionRevision}
          AND status='running' AND (chat_id IS NULL OR chat_id=${scope.stableChatID})
        RETURNING actor_id`)
      if (!row) throw new Error("Worker selection changed")
      return UserInput.admit({...scope, requestID, executionRevision, originTurnID: ingress.userMessageID,
        text, attachmentRefs: [], questionRefs: [], mode:"steer"})
    })
    if (receipt.state === "persisted" || receipt.state === "pending-boundary") {
      const accepted = steerInputs.get(bridge) ?? new Map<string, string>()
      accepted.set(requestID, receipt.payload_hash)
      steerInputs.set(bridge, accepted)
    }
    return {requestID, state:receipt.state, mode:receipt.mode}
  }
  if (op.action === "list_questions" && scope.actorID === "main" && (!actor || !actor.hostContext?.chatID))
    return {items: [], nextCursor: null, executionRevision: actor?.executionRevision ?? 0}
  // Receipts carry their own durable owner, chat, engine-session, actor and
  // workspace revision binding even when an older main actor lacks hostContext.
  if (op.action === "list_receipts" && (
    actor?.hostContext?.chatID === scope.stableChatID || (scope.actorID === "main" && !actor?.hostContext?.chatID)
  ))
    return UserInput.observeReceipts({...scope, limit:op.arguments.limit, after:op.arguments.before, includeSteerText:true})
  if (!actor || actor.hostContext?.chatID !== scope.stableChatID) throw new Error("Actor binding changed")
  switch (op.action) {
    case "list_questions":
      return { ...Question.listForActor({ ...scope, ...op.arguments }), executionRevision: actor.executionRevision }
    case "admit": {
      const body = op.arguments
      for (const answer of body.questionAnswers) {
        const question = Question.listForActor({ ...scope, requestID: answer.requestID, limit: 1 }).items[0]
        if (question && question.originTurnID !== body.originTurnID) throw new Error("Question belongs to another turn")
      }
      const receipt = UserInput.admit({ ...scope, ...body, text: "", attachmentRefs: [],
        questionRefs: body.questionAnswers.map(answer => answer.requestID + "@" + answer.questionRevision) })
      return { requestID: receipt.request_id, state: receipt.state, mode: receipt.mode }
    }
    case "cancel":
      return { requestID: op.arguments.requestID, cancelled: UserInput.cancel({ ...scope, requestID: op.arguments.requestID }) }
    case "resume": {
      // Replaying a claim only observes the existing handoff. Starting a new runner
      // also requires a fresh Host-authorized provider route for this actor.
      const claim = { ...scope, ...op.arguments }
      const prior = await AppRuntime.runPromise(ActorRegistry.Service.use(service =>
        service.inspectInputHandoff!(sessionID, scope.actorID, claim)))
      if (prior && prior.kind !== "unavailable") return prior
      const receipts = UserInput.snapshotBoundary({sessionID, actorID:op.actorID, binding:scope, afterTurnReady:true,
        prepared:{expectedExecutionRevision:op.arguments.expectedExecutionRevision,requestID:op.arguments.requestID}})
      if (!receipts.length || !Question.answersForReceipt({...scope,requestID:op.arguments.requestID}).length)
        throw new Error("Actor input cannot be resumed")
      return {kind:"route-required"}
    }
  }
}

// Native session attachment is immutable: changing owner, Engine session or
// workspace requires a different binding. Only structured question answers
// or text pinned to a live child ingress may cross this turn boundary.
const freshHandoffs = new WeakMap<object, Set<string>>()

const deliveredAnswers = new WeakMap<object, Set<string>>()

/** Keep the admitted prompt as the model parent while presenting its authenticated queued answers. */
export function projectQuestionAnswers<T extends {info: {id:string; role:string}}>(ingress: {o08?:object; userMessageID:string}, messages:T[]):T[] {
  const delivered = ingress.o08 && deliveredAnswers.get(ingress.o08)
  if (!delivered?.size) return messages
  const answers = messages.filter(m => m.info.role === "user" && delivered.has(m.info.id))
  if (!answers.length) return messages
  const rest = messages.filter(m => !delivered.has(m.info.id))
  const root = rest.findIndex(m => m.info.id === ingress.userMessageID && m.info.role === "user")
  if (root < 0) throw new Error("Deferred question lost its originating chat turn")
  return [...rest.slice(0,root), ...answers, ...rest.slice(root)]
}

export function recordNativeQuestionHandoff(bridge: object, receipts: readonly UserInput.BoundaryReceiptIdentity[]) {
  freshHandoffs.set(bridge, new Set(receipts.map(item => item.requestID)))
}

export function nativeQuestionBoundary(sessionID: SessionID, actorID: string, afterTurnReady: boolean, epoch: number) {
  const ingress = nativeIngressForActor(sessionID, actorID)
  const scope = ingress?.o08?.questionScope
  if (!scope || !ingress || ingress.signal.aborted) return
  const binding = { ...scope, mapRevision: 1, mappingRevision: 1, workspaceRevision: 1 }
  if (!UserInput.hasPending(sessionID, actorID)) return binding
  const fresh = freshHandoffs.get(ingress.o08!)
  const ready = afterTurnReady || !!fresh?.size
  const candidates = UserInput.snapshotBoundary({ sessionID, actorID, binding, afterTurnReady: ready })
  const pending = ready && !afterTurnReady ? candidates.filter(item => fresh?.has(item.requestID)) : candidates
  if (!pending.length) return binding
  for (const item of pending) {
    const answers = Question.answersForReceipt({ ...scope, requestID: item.requestID })
    const admittedText = steerInputs.get(ingress.o08!)?.get(item.requestID) === item.payloadHash
    if ((!answers.length && !admittedText) || item.turnPolicy || item.admissionCeiling || item.modelRequestOptions.present || item.queuedSourceProof)
      throw new Error("Queued input requires separate policy admission")
  }
  ingress.signal.throwIfAborted()
  UserInput.consumeBoundary({ sessionID, actorID, binding, afterTurnReady:ready, expectedReceipts: pending, expectedQueueEpoch: epoch })
  const delivered = deliveredAnswers.get(ingress.o08!) ?? new Set<string>()
  for (const item of pending) {
    const [receipt] = UserInput.exportReceipts({ ...scope, sessionID, actorID, requestID: item.requestID })
    if (receipt?.state === "consumed" && receipt.message_id) {
      delivered.add(receipt.message_id)
      fresh?.delete(item.requestID)
      steerInputs.get(ingress.o08!)?.delete(item.requestID)
    }
  }
  deliveredAnswers.set(ingress.o08!, delivered)
  return binding
}


export function nativeQuestionHandoff(sessionID: SessionID, actor: Actor) {
  const actorID = actor.actorID
  const bridge = nativeIngressForActor(sessionID, actorID)?.o08
  if (!bridge?.questionScope || bridge.identity.executionRevision !== actor.executionRevision + 1 ||
      actor.hostContext?.chatID !== bridge.questionScope.stableChatID || actor.status !== "idle") return
  const binding = { ...bridge.questionScope, mapRevision: 1, mappingRevision: 1, workspaceRevision: 1 }
  const receipts = UserInput.snapshotBoundary({sessionID, actorID, binding, afterTurnReady:true,
    prepared: {expectedExecutionRevision:actor.executionRevision} })
  if (!receipts.length || receipts.some(receipt => receipt.turnPolicy || receipt.admissionCeiling ||
      receipt.queuedSourceProof || receipt.modelRequestOptions.present ||
      !Question.answersForReceipt({...binding, requestID:receipt.requestID}).length)) return
  return {...binding, requestID:receipts[0].requestID, handoffID:bridge.identity.rootOperationID,
    rootOperationID:bridge.identity.rootOperationID, expectedExecutionRevision:actor.executionRevision,
    expectedReceipts:receipts}
}
