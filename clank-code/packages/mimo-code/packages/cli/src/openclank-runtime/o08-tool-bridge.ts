import { createHash } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import type { DriverCredentialCallback } from "./credential-client"
import type { NativeWorkflowAssignment } from "@/session/workflow-source"

export type O08ToolReceipt = { receiptID: string; toolCallID: string; toolName: string; outputSHA256: string; imagesSHA256?: string }
type O08ToolAdmission = { assistantMessageID?: string; toolName: string; permissionName: string; receiptID: string; argumentsSHA256: string; argumentsJSON: string }

export type O08Identity = { sessionID: string; rootOperationID: string; executionRevision: number; actorID?: string; innerTurnID?: string }
export type O08CheckpointRevision = { kind: "hostFingerprint"; value: string } | null
export type O08CheckpointWrite = {
  source: Required<O08Identity>
  current: () => boolean
}

export const o08RegistryTools = ["actor", "cron", "gcf_preview", "history", "json_preview", "mcp_tool_search", "memory", "plan_exit", "question", "skill", "skill_search", "task", "toon_preview", "webfetch"] as const
export const o08RosterLimit = 256
export const o08HostToolLimit = 128
export const o08McpToolName = /^mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+$/
export const o08LifetoolAlias = /^lifetools_[a-f0-9]{12}_([a-z_]{1,64})$/
const interceptedHostTools = new Set(["bash", "edit_file", "manage_files", "media_job", "shared_text",
  "theme_emoji_assets", "write_file"])

export type O08RemoteTool = { name: string; description: string; parameters: Record<string, unknown>; permission?: string; image_results?: true }
type BrowserImage = { mime: string; data: string }

export function o08ImagesSHA256(images: BrowserImage[]) {
  return o08SHA256(JSON.stringify(images.map(({ mime, data }) => [mime, data])))
}

export function o08SHA256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex")
}

export function createO08ToolBridge(input: {
  policy: Record<string, boolean>
  registryTools: string[]
  mcpTools: O08RemoteTool[]
  hostTools: O08RemoteTool[]
  limit: number
  identity: O08Identity
  questionScope?: { owner: string; stableChatID: string }
  callback: Pick<DriverCredentialCallback, "o08">
  ingressID: string
  ingressHash: string
  signal: AbortSignal
  checkpoint?: { source: Required<O08Identity>; expectedRevision: O08CheckpointRevision; ownerAccountID: string; commit: () => void }
}) {
  const local = new Set(input.registryTools)
  const remote = new Map([
    ...input.mcpTools.map(({ name }) => [name, "mcp_tool"] as const),
    ...input.hostTools.map(({ name }) => [name, "host_tool"] as const),
  ])
  const toolNames = [...local, ...remote.keys()]
  // Concrete names keep their receipts, whether the provider calls them directly
  // or reaches them through the deferred dispatcher.
  const catalogNames = new Map<string, string>()
  if (local.has("mcp_tool_search")) {
    for (const tool of input.mcpTools) catalogNames.set(tool.name, tool.name)
    for (const tool of input.hostTools) {
      if (tool.permission && tool.name !== "update_plan" && tool.name !== "workflow_artifact") {
        catalogNames.set(tool.name, tool.permission)
      }
    }
  }
  if (new Set(catalogNames.values()).size !== catalogNames.size) throw new Error("Ambiguous native MCP catalog")
  let providerToolNames = toolNames
  function projectMcpTools(deferred: boolean) {
    if (!local.has("mcp_tool_search")) return
    providerToolNames = deferred
      ? [...toolNames.filter((name) => !catalogNames.has(name)), "mcp_tool_use"]
      : toolNames.filter((name) => name !== "mcp_tool_search")
  }
  const hostPermissions = new Map(input.hostTools.map(({ name, permission }) => [name, permission]))
  const browserImages = input.hostTools.some(({ name, image_results }) => name === "browser_observe" && image_results)
  const identity = { ...input.identity, innerTurnID: input.identity.innerTurnID ?? input.identity.rootOperationID, actorID: input.identity.actorID ?? "main" }
  const settled = new Map<string, O08ToolReceipt>()
  const workflowPins = new Set<() => void>()
  const active = new Map<string, O08ToolAdmission | undefined>()
  let planSaved = false
  let failedStep: string | undefined
  const used = new Set<string>()
  const execute = async <T extends { output: string; images?: BrowserImage[] }>(name: string, args: unknown, callID: string,
    kind: "tool" | "mcp_tool" | "host_tool", run: (abort: AbortSignal, receiptID: string, argumentsJSON: string) => Promise<T>,
    signal?: AbortSignal, assistantMessageID?: string) => {
    const abort = signal ? AbortSignal.any([input.signal, signal]) : input.signal
    abort.throwIfAborted()
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(callID) || used.has(callID) || (input.limit > 0 && used.size >= input.limit) ||
        !(kind === "tool" ? local.has(name) : remote.get(name) === kind)) {
      throw new Error("Native Chat tool binding is unavailable")
    }
    const intercepted = kind === "host_tool" && interceptedHostTools.has(name)
    if (intercepted && !assistantMessageID) throw new Error("Native tool source unavailable")
    const argumentsJSON = JSON.stringify(args)
    if (argumentsJSON === undefined) throw new Error("Native Chat tool arguments are unavailable")
    used.add(callID)
    active.set(callID, undefined)
    const call = { ...identity, toolCallID: callID, toolName: name }
    const argumentsSHA256 = o08SHA256(argumentsJSON)
    let stage = "authorizing the call"
    try {
      const admission = await input.callback.o08(input.ingressID, input.ingressHash, "admit",
      { ...call, kind, argumentsSHA256, ...(kind === "host_tool" && (name === "control_desktop" || name === "inspect_desktop" || name === "capture_desktop") && { arguments: argumentsJSON }), ...(intercepted && { messageID: assistantMessageID }) }, abort)
      if (admission.allowed !== true || typeof admission.receiptID !== "string" || !/^[0-9a-f]{32}$/.test(admission.receiptID)) {
        throw new Error("Native Chat tool was denied")
      }
      abort.throwIfAborted()
      active.set(callID, { assistantMessageID, toolName: name, permissionName: hostPermissions.get(name) ?? (name === "skill_search" ? "skill" : name),
        receiptID: admission.receiptID, argumentsSHA256, argumentsJSON })
      stage = "running the tool"
      let status = "completed"
      const value = await Promise.resolve().then(() => run(abort, admission.receiptID, argumentsJSON)).catch((error: unknown) => {
        abort.throwIfAborted()
        // External results, memory and cron require an independent Host digest.
        // Never invent their output or forward raw exceptions to a provider.
        if (kind !== "tool" || name === "memory" || name === "cron") throw error
        status = "rejected"
        const reference = name === "skill" && typeof args === "object" && args !== null && "reference" in args
        const output = reference
          ? "Skill reference unavailable. Load the skill by name without a reference and use only listed files."
          : name === "skill" ? "Skill unavailable. Check the available names with skill_search or continue without this skill."
          : name === "question" ? "No answer was provided. Do not assume consent or repeat the question."
          : `The ${name} tool did not return a result. Check its inputs and permissions before continuing. Do not assume the action succeeded.`
        return { title: name + " failed", output, metadata: { nativeChatO08: true, failed: true }, images: undefined }
      })
      stage = "confirming the result"
      abort.throwIfAborted()
      if (typeof value.output !== "string" || ("attachments" in value && Array.isArray(value.attachments) && value.attachments.length)) {
        throw new Error("Native Chat tool returned an unsupported output")
      }
      const outputSHA256 = o08SHA256(value.output)
      const settlement = await input.callback.o08(input.ingressID, input.ingressHash, "settle",
        { ...call, receiptID: admission.receiptID, status, outputSHA256 }, abort)
      if (settlement.accepted !== true) throw new Error("Native Chat tool result was denied")
      abort.throwIfAborted()
      settled.set(callID, { receiptID: admission.receiptID, toolCallID: callID, toolName: name, outputSHA256,
        ...(value.images?.length && { imagesSHA256: o08ImagesSHA256(value.images) }) })
      return value
    } catch (error) {
      if (!abort.aborted) failedStep ??= `${name} failed while ${stage}. The agent stopped before sending this result to the model.`
      throw error
    } finally {
      active.delete(callID)
    }
  }
  return { policy: input.policy, registryTools: input.registryTools, catalogNames, projectMcpTools, providerTools: () => providerToolNames, remoteTools: [...input.mcpTools, ...input.hostTools], toolNames, checkpoint: input.checkpoint,
    identity, questionScope: input.questionScope, planSaved: () => planSaved,
    async confirmOptionalQuestion(callID: string, id: string) {
      const source = active.get(callID)
      if (!source || source.toolName !== "question") throw new Error("Optional question receipt is unavailable")
      const result = await input.callback.o08(input.ingressID, input.ingressHash, "optional_question", {
        ...identity, toolName: "question", toolCallID: callID, receiptID: source.receiptID,
        arguments: source.argumentsJSON, questionID: id,
      }, input.signal)
      if (result.accepted !== true) throw new Error("Optional question receipt changed")
    },
    async registerActor(callID: string, child: O08Identity, tools: string[], effectiveModel: string) {
      const source = active.get(callID)
      if (!source || source.toolName !== "actor") throw new Error("Native actor has no active spawn receipt")
      const parentCall = { ...identity, toolName: "actor", toolCallID: callID, receiptID: source.receiptID, arguments: source.argumentsJSON }
      return input.callback.o08(input.ingressID, input.ingressHash, "actor_register",
        { parentCall, child, tools, effectiveModel }, input.signal)
    },
    startPlannedActor(childIngressID: string, child: O08Identity, taskRef: unknown) {
      return input.callback.o08(input.ingressID, input.ingressHash, "actor_register",
        { childIngressID, child, taskRef }, input.signal)
    },
    checkPlannedActor() {
      return input.callback.o08(input.ingressID, input.ingressHash, "actor_register",
        { child: identity, verifyAssignment: true }, input.signal)
    },
    async workflowSnapshot(): Promise<unknown> {
      const cutoff = Date.now() + 20_000
      while (Date.now() < cutoff) {
        const reply = await input.callback.o08(input.ingressID, input.ingressHash, "workflow_snapshot", identity, input.signal)
        if (reply.accepted !== true) break
        if (reply.pending !== true) return reply.snapshot
        await delay(200, undefined, { signal: input.signal })
      }
      throw new Error("The native workflow snapshot is unavailable")
    },
    registerCheckpoint(child: O08Identity, expectedRevision: O08CheckpointRevision, effectiveModel: string) {
      return input.callback.o08(input.ingressID, input.ingressHash, "checkpoint_register",
        { source: identity, child, expectedRevision, effectiveModel }, input.signal)
    },
    retireActor(childIngressID: string, child: O08Identity) {
      return input.callback.o08(input.ingressID, input.ingressHash, "actor_retire", { childIngressID, child }, input.signal)
    },
    admission: (callID: string) => active.get(callID),
  releaseWorkflowPins() {
    for (const release of workflowPins) release()
    workflowPins.clear()
  },
    async gcf(callID: string, signal: AbortSignal, selected?: { messageID: string; partID: string }) {
      const source = active.get(callID)
      if (source?.toolName !== "gcf_preview") return
      const reply = await input.callback.o08(input.ingressID, input.ingressHash, "gcf", {
        ...identity, toolCallID: callID, toolName: source.toolName, receiptID: source.receiptID,
        argumentsSHA256: source.argumentsSHA256,
        ...(selected && { source: selected }),
      }, AbortSignal.any([input.signal, signal]))
      return reply.accepted === true ? reply : undefined
    },
    async cron(callID: string, signal: AbortSignal) {
      const receipt = active.get(callID)
      if (!receipt || receipt.toolName !== "cron") throw new Error("Native cron admission unavailable")
      const result = await input.callback.o08(input.ingressID, input.ingressHash, "invoke", {
        ...identity, toolCallID: callID, toolName: "cron", receiptID: receipt.receiptID, arguments: receipt.argumentsJSON,
      }, AbortSignal.any([signal, input.signal]))
      if (result.accepted !== true || typeof result.output !== "string") throw new Error("Native scheduled chat unavailable")
      return result.output
    },
    async memory(callID: string, signal: AbortSignal, writeAllowed: boolean, phase: "prepare" | "execute", operationID: string | null) {
      const source = active.get(callID)
      if (source?.toolName !== "memory" || !source.assistantMessageID) throw new Error("Native Memory has no active tool receipt")
      const abort = AbortSignal.any([input.signal, signal])
      const scope = { ...identity, toolCallID: callID, toolName: source.toolName, receiptID: source.receiptID }
      let reply = await input.callback.o08(input.ingressID, input.ingressHash, "memory", {
        ...scope,
        arguments: source.argumentsJSON, messageID: source.assistantMessageID, writeAllowed, phase, operationID,
      }, abort)
      while (phase === "execute" && reply.accepted === true && reply.pending === true) {
        await delay(150, undefined, { signal: abort })
        reply = await input.callback.o08(input.ingressID, input.ingressHash, "status", scope, abort)
      }
      if (reply.accepted === true && phase === "prepare" && typeof reply.operationID === "string" && /^m1op_[a-f0-9]{64}$/.test(reply.operationID)) return reply.operationID
      if (reply.accepted === true && phase === "execute" && typeof reply.output === "string") return reply.output
      throw new Error("Native Memory is unavailable")
    },
    invoke<T extends { output: string }>(name: string, args: unknown, callID: string,
      run: (abort: AbortSignal) => Promise<T>, signal?: AbortSignal, assistantMessageID?: string) {
      return execute(name, args, callID, "tool", run, signal, assistantMessageID)
    },
    async invokeRemote(name: string, args: unknown, callID: string, signal?: AbortSignal,
    authorize?: (abort: AbortSignal) => Promise<void>, assistantMessageID?: string, workflow?: NativeWorkflowAssignment | O08CheckpointWrite) {
      const kind = remote.get(name)
      if (!kind) throw new Error("Native Chat tool binding is unavailable")
    if (workflow && (name !== "workflow_artifact" || !assistantMessageID || !workflow.current())) {
      throw new Error("Native workflow task assignment is unavailable")
    }
    let releasePin: (() => void) | undefined
    const progress = workflow && "pin" in workflow ? workflow : undefined
    const writingWorkflow = progress && (args as { operation?: unknown }).operation === "write"
    const output = await execute(name, args, callID, kind, async (abort, receiptID, argumentsJSON) => {
        if (hostPermissions.get(name)) {
          if (!authorize) throw new Error("Native Chat lifetool permission binding is unavailable")
          await authorize(abort)
          abort.throwIfAborted()
        }
        const scope = { ...identity, toolCallID: callID, toolName: name, receiptID }
        const intercepted = kind === "host_tool" && interceptedHostTools.has(name)
        if (intercepted && !assistantMessageID) throw new Error("Native tool source unavailable")
      if (workflow && !workflow.current()) throw new Error("Native workflow task assignment changed")
      if (writingWorkflow) {
        releasePin = progress.pin()
        if (!releasePin) throw new Error("Native workflow task assignment is already committing")
        workflowPins.add(releasePin)
      }
        let result = await input.callback.o08(input.ingressID, input.ingressHash, "invoke",
        { ...scope, arguments: argumentsJSON, ...((intercepted || progress) && { messageID: assistantMessageID }),
          ...(workflow && { workflowSource: workflow.source }) }, abort)
        while (result.accepted === true && result.pending === true) {
          await delay(200, undefined, { signal: abort })
        if (workflow && !workflow.current()) throw new Error("Native workflow task assignment changed")
          result = await input.callback.o08(input.ingressID, input.ingressHash, "status", scope, abort)
        }
      if (workflow && !workflow.current()) throw new Error("Native workflow task assignment changed")
        if (result.accepted !== true || typeof result.output !== "string") throw new Error("Native Chat tool result unavailable")
        const sidecars = result.sidecars
        if (sidecars !== undefined && (kind !== "host_tool" || !sidecars || typeof sidecars !== "object" ||
            Array.isArray(sidecars) || Object.keys(sidecars).some((key) =>
              !["openclank.grep-links.v1", "openclank.source-outline.v1"].includes(key)))) {
          throw new Error("Native Chat lifetool sidecar was denied")
        }
        const images = result.images as BrowserImage[] | undefined
        if (images !== undefined && (!browserImages || name !== "browser_observe" || !Array.isArray(images) || images.length < 1 ||
            images.length > 4 || images.some((image) => !image || !["image/png", "image/jpeg", "image/webp"].includes(image.mime) ||
              typeof image.data !== "string" || !image.data || image.data.length > 12 * 1024 * 1024 ||
              !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)))) throw new Error("Native Browser image result was denied")
        const gcfSource = !images && result.gcfSource === true
        return { title: name, output: result.output, images, gcfSource,
          metadata: { nativeChatO08: true, ...(sidecars && { mcp: { _meta: sidecars } }),
            ...(gcfSource && { truncated: false, mcp: { isError: false, ...(sidecars && { _meta: sidecars }) } }) } }
      }, signal, assistantMessageID)
    if (name === "update_plan" || (name === "workflow_artifact" &&
        (args as { role?: string; operation?: string })?.role === "metaplan" &&
        (args as { operation?: string }).operation === "write")) {
      const saved = JSON.parse(output.output)
      if (name === "update_plan" ? Number.isInteger(saved.revision) && typeof saved.digest === "string"
                                : saved.state === "complete") planSaved = true
    }
    if (releasePin) {
      workflowPins.delete(releasePin)
      releasePin()
    }
    return output
    },
    failure: () => failedStep,
    pending: () => active.size ? [] : [...settled.values()], consume: (receipts: O08ToolReceipt[]) => {
      for (const receipt of receipts) settled.delete(receipt.toolCallID)
    } }
}

export type O08ToolBridge = ReturnType<typeof createO08ToolBridge>
