import { expect, test } from "bun:test"
import { experimental_transcribe as transcribe } from "ai"
import { ControlPlane, validateConnection } from "../../src/acp/provider-control"
import { resolveManagedCapabilities } from "../../src/acp/provider-capabilities"
import { deepgramBase, transcriptionSDK } from "../../src/provider/managed-transcription"
import { applyManagedAdapterOptions } from "../../src/provider/provider"

const connection = { familyID: "deepgram", adapterID: "deepgram-listen", kind: "official", billingLane: "metered_api" } as const
const audio = new Uint8Array(48)
audio.set(new TextEncoder().encode("RIFF"))
audio.set(new TextEncoder().encode("WAVEfmt "), 8)

test("managed speech routes never advertise chat or invent subscription access", async () => {
  expect(validateConnection(connection).modelRoutes[0]).toMatchObject({ modelID: "nova-3", operations: ["audio.transcribe"] })
  expect(() => validateConnection({ ...connection, url: "https://other.example" })).toThrow("Deepgram")
  const plane = new ControlPlane({ modelCatalog: async () => ({}) } as any)
  const api = await plane.connectionValidate({ ...connection, familyID: "openai", adapterID: "openai-responses" })
  expect(api.modelRoutes.map(r => r.operations)).toEqual(Array(3).fill(["audio.transcribe"]))
  expect(resolveManagedCapabilities({ familyID:"openai", adapterID:"openai-chat", modelID:"whisper-1",
    billingLane:"subscription" }).operations).toEqual([])
  expect(resolveManagedCapabilities({ familyID:"openai-compatible", adapterID:"openai-chat", modelID:"whisper-1",
    billingLane:"custom" }).operations).toEqual(["audio.transcribe"])
})

test("Deepgram uses only its own active lease, fixed destination and raw audio", async () => {
  const credential = { type:"api", key:crypto.randomUUID() } as const
  const metadata = { ...connection, connectionID:"ci" }
  const scope = { billingLane:connection.billingLane, connectionID:"ci", credentialRequired:true, credential,
    accountID:"acct", credentialRevision:1 }
  const options = { baseURL:deepgramBase }
  expect(() => applyManagedAdapterOptions(metadata, credential, options)).toThrow("leased")
  expect(() => applyManagedAdapterOptions(metadata, credential, options, { ...scope, connectionID:"another" })).toThrow("leased")
  expect(() => applyManagedAdapterOptions(metadata, credential, { baseURL:"https://other.example" }, scope)).toThrow()
  applyManagedAdapterOptions(metadata, credential, options, scope)
  const sdk = transcriptionSDK("deepgram", deepgramBase, credential.key, async (url, init) => {
    expect(url).toBe(deepgramBase + "/v1/listen?model=nova-3&language=en")
    expect(init.redirect).toBe("error")
    expect(new Headers(init.headers).get("authorization")).toBe("Token " + credential.key)
    expect(init.body).toEqual(audio)
    return Response.json({ results:{ channels:[{ alternatives:[{ transcript:"my answer" }] }] } })
  })
  const result = await transcribe({ model:sdk.transcriptionModel("nova-3"), audio, maxRetries:0,
    providerOptions:{ deepgram:{ language:"en" } } })
  expect(result.text).toBe("my answer")
  expect(JSON.stringify(result)).not.toContain(credential.key)
})

test("custom transcription sends multipart only to its configured gateway", async () => {
  const sdk = transcriptionSDK("openai-compatible", "https://gateway.example/v1", undefined, async (url, init) => {
    expect(url).toBe("https://gateway.example/v1/audio/transcriptions")
    expect(new Headers(init.headers).has("authorization")).toBe(false)
    const form = init.body as FormData
    expect(form.get("model")).toBe("whisper-1")
    expect((form.get("file") as Blob).size).toBe(audio.length)
    return Response.json({ text:"reply" })
  })
  expect((await transcribe({ model:sdk.transcriptionModel("whisper-1"), audio, maxRetries:0 })).text).toBe("reply")
})
