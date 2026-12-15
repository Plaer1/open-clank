import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { verifyNativeRecallWire } from "../../src/provider/native-recall-wire"

const snippet = "A synthetic memory"
const digest = createHash("sha256").update(snippet).digest("hex")
const part = (text: string, type = "text") => ({ type, text })
const user = (content: unknown) => ({ role: "user", content })

test("guarded recall matches a single verified preface in each final provider shape", () => {
  expect(verifyNativeRecallWire({ messages: [user(snippet), user([part("question"), part("metadata")])] }, digest, "chat")).toBe(snippet)
  expect(verifyNativeRecallWire({ messages: [user([part(snippet), part("question")])] }, digest, "anthropic")).toBe(snippet)
  expect(verifyNativeRecallWire({ input: [user([part(snippet, "input_text")]), user("question")] }, digest, "responses")).toBe(snippet)
  expect(verifyNativeRecallWire({ messages: [user([part(snippet), part("RAG results"), part("question"),
    { type: "image", source: { type: "base64", data: "fixture" } }])] }, digest, "anthropic")).toBe(snippet)
  expect(verifyNativeRecallWire({ messages: [user(snippet), user([part("question"), { type: "image_url" }])] }, digest, "chat")).toBe(snippet)
})

test("rejects moved, mutated or duplicated context", () => {
  expect(() => verifyNativeRecallWire({ messages: [user([part("question"), part(snippet)])] }, digest, "anthropic")).toThrow()
  expect(() => verifyNativeRecallWire({ messages: [user(snippet + "!"), user("question")] }, digest, "chat")).toThrow()
  expect(() => verifyNativeRecallWire({ input: [user(snippet), user(snippet), user("question")] }, digest, "responses")).toThrow()
  expect(() => verifyNativeRecallWire({ input: [{role: "assistant", content: snippet}, user("question")] }, digest, "responses")).toThrow()
})
