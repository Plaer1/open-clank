import { expect, test } from "bun:test"
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises"
import { createServer } from "node:net"
import path from "node:path"
import { credentialCallbackBindingHash, parseCredentialCallbackRequest } from "../../src/openclank-runtime/credential-callback"
import { DriverCredentialCallback } from "../../src/openclank-runtime/credential-client"

test.skipIf(process.platform !== "linux")("redeems a credential only from the bound generation and correlated reply", async () => {
  const directory = await mkdtemp("/tmp/oc-credential-")
  const endpoint = path.join(directory, "callback.sock")
  let wrongHash = false
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const chunks: Buffer[] = []
    socket.on("data", (chunk: Buffer) => chunks.push(chunk))
    socket.on("end", () => {
      const frame = Buffer.concat(chunks)
      const request = parseCredentialCallbackRequest(JSON.parse(frame.subarray(4).toString()))
      const payload = {
        schema_version: 1,
        request_id: request.request_id,
        lease_id: request.lease_id,
        ok: true,
        credential_encoding: "canonical-json-utf8-base64url-nopad",
        credential_json_base64url: Buffer.from(JSON.stringify({ type: "api", key: "disposable-fixture" })).toString("base64url"),
        expires_unix_ms: Date.now() + 10_000,
        uses_remaining: 1,
        request_sha256: wrongHash ? "0".repeat(64) : request.request_sha256,
      }
      const body = Buffer.from(JSON.stringify(payload))
      const response = Buffer.alloc(4 + body.length)
      response.writeUInt32BE(body.length)
      response.set(body, 4)
      socket.end(response)
    })
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(endpoint, resolve)
    })
    await chmod(endpoint, 0o600)
    const [boot, stat] = await Promise.all([
      readFile("/proc/sys/kernel/random/boot_id", "utf8"),
      readFile("/proc/self/stat", "utf8"),
    ])
    const tick = stat.slice(stat.lastIndexOf(") ") + 2).split(/\s+/)[19]
    const identity = { owner_subject_id: "owner", runtime_id: "runtime", runtime_epoch: "a".repeat(32), runtime_generation: 1 }
    const registration = { registration_id: "b".repeat(32), callback_endpoint: endpoint, callback_nonce: "C".repeat(43) }
    const proof = { ...identity, ...registration, schema_version: 1 as const, driver_pid: process.pid, driver_start_token: `linux:${boot.trim()}:${tick}` }
    const activation = { ...registration, callback_binding_sha256: credentialCallbackBindingHash(proof) }
    await expect(DriverCredentialCallback.bind(activation, { ...identity, runtime_generation: 2 })).rejects.toThrow("activation is unavailable")
    const callback = await DriverCredentialCallback.bind(activation, identity)
    expect(await callback.useApiKey("test-lease", async (apiKey) => apiKey === "disposable-fixture")).toBe(true)
    wrongHash = true
    await expect(callback.useApiKey("test-lease", async () => { throw new Error("unexpected use") })).rejects.toThrow("API-key lease is unavailable")
  } finally {
    server.close()
    await rm(directory, { recursive: true, force: true })
  }
})
