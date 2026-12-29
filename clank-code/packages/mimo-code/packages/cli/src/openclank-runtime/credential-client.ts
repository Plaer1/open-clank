import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { lstat, readFile } from "node:fs/promises"
import { createConnection } from "node:net"
import path from "node:path"
import {
  credentialCallbackBindingHash,
  encodeCredentialCallbackRequest,
  parseCredentialCallbackResponse,
  type CredentialCallbackRequest,
  type NativeOAuthOperation,
  type NativeO08Operation,
  type NativeHistoryOperation,
  type NativeSkillOperation,
} from "./credential-callback"
import type { DriverActivation, DriverEnvelope } from "./protocol"

const MAX_CALLBACK_FRAME_BYTES = 64 * 1024
const MAX_ACTOR_REGISTRATION_FRAME_BYTES = 256 * 1024
const MAX_WORKFLOW_SNAPSHOT_FRAME_BYTES = 7 * 1024 * 1024
const MAX_BROWSER_RESULT_FRAME_BYTES = 66 * 1024 * 1024
type NativeAPIKeyOperation = "provider.http.guarded_recall" | "provider.http" | "provider.http.question_continue" | "provider.http.file_read_continue" | "provider.http.host_tool_continue"
const WINDOWS_CALLBACK_PIPE = /^\\\\\.\\pipe\\openclank-driver-callback-[0-9a-f]{32}$/

type RuntimeIdentity = Pick<DriverEnvelope, "owner_subject_id" | "runtime_id" | "runtime_epoch" | "runtime_generation">

async function processBirthToken(): Promise<string | undefined> {
  if (process.platform === "win32") {
    const { dlopen, ptr } = await import("bun:ffi")
    const library = dlopen("kernel32.dll", {
      GetCurrentProcess: { args: [], returns: "u64" },
      GetProcessTimes: { args: ["u64", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    })
    try {
      const times = Array.from({ length: 4 }, () => new BigUint64Array(1))
      const [creation, exit, kernel, user] = times.map((time) => ptr(time))
      if (library.symbols.GetProcessTimes(library.symbols.GetCurrentProcess(), creation, exit, kernel, user) === 0) return
      return `windows:${times[0][0]}`
    } finally {
      library.close()
    }
  }
  if (process.platform === "linux") {
    const [stat, boot] = await Promise.all([
      readFile("/proc/self/stat", "utf8"),
      readFile("/proc/sys/kernel/random/boot_id", "utf8"),
    ])
    const end = stat.lastIndexOf(") ")
    const ticks = end < 0 ? undefined : stat.slice(end + 2).trim().split(/\s+/)[19]
    if (ticks && /^\d+$/.test(ticks) && boot.trim()) return `linux:${boot.trim()}:${ticks}`
  }
  if (process.platform === "darwin") {
    const { dlopen, ptr } = await import("bun:ffi")
    const library = dlopen("/usr/lib/libproc.dylib", {
      proc_pidinfo: { args: ["i32", "i32", "u64", "ptr", "i32"], returns: "i32" },
    })
    try {
      // PROC_PIDTBSDINFO and proc_bsdinfo match the Rust supervisor and Python broker.
      const info = new Uint8Array(136)
      if (library.symbols.proc_pidinfo(process.pid, 3, 0n, ptr(info), info.byteLength) !== info.byteLength) return
      const [seconds, micros] = new BigUint64Array(info.buffer, 120, 2)
      return `macos:${seconds}:${micros}`
    } finally {
      library.close()
    }
  }
}

async function exchange(endpoint: string, request: CredentialCallbackRequest, nonce?: string, signal?: AbortSignal,
  responseLimit = MAX_CALLBACK_FRAME_BYTES): Promise<Buffer> {
  const body = Buffer.from(JSON.stringify(request))
  if (body.length > MAX_CALLBACK_FRAME_BYTES) throw new Error("Credential callback frame is too large")
  const frame = Buffer.alloc(4 + body.length)
  frame.writeUInt32BE(body.length)
  frame.set(body, 4)
  body.fill(0)
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    const challenge = nonce ? randomBytes(32) : undefined
    const proof = nonce && challenge ? createHmac("sha256", nonce).update("openclank-windows-credential-callback-v1\0").update(challenge).digest() : undefined
    let serverProof = Buffer.alloc(0)
    let authenticated = !proof
    const socket = createConnection({ path: endpoint, signal }, () => {
      if (challenge) socket.write(challenge)
      else socket.end(frame, () => frame.fill(0))
    })
    const fail = () => {
      // Socket errors may contain the private endpoint. Use only a stable message.
      reject(new Error("Credential callback did not complete"))
      socket.destroy()
    }
    // Bound total elapsed time even when the other end trickles bytes.
    // A tool continuation revalidates the catalog and each settled receipt.
    // Give those checks the longer budget without retrying a consumed receipt.
    const continuation = request.operation === "provider.http.o08_continue" || request.operation === "provider.oauth.o08_continue"
    const timer = setTimeout(() => {
      reject(new Error("Credential callback timed out"))
      socket.destroy()
    }, continuation || responseLimit === MAX_BROWSER_RESULT_FRAME_BYTES ? 10_000 : 3_000)
    socket.once("close", () => {
      frame.fill(0)
      clearTimeout(timer)
      reject(new Error("Credential callback did not complete"))
    })
    socket.once("error", fail)
    socket.on("data", (chunk: Buffer) => {
      if (!authenticated && proof) {
        if (serverProof.length + chunk.length > proof.length) return fail()
        serverProof = Buffer.concat([serverProof, chunk])
        if (serverProof.length !== proof.length) return
        if (!timingSafeEqual(serverProof, proof)) return fail()
        authenticated = true
        socket.write(frame, () => frame.fill(0))
        return
      }
      size += chunk.length
      if (size > responseLimit + 4) return fail()
      chunks.push(chunk)
    })
    socket.once("end", () => {
      const buffer = Buffer.concat(chunks, size)
      if (!authenticated || size <= 4 || buffer.readUInt32BE(0) !== size - 4) return fail()
      resolve(buffer)
    })
  })
}

/** Keeps the private endpoint, generation and process identity out of provider configuration. */
export class DriverCredentialCallback {
  private constructor(
    private readonly endpoint: string,
    private readonly identity: RuntimeIdentity,
    private readonly birthToken: string,
    private readonly nonce?: string,
  ) {}

  static async bind(activation: DriverActivation, identity: RuntimeIdentity): Promise<DriverCredentialCallback> {
    const unavailable = () => new Error("Credential callback activation is unavailable")
    const { callback_binding_sha256, ...registration } = activation
    const { callback_endpoint } = registration
    const windows = process.platform === "win32"
    if (windows ? !WINDOWS_CALLBACK_PIPE.test(callback_endpoint) : !path.isAbsolute(callback_endpoint) || Buffer.byteLength(callback_endpoint) > 100) throw unavailable()
    try {
      const driver_start_token = await processBirthToken()
      if (!driver_start_token) throw unavailable()
      const driver_pid = process.pid
      const generation = {
        owner_subject_id: identity.owner_subject_id,
        runtime_id: identity.runtime_id,
        runtime_epoch: identity.runtime_epoch,
        runtime_generation: identity.runtime_generation,
      }
      const hash = credentialCallbackBindingHash({
        schema_version: 1, ...registration, ...generation, driver_pid, driver_start_token,
      })
      if (callback_binding_sha256 !== hash) throw unavailable()
      if (windows) return new DriverCredentialCallback(callback_endpoint, generation, driver_start_token, registration.callback_nonce)
      const [socket, directory] = await Promise.all([lstat(callback_endpoint), lstat(path.dirname(callback_endpoint))])
      const uid = process.geteuid?.()
      if (!socket.isSocket() || !directory.isDirectory() || socket.uid !== uid || directory.uid !== uid ||
        (socket.mode & 0o077) !== 0 || (directory.mode & 0o077) !== 0) throw unavailable()
      return new DriverCredentialCallback(callback_endpoint, generation, driver_start_token)
    } catch {
      throw unavailable()
    }
  }

  async authorizeKeyless(leaseID: string, ingressHash: string,
    operation: Extract<NativeO08Operation, { operation: "provider.http.o08_continue" }> | { operation: NativeAPIKeyOperation; body_sha256?: string; tool_result_id?: string },
    signal: AbortSignal) {
    const answer = await this.#request(leaseID, operation, signal, ingressHash)
    if (answer.type !== "keyless" || Object.keys(answer).length !== 1) throw new Error("Provider authorization is unavailable")
  }

  async useApiKey<T>(leaseID: string, consume: (apiKey: string, metadata?: Record<string, string>) => Promise<T>, signal?: AbortSignal, ingressHash?: string, operation: NativeAPIKeyOperation = "provider.http", bodyHash?: string, toolResultID?: string): Promise<T> {
    return this.#useApiKey(leaseID, { operation, ...(bodyHash && { body_sha256: bodyHash }),
      ...(toolResultID && { tool_result_id: toolResultID }) }, consume, signal, ingressHash)
  }

  async #useApiKey<T>(leaseID: string, operation: NativeO08Operation | { operation: NativeAPIKeyOperation; body_sha256?: string; tool_result_id?: string }, consume: (apiKey: string, metadata?: Record<string, string>) => Promise<T>, signal?: AbortSignal, ingressHash?: string): Promise<T> {
    let apiKey: string
    let metadata: Record<string, string> | undefined
    try {
      const auth = await this.#request(leaseID, operation, signal, ingressHash)
      if ((auth.type !== "api" && auth.type !== "api_key") || typeof auth.key !== "string" ||
        !auth.key.length || auth.key.length > 16_384 || /[\s\p{Cc}]/u.test(auth.key)) throw new Error()
      apiKey = auth.key
      if (auth.metadata && typeof auth.metadata === "object" && !Array.isArray(auth.metadata)) {
        const source = auth.metadata as Record<string, unknown>
        metadata = {}
        for (const key of ["anthropic_workspace_id", "base_url"]) {
          const value = source[key]
          if (value === undefined) continue
          if (typeof value !== "string" || value.length > 2048) throw new Error()
          metadata[key] = value
        }
      }
    } catch {
      throw new Error("Provider API-key lease is unavailable")
    }
    return consume(apiKey, metadata)
  }

  async oauth(leaseID: string, ingressHash: string, operation: NativeOAuthOperation | Extract<NativeO08Operation, { operation: "provider.oauth.o08_continue" }>, signal?: AbortSignal) {
    try {
      return await this.#request(leaseID, operation, signal, ingressHash)
    } catch (err) {
      signal?.throwIfAborted()
      const reason = err instanceof Error && ["Credential callback timed out", "Credential callback did not complete",
        "Credential callback rejected", "Credential callback expired", "Credential callback identity changed"].includes(err.message)
        ? err.message : "Credential callback invalid"
      throw new Error(`Native OAuth ${operation.operation.slice("provider.oauth.".length)}: ${reason}`)
    }
  }

  async authorizeGuardedOAuth(leaseID: string, ingressHash: string, bodyHash: string, revision: number, signal: AbortSignal) {
    const result = await this.oauth(leaseID, ingressHash, { operation: "provider.oauth.guarded_wire", credential_revision: revision, body_sha256: bodyHash }, signal)
    if (result.admitted !== true) throw new Error("Guarded provider wire authorization is unavailable")
  }

  async confirmGuardedRecall(leaseID: string, ingressHash: string, bodyHash: string, signal: AbortSignal) {
    const result = await this.#request(leaseID, { operation: "provider.context.admitted", body_sha256: bodyHash }, signal, ingressHash)
    return result.confirmed === true
  }

  async invokeChatTool(leaseID: string, ingressHash: string, id: string, name: string, argumentsJSON: string, signal: AbortSignal) {
    const reply = await this.#request(leaseID, { operation: "tool.chat.invoke", tool_result_id: id,
      tool_name: name, tool_arguments: argumentsJSON }, signal, ingressHash)
    if (Object.keys(reply).length !== 1 || typeof reply.tool_output !== "string") throw new Error("Chat tool unavailable")
    return reply.tool_output
  }

  async o08(leaseID: string, ingressHash: string, method: Extract<NativeO08Operation, { operation: "tool.chat.o08" }>["o08_method"], payload: object, signal: AbortSignal) {
    return this.#request(leaseID, { operation: "tool.chat.o08", o08_method: method, o08_payload: JSON.stringify(payload) },
      signal, ingressHash)
  }

  async readChatInput(leaseID: string, ingressHash: string, bytes: number, digest: string) {
    const output = Buffer.alloc(bytes)
    try {
      for (let offset = 0; offset < bytes;) {
        const piece = await this.#request(leaseID, { operation: "chat.input.chunk" }, undefined, ingressHash)
        if (piece.offset !== offset || typeof piece.data !== "string") throw new Error("Native Chat input is invalid")
        const chunk = Buffer.from(piece.data, "base64")
        if (chunk.length !== Math.min(32 * 1024, bytes - offset)) throw new Error("Native Chat input is invalid")
        chunk.copy(output, offset)
        offset += chunk.length
      }
      if (createHash("sha256").update(output).digest("hex") !== digest) throw new Error("Native Chat input is invalid")
      return JSON.parse(output.toString("utf8")) as unknown
    } finally {
      output.fill(0)
    }
  }
  async publishHistory(leaseID: string, ingressHash: string, payload: object, signal: AbortSignal) {
    const reply = await this.#request(leaseID, { operation: "history.native.publish", history_payload: JSON.stringify(payload) }, signal, ingressHash)
    return reply.accepted === true
  }

  async queryHistory(leaseID: string, ingressHash: string, payload: object, signal: AbortSignal) {
    const reply = await this.#request(leaseID, { operation: "history.native.query", history_payload: JSON.stringify(payload) }, signal, ingressHash)
    if (reply.accepted !== true || !reply.result || typeof reply.result !== "object" || Array.isArray(reply.result)) {
      throw new Error("Native History is unavailable")
    }
    return reply.result as Record<string, unknown>
  }

  async continueO08<T>(leaseID: string, ingressHash: string, payload: object, bodyHash: string, consume: (apiKey: string, metadata?: Record<string, string>) => Promise<T>, signal: AbortSignal): Promise<T> {
    return this.#useApiKey(leaseID, { operation: "provider.http.o08_continue", o08_method: "continue",
      o08_payload: JSON.stringify(payload), body_sha256: bodyHash }, consume, signal, ingressHash)
  }

  async useSkill(leaseID: string, ingressHash: string, payload: object, signal: AbortSignal) {
    const reply = await this.#request(leaseID, { operation: "skill.native.use", skill_payload: JSON.stringify(payload) }, signal, ingressHash)
    return reply.accepted === true ? reply.result : undefined
  }

  async recordPrimaryFallbackTerminal(leaseID: string, ingressHash: string, attempt: string, signal: AbortSignal) {
    if (!/^[0-9a-f]{64}$/.test(attempt)) throw new Error("Native fallback attempt is unavailable")
    return this.#request(leaseID, { operation: "provider.cross_model.primary_terminal", fallback_attempt_id: attempt }, signal, ingressHash)
  }

  async #request(leaseID: string, operation: NativeOAuthOperation | NativeO08Operation | NativeHistoryOperation | NativeSkillOperation | { operation: NativeAPIKeyOperation | "provider.context.admitted" | "chat.input.chunk"; body_sha256?: string; tool_result_id?: string } | {
    operation: "provider.cross_model.primary_terminal"; fallback_attempt_id: string
  } | {
    operation: "tool.chat.invoke"; tool_result_id: string; tool_name: string; tool_arguments: string
  }, signal?: AbortSignal, ingressHash?: string) {
    const request = encodeCredentialCallbackRequest({
      schema_version: 1,
      request_id: randomBytes(16).toString("hex"),
      lease_id: leaseID,
      ...this.identity,
      driver_pid: process.pid,
      driver_start_token: this.birthToken,
      ...operation,
      ...(ingressHash ? { ingress_sha256: ingressHash } : {}),
    })
    const browserResult = operation.operation === "tool.chat.o08" && "o08_method" in operation && operation.o08_method === "status" &&
      JSON.parse(operation.o08_payload).toolName === "browser_observe"
    const actorRegistration = operation.operation === "tool.chat.o08" && operation.o08_method === "actor_register"
    const workflowSnapshot = operation.operation === "tool.chat.o08" && operation.o08_method === "workflow_snapshot"
    const responseLimit = browserResult ? MAX_BROWSER_RESULT_FRAME_BYTES
      : actorRegistration ? MAX_ACTOR_REGISTRATION_FRAME_BYTES
      : workflowSnapshot ? MAX_WORKFLOW_SNAPSHOT_FRAME_BYTES : MAX_CALLBACK_FRAME_BYTES
    const frame = await exchange(this.endpoint, request, this.nonce, signal, responseLimit)
    try {
      const response = parseCredentialCallbackResponse(JSON.parse(frame.subarray(4).toString("utf8")),
        responseLimit)
      if (response.request_id !== request.request_id || response.lease_id !== request.lease_id ||
        response.request_sha256 !== request.request_sha256) throw new Error("Credential callback identity changed")
      if (!response.ok) throw new Error("Credential callback rejected")
      if (response.expires_unix_ms <= Date.now()) throw new Error("Credential callback expired")
      const bytes = Buffer.from(response.credential_json_base64url, "base64url")
      try {
        const value = JSON.parse(bytes.toString("utf8")) as unknown
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error()
        if (actorRegistration && bytes.length > 46 * 1024 &&
            (!("accepted" in value) || value.accepted !== true || !("ingress" in value) ||
              !value.ingress || typeof value.ingress !== "object" || Array.isArray(value.ingress) ||
              Object.keys(value).length !== 2 || bytes.length > 188 * 1024)) throw new Error()
        if (workflowSnapshot && bytes.length > 46 * 1024) {
          const snapshot = "snapshot" in value ? value.snapshot : undefined
          if (bytes.length > 5 * 1024 * 1024 || !("accepted" in value) || value.accepted !== true ||
              !snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) ||
              Object.keys(value).length !== 2 || Object.keys(snapshot).length !== 3 ||
              !("checkpoint" in snapshot) || !("notes" in snapshot) || !("progress" in snapshot)) throw new Error()
        }
        signal?.throwIfAborted()
        return value as Record<string, unknown>
      } finally {
        bytes.fill(0)
      }
    } finally {
      frame.fill(0)
    }
  }
}
