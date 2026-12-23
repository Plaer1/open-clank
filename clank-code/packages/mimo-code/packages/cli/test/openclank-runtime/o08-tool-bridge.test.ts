import { expect, test } from "bun:test"
import { createO08ToolBridge, o08HostToolLimit, o08SHA256 } from "@/openclank-runtime/o08-tool-bridge"
import { NativeChildIngress, NativeProviderIngress } from "@/provider/native-driver-ingress"

test("admits the full Agent Host roster within the signed descriptor bound", () => {
  const hostTools = (count: number) => Array.from({ length: count }, (_, index) => {
    const name = "fixture_" + String.fromCharCode(97 + Math.floor(index / 26), 97 + index % 26)
    return { name, permission: "lifetools_0123456789ab_" + name, description: "Read a fixture", parameters: {} }
  })
  const proof = {
    ingress_id: "ingress", engine_session_id: "session", root_operation_id: "turn", actor_id: "main",
    execution_revision: 1, connection_id: "connection", model_route_id: "route", model_id: "model",
    binding_id: "binding", binding_revision: 1, endpoint: "http://127.0.0.1:8901/v1",
    npm: "@ai-sdk/openai-compatible", family_id: "openai-compatible", adapter_id: "openai-chat",
    billing_lane: "local", interaction_mode: "agent", o08_tool_policy: {}, o08_registry_tools: [],
    o08_registry_revision: "a".repeat(64), o08_permissions: true, tool_step_limit: 0,
    context_limit: 4096, output_limit: 1024,
  }
  expect(NativeProviderIngress.safeParse({ ...proof, o08_host_tools: hostTools(o08HostToolLimit) }).success).toBe(true)
  expect(NativeProviderIngress.safeParse({ ...proof, o08_host_tools: hostTools(o08HostToolLimit + 1) }).success).toBe(false)
  const childPolicy = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`permission_${index}`, index % 2 === 0]))
  expect(NativeProviderIngress.safeParse({ ...proof, o08_tool_policy: childPolicy(276), o08_host_tools: hostTools(79) }).success).toBe(false)
  const child = { ...proof, actor_id: "general-1", interaction_mode: undefined, o08_host_tools: hostTools(79) }
  expect(NativeChildIngress.safeParse({ ...child, o08_tool_policy: childPolicy(276) }).success).toBe(true)
  expect(NativeChildIngress.safeParse({ ...child, o08_tool_policy: childPolicy(513) }).success).toBe(false)
})

test("binds MCP and Host results to their admitted invocations and rejects duplicate and stopped calls", async () => {
  const controller = new AbortController()
  const receiptID = "f".repeat(32)
  const name = "mcp__catalog__lookup"
  const hostName = "grep"
  const argumentsJSON = '{"term":"orchard"}'
  const output = "Apple schedule"
  const callbacks: Array<{ method: string; payload: object }> = []
  const bridge = createO08ToolBridge({
    policy: { [name]: true, [hostName]: true }, registryTools: [], mcpTools: [{ name, description: "Lookup", parameters: {} }],
    hostTools: [{ name: hostName, description: "Read a scoped file", parameters: {} }],
    identity: { sessionID: "ses_fixture", rootOperationID: "root", executionRevision: 1 },
    ingressID: "fixture", ingressHash: "a".repeat(64), signal: controller.signal, limit: 0,
    callback: { async o08(_ingressID, _ingressHash, method, payload) {
      callbacks.push({ method, payload })
      if (method === "admit") return { allowed: true, receiptID }
      if (method === "invoke") return {
        accepted: true, output, ...("toolName" in payload && payload.toolName === hostName ? {
          sidecars: { "openclank.grep-links.v1": { version: 1, hits: [] } },
        } : {}),
      }
      return { accepted: true }
    } },
  })
  const pending = bridge.invokeRemote(name, { term: "orchard" }, "call_1")
  expect(bridge.pending()).toEqual([])
  expect((await pending).output).toBe(output)
  expect(callbacks.map(({ method }) => method)).toEqual(["admit", "invoke", "settle"])
  expect(callbacks[0]?.payload).toMatchObject({ kind: "mcp_tool", toolName: name, toolCallID: "call_1",
    innerTurnID: "root", argumentsSHA256: o08SHA256(argumentsJSON) })
  expect(callbacks[1]?.payload).toMatchObject({ receiptID, arguments: argumentsJSON })
  const receipts = bridge.pending()
  expect(receipts).toEqual([{ receiptID, toolCallID: "call_1", toolName: name, outputSHA256: o08SHA256(output) }])
  bridge.consume(receipts)
  expect(bridge.pending()).toEqual([])
  await expect(bridge.invokeRemote(name, {}, "call_1")).rejects.toThrow("tool binding is unavailable")
  const host = await bridge.invokeRemote(hostName, { path: "orchard.txt" }, "call_2")
  expect(host.output).toBe(output)
  expect(host.metadata.mcp?._meta).toEqual({ "openclank.grep-links.v1": { version: 1, hits: [] } })
  expect(callbacks[3]?.payload).toMatchObject({ kind: "host_tool", toolName: hostName, toolCallID: "call_2" })
  for (let i = 3; i <= 6; i++) {
    await bridge.invokeRemote(hostName, { path: "orchard.txt" }, `call_${i}`)
    bridge.consume(bridge.pending())
  }
  controller.abort()
  await expect(bridge.invokeRemote(name, {}, "call_7")).rejects.toThrow()
  expect(callbacks).toHaveLength(18)
})

test("deferred MCP exposes the actor's bound catalog and redeems the concrete tool", async () => {
  const id = "mcp__docs__lookup"
  const called: string[] = []
  const bridge = createO08ToolBridge({
    registryTools: ["mcp_tool_search"],
    hostTools: [{ name: "update_plan", description: "Save the plan draft", parameters: { type: "object" },
      permission: "lifetools_0123456789ab_update_plan" }],
    mcpTools: [{name:id, description:"Look up a page", parameters:{type:"object"}}],
    policy: {}, limit: 0, identity:{sessionID:"session",actorID:"researcher",rootOperationID:"root",executionRevision:3},
    ingressID:"ingress", ingressHash:"a".repeat(64), signal:new AbortController().signal,
    callback: { async o08(_id, _hash, method, payload) {
      expect(payload).toMatchObject({actorID:"researcher",toolName:id})
      called.push(method)
      return method === "admit" ? {allowed:true,receiptID:"a".repeat(32)} : {accepted:true,output:"Page"}
    }},
  })
  bridge.projectMcpTools(true)
  expect(bridge.providerTools()).toEqual(["mcp_tool_search","update_plan","mcp_tool_use"])
  expect([...bridge.catalogNames]).toEqual([[id,id]])
  await expect(bridge.invokeRemote("mcp__other__secret",{},"bad")).rejects.toThrow()
  expect((await bridge.invokeRemote(id,{term:"orchard"},"lookup")).output).toBe("Page")
  expect(called).toEqual(["admit","invoke","settle"])
  bridge.projectMcpTools(false)
  expect(bridge.providerTools()).toEqual([id, "update_plan"])
})

test("only a settled successful plan save suppresses final-text persistence", async () => {
  let output = JSON.stringify({ status: "unavailable" })
  let authorized = 0
  const bridge = createO08ToolBridge({
    registryTools: [], hostTools: [{ name: "update_plan", description: "Save plan",
      permission: "lifetools_0123456789ab_update_plan", parameters: { type: "object" } }],
    mcpTools: [], policy: {}, limit: 0,
    identity: { sessionID: "session", rootOperationID: "root", executionRevision: 0 },
    ingressID: "ingress", ingressHash: "a".repeat(64), signal: new AbortController().signal,
    callback: { async o08(_id, _hash, method) {
      return method === "admit" ? { allowed: true, receiptID: "a".repeat(32) } : { accepted: true, output }
    } },
  })
  const authorize = async () => { authorized++ }
  await bridge.invokeRemote("update_plan", { plan: "Ship" }, "first", undefined, authorize, "message")
  expect(bridge.planSaved()).toBe(false)
  output = JSON.stringify({ status: "draft", digest: "a".repeat(64), revision: 1 })
  await bridge.invokeRemote("update_plan", { plan: "Ship" }, "second", undefined, authorize, "message")
  expect(bridge.planSaved()).toBe(true)
  expect(authorized).toBe(2)
})

test("failed admitted calls settle a safe result alongside successful calls, never on stop", async () => {
  const controller = new AbortController()
  const results: object[] = []
  const bridge = createO08ToolBridge({
    policy: { skill: true, task: true, question: true }, registryTools: ["skill", "task", "question"], mcpTools: [], hostTools: [],
    identity: { sessionID: "ses_fixture", rootOperationID: "root", executionRevision: 1 },
    ingressID: "fixture", ingressHash: "a".repeat(64), signal: controller.signal, limit: 0,
    callback: { async o08(_id, _hash, method, payload) {
      if (method === "admit") return { allowed: true, receiptID: "f".repeat(32) }
      results.push(payload)
      return { accepted: true }
    } },
  })
  const failure = await bridge.invoke("skill", { name: "openclank-docs", reference: "reference/guide.md" },
    "missing", async () => { throw new Error("private detail") })
  expect(failure.output).toContain("without a reference")
  expect(failure.output).not.toContain("private detail")
  expect(results[0]).toMatchObject({ status: "rejected", outputSHA256: o08SHA256(failure.output) })
  await bridge.invoke("task", {}, "ok", async () => ({ output: "done" }))
  expect(bridge.pending().map(item => item.toolCallID)).toEqual(["missing", "ok"])
  bridge.consume(bridge.pending())
  const dismissed = await bridge.invoke("question", {}, "dismissed", async () => { throw new Error("dismissed") })
  expect(dismissed.output).toContain("Do not assume consent")
  bridge.consume(bridge.pending())
  await expect(bridge.invoke("skill", {}, "stopped", async () => { controller.abort(); throw new Error() })).rejects.toThrow()
  expect(bridge.pending()).toEqual([])
  expect(results).toHaveLength(3)
})
