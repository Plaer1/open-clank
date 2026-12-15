import { expect, test } from "bun:test"
import { NativeProviderIngress, nativeIngressForActor, nativePermissionAdmission, ownNativeProviderIngress } from "@/provider/native-driver-ingress"
import type { DriverCredentialCallback } from "@/openclank-runtime/credential-client"
import { createO08ToolBridge } from "@/openclank-runtime/o08-tool-bridge"
import { delegatedActor } from "@/openclank-runtime/native-actor"

test("a same-session worker has its own credential scope, exact child identity, tools and abort signal", async () => {
  const parent = NativeProviderIngress.parse({
    ingress_id: "root_ingress", engine_session_id: "ses_fixture", root_operation_id: "root", actor_id: "main",
    execution_revision: 3, connection_id: "conn", account_id: "account", credential_revision: 1, binding_revision: 1,
    model_route_id: "route", model_id: "model", binding_id: "root_binding", endpoint: "https://provider.invalid/v1",
    npm: "@ai-sdk/openai-compatible", family_id: "openai-compatible", adapter_id: "openai-chat",
    context_limit: 8192, output_limit: 256,
  })
  const rootController = new AbortController()
  const signal = rootController.signal
  let retired = 0
  const cancelled: string[] = []
  const callback = {
    async o08(_id: string, _hash: string, method: string, raw: object) {
      if (method === "admit") return { allowed: true, receiptID: "a".repeat(32) }
      if (method === "actor_retire") retired++
      if (method === "actor_register") {
        const payload = raw as { child: { actorID: string; executionRevision: number }; tools: string[];
          parentCall: { toolCallID: string; receiptID: string; arguments: string } }
        expect(payload.tools).toEqual(["json_preview"])
        expect(["spawn", "spawn_2"]).toContain(payload.parentCall.toolCallID)
        expect(payload.parentCall.receiptID).toBe("a".repeat(32))
        expect(["run", "spawn"]).toContain(JSON.parse(payload.parentCall.arguments).operation.action)
        return { accepted: true, ingress: { ...parent, actor_id: payload.child.actorID, execution_revision: payload.child.executionRevision,
          ingress_id: "child_ingress", binding_id: "child_binding", o08_tool_policy: { json_preview: true },
          o08_registry_tools: ["json_preview"], tool_step_limit: 2 } }
      }
      return { accepted: true }
    },
  } as unknown as DriverCredentialCallback
  const bridge = createO08ToolBridge({ policy: { actor: true, json_preview: true }, registryTools: ["actor", "json_preview"],
    mcpTools: [], hostTools: [], limit: 2, identity: { sessionID: "ses_fixture", rootOperationID: "root", executionRevision: 3 },
    callback, ingressID: parent.ingress_id, ingressHash: "c".repeat(64), signal })
  const closeRoot = ownNativeProviderIngress(parent, "msg_main", callback, signal, () => undefined, bridge)
  try {
    await bridge.invoke("actor", { operation: { action: "spawn" } }, "spawn", async () => {
      const delegate = delegatedActor("ses_fixture", "main", "spawn")!
      const close = await delegate.start({ sessionID: "ses_fixture", actorID: "worker", executionRevision: 1, tools: ["json_preview"] })
      const child = nativeIngressForActor("ses_fixture", "worker")!
      const main = nativeIngressForActor("ses_fixture", "main")!
      expect(child.scope).not.toBe(main.scope)
      expect(child.userMessageID).toBe(delegate.messageID)
      expect(child.o08!.identity.actorID).toBe("worker")
      expect(child.o08!.toolNames).toEqual(["json_preview"])
      await child.o08!.invoke("json_preview", {}, "spawn", async () => {
        const active = nativePermissionAdmission("ses_fixture", "root", "spawn", "msg_worker_answer")
        expect(active?.toolName).toBe("json_preview")
        expect(nativePermissionAdmission("ses_fixture", "root", "spawn", "msg_parent_answer")?.toolName).toBe("actor")
        expect(nativePermissionAdmission("ses_fixture", "root", "spawn", "unrelated")).toBeUndefined()
        return { output: "preview" }
      }, undefined, "msg_worker_answer")
      await close()
      expect(child.signal.aborted).toBe(true)
      expect(main.signal.aborted).toBe(false)
      expect(nativeIngressForActor("ses_fixture", "worker")).toBeUndefined()
      await close()
      expect(retired).toBe(1)
      return { output: "done" }
    }, undefined, "msg_parent_answer")
    await expect(bridge.invoke("actor", { operation: { action: "run" } }, "spawn", async () => {
      return { output: "" }
    })).rejects.toThrow()
    await expect(bridge.invoke("actor", { operation: { action: "run" } }, "spawn_2", async () => {
      const worker = delegatedActor("ses_fixture", "main", "spawn_2", undefined, (id) => cancelled.push(id))!
      const close = await worker.start({ sessionID: "ses_fixture", actorID: "worker2", executionRevision: 1, tools: ["json_preview"] })
      rootController.abort()
      expect(nativeIngressForActor("ses_fixture", "worker2")!.signal.aborted).toBe(true)
      await close()
      return { output: "cancelled" }
    })).rejects.toThrow()
    expect(cancelled).toEqual(["worker2"])
  } finally {
    closeRoot()
  }
})
