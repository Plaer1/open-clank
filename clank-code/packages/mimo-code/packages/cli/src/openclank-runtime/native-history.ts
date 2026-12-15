import { createHash } from "node:crypto"
import type { MessageV2 } from "@/session/message-v2"
import type { DriverCredentialCallback } from "./credential-client"

type Identity = { engine_session_id: string; root_operation_id: string; actor_id: string; execution_revision: number }

const CHUNK_BYTES = 8 * 1024
const MAX_HISTORY_PART_BYTES = 256 * 1024

export async function publishNativeHistory(input: {
  identity: Identity; userMessageID: string; leaseID: string; ingressHash: string; signal: AbortSignal;
  callback: DriverCredentialCallback; message: MessageV2.Assistant; parts: MessageV2.Part[]
}) {
  const { identity, userMessageID, message, parts, signal } = input
  if (message.sessionID !== identity.engine_session_id || (message.agentID ?? "main") !== identity.actor_id ||
      message.parentID !== userMessageID || signal.aborted) return
  for (const part of parts) {
    if (part.sessionID !== message.sessionID || part.messageID !== message.id ||
        (part.type !== "text" && part.type !== "reasoning" && part.type !== "tool") ||
        (part.type === "text" && (part.synthetic || part.ignored)) ||
        (part.type === "tool" && part.state.status !== "completed" && part.state.status !== "error")) continue
    const bytes = Buffer.from(JSON.stringify(part), "utf8")
    if (bytes.length > MAX_HISTORY_PART_BYTES) throw new Error("Native History source exceeds the part limit")
    const part_sha256 = createHash("sha256").update(bytes).digest("hex")
    for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
      signal.throwIfAborted()
      const accepted = await input.callback.publishHistory(input.leaseID, input.ingressHash, {
        ...identity, message_id: message.id, part_id: part.id, user_message_id: userMessageID,
        time_created: Math.floor(message.time.created), part_sha256, offset, total: bytes.length,
        bytes: bytes.subarray(offset, offset + CHUNK_BYTES).toString("base64url"),
      }, signal)
      if (!accepted) throw new Error("Native History source was not accepted")
    }
  }
}
