import { randomUUID } from "node:crypto"
import { MessageID } from "@/session/schema"
import type { ToolWhitelist } from "@/actor/schema"
import { NativeChildIngress, NativeDetachedChildIngress, nativeIngressForActor, ownNativeProviderIngress } from "@/provider/native-driver-ingress"
import { credentialIngressHash } from "./credential-callback"
import { createO08ToolBridge, type O08CheckpointRevision } from "./o08-tool-bridge"

type StopNativeActor = (() => Promise<void>) & {
  plannedStart?: (taskRef: unknown) => Promise<string>
  plannedVerify?: () => Promise<void>
}

export function checkpointActor(sessionID: string, childSessionID: string, expectedRevision: O08CheckpointRevision) {
  const parent = nativeIngressForActor(sessionID, "main")
  const source = parent?.o08
  const descriptor = source?.remoteTools.find(({ name }) => name === "workflow_artifact")
  if (!parent || !source || !descriptor?.permission || parent.signal.aborted || childSessionID === sessionID) return
  const { rootOperationID } = source.identity
  const messageID = MessageID.ascending()
  let committed = false
  return {
    rootOperationID, messageID, remoteTools: [descriptor], detached: false,
    committed: () => committed && !parent.signal.aborted,
    async start(child: Parameters<NativeDelegation["start"]>[0]) {
      const model = child.model
      if (child.sessionID !== childSessionID || child.actorID === "main" ||
          model?.providerID !== parent.model.providerID || model?.modelID !== parent.model.id) {
        throw new Error("Native checkpoint writer identity changed")
      }
      const identity = { sessionID: childSessionID, actorID: child.actorID, executionRevision: child.executionRevision,
        rootOperationID, innerTurnID: randomUUID() }
      const reply = await source.registerCheckpoint(identity, expectedRevision, model.providerID + "/" + model.modelID)
      const parsed = NativeChildIngress.safeParse(reply.ingress)
      if (reply.accepted !== true || !parsed.success || typeof reply.ownerAccountID !== "string" ||
          !reply.ownerAccountID || reply.ownerAccountID.length > 256) throw new Error("Native checkpoint writer registration denied")
      const ingress = parsed.data
      const retire = () => source.retireActor(ingress.ingress_id, identity)
      try {
        if (parent.signal.aborted || ingress.engine_session_id !== identity.sessionID || ingress.actor_id !== identity.actorID ||
            ingress.root_operation_id !== rootOperationID || ingress.execution_revision !== identity.executionRevision ||
            ingress.connection_id !== model.providerID || ingress.model_id !== model.modelID ||
            ingress.o08_registry_tools?.length || ingress.o08_mcp_tools?.length ||
            ingress.o08_host_tools?.length !== 1 || ingress.o08_host_tools[0]?.name !== "workflow_artifact" ||
            ingress.o08_host_tools[0]?.permission !== descriptor.permission) throw new Error("Native checkpoint writer authority changed")
        const controller = new AbortController()
        const signal = AbortSignal.any([parent.signal, controller.signal])
        const bridge = createO08ToolBridge({ identity, registryTools: [], mcpTools: [], hostTools: ingress.o08_host_tools,
          policy: ingress.o08_tool_policy!, limit: ingress.tool_step_limit!, ingressID: ingress.ingress_id,
          ingressHash: credentialIngressHash(ingress), callback: parent.callback, signal,
          checkpoint: { source: source.identity, expectedRevision, ownerAccountID: reply.ownerAccountID,
            commit: () => { committed = true } } })
        const release = ownNativeProviderIngress(ingress, messageID, parent.callback, signal, () => undefined, bridge)
        let closed = false
        return async () => {
          if (closed) return
          closed = true
          try {
            if (!parent.signal.aborted && !(await retire()).accepted) throw new Error("Native checkpoint retirement unconfirmed")
          } finally {
            controller.abort()
            release()
          }
        }
      } catch (error) {
        if (!parent.signal.aborted) await retire()
        throw error
      }
    },
  } satisfies NativeDelegation & { committed: () => boolean }
}

export function delegatedActor(sessionID: string, parentActorID: string, callID: string, message?: { assistant: string; user: string }, cancelWorker?: (id: string) => void, taskID?: string) {
  const parent = nativeIngressForActor(sessionID, parentActorID)
  if (!parent) return
  const source = parent.o08
  const receipt = source?.admission(callID)
  if (!source || receipt?.toolName !== "actor" || (message && (receipt.assistantMessageID !== message.assistant || parent.userMessageID !== message.user))) throw new Error("Native actor delegation requires an admitted actor call")
  const operation = JSON.parse(receipt.argumentsJSON).operation
  const detached = operation.action === "spawn"
  const workflow = !!taskID && operation.task_id === taskID
  const rootOperationID = source.identity.rootOperationID
  const messageID = MessageID.ascending()
  return {
    rootOperationID, messageID, remoteTools: source.remoteTools.filter(({ name }) => workflow || name !== "workflow_artifact"), detached,
    async start(child: { sessionID: string; actorID: string; executionRevision: number; tools?: ToolWhitelist; model?: { providerID: string; modelID: string } }): Promise<StopNativeActor> {
      parent.signal.throwIfAborted()
      const model = child.model ?? parent.model
      const provider = model.providerID
      const id = "modelID" in model ? model.modelID : model.id
      const selected = source.toolNames.filter((name) => name !== "question" && name !== "memory" &&
        (workflow || name !== "workflow_artifact") &&
        (!detached || !name.startsWith("browser_")) && (!Array.isArray(child.tools) || child.tools.includes(name)))
      const identity = { sessionID: child.sessionID, actorID: child.actorID, executionRevision: child.executionRevision,
        rootOperationID, innerTurnID: randomUUID() }
      const reply = await source.registerActor(callID, identity, selected, provider + "/" + id)
      if (!reply.accepted) throw new Error(typeof reply.reason === "string" ? reply.reason : "Native actor registration was denied")
      const proof = (detached ? NativeDetachedChildIngress : NativeChildIngress).safeParse(reply.ingress)
      if (!proof.success) {
        const raw = reply.ingress
        if (raw && typeof raw === "object" && "ingress_id" in raw && typeof raw.ingress_id === "string" &&
            raw.ingress_id.length <= 128 && !parent.signal.aborted) await source.retireActor(raw.ingress_id, identity)
        throw new Error("Native actor admission did not match its tool policy")
      }
      const ingress = proof.data
      const admitted = [...(ingress.o08_registry_tools ?? []), ...(ingress.o08_mcp_tools ?? []).map(t => t.name),
        ...(ingress.o08_host_tools ?? []).map(t => t.name)]
      const releaseHost = () => source.retireActor(ingress.ingress_id, identity)
      try {
        if (parent.signal.aborted || ingress.engine_session_id !== identity.sessionID || ingress.actor_id !== identity.actorID ||
            ingress.root_operation_id !== rootOperationID || ingress.execution_revision !== identity.executionRevision ||
            ingress.connection_id !== provider || ingress.model_id !== id ||
            selected.length !== admitted.length || !selected.every((name) => admitted.includes(name))) {
          throw new Error("Native actor registration changed")
        }
        const controller = new AbortController()
        const parentAbort = detached ? parent.cancellation : parent.signal
        const signal = AbortSignal.any([parentAbort, controller.signal])
        const bridge = createO08ToolBridge({ identity, questionScope: source.questionScope, registryTools: ingress.o08_registry_tools ?? [],
          mcpTools: ingress.o08_mcp_tools ?? [], hostTools: ingress.o08_host_tools ?? [],
          policy: ingress.o08_tool_policy!, limit: ingress.tool_step_limit!, ingressID: ingress.ingress_id,
          ingressHash: credentialIngressHash(ingress), callback: parent.callback, signal })
        const release = ownNativeProviderIngress(ingress, messageID, parent.callback, signal, () => undefined, bridge, detached)
        const cancel = () => cancelWorker?.(identity.actorID)
        parentAbort.addEventListener("abort", cancel, { once: true })
        let closed = false
        const close: StopNativeActor = async () => {
          if (closed) return
          closed = true
          parentAbort.removeEventListener("abort", cancel)
          try {
            if (!parentAbort.aborted) {
              const retired = detached ? await bridge.retireActor(ingress.ingress_id, identity) : await releaseHost()
              if (!retired.accepted) throw new Error("Native actor retirement unconfirmed")
              bridge.releaseWorkflowPins()
            }
          } finally {
            controller.abort()
            release()
          }
        }
        if (reply.planned === true) {
          close.plannedStart = async (taskRef) => {
            const result = await source.startPlannedActor(ingress.ingress_id, identity, taskRef)
            if (result.accepted !== true || !result.assignment)
              throw new Error(typeof result.reason === "string" ? result.reason : "Planned assignment is unavailable")
            const block = JSON.stringify(result.assignment)
            if (Buffer.byteLength(block, "utf8") > 16_384) throw new Error("Planned assignment exceeds the context budget")
            return block
          }
          close.plannedVerify = async () => {
            const result = await bridge.checkPlannedActor()
            if (result.accepted !== true) throw new Error("The planned assignment is no longer current")
          }
        }
        return close
      } catch (error) {
        if (!parent.signal.aborted) await releaseHost()
        throw error
      }
    },
  }
}
export type NativeDelegation = NonNullable<ReturnType<typeof delegatedActor>>
