import { createHash } from "node:crypto"

type Message = { role?: unknown; content?: unknown }

function texts(message: Message | undefined, partType: string, allowMedia = false): string[] {
  const content = message?.content
  if (typeof content === "string") return [content]
  if (!Array.isArray(content) || !content.every((part) => (part?.type === partType && typeof part.text === "string") ||
      (allowMedia && ["image", "image_url", "document", "input_image", "input_file", "file"].includes(part?.type)))) return []
  return content.filter((part) => part.type === partType).map((part) => part.text)
}

export function verifyNativeRecallWire(body: { messages?: unknown; input?: unknown }, digest: string, profile: "chat" | "anthropic" | "responses") {
  const messages = profile === "responses" ? body.input : body.messages
  if (!Array.isArray(messages) || !messages.length) throw new Error("Guarded context requires a user preface")
  const final = messages.at(-1)
  const partType = profile === "responses" ? "input_text" : "text"
  const userText = texts(final, partType, true)
  if (final?.role !== "user" || !userText.some(Boolean)) throw new Error("Guarded context user message shape changed")
  const previous = messages.at(-2)
  const separate = previous?.role === "user" ? texts(previous, partType) : []
  // Messages combines consecutive user turns into one array of content blocks.
  const candidates = separate.length === 1 && createHash("sha256").update(separate[0]!).digest("hex") === digest
    ? separate : (profile === "anthropic" || profile === "chat") && userText.slice(1).some(Boolean)
      ? [userText[0]] : []
  const snippet = candidates[0]
  if (!snippet || createHash("sha256").update(snippet).digest("hex") !== digest) throw new Error("Guarded context preface digest changed")
  const serialized = JSON.stringify(body)
  const encoded = JSON.stringify(snippet).slice(1, -1)
  if (serialized.indexOf(encoded) !== serialized.lastIndexOf(encoded)) throw new Error("Guarded context preface was repeated")
  return snippet
}
