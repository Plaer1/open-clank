import type { TranscriptionModelV3 } from "@ai-sdk/provider"

export const deepgramBase = "https://api.deepgram.com"
export const openAITranscriptionModels = ["whisper-1", "gpt-4o-mini-transcribe", "gpt-4o-transcribe"]

// These adapters use only the bound operation's fetch and credential. In particular,
// the compatible SDK has no transcription model and must not read an OpenAI env key.
export function transcriptionSDK(
  family: "deepgram" | "openai-compatible",
  baseURL: string,
  apiKey: string | undefined,
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
) {
  const deepgram = family === "deepgram"
  const target = new URL(baseURL)
  if ((deepgram && (baseURL !== deepgramBase || !apiKey)) || target.username || target.password ||
      target.search || target.hash || !["http:", "https:"].includes(target.protocol)) {
    throw new Error("Invalid managed transcription endpoint or credential")
  }
  return {
    languageModel(): never { throw new Error("This route only supports transcription") },
    transcriptionModel(modelId: string): TranscriptionModelV3 {
      if (deepgram ? modelId !== "nova-3" : !openAITranscriptionModels.includes(modelId)) {
        throw new Error("Unsupported transcription model")
      }
      return {
        provider: family, modelId, specificationVersion: "v3",
        async doGenerate({ audio, mediaType, abortSignal, providerOptions }) {
          const language = providerOptions?.[family]?.language
          if (language !== undefined && (typeof language !== "string" || !/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i.test(language))) {
            throw new Error("Unsupported transcription language")
          }
          const bytes = typeof audio === "string" ? Buffer.from(audio, "base64") : audio
          if (!bytes.length || !/^audio\/[a-z0-9.+-]+$/i.test(mediaType)) throw new Error("Expected an audio file")
          const headers = new Headers()
          let body: BodyInit
          const endpoint = new URL(baseURL)
          if (deepgram) {
            endpoint.pathname = "/v1/listen"
            endpoint.searchParams.set("model", modelId)
            if (language) endpoint.searchParams.set("language", language)
            headers.set("Authorization", "Token " + apiKey)
            headers.set("Content-Type", mediaType)
            body = new Uint8Array(bytes)
          } else {
            endpoint.pathname = endpoint.pathname.replace(/\/+$/, "") + "/audio/transcriptions"
            if (apiKey) headers.set("Authorization", "Bearer " + apiKey)
            const form = new FormData()
            form.set("model", modelId)
            form.set("file", new Blob([new Uint8Array(bytes)], { type: mediaType }), "audio." + mediaType.split("/")[1])
            if (language) form.set("language", language)
            body = form
          }
          const timestamp = new Date()
          const response = await fetcher(endpoint.href, { method: "POST", headers, body, signal: abortSignal, redirect: "error" })
          if (!response.ok) throw new Error("Transcription failed with HTTP " + response.status)
          const data = await response.json() as { text?: unknown; results?: { channels?: { alternatives?: { transcript?: unknown }[] }[] } }
          const text = deepgram ? data.results?.channels?.[0]?.alternatives?.[0]?.transcript : data.text
          if (typeof text !== "string" || !text.trim()) throw new Error("No speech was transcribed")
          return { text, segments: [], language: undefined, durationInSeconds: undefined,
            warnings: [], response: { timestamp, modelId } }
        },
      }
    },
  }
}
