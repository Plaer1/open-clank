import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { pauseDue, buildFileManifest, buildSummaryMessage, buildTail, overflowRecovery, shrinkLargeToolResults } from "../../src/session/compaction"
import { Token } from "../../src/util"
import { MessageV2 } from "../../src/session/message-v2"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { ProviderTest } from "../fake/provider"

const sessionID = SessionID.make("ses_test")

function user(id: string, text: string): MessageV2.WithParts {
  return {
    info: {
      id: MessageID.make(id),
      sessionID,
      role: "user",
      time: { created: 1 },
      agent: "build",
      model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
    },
    parts: [
      {
        id: PartID.ascending(),
        sessionID,
        messageID: MessageID.make(id),
        type: "text",
        text,
      },
    ],
  }
}

function assistant(id: string, parentID: string, parts: MessageV2.Part[]): MessageV2.WithParts {
  return {
    info: {
      id: MessageID.make(id),
      sessionID,
      role: "assistant",
      parentID: MessageID.make(parentID),
      time: { created: 2 },
      modelID: ModelID.make("test"),
      providerID: ProviderID.make("test"),
      mode: "build",
      agent: "build",
      path: { cwd: "/repo", root: "/repo" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    parts,
  }
}

function tool(id: string, tool: string, input: Record<string, unknown>, output: string, metadata = {}) {
  return {
    id: PartID.ascending(),
    sessionID,
    messageID: MessageID.make(id),
    type: "tool",
    tool,
    callID: `call-${id}`,
    state: {
      status: "completed",
      input,
      output,
      title: tool,
      metadata,
      time: { start: 1, end: 2 },
    },
  } satisfies MessageV2.ToolPart
}

describe("compaction projection", () => {
  test("verbatim overflow recovery requires one bounded, real request at the end of its own history", () => {
    const request = user("msg_request", "inspect the configuration")
    const recover = (message: MessageV2.WithParts, history = [message]) => overflowRecovery(history, sessionID, "main", message)
    expect(recover(request)).toContain("inspect the configuration")
    expect(recover(user("msg_long", "x".repeat(2049)))).toBeUndefined()
    expect(recover(request, [request, assistant("msg_completed", "msg_request", [])])).toBeUndefined()
    const foreign = user("msg_foreign", "other chat")
    foreign.info.sessionID = SessionID.make("ses_other")
    expect(recover(request, [foreign, request])).toBeUndefined()
    foreign.info.sessionID = sessionID
    foreign.info.agentID = "worker"
    expect(recover(request, [foreign, request])).toBeUndefined()
    const part = request.parts[0]
    if (part.type !== "text") throw new Error("expected test text")
    part.synthetic = true
    expect(recover(request)).toBeUndefined()
    request.parts = [{ sessionID, id:part.id, messageID:part.messageID, type: "file", mime: "image/png", url: "file:///tmp/picture.png" }]
    expect(recover(request)).toBeUndefined()
  })

  test("file manifest describes read ranges and write intent without file contents", () => {
    const messages = [
      assistant("msg_read", "msg_parent", [
        tool(
          "msg_read",
          "read",
          { file_path: "/repo/src/auth/token.ts", offset: 120, limit: 141 },
          "120: secret-content\n260: final-line\n\n(Showing lines 120-260 of 500)",
          { truncated: true },
        ),
      ]),
      assistant("msg_edit", "msg_parent", [
        tool("msg_edit", "edit", { file_path: "/repo/src/auth/token.ts", old_string: "a", new_string: "b" }, "ok"),
      ]),
      assistant("msg_write", "msg_parent", [
        tool("msg_write", "write", { file_path: "/repo/tests/auth.test.ts" }, "ok", { exists: false }),
        {
          id: PartID.ascending(),
          sessionID,
          messageID: MessageID.make("msg_write"),
          type: "patch",
          hash: "hash",
          files: ["/repo/tests/auth.test.ts"],
        },
      ]),
    ]

    const manifest = buildFileManifest(messages, { worktree: "/repo" })!
    expect(manifest).toContain("## Attachments")
    expect(manifest).toContain("<files-touched>")
    expect(manifest).toContain("src/auth/token.ts (read: lines 120-260, then edited)")
    expect(manifest).toContain("tests/auth.test.ts (written)")
    expect(manifest).not.toContain("tests/auth.test.ts (written, then edited)")
    expect(manifest).toContain("re-read any file you need before editing it")
    expect(manifest).not.toContain("secret-content")
  })

  test("tail keeps newest whole rounds and never cuts a round in half", async () => {
    const oldUser = user("msg_old_user", "x".repeat(4_000))
    const oldAssistant = assistant("msg_old_assistant", "msg_old_user", [])
    const newUser = user("msg_new_user", "new")
    const newAssistant = assistant("msg_new_assistant", "msg_new_user", [])
    const text = newUser.parts.find((part): part is MessageV2.TextPart => part.type === "text")!
    text.metadata = { internal_only: "x".repeat(4_000) }
    const tail = await Effect.runPromise(
      buildTail({
        messages: [oldUser, oldAssistant, newUser, newAssistant],
        model: ProviderTest.model(),
        budget: 300,
      }),
    )

    expect(tail.map((message) => message.info.id)).toEqual([newUser.info.id, newAssistant.info.id])
    expect(JSON.stringify([newUser, newAssistant]).length).toBeGreaterThan(4_000)
  })

  test("large tool results become metadata-rich placeholders", () => {
    const message = assistant("msg_tool", "msg_parent", [
      tool("msg_tool", "read", { file_path: "/repo/large.log" }, "x".repeat(40_000)),
    ])
    const shrunk = shrinkLargeToolResults([message])[0].parts[0]
    expect(shrunk.type).toBe("tool")
    if (shrunk.type !== "tool" || shrunk.state.status !== "completed") return
    expect(shrunk.state.output).toContain("Tool result omitted during compaction: 10000 tokens")
    expect(shrunk.state.output).toContain('Re-run "read"')
    expect(shrunk.state.metadata.compaction_tail_shrunk_tokens).toBe(10_000)
  })

  test("summary wrapper records trigger, summary coverage, and tail presence without an unreadable transcript path", () => {
    const message = buildSummaryMessage("## Goal\nShip it", "provider-overflow", true)
    expect(message).toContain('trigger="provider-overflow"')
    expect(message).toContain("user prompts and attachments")
    expect(message).toContain("Complete API rounds")
    expect(message).toContain("## Goal")
    expect(message).not.toContain("transcript-path")
    expect(message).not.toContain("openclank.db")
  })
})

test("tail budgets native Responses images using the parent adapter", async () => {
  const model = ProviderTest.model()
  model.capabilities.input.image = true
  const part = tool("msg_image", "screenshot", {}, "Screenshot")
  const messages = [
    user("msg_user", "inspect"),
    assistant("msg_image", "msg_user", [
      {
        ...part,
        state: {
          ...part.state,
          attachments: [
            {
              id: PartID.ascending(),
              sessionID,
              messageID: MessageID.make("msg_image"),
              type: "file",
              mime: "image/png",
              url: "data:image/png;base64,AQID",
            },
          ],
        },
      },
    ]),
  ]
  const native = await MessageV2.toModelMessages(messages, model, { languageProvider: "openai.responses" })
  const fallback = await MessageV2.toModelMessages(messages, model)
  const budget = Token.estimate(JSON.stringify(native))
  expect(Token.estimate(JSON.stringify(fallback))).toBeGreaterThan(budget)
  expect(await Effect.runPromise(buildTail({ messages, model, budget, languageProvider: "openai.responses" }))).toEqual(
    messages,
  )
  expect(await Effect.runPromise(buildTail({ messages, model, budget, languageProvider: "openai.chat" }))).toEqual([])
})


test("retained pre-boundary rounds survive projection without copying message IDs", async () => {
  const old = user("msg_old", "summarized")
  const retained = user("msg_retained", "retained-original")
  const boundary = user("msg_boundary", "")
  boundary.parts = [{
    id: PartID.ascending(), sessionID, messageID: boundary.info.id, type: "compaction", auto: false,
    projection: {
      version: 1, summary_message_id: MessageID.make("msg_summary"), summary: "summary",
      trigger: "manual", retained_start_id: retained.info.id,
      tail_start_id: MessageID.make("msg_arrived"), tail_end_id: MessageID.make("msg_arrived"),
    },
  }]
  const summary = assistant("msg_summary", "msg_boundary", [{
    id: PartID.ascending(), sessionID, messageID: MessageID.make("msg_summary"), type: "text", text: "summary",
    time: { start: 1, end: 2 },
  }])
  const arrived = user("msg_arrived", "arrived-original")
  const filtered = MessageV2.filterCompacted([arrived, summary, boundary, retained, old])
  expect(filtered.map((item) => item.info.id)).toEqual([boundary.info.id, summary.info.id, retained.info.id, arrived.info.id])
  const modelMessages = await MessageV2.toModelMessages(filtered, ProviderTest.model())
  const text = JSON.stringify(modelMessages)
  expect(text).toContain("retained-original")
  expect(text).toContain("arrived-original")
  expect(text).not.toContain("summarized")
  expect(() => MessageV2.filterCompacted([arrived, summary, boundary, old])).toThrow("Compaction retained history is unavailable")
})

test("Responses output floor uses each matching successful assistant once, never ciphertext length", async () => {
  const { projectedTokens } = await import("../../src/session/context-inspection")
  const opaque = (text:string) => ({
    type:"reasoning" as const, id:PartID.ascending(), sessionID, messageID:MessageID.make("msg_response"),
    time:{start:1,end:2}, text, metadata:{openai:{reasoningEncryptedContent:"x".repeat(64000)}},
  })
  const response = assistant("msg_response", "msg_user", [opaque("aa"),opaque("bb")])
  if (response.info.role !== "assistant") throw new Error("missing response")
  response.info.finish = "stop"
  response.info.time.completed = 2
  response.info.tokens.output = 100
  const target = {sessionID,providerID:"test",modelID:"test",responses:true,floor:true}
  const count = (opts = target) => projectedTokens({text:"aabb",reasoningEncryptedContent:"x".repeat(64000)},
    [response,response], opts, text=>text.length)
  const base = JSON.stringify({text:"aabb"}).length
  expect(count()).toBe(base+96)
  expect(count({...target,floor:false})).toBe(base)
  expect(count({...target,responses:false})).toBe(base)
  expect(count({...target,modelID:"other"})).toBe(base)
  expect(count({...target,providerID:"other"})).toBe(base)
  expect(count({...target,sessionID:SessionID.make("ses_other")})).toBe(base)
  response.info.tokens.output = 3
  expect(count()).toBe(base)
  response.info.tokens.output = 100
  response.info.finish = "error"
  expect(count()).toBe(base)
})

test("process loss before the pause marker retains source rounds and an arriving reply", () => {
  const original = user("msg_before", "first")
  const marker = user("msg_cut", "")
  if (marker.info.role !== "user") throw new Error("user fixture")
  marker.info.metadata = {idleCompaction:1}
  marker.parts = [{ type:"compaction", auto:true, id:PartID.ascending(), sessionID, messageID:marker.info.id }]
  const summary = assistant("msg_summary", "msg_cut", [])
  if (summary.info.role !== "assistant") throw new Error("summary fixture")
  summary.info.summary=true
  const reply = user("msg_after", "correction")
  expect(MessageV2.filterCompacted([reply,summary,marker,original])).toEqual([original,reply])
})

test("pause budget belongs only to the settled successful matching dispatch", () => {
  const model = ProviderTest.model()
  model.limit.context=100000
  const {info}=assistant("msg_response","msg_question",[])
  if (info.role!=="assistant") throw new Error("assistant fixture")
  Object.assign(info,{providerID:model.providerID,modelID:model.id,finish:"stop",metadata:{mainContext:{}}})
  info.time.completed=10
  info.tokens.input=99000
  expect(pauseDue(info,sessionID,model,{})).toBe(true)
  expect(pauseDue(info,SessionID.make("ses_other"),model,{})).toBe(false)
  expect(pauseDue(info,sessionID,model,{compaction:{auto:false}})).toBe(false)
  expect(pauseDue({...info,modelID:ModelID.make("other")},sessionID,model,{})).toBe(false)
  expect(pauseDue({...info,providerID:ProviderID.make("other")},sessionID,model,{})).toBe(false)
  expect(pauseDue({...info,summary:true},sessionID,model,{})).toBe(false)
})
