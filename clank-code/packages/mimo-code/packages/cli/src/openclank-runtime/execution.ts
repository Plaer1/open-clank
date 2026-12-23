import { realpath, stat } from "node:fs/promises"
import { randomBytes } from "node:crypto"
import path from "node:path"
import { Effect } from "effect"
import z from "zod"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { AppRuntime } from "@/effect/app-runtime"
import { Agent } from "@/agent/agent"
import { HostErrorRegistry } from "@/error/host-registry"
import { Instance } from "@/project/instance"
import { Permission } from "@/permission"
import { PermissionID } from "@/permission/schema"
import { Provider } from "@/provider"
import { NativeProviderIngress, nativePermissionAdmission, o08ToolPolicy, ownNativeProviderIngress } from "@/provider/native-driver-ingress"
import { Question } from "@/question"
import { QuestionID } from "@/question/schema"
import "@/sync/projectors"
import { MessageV2 } from "@/session/message-v2"
import { SessionPrompt } from "@/session/prompt"
import { MessageID, SessionID } from "@/session/schema"
import { Session } from "@/session"
import { NotFoundError } from "@/storage"
import { ToolRegistry } from "@/tool"
import { type DriverEnvelope, type DriverResponse, responseError } from "./protocol"
import { credentialIngressHash } from "./credential-callback"
import { createO08ToolBridge, o08LifetoolAlias, o08McpToolName, o08RegistryTools, o08RosterLimit } from "./o08-tool-bridge"
import type { DriverCredentialCallback } from "./credential-client"
import { directFileReply, type DirectFileReader, type DirectFileReply } from "./file-read"
import { nativeActorInput, stopDetachedWorkers } from "./actor-input"
import { directQuestions } from "./question"
import { enableDirectChatDriver, ownsDirectQuestion, startDirectChatTiming } from "./turn-scope"

const drained = BusEvent.define("openclank.driver.drained", z.object({ request_id: z.string() }))
const model = z.string().max(256).regex(/^[^\s/]+\/\S+$/)
const mode = z.enum(["chat", "agent", "plan"])
type InteractionMode = z.output<typeof mode>
const openParams = z.strictObject({
  workspace_directory: z.string().max(4096),
  engine_session_id: z.string().regex(/^ses_[0-9A-Za-z]{26}$/).optional(),
})
const rosterParams = openParams.extend({ model, policy: o08ToolPolicy, mode: mode.default("chat") })
const submitParams = z.strictObject({
  stream_turn: z.literal(true),
  text: z.string().min(1),
  generated_continuation: z.literal(true).optional(),
  model: model.optional(),
  mode: mode.default("chat"),
  system_prompt: z.string().optional(),
  foreground_context: z.array(z.string().min(1)).min(1).max(48).optional(),
  foreground_files: z.array(z.strictObject({
    mime: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif", "audio/wav", "audio/mpeg", "application/pdf"]),
    data: z.string().min(1).regex(/^[A-Za-z0-9+/]+={0,2}$/), filename: z.string().max(256).optional(),
  })).min(1).max(8).optional(),
  memory_context: z.string().min(1).max(8192).optional(),
  buddy_context: z.strictObject({ kind: z.enum(["selected_text", "official_help"]), text: z.string().min(1).max(65536) }).optional(),
  allowed_tools: z.array(z.string().max(64).refine((name) => /^[a-z_]+$/.test(name) || o08McpToolName.test(name))).max(o08RosterLimit).optional(),
  manual_question: z.literal(true).optional(),
  native_files_read: z.literal(true).optional(),
  disabled_tools: z.array(z.string()).optional(),
  managed: NativeProviderIngress.optional(),
})
const inputFields = { text: true, system_prompt: true, foreground_context: true, foreground_files: true } as const
const sourceInput = submitParams.pick(inputFields)
const stagedSubmit = submitParams.omit(inputFields).extend({ foreground_source: z.strictObject({
  bytes: z.number().int().positive().max(48 * 1024 * 1024), sha256: z.string().regex(/^[a-f0-9]{64}$/),
}) })
const approvalPatterns = z.array(z.string().min(1).max(1024)).min(1).max(8)
const approvalReply = z.strictObject({
  permission_id: PermissionID.zod,
  receipt_id: z.string().regex(/^[0-9a-f]{32}$/),
  allow: z.boolean(),
})

type EngineSession = { id: SessionID; directory: string; model?: string }
type ToolRoster = {
  registry_revision: string
  tools: Array<{ name: string; canonical_name: string; native_authority: boolean; action: "allow" | "ask" | "deny" }>
}
type Turn = {
  runID: string
  turnID: string
  controller: AbortController
  completed: Promise<void>
  pendingQuestion?: { id: QuestionID; callID: string; questions: z.output<typeof directQuestions>; o08: boolean }
  pendingPermissions: Map<PermissionID, { receiptID: string; callID: string; messageID: MessageID; sessionID: SessionID }>
  authorizedToolCall?: { id: string; callID: string; name: string }
  pendingFileRead?: { id: string; callID: string; resolve: (reply: DirectFileReply) => void }
}
type Event = NonNullable<DriverResponse["event"]>
type Failure = NonNullable<DriverResponse["error"]>

const ok = (request: DriverEnvelope, event: Event, payload: Record<string, unknown>): DriverResponse => ({
  schema_version: 1,
  request_id: request.request_id,
  ok: true,
  event,
  payload,
})

function admissionFailure(message: unknown): Failure | undefined {
  if (typeof message !== "string") return
  if (/^Native OAuth (?:begin|dispatch|o08_continue|tool_continue|guarded_wire|refresh\.(?:acquire|renew|abort|commit)): Credential callback (?:timed out|did not complete|rejected|expired|identity changed|invalid)$/.test(message)) {
    return { code: "native_admission_denied", safe_message: message, retryable: false }
  }
  if (message === "Native provider OAuth authorization is unavailable") {
    return { code: "native_admission_denied", safe_message: "The host could not authorize this provider request for the current account.", retryable: false }
  }
  if (message === "Native provider execution requires the exact admitted user turn and model") {
    return { code: "native_admission_denied", safe_message: "The runtime tried to continue a different turn or model than the host admitted.", retryable: false }
  }
  const refusal = /^Native provider request does not match its live admission(?: \(([^()]+)\))?$/.exec(message)
  if (!refusal) return
  let detail = "The provider request did not match the permissions for this turn."
  switch (refusal[1]) {
    case "no settled tool results":
    case "incomplete settled tool results":
      detail = "The host did not confirm every tool result. The agent stopped before sending the results to the model."
      break
    case "changed tool result":
      detail = "A tool result differed from the result the host confirmed. The agent stopped before sending it to the model."
      break
    case "expired admission":
    case "expired API-key admission":
      detail = "Authorization for this turn expired before the provider request completed."
      break
    case "attempt limit":
      detail = "This turn reached its provider request limit."
      break
  }
  return { code: "native_admission_denied", safe_message: detail, retryable: false }
}

function asFailure(error: MessageV2.Assistant["error"]): Failure {
  if (error?.name === "UnknownError") {
    const failure = admissionFailure(error.data.message)
    if (failure) return failure
  }
  if (error?.name === "ProviderAuthError") return { code: "provider_auth_required", safe_message: "Provider authentication failed", retryable: false }
  if (error?.name === "ContextOverflowError") return { code: "context_limit", safe_message: "Provider context limit exceeded", retryable: false }
  if (error?.name === "APIError") {
    const status = error.data.statusCode
    if (status === 401) return {
      code: "provider_auth_required", safe_message: "The provider rejected this account’s credentials (HTTP 401). Check its key or sign in again.",
      retryable: false,
    }
    const message = status && Number.isInteger(status) && status >= 400 && status <= 599
      ? `Provider returned HTTP ${status}`
      : "Provider request failed"
    return { code: "provider_error", safe_message: message, retryable: error.data.isRetryable }
  }
  switch (error?.name) {
    case "StreamIncompleteError":
      return { code: "provider_stream_incomplete", safe_message: "The provider closed the stream before finishing its response", retryable: false }
    case "MessageAbortedError":
      return { code: "turn_aborted", safe_message: "The turn was interrupted", retryable: false }
    case "ContentFilterError":
      return { code: "provider_content_filter", safe_message: "The provider stopped the response with its content filter", retryable: false }
    case "MessageOutputLengthError":
      return { code: "output_limit", safe_message: "The model reached its output limit", retryable: false }
    case "InvalidOutputError":
    case "StructuredOutputError":
      return { code: "invalid_model_output", safe_message: "The model response did not match the required format", retryable: false }
    case "TextToolCallError":
      return { code: "invalid_tool_call", safe_message: "The model returned an invalid tool call", retryable: false }
    case "ModelError":
      return { code: "model_error", safe_message: "The selected model reported an error", retryable: false }
  }
  return { code: "turn_execution_failed", safe_message: "MiMo could not complete the turn", retryable: false }
}

function projectMessage(message: MessageV2.WithParts) {
  const text: string[] = []
  // Fifty entries stay below the wire cap, including escaped JSON text.
  let remaining = 2_048
  let truncated = false
  for (const part of message.parts) {
    if (part.type !== "text" || part.ignored || part.synthetic || !part.text) continue
    remaining -= 3 // Quotes and list separator.
    let visible = ""
    for (const character of part.text) {
      remaining -= Buffer.byteLength(JSON.stringify(character)) - 2
      if (remaining < 0) {
        truncated = true
        break
      }
      visible += character
    }
    if (visible) text.push(visible)
    if (truncated) break
  }
  return { id: message.info.id, role: message.info.role, text, created_unix_ms: message.info.time.created, truncated }
}

function generatedWake(message: MessageV2.WithParts): boolean {
  return message.info.role === "user" && message.parts.some((part) =>
    part.type === "text" && part.synthetic === true && part.metadata?.openclankGeneratedBackgroundWake === true)
}

export class DirectChatExecution {
  #sessions = new Map<string, EngineSession>()
  #turns = new Map<string, Turn>()

  constructor(
    private readonly send: (response: DriverResponse) => void,
    private readonly credentialCallback?: DriverCredentialCallback,
  ) {
    enableDirectChatDriver(!!credentialCallback)
    HostErrorRegistry.initializeHostErrorCatalog()
  }

  async dispatch(request: DriverEnvelope): Promise<DriverResponse> {
    const fail = (code: string, message: string, retryable = false) => responseError(request.request_id, code, message, retryable)
    if (request.command === "read_tool_roster") {
      const parsed = rosterParams.safeParse(request.payload)
      if (!this.credentialCallback || !parsed.success || !path.isAbsolute(parsed.data.workspace_directory)) {
        return fail("tool_roster_unavailable", "Managed tool roster is unavailable")
      }
      const { workspace_directory, engine_session_id, model: selectedModel, policy, mode } = parsed.data
      const directory = await realpath(workspace_directory).catch(() => undefined)
      const bound = this.#sessions.get(request.session_id)
      if (!directory || !(await stat(directory).catch(() => undefined))?.isDirectory() ||
          (bound && (bound.directory !== directory || (engine_session_id && bound.id !== engine_session_id))) ||
          this.#turns.has(request.session_id)) return fail("tool_roster_unavailable", "Managed tool roster is unavailable")
      const roster = await this.#roster(directory, selectedModel, policy, mode, bound?.id ?? (engine_session_id ? SessionID.make(engine_session_id) : undefined))
      if (!roster) return fail("tool_roster_unavailable", "Managed tool roster is unavailable")
      return ok(request, "tool_roster", roster)
    }
    if (request.command === "open_session" || request.command === "restore_session") {
      const params = openParams.safeParse(request.payload)
      if (!params.success || !path.isAbsolute(params.data.workspace_directory)) return fail("session_invalid", "A workspace directory is required")
      const restore = request.command === "restore_session"
      const requested = params.data.engine_session_id
      if (restore && !requested) return fail("session_invalid", "An engine session identifier is required to restore")
      const directory = await realpath(params.data.workspace_directory).catch(() => undefined)
      if (!directory || !(await stat(directory).catch(() => undefined))?.isDirectory()) return fail("workspace_unavailable", "Workspace directory is unavailable")
      const bound = this.#sessions.get(request.session_id)
      if (bound && (bound.directory !== directory || (requested && bound.id !== requested))) return fail("session_binding_conflict", "Session is bound to a different workspace or engine session")
      const session = bound ?? await Instance.provide({ directory, fn: async () => {
        const id = requested ? SessionID.make(requested) : undefined
        const existing = id ? await AppRuntime.runPromise(Session.Service.use((service) => service.get(id))).catch((error: unknown) => {
          if (NotFoundError.isInstance(error)) return undefined
          throw error
        }) : undefined
        if (existing) {
          if (existing.directory !== directory || existing.projectID !== Instance.project.id || existing.parentID) return undefined
          return { id: existing.id, directory }
        }
        if (restore) return undefined
        const created = await AppRuntime.runPromise(Session.Service.use((service) => service.create({ id })))
        return { id: created.id, directory }
      } })
      if (!session) return fail("session_unavailable", "Engine session is unavailable in this workspace")
      if ([...this.#sessions].some(([key, value]) => key !== request.session_id && value.id === session.id)) {
        return fail("session_binding_conflict", "Engine session is already bound to another host session")
      }
      this.#sessions.set(request.session_id, session)
      return ok(request, "accepted", { engine_session_id: session.id, [restore ? "session_restored" : "session_open"]: true })
    }

    const session = this.#sessions.get(request.session_id)
    if (!session) return fail("session_not_open", "Driver session is not open")
    const activeTurn = this.#turns.get(request.session_id)
    switch (request.command) {
      case "actor_input": {
        if (!this.credentialCallback) return fail("actor_input_unavailable", "Managed actor input is unavailable")
        try {
          const result = await Instance.provide({ directory: session.directory, fn: () => nativeActorInput(request, session.id, () => this.#turns.has(request.session_id)) })
          return ok(request, "accepted", { result })
        } catch {
          return fail("actor_input_conflict", "Actor input or its binding changed")
        }
      }
      case "read_session_messages": {
        const parsed = z.strictObject({ limit: z.number().int().min(1).max(50), before: MessageID.zod.optional() }).safeParse(request.payload)
        if (!parsed.success) return fail("message_page_invalid", "Message page input is invalid")
        const page = await Instance.provide({ directory: session.directory, fn: () => {
          const { limit, before } = parsed.data
          if (!before) return MessageV2.page({ sessionID: session.id, limit })
          try {
            const anchor = MessageV2.get({ sessionID: session.id, messageID: before })
            if ((anchor.info.agentID ?? "main") !== "main") return undefined
            return MessageV2.page({ sessionID: session.id, limit, before: MessageV2.cursor.encode({ id: before, time: anchor.info.time.created }) })
          } catch (error) {
            if (NotFoundError.isInstance(error)) return undefined
            throw error
          }
        } })
        if (!page) return fail("message_cursor_invalid", "Message cursor is unavailable for this session")
        return ok(request, "accepted", {
          messages: page.items.filter((message) => !generatedWake(message)).map(projectMessage),
          ...(page.more ? { next_cursor: page.items[0].info.id } : {}),
        })
      }
      case "submit_turn": {
        if (activeTurn) return fail("turn_in_progress", "A turn is already active for this session", true)
        if (request.payload.stream_turn !== true) return fail("driver_not_ready", "Streaming support is required to submit a direct turn")
        let input = request.payload
        if ("foreground_source" in input) {
          const staged = stagedSubmit.safeParse(input)
          if (!staged.success || !this.credentialCallback || !staged.data.managed || !request.run_id || !request.turn_id)
            return fail("foreground_source_unavailable", "The attached Chat input is unavailable")
          const { foreground_source: source, ...rest } = staged.data
          try {
            const received = await this.credentialCallback.readChatInput(rest.managed!.ingress_id,
              credentialIngressHash(rest.managed!), source.bytes, source.sha256)
            input = { ...rest, ...sourceInput.parse(received) }
          } catch {
            return fail("foreground_source_unavailable", "The attached Chat input could not be transferred in full")
          }
        }
        const params = submitParams.safeParse(input)
        if (!params.success || !request.run_id || !request.turn_id) return fail("turn_invalid", "Turn input is invalid")
        const allowsQuestion = params.data.allowed_tools?.includes("question") === true &&
          !params.data.managed?.o08_registry_tools?.includes("question")
        if (allowsQuestion !== (params.data.manual_question === true) || (allowsQuestion && params.data.disabled_tools?.some((tool) => tool === "*" || tool === "question"))) {
          return fail("question_not_admitted", "Manual question authority is required")
        }
        const allowsFileRead = params.data.allowed_tools?.includes("read_file") === true &&
          params.data.managed?.host_tools?.some((tool) => tool.name === "read_file") !== true &&
          params.data.managed?.o08_host_tools?.some((tool) => tool.name === "read_file") !== true
        if (allowsFileRead !== (params.data.native_files_read === true) || (allowsFileRead && params.data.disabled_tools?.some((tool) => tool === "*" || tool === "read_file"))) {
          return fail("file_read_not_admitted", "Workspace file read authority is required")
        }
        const selectedModel = params.data.model ?? session.model
        if (!selectedModel) return fail("model_required", "Select an explicit provider/model before submitting")
        if (params.data.memory_context && (!this.credentialCallback || !params.data.managed ||
            (params.data.allowed_tools?.length && (!params.data.managed.guarded_context || params.data.managed.host_tools)))) {
          return fail("memory_not_admitted", "Personal context requires matching managed authority")
        }
        const managed = params.data.managed
        if (params.data.generated_continuation && (!this.credentialCallback || !managed || params.data.mode !== "chat"
            || params.data.allowed_tools?.length !== 0 || !params.data.foreground_context?.length
            || params.data.foreground_files || params.data.memory_context || params.data.buddy_context
            || params.data.manual_question || params.data.native_files_read || managed.tool_step_limit !== undefined
            || managed.host_tools?.length || managed.o08_tool_policy)) {
          return fail("generated_continuation_not_admitted", "Automatic continuation requires tool-free managed Chat authority")
        }
        if (params.data.buddy_context && (!this.credentialCallback || !managed || params.data.mode !== "chat" ||
            params.data.allowed_tools?.length !== 0 || managed.tool_step_limit !== undefined ||
            managed.o08_tool_policy || managed.host_tools?.length || params.data.memory_context ||
            params.data.foreground_context || params.data.foreground_files)) {
          return fail("buddy_not_admitted", "Buddy help requires a tool-free managed Chat turn")
        }
        if ((managed?.interaction_mode ?? "chat") !== params.data.mode) {
          return fail("mode_not_admitted", "Interaction mode does not match its managed authority")
        }
        const toolFreeAgent = params.data.mode === "agent" &&
          params.data.allowed_tools?.length === 0 && managed?.tool_step_limit === undefined
        if (params.data.mode !== "chat" && !managed?.o08_registry_revision && !toolFreeAgent) {
          return fail("mode_not_admitted", "Agent and Plan require an exact managed mode roster")
        }
        if ((params.data.foreground_context || params.data.foreground_files) && (!this.credentialCallback || !managed)) {
          return fail("foreground_context_not_admitted", "Chat context requires live managed authority")
        }
        if (params.data.foreground_files?.some(({ mime }) =>
          !managed?.foreground_media?.includes(mime === "application/pdf" ? "pdf" : mime.startsWith("audio/") ? "audio" : "image"))) {
          return fail("foreground_media_not_admitted", "The selected model does not support this native Chat attachment")
        }
        const toolNames = params.data.allowed_tools ?? []
        if ((params.data.mode === "plan" && toolNames.includes("plan_exit")) ||
            (params.data.mode !== "plan" && toolNames.includes("update_plan"))) {
          return fail("mode_not_admitted", "The managed tool roster cannot change interaction mode")
        }
        const roster = [...(allowsQuestion ? ["question"] : []), ...(allowsFileRead ? ["read_file"] : []),
          ...(managed?.o08_registry_tools ?? []),
      ...(managed?.o08_mcp_tools?.map(({ name }) => name) ?? []),
          ...(managed?.o08_host_tools?.map(({ name }) => name) ?? []),
          ...(managed?.host_tools?.map((item) => item.name) ?? [])].sort()
        if (JSON.stringify(toolNames) !== JSON.stringify(roster) || new Set(roster).size !== roster.length ||
            roster.some((name) => params.data.disabled_tools?.includes(name))) {
          return fail("tool_roster_not_admitted", "The turn lacks its exact Chat tool roster")
        }
        if (managed?.o08_registry_revision) {
          const current = await this.#roster(session.directory, selectedModel, managed.o08_tool_policy!, params.data.mode, session.id)
          const eligible = current?.tools.filter((entry) => entry.action !== "deny")
      const local = eligible?.filter(({ name, canonical_name }) => name === canonical_name).map(({ name }) => name)
      const host = eligible?.filter(({ name, canonical_name }) => name !== canonical_name).map(({ name }) => name)
      const expectedHost = (managed.o08_host_tools ?? []).flatMap(({ permission }) => permission ? [permission] : []).sort()
          if (current?.registry_revision !== managed.o08_registry_revision || !eligible ||
              eligible.some((entry) => !entry.native_authority || (entry.action === "ask" && !managed.o08_permissions)) ||
          JSON.stringify(local) !== JSON.stringify(managed.o08_registry_tools) ||
          JSON.stringify(host) !== JSON.stringify(expectedHost)) {
            return fail("tool_roster_not_admitted", "The current managed tool roster has changed")
          }
        }
        if (this.credentialCallback) {
          if (!managed || allowsQuestion !== (managed.question_continuation === true) || allowsFileRead !== (managed.file_read_continuation === true) || managed.engine_session_id !== session.id || managed.root_operation_id !== request.turn_id ||
            selectedModel !== `${managed.connection_id}/${managed.model_id}`) {
            return fail("managed_dispatch_not_admitted", "The turn lacks its exact managed provider admission")
          }
        } else if (managed) return fail("managed_dispatch_not_admitted", "Managed provider execution is unavailable")
        const controller = new AbortController()
        const runID = request.run_id
        const turnID = request.turn_id
        // Start after the command handler has written the acceptance receipt.
        const completed = new Promise<void>((resolve) => setImmediate(resolve)).then(() => this.#execute(
          request, session, params.data, selectedModel, runID, turnID, controller,
        )).finally(() => this.#turns.delete(request.session_id))
        this.#turns.set(request.session_id, { runID, turnID, controller, completed, pendingPermissions: new Map() })
        return ok(request, "accepted", { stream: true })
      }
      case "cancel_turn": {
        if (!activeTurn || activeTurn.runID !== request.run_id || activeTurn.turnID !== request.turn_id) return fail("turn_not_active", "Matching turn is not active")
        const pending = activeTurn.pendingQuestion
        activeTurn.controller.abort()
        if (pending) {
          await Instance.provide({ directory: session.directory, fn: () => AppRuntime.runPromise(
            Question.Service.use((service) => service.reject(pending.id)),
          ) })
        }
        return ok(request, "accepted", { cancellation_requested: true })
      }
      case "resolve_question": {
        const parsed = z.strictObject({
          question_id: QuestionID.zod,
          answers: z.array(z.array(z.string().min(1).max(1024)).max(9)).min(1).max(4).nullable(),
        }).safeParse(request.payload)
        if (!parsed.success) return fail("question_invalid", "Question response is invalid")
        const pending = activeTurn?.pendingQuestion
        if (!activeTurn || activeTurn.controller.signal.aborted || !pending || pending.id !== parsed.data.question_id ||
          activeTurn.runID !== request.run_id || activeTurn.turnID !== request.turn_id) {
          return fail("question_not_pending", "Question is no longer pending for this turn")
        }
        const { answers } = parsed.data
        if (answers && (answers.length !== pending.questions.length || answers.some((answer, index) => {
          const prompt = pending.questions[index]
          const labels = new Set(prompt.options.map(option => option.label))
          const selected = labels.has(answer.at(-1) ?? "") ? answer : answer.slice(0, -1)
          return !answer.length || answer.some(value => !value.trim()) || selected.some(value => !labels.has(value))
            || new Set(selected).size !== selected.length || (!prompt.multiple && selected.length > 1)
        }))) {
          return fail("question_invalid", "Answers do not match the pending questions")
        }
        const resolved = await Instance.provide({ directory: session.directory, fn: () => AppRuntime.runPromise(
          Question.Service.use(asyncQuestion => asyncQuestion.list().pipe(
            // A provider abort or turn deadline may already have withdrawn it.
            Effect.flatMap((list) => {
              if (activeTurn.controller.signal.aborted || !list.some((item) => item.id === pending.id && item.sessionID === session.id)) return Effect.succeed(false)
              if (answers && !pending.o08) activeTurn.authorizedToolCall = { id: String(pending.id), callID: pending.callID, name: "question" }
              const resolve = answers ? asyncQuestion.reply({ requestID: pending.id, answers }) : asyncQuestion.reject(pending.id)
              return resolve.pipe(Effect.as(true))
            }),
          )),
        ) })
        if (!resolved) return fail("question_not_pending", "Question is no longer pending for this turn")
        if (activeTurn.pendingQuestion?.id === pending.id) activeTurn.pendingQuestion = undefined
        return ok(request, "accepted", { question_resolved: true })
      }
      case "resolve_permission": {
        const parsed = approvalReply.safeParse(request.payload)
        if (!parsed.success) return fail("permission_invalid", "Permission response invalid")
        const permissionID = parsed.data.permission_id
        const pending = activeTurn?.pendingPermissions.get(permissionID)
        if (!activeTurn || activeTurn.controller.signal.aborted || !pending ||
            pending.receiptID !== parsed.data.receipt_id ||
            nativePermissionAdmission(session.id, activeTurn.turnID, pending.callID, pending.messageID, pending.sessionID)?.receiptID !== pending.receiptID ||
            activeTurn.runID !== request.run_id || activeTurn.turnID !== request.turn_id) {
          return fail("permission_not_pending", "Permission is no longer pending for this turn")
        }
        const resolved = await Instance.provide({ directory: session.directory, fn: () => AppRuntime.runPromise(
          Permission.Service.use((service) => Effect.gen(function* () {
            const live = (yield* service.list()).some((item) => item.id === permissionID && item.sessionID === pending.sessionID &&
              item.tool?.callID === pending.callID && item.tool.messageID === pending.messageID)
            if (!live || activeTurn.controller.signal.aborted || activeTurn.pendingPermissions.get(permissionID) !== pending) return false
            activeTurn.pendingPermissions.delete(permissionID)
            yield* service.reply({ requestID: permissionID, reply: parsed.data.allow ? "once" : "reject" })
            return true
          })),
        ) })
        if (!resolved) return fail("permission_not_pending", "Permission is no longer pending for this turn")
        return ok(request, "accepted", { permission_resolved: true })
      }
      case "resolve_file_read": {
        const parsed = directFileReply.safeParse(request.payload)
        if (!parsed.success) return fail("file_read_invalid", "File response is invalid")
        const pending = activeTurn?.pendingFileRead
        if (!activeTurn || activeTurn.controller.signal.aborted || !pending || pending.id !== parsed.data.file_request_id ||
          activeTurn.runID !== request.run_id || activeTurn.turnID !== request.turn_id) {
          return fail("file_read_not_pending", "File request is unavailable for this turn")
        }
        activeTurn.pendingFileRead = undefined
        if (parsed.data.text !== null) activeTurn.authorizedToolCall = { id: pending.id, callID: pending.callID, name: "read_file" }
        pending.resolve(parsed.data)
        return ok(request, "accepted", { file_read_resolved: true })
      }
      case "set_model": {
        const parsed = z.strictObject({ model }).safeParse(request.payload)
        if (!parsed.success) return fail("model_invalid", "Expected an explicit provider/model")
        session.model = parsed.data.model
        return ok(request, "accepted", { model: session.model })
      }
      case "set_mode": {
        const selected = z.strictObject({ mode }).safeParse(request.payload)
        if (!selected.success || (selected.data.mode !== "chat" && !this.credentialCallback)) {
          return fail("mode_unavailable", "Interaction mode is unavailable")
        }
        return ok(request, "accepted", { mode: selected.data.mode })
      }
      case "close":
        if (activeTurn) return fail("turn_in_progress", "Cancel the active turn before closing the session", true)
        await Instance.provide({ directory: session.directory, fn: () => stopDetachedWorkers(session.id) })
        this.#sessions.delete(request.session_id)
        return ok(request, "session_closed", { session_closed: true })
      default:
        return fail("operation_unavailable", "Operation is unavailable on the direct Chat driver")
    }
  }

  async #roster(
    directory: string, selectedModel: string, policy: z.output<typeof o08ToolPolicy>, mode: InteractionMode, sessionID?: SessionID,
  ): Promise<ToolRoster | undefined> {
    return Instance.provide({ directory, fn: async () => AppRuntime.runPromise(Effect.gen(function* () {
      const session = sessionID ? yield* Session.Service.use((service) => service.get(sessionID)) : undefined
      if (session && (session.directory !== directory || session.projectID !== Instance.project.id || session.parentID)) return
      const agent = yield* Agent.Service.use((service) => service.get(mode === "plan" ? "plan" : "build"))
      if (!agent) return
      const { providerID, modelID } = Provider.parseModel(selectedModel)
      const registry = yield* ToolRegistry.Service
      if (!registry.provenanceGeneration || !registry.isBuiltinDefinition) return
      const generation = yield* registry.provenanceGeneration()
      const definitions = yield* registry.registered({ providerID, modelID, apiModelID: String(modelID), agent })
      const rulesets: Permission.Ruleset[] = [Agent.runtimePermission(agent, session?.permission),
        Object.entries(policy).map(([permission, allowed]) => ({ permission, pattern: "*", action: allowed ? "allow" : "deny" }))]
      const aliases = Object.keys(policy).flatMap((name) => {
        const canonicalName = o08LifetoolAlias.exec(name)?.[1]
        return canonicalName ? [{ name, canonical_name: canonicalName, native_authority: true }] : []
      })
      const enabledAliases = aliases.filter(({ name }) => policy[name]).map(({ canonical_name }) => canonical_name)
      const hostNames = new Set(enabledAliases)
      if (hostNames.size !== enabledAliases.length) return
      const tools = definitions.filter(({ id }) => id !== "invalid").map((definition) => ({
        name: definition.id, canonical_name: definition.id,
        native_authority: o08RegistryTools.some((entry) => entry === definition.id) && registry.isBuiltinDefinition!(definition),
      })).concat(aliases)
      const names = tools.map(({ name }) => name)
      if (names.length > o08RosterLimit || new Set(names).size !== names.length || names.some((name) => !/^[A-Za-z0-9_.:-]{1,128}$/.test(name)) ||
          generation !== (yield* registry.provenanceGeneration())) return
      const disabled = Permission.disabledIntersection(names, rulesets)
      const entries = tools.map((tool) => {
        const decision = Permission.evaluateIntersection(tool.name, "*", rulesets)
        const hostOwnsName = tool.name === tool.canonical_name && hostNames.has(tool.name)
        const action: ToolRoster["tools"][number]["action"] =
          hostOwnsName || disabled.has(tool.name) || decision.denied ? "deny" : decision.allowed ? "allow" : "ask"
        return { ...tool, action }
      }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      const registry_revision = credentialIngressHash({ generation, selectedModel, mode, rulesets, tools: entries })
      return { registry_revision, tools: entries }
    })).catch((error: unknown) => {
      if (NotFoundError.isInstance(error)) return undefined
      throw error
    }) })
  }

  async #execute(
    request: DriverEnvelope, session: EngineSession, params: z.output<typeof submitParams>, selectedModel: string,
    runID: string, turnID: string, controller: AbortController,
  ) {
    const started = performance.now()
    let firstDelta: number | undefined
    let firstText: number | undefined
    let sequence = 0
    let deltaFrames = 0
    const timing = () => ({
      ...profile.stages,
      elapsed_ms: performance.now() - started,
      first_delta_ms: firstDelta ?? null,
      first_text_ms: firstText ?? null,
      delta_frames: deltaFrames,
    })
    const emit = (event: Event, payload: Record<string, unknown>) => {
      if (event === "turn_delta") deltaFrames++
      this.send(ok(request, event, { session_id: request.session_id, run_id: runID, turn_id: turnID, sequence: ++sequence, ...payload }))
    }
    const readFile: DirectFileReader = async (relativePath, callID, toolSignal) => {
      const turn = this.#turns.get(request.session_id)
      const signal = toolSignal ? AbortSignal.any([controller.signal, toolSignal]) : controller.signal
      if (!turn || turn.pendingFileRead || signal.aborted) throw new Error("Workspace file request is unavailable")
      const id = randomBytes(16).toString("hex")
      const unavailable = () => ({ file_request_id: id, text: null, error: "unavailable" } as const)
      const { promise, resolve } = Promise.withResolvers<DirectFileReply>()
      const onAbort = () => resolve(unavailable())
      const timeout = setTimeout(onAbort, 10_000)
      turn.pendingFileRead = { id, callID, resolve }
      signal.addEventListener("abort", onAbort, { once: true })
      try {
        emit("file_read_request", { file_request_id: id, relative_path: relativePath })
        return await promise
      } finally {
        signal.removeEventListener("abort", onAbort)
        clearTimeout(timeout)
        if (turn.pendingFileRead?.id === id) turn.pendingFileRead = undefined
      }
    }
    const messageID = MessageID.ascending()
    const managed = params.managed
    const o08 = managed?.o08_tool_policy && managed.o08_registry_tools && this.credentialCallback
      ? createO08ToolBridge({ policy: managed.o08_tool_policy, registryTools: managed.o08_registry_tools,
        mcpTools: managed.o08_mcp_tools ?? [], hostTools: managed.o08_host_tools ?? [], limit: managed.tool_step_limit!,
          identity: { sessionID: session.id, rootOperationID: turnID, executionRevision: managed.execution_revision },
          questionScope: { owner: request.owner_subject_id, stableChatID: request.session_id },
          callback: this.credentialCallback, ingressID: managed.ingress_id,
          ingressHash: credentialIngressHash(managed), signal: controller.signal }) : undefined
    const describeFailure = (failure: Failure) => {
      const reason = o08?.failure()
      return reason && failure.code === "native_admission_denied" &&
        failure.safe_message.includes("confirm every tool result") ? { ...failure, safe_message: reason } : failure
    }
    const o08Question = !!managed?.o08_registry_tools?.includes("question")
    const profile = startDirectChatTiming(session.id, params.manual_question === true || o08Question,
      params.native_files_read === true ? readFile : undefined,
      params.buddy_context ? {messageID, text: params.buddy_context.text} :
        params.memory_context ? {messageID, text: params.memory_context} : undefined,
      params.managed?.host_tools && this.credentialCallback ? {
        schemas: params.managed.host_tools,
        invoke: async (name, args, callID, toolSignal) => {
          const turn = this.#turns.get(request.session_id)
          const signal = toolSignal ? AbortSignal.any([controller.signal, toolSignal]) : controller.signal
          if (!turn || signal.aborted) throw new Error("Chat tool unavailable")
          const id = randomBytes(16).toString("hex")
          const output = await this.credentialCallback!.invokeChatTool(params.managed!.ingress_id,
            credentialIngressHash(params.managed!), id, name, JSON.stringify(args), signal)
          signal.throwIfAborted()
          turn.authorizedToolCall = { id, callID, name }
          return output
        },
      } : undefined, o08, { messageID, text: params.system_prompt ?? "" })
    const emitAborted = () => {
      if (controller.signal.reason === "deadline") {
        emit("turn_failed", { code: "deadline_exceeded", safe_message: "Turn deadline expired", retryable: true, timing: timing() })
      } else if (controller.signal.reason === "invalid_question") {
        emit("turn_failed", { code: "question_invalid", safe_message: "Question format exceeded the chat limits. Ask for fewer or shorter questions.", retryable: false, timing: timing() })
      } else {
        emit("turn_cancelled", { timing: timing() })
      }
    }
    let observedError: MessageV2.Assistant["error"]
    let releaseIngress: (() => void) | undefined
    const deadline = request.deadline_unix_ms === undefined ? undefined : setTimeout(
      () => controller.abort("deadline"), Math.min(2 ** 31 - 1, Math.max(0, request.deadline_unix_ms - Date.now())),
    )

    try {
      if (params.managed && this.credentialCallback) {
        releaseIngress = ownNativeProviderIngress(params.managed, messageID, this.credentialCallback, controller.signal,
          () => this.#turns.get(request.session_id)?.authorizedToolCall, o08)
      }
      const assistant = await Instance.provide({ directory: session.directory, fn: async () => {
        const assistants = new Set<string>()
        const kinds = new Map<string, "text" | "reasoning">()
        let flush!: () => void
        const flushed = new Promise<void>((resolve) => { flush = resolve })
        const stop = Bus.subscribeAll(({ type, properties }) => {
          if (type === drained.type && properties.request_id === request.request_id) return flush()
        if (controller.signal.aborted) return
        const foreignSession = properties.sessionID !== session.id
        if (foreignSession && type !== Permission.Event.Asked.type && type !== Permission.Event.Replied.type) return
          if (type === Question.Event.Asked.type && (params.manual_question === true || o08Question)) {
            const event = properties as Question.Request
            const activeTurn = this.#turns.get(request.session_id)
            if (!activeTurn || activeTurn.pendingQuestion || !event.tool || !ownsDirectQuestion(session.id, event.tool.messageID, event.tool.callID)) return
            const parsed = directQuestions.safeParse(event.questions.map((question) => ({
              header: question.header, question: question.question,
              options: question.options.map((option) => ({ label: option.label, description: option.description })),
              ...(question.multiple === undefined ? {} : { multiple: question.multiple }),
            })))
            if (!parsed.success) {
              controller.abort("invalid_question")
              return
            }
            const admission = o08?.admission(event.tool.callID)
            if (o08Question && admission?.toolName !== "question") {
              controller.abort("question_unavailable")
              return
            }
            activeTurn.pendingQuestion = { id: event.id, callID: event.tool.callID, questions: parsed.data, o08: o08Question }
            emit("question_request", { question_id: event.id, questions: parsed.data, ...(admission && {
              tool_call_id: event.tool.callID, receipt_id: admission.receiptID, arguments_sha256: admission.argumentsSHA256,
            }) })
          }
          if (type === Question.Event.Replied.type || type === Question.Event.Rejected.type) {
            const activeTurn = this.#turns.get(request.session_id)
            if (activeTurn && activeTurn.pendingQuestion?.id === properties.requestID) activeTurn.pendingQuestion = undefined
          }
        if (o08 && type === Permission.Event.Asked.type) {
          const event = properties as Permission.Request
          const activeTurn = this.#turns.get(request.session_id)
          const tool = event.tool
          const admitted = tool && nativePermissionAdmission(session.id, turnID, tool.callID, tool.messageID, event.sessionID)
          if (foreignSession && !admitted) return
          const patterns = approvalPatterns.safeParse(event.patterns)
          if (!managed?.o08_permissions || !activeTurn || activeTurn.pendingPermissions.has(event.id) || !tool || !admitted ||
              event.permission !== admitted.permissionName || !patterns.success) {
            controller.abort("permission_unavailable")
            return
          }
          activeTurn.pendingPermissions.set(event.id, { receiptID: admitted.receiptID, callID: tool.callID,
            messageID: tool.messageID, sessionID: event.sessionID })
          emit("permission_request", { permission_id: event.id, tool_call_id: tool.callID, tool_name: admitted.toolName,
            assistant_message_id: tool.messageID, receipt_id: admitted.receiptID, arguments_sha256: admitted.argumentsSHA256,
            permission: event.permission, patterns: patterns.data })
        }
        if (type === Permission.Event.Replied.type) {
          const event = properties as { requestID: PermissionID }
          this.#turns.get(request.session_id)?.pendingPermissions.delete(event.requestID)
        }
        if (type === MessageV2.Event.Updated.type) {
            const info = properties.info as MessageV2.Info
            if (info.role === "assistant" && info.parentID === messageID) {
              assistants.add(info.id)
              if (info.error) observedError = info.error
            }
          }
          if (type === MessageV2.Event.PartUpdated.type) {
            const part = properties.part as MessageV2.Part
            if (assistants.has(part.messageID) && (part.type === "text" || part.type === "reasoning")) kinds.set(part.id, part.type)
          }
          if (type !== MessageV2.Event.PartDelta.type || properties.field !== "text") return
          const delta = properties as z.output<typeof MessageV2.Event.PartDelta.properties>
          const kind = kinds.get(delta.partID)
          if (!kind || !delta.delta) return
          firstDelta ??= performance.now() - started
          if (kind === "text") firstText ??= performance.now() - started
          // A provider can deliver more than one control frame in a single chunk.
          let pending = ""
          for (const character of delta.delta) {
            pending += character
            if (pending.length < 16_000) continue
            emit("turn_delta", { kind, text: pending, part_id: delta.partID, message_id: delta.messageID })
            pending = ""
          }
          if (pending) emit("turn_delta", { kind, text: pending, part_id: delta.partID, message_id: delta.messageID })
        })
        try {
          const result = await AppRuntime.runPromise(SessionPrompt.Service.use((service) => service.prompt({
            sessionID: session.id, messageID, agent: params.mode === "plan" ? "plan" : params.mode === "agent" || o08 ? "build" : "chat",
            model: Provider.parseModel(selectedModel),
            parts: [...(params.foreground_context ?? []).map((text) => ({ type: "text" as const, text, synthetic: true })),
              { type: "text", text: params.text, ...(params.generated_continuation
                ? { synthetic: true, metadata: { openclankGeneratedBackgroundWake: true } } : {}) },
              ...(params.foreground_files ?? []).map(({ data, mime, filename }) => ({
                type: "file" as const, mime, filename, url: `data:${mime};base64,${data}`,
              }))],
          })), { signal: controller.signal })
          if (result.info.role !== "assistant" || result.info.parentID !== messageID) return
          const assistantID = result.info.id
          const draft = o08?.remoteTools.find(({ name }) => name === "update_plan")
          if (params.mode === "plan" && !result.info.error && o08 && draft?.permission && !o08.planSaved()) {
            const plan = result.parts.flatMap((part: MessageV2.Part) =>
              part.type === "text" && !part.synthetic && !part.ignored ? [part.text] : []).join("\n").trim()
            if (plan) {
              const callID = "plan-final-" + randomBytes(16).toString("hex")
              const output = await o08.invokeRemote("update_plan", { plan }, callID, controller.signal,
                (signal) => AppRuntime.runPromise(Effect.gen(function* () {
                  const bound = yield* Session.Service.use((service) => service.get(session.id))
                  const agent = yield* Agent.Service.use((service) => service.get("plan"))
                  if (!agent || bound.directory !== session.directory) throw new Error("Plan session changed")
                  const ruleset = Agent.runtimePermission(agent, bound.permission)
                  const policy: Permission.Ruleset = Object.entries(o08.policy).map(([permission, allowed]) =>
                    ({ permission, pattern: "*", action: allowed ? "allow" : "deny" }))
                  yield* Permission.Service.use((service) => service.ask({ sessionID: session.id,
                    tool: { messageID: assistantID, callID }, permission: draft.permission!, patterns: ["*"],
                    always: ["*"], metadata: {}, ruleset, rulesets: [ruleset, policy], interactive: true }, signal))
                }), { signal }), assistantID)
              if (!o08.planSaved() || !output.output) throw new Error("The plan draft could not be saved")
            }
          }
          return result.info
        } finally {
          try {
            if (controller.signal.aborted) await AppRuntime.runPromise(SessionPrompt.Service.use((service) => service.cancel(session.id)))
            await Bus.publish(drained, { request_id: request.request_id })
            await flushed
          } finally {
            stop()
          }
        }
      } })
      if (controller.signal.aborted) {
        emitAborted()
      } else if (!assistant || assistant.error) {
        emit("turn_failed", { ...describeFailure(asFailure(assistant?.error ?? observedError)), timing: timing() })
      } else {
        const context = assistant.metadata?.mainContext
        emit("turn_completed", { timing: timing(), usage: assistant.tokens, message_id: assistant.id,
          ...(context ? { context: { ...context, model: assistant.modelID } } : {}) })
      }
    } catch (error) {
      if (controller.signal.aborted) emitAborted()
      else if (Provider.ModelNotFoundError.isInstance(error)) emit("turn_failed", { code: "model_unavailable", safe_message: "Selected model is unavailable", retryable: false, timing: timing() })
      else emit("turn_failed", { ...describeFailure(admissionFailure(error instanceof Error ? error.message : undefined) ?? asFailure(observedError)), timing: timing() })
    } finally {
      releaseIngress?.()
      profile.close()
      if (deadline) clearTimeout(deadline)
    }
  }

  async close() {
    for (const turn of this.#turns.values()) turn.controller.abort()
    await Promise.allSettled([...this.#turns.values()].map((turn) => turn.completed))
    for (const session of this.#sessions.values()) {
      await Instance.provide({ directory: session.directory, fn: () => stopDetachedWorkers(session.id) })
    }
  }
}
