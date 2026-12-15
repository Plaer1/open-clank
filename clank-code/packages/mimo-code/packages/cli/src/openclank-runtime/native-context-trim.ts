import { MessageV2 } from "@/session/message-v2"
import type { SessionID } from "@/session/schema"
import { clearGcfSessionViews } from "@/session/gcf-session-view"
import { Database } from "@/storage"
import { SyncEvent } from "@/sync"

function plainReplyMetadata(metadata: MessageV2.TextPart["metadata"]) {
  if (!metadata || !Object.keys(metadata).length) return true
  if (Object.keys(metadata).length !== 1) return false
  const openai = metadata.openai
  return !!openai && typeof openai === "object" && !Array.isArray(openai) &&
    Object.entries(openai).every(([key, value]) => (key === "itemId" || key === "phase") && typeof value === "string")
}

// Retain user instructions and the most recent two complete conversational rounds.
// The stored text, tool output and media stay available in the original transcript.
export function compactMainContext(sessionID: SessionID) {
  const result = Database.transaction(() => {
    let recentUsers = 0
    let parts = 0
    let removedCharacters = 0
    for (const message of MessageV2.stream(sessionID)) {
      if (message.parts.some(part => part.type === "checkpoint" || part.type === "compaction")) break
      const user = message.info.role === "user"
      if (recentUsers < 2) {
        if (user) recentUsers++
        continue
      }
      if (message.info.role === "assistant" && message.info.error) continue
      for (const part of message.parts) {
        let selected: MessageV2.Part
        if (part.type === "text" && !user && !part.synthetic && !part.ignored && !part.contextSelection &&
            plainReplyMetadata(part.metadata) && part.text.length > 1024) {
          selected = {...part, contextSelection:{version:1, action:"trim"}}
          removedCharacters += part.text.length - MessageV2.trimmedContextText(part.text, 384).length
        } else if (part.type === "tool" && !user && part.state.status === "completed" && part.tool !== "skill" &&
            !part.contextSelection && !part.state.time.compacted && part.state.providerOutput === undefined && part.state.output.length > 4096) {
          selected = {...part, contextSelection:{version:1, action:"trim",head:1536,tail:1536}}
          const marker = "\n\n[... trimmed — kept first and last 1.5K of " + part.state.output.length + " chars ...]\n\n"
          removedCharacters += part.state.output.length - 3072 - marker.length
        } else if (part.type === "reasoning" && !part.contextSelection && !part.metadata && part.text) {
          selected = {...part, contextSelection:{version:1, action:"omit"}}
          removedCharacters += part.text.length
        } else if (part.type === "file" && user && !part.contextSelection && part.url.startsWith("data:") &&
            /^(?:image\/|audio\/|video\/|application\/pdf$)/.test(part.mime)) {
          selected = {...part, contextSelection:{version:1, action:"omit"}}
        } else continue
        SyncEvent.run(MessageV2.Event.PartUpdated, {sessionID, part:selected, time:Date.now()})
        parts++
      }
    }
    return {changed:parts > 0, method:"local_trim", parts, removedCharacters}
  }, {behavior:"immediate"})
  if (result.changed) clearGcfSessionViews(sessionID, "main")
  return result
}
