import { closeSync, createReadStream, writeSync } from "node:fs"
import { createConnection, type Socket } from "node:net"
import path from "node:path"
import { cmd } from "./cmd"
import {
  decodeDriverFrame,
  encodeDriverResponse,
  MAX_DRIVER_ENVELOPE_BYTES,
  OpenClankDriverSession,
  parseDriverActivation,
  responseError,
  type DriverResponse,
} from "../../openclank-runtime/protocol"
import type { DirectChatExecution } from "../../openclank-runtime/execution"
import type { DriverCredentialCallback } from "../../openclank-runtime/credential-client"

function writeFrame(fd: number, frame: Uint8Array) {
  let offset = 0
  while (offset < frame.byteLength) {
    const count = writeSync(fd, frame, offset, frame.byteLength - offset)
    if (count <= 0) throw new Error("driver control frame write failed")
    offset += count
  }
}

export async function runOpenClankDriver(control: number | string): Promise<void> {
  let pipe: Socket | undefined
  let pipeBinding: string | undefined
  if (typeof control === "string") {
    pipeBinding = process.env.OPENCLANK_DRIVER_CONTROL_BINDING
    delete process.env.OPENCLANK_DRIVER_CONTROL_BINDING
    if (process.platform !== "win32" || !/^\\\\\.\\pipe\\openclank-driver-[0-9a-f]{32}$/.test(control) ||
      !pipeBinding || !/^[0-9a-f]{64}$/.test(pipeBinding)) throw new Error("invalid --control-pipe")
    pipe = createConnection({ path: control })
  } else if (process.platform === "win32" || !Number.isSafeInteger(control) || control < 3 || control > 1024) {
    throw new Error("invalid --control-fd")
  }
  const session = new OpenClankDriverSession()
  const native = process.env.OPENCLANK_NATIVE_DRIVER === "1" && path.isAbsolute(process.env.OPENCLANK_HOME ?? "")
  const managed = process.env.OPEN_CLANK_MANAGED === "1"
  const nativeManaged = managed && process.env.OPEN_CLANK_AGENT_NATIVE_MANAGED === "1"
  const read = typeof control === "number" ? createReadStream("", { fd: control, autoClose: false }) : pipe!
  let pending = Buffer.alloc(0)
  let nativeActivated = false
  let credentialCallback: DriverCredentialCallback | undefined
  let engine: Promise<DirectChatExecution> | undefined
  let connected = true
  const send = (response: DriverResponse) => {
    if (!connected) return
    try {
      const frame = encodeDriverResponse(response)
      if (pipe) {
        if (pipe.writableLength + frame.length > MAX_DRIVER_ENVELOPE_BYTES * 4) throw new Error("driver pipe write queue is full")
        pipe.write(frame)
      } else if (typeof control === "number") writeFrame(control, frame)
    } catch {
      connected = false
      read.destroy(new Error("driver control frame write failed"))
    }
  }
  try {
    for await (const chunk of read) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk
      while (pending.length >= 4) {
        const length = pending.readUInt32BE(0)
        if (!length || length > MAX_DRIVER_ENVELOPE_BYTES) throw new Error("driver control frame length invalid")
        if (pending.length < length + 4) break
        const frame = pending.subarray(0, length + 4)
        pending = pending.subarray(length + 4)
        let envelope
        try {
          envelope = decodeDriverFrame(frame)
        } catch {
          if (pipeBinding) throw new Error("driver pipe binding was rejected")
          send(responseError("0".repeat(32), "protocol_error", "driver frame rejected", false))
          continue
        }
        if (pipeBinding) {
          if (envelope.command !== "hello" || envelope.payload.binding !== pipeBinding) throw new Error("driver pipe binding was rejected")
          pipeBinding = undefined
        }
        let response: DriverResponse
        if (nativeActivated && envelope.command !== "hello" && envelope.command !== "activate" && envelope.command !== "shutdown") {
          const denied = session.executionAdmission(envelope)
          if (denied) {
            send(denied)
            continue
          }
          engine ??= import("../../openclank-runtime/execution").then(({ DirectChatExecution }) => new DirectChatExecution(send, credentialCallback))
          response = await engine.then((execution) => execution.dispatch(envelope)).catch(() =>
            responseError(envelope.request_id, "driver_operation_failed", "MiMo could not complete the driver command", false),
          )
        } else {
          response = session.handle(envelope)
        }
        if (native && managed && response.event === "activated") {
          const activation = parseDriverActivation(envelope.payload)
          const callback = activation
            ? await import("../../openclank-runtime/credential-client")
              .then(({ DriverCredentialCallback }) => DriverCredentialCallback.bind(activation, envelope))
              .catch(() => undefined)
            : undefined
          if (callback && nativeManaged) {
            credentialCallback = callback
            nativeActivated = true
          }
          response.payload = {
            ...response.payload,
            callback_ready: !!callback,
            ...(nativeActivated
              ? { ready: true, reason: undefined, capabilities: {
                  ...(response.payload?.capabilities as Record<string, boolean>),
                  native_managed_provider: true,
                  native_managed_manual_question: true,
                  native_managed_files_read: true,
                  native_managed_chat_tools: true,
                  native_generated_continuation: true,
                  native_guarded_chat_tools: true,
              native_saved_model_fallback: true,
                  native_host_chat_tools: true,
                  native_o08_tools: true,
              native_o08_permissions: true,
              native_o08_roster: true,
              native_o08_modes: true,
              native_o08_intercepts: true,
              native_o08_mutators: true,
              native_o08_host_tools: true,
                native_o08_lifetools_permissions: true,
                native_o08_browser_images: true,
                  memory_digest: true,
                  native_tools_disabled: true,
                  models: true,
                  usage: true,
                  resume: true,
                } }
              : { reason: callback ? "managed_dispatch_proof_unavailable" : "credential_callback_unavailable" }),
          }
        } else if (native && response.event === "activated") {
          nativeActivated = true
          response.payload = {
            ready: true,
            callback_ready: true,
            capabilities: {
              ...(response.payload?.capabilities as Record<string, boolean>),
              native_tools_disabled: true,
              native_files_read: true,
              models: true,
              questions: true,
              usage: true,
              resume: true,
            },
          }
        }
        if (response.event === "shutdown_ack") {
          await engine?.then((execution) => execution.close(), () => {})
          send(response)
          if (pipe && connected) await new Promise<void>((resolve) => pipe!.end(resolve))
          return
        }
        send(response)
      }
    }
    if (pending.length) throw new Error("driver control frame truncated")
  } finally {
    connected = false
    await engine?.then((execution) => execution.close(), () => {})
    read.destroy()
    if (typeof control === "number") closeSync(control)
  }
}

export const OpenClankDriverCommand = cmd({
  command: "openclank-driver",
  describe: "run the private Open Clank direct-driver control loop",
  builder: (yargs) => yargs
    .option("protocol-major", { type: "number", demandOption: true })
    .option("protocol-minor", { type: "number", demandOption: true })
    .option("control-fd", { type: "number" })
    .option("control-pipe", { type: "string" })
    .strict(),
  handler: async (args) => {
    if (args.protocolMajor !== 1 || args.protocolMinor !== 0) throw new Error("unsupported direct-driver protocol")
    if ((args.controlFd === undefined) === (args.controlPipe === undefined)) throw new Error("exactly one driver control transport is required")
    await runOpenClankDriver(args.controlPipe ?? args.controlFd!)
  },
})
