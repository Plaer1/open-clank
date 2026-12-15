import type { DirectFileReader } from "./file-read"
import type { O08ToolBridge } from "./o08-tool-bridge"

// The private driver is a dedicated process. Only exact host-admitted tools
// are exposed, even if the loaded workspace requests other model tools.
let active = false
let managed = false

export function enableDirectChatDriver(managedProvider = false) {
  active = true
  managed = managedProvider
}

export function directChatDriverActive() {
  return active
}

export function directManagedDriverActive() {
  return managed
}

type Stage = "prompt_prepare_ms" | "tool_resolution_ms" | "history_read_ms" | "provider_dispatch_ms"
const turns = new Map<string, {
  started: number
  stages: Partial<Record<Stage, number>>
  manualQuestion: boolean
  question?: { messageID: string; callID: string }
  fileReader?: DirectFileReader
  hostTools?: { schemas: { name: string; description: string; parameters: Record<string, unknown> }[];
    invoke: (name: string, args: unknown, callID: string, signal?: AbortSignal) => Promise<string> }
  o08?: O08ToolBridge
  memory?: {messageID: string; text: string}
  system?: {messageID: string; text: string}
}>()

export function startDirectChatTiming(sessionID: string, manualQuestion: boolean, fileReader?: DirectFileReader, memory?: {messageID: string; text: string}, hostTools?: NonNullable<ReturnType<typeof directChatHostTools>>, o08?: O08ToolBridge, system?: {messageID: string; text: string}) {
  const timing = { started: performance.now(), stages: {}, manualQuestion, fileReader, memory, hostTools, o08, system }
  turns.set(sessionID, timing)
  return { ...timing, close: () => turns.delete(sessionID) }
}

export function directChatMemory(sessionID: string, messageID: string): string | undefined {
  const memory = turns.get(sessionID)?.memory
  return memory?.messageID === messageID ? memory.text : undefined
}

export function directChatSystem(sessionID: string, messageID: string): string | undefined {
  const system = turns.get(sessionID)?.system
  return system?.messageID === messageID ? system.text : undefined
}

export function directChatAllowsQuestion(sessionID: string) {
  return turns.get(sessionID)?.manualQuestion === true
}

export function directChatFileReader(sessionID: string) {
  return turns.get(sessionID)?.fileReader
}

export function directChatHostTools(sessionID: string) {
  return turns.get(sessionID)?.hostTools
}

export function directChatO08Tools(sessionID: string) {
  return turns.get(sessionID)?.o08
}

export function claimDirectQuestion(sessionID: string, messageID: string, callID: string) {
  const turn = turns.get(sessionID)
  if (!turn?.manualQuestion || turn.question) return
  turn.question = { messageID, callID }
  return { [Symbol.dispose]: () => { turn.question = undefined } }
}

export function ownsDirectQuestion(sessionID: string, messageID: string, callID: string) {
  const question = turns.get(sessionID)?.question
  return question?.messageID === messageID && question.callID === callID
}

export function timeDirectChatStage(sessionID: string, stage: Exclude<Stage, "provider_dispatch_ms">) {
  const turn = turns.get(sessionID)
  if (!turn) return
  const started = performance.now()
  return { [Symbol.dispose]: () => { turn.stages[stage] = (turn.stages[stage] ?? 0) + performance.now() - started } }
}

export function markDirectChatProviderDispatch(sessionID: string) {
  const turn = turns.get(sessionID)
  if (turn) turn.stages.provider_dispatch_ms ??= performance.now() - turn.started
}

