import { verifyNativeRecallWire } from "./native-recall-wire"
import { isPinnedAnthropicModel } from "./anthropic-origin"
import { observeAnthropicFailure, ownAnthropicFailureProbe, type OwnedAnthropicAttempt } from "./fallback-terminal-witness"
import { createHash, randomBytes } from "node:crypto"
import z from "zod"
import type { AccountSelection } from "./account-selection"
import type { Provider } from "."
import { ModelID, ProviderID } from "./schema"
import type { DriverCredentialCallback } from "@/openclank-runtime/credential-client"
import { credentialIngressHash, type NativeOAuthCredential } from "@/openclank-runtime/credential-callback"
import { ANTHROPIC_WORKSPACE_HEADER, anthropicApiWorkspace } from "./anthropic-workspace"
import { resolveMimoEndpoint } from "./mimo-endpoint-policy"
import { CODEX_API_BASE } from "@/plugin/codex"
import { authorizeNativeOAuthDispatch, continueNativeOAuthDispatch } from "./native-oauth"
import { o08HostToolLimit, o08ImagesSHA256, o08LifetoolAlias, o08McpToolName, o08RegistryTools, o08RosterLimit, o08SHA256, type O08ToolBridge, type O08ToolReceipt } from "@/openclank-runtime/o08-tool-bridge"
import { CLAUDE_PROFILE, createManagedClaudeFetch } from "@/plugin/claude"
import { getInstallationID } from "@/metrics/installation"
import { publishNativeHistory } from "@/openclank-runtime/native-history"
import { SYNTHETIC_ATTACHMENT_PROMPT } from "@/session/message-v2"

const identifier = z.string().min(1).max(256).regex(/^[^\s\p{Cc}]+$/u)
const positive = z.number().int().min(1).max(2_147_483_647)

const o08PolicyMap = z.record(z.string().min(1).max(128).regex(/^[a-zA-Z0-9._:*-]+$/), z.boolean())
export const o08ToolPolicy = o08PolicyMap
  .refine((policy) => Object.keys(policy).length <= o08RosterLimit)
const hostToolDescriptor = z.strictObject({ name: z.string().regex(/^[a-z_]{1,64}$/), description: z.string().max(4096),
  parameters: z.record(z.string(), z.unknown()) })

const providerIngress = z.strictObject({
  ingress_id: identifier.max(128),
  primary_fallback_attempt: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  engine_session_id: identifier,
  root_operation_id: identifier,
  actor_id: identifier,
  execution_revision: positive,
  connection_id: identifier,
  model_route_id: identifier,
  model_id: identifier,
  binding_id: identifier,
  binding_revision: positive,
  account_id: identifier.optional(),
  credential_revision: positive.optional(),
  endpoint: z.string().max(2048).refine((value) => {
    try {
      const endpoint = new URL(value)
      return ["http:", "https:"].includes(endpoint.protocol) && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash
    } catch {
      return false
    }
  }),
  npm: z.enum(["@ai-sdk/openai-compatible", "@ai-sdk/anthropic", "@ai-sdk/openai"]),
  family_id: identifier,
  adapter_id: z.enum(["openai-chat", "models-dev-openai-compatible", "anthropic-messages", "models-dev-anthropic", "mimo-native", "openai-responses", "ollama"]),
  billing_lane: z.enum(["metered_api", "subscription", "local"]).optional(),
  interaction_mode: z.enum(["agent", "plan"]).optional(),
  oauth_method: z.enum(["openai.chatgpt_subscription", "anthropic.claude_subscription"]).optional(),
  question_continuation: z.literal(true).optional(),
  file_read_continuation: z.literal(true).optional(),
  host_tools: z.array(hostToolDescriptor).min(1).max(32).optional(),
  o08_tool_policy: o08PolicyMap.refine((policy) => Object.keys(policy).length <= 2 * o08RosterLimit).optional(),
  o08_registry_tools: z.array(z.enum(o08RegistryTools)).max(o08RegistryTools.length).optional(),
  o08_registry_revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  o08_host_tools: z.array(hostToolDescriptor.extend({
    permission: z.string().optional(),
    image_results: z.literal(true).optional(),
  }).refine(({ name, permission, image_results }) => (permission === undefined || o08LifetoolAlias.exec(permission)?.[1] === name) &&
    (!image_results || name === "browser_observe" && !!permission))).min(1).max(o08HostToolLimit).optional(),
  o08_permissions: z.literal(true).optional(),
  gcf_session_view_revision: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  o08_mcp_tools: z.array(z.strictObject({ name: z.string().max(64).regex(o08McpToolName),
    description: z.string().max(4096), parameters: z.record(z.string(), z.unknown()),
  })).min(1).max(32).optional(),
  tool_step_limit: z.number().int().nonnegative().optional(),
  temperature_supported: z.boolean().optional(),
  request_options: z.strictObject({
    reasoning_effort: identifier.max(32).optional(),
    temperature: z.string().max(32).regex(/^\d(?:\.\d+)?(?:e-?\d+)?$/).refine((value) => Number(value) <= 2).optional(),
  }).optional(),
  guarded_context: z.strictObject({
    attestationID: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
    textSHA256: z.string().regex(/^[0-9a-f]{64}$/),
    contextPartID: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
    dispatchID: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
  }).optional(),
  context_limit: positive,
  output_limit: positive,
  history_source: z.literal(true).optional(),
  skills_source: z.literal(true).optional(),
  foreground_media: z.array(z.enum(["image", "audio", "pdf"])).min(1).max(3).optional(),
}).refine((input) => {
  if (input.output_limit > input.context_limit ||
    (input.npm === "@ai-sdk/anthropic") !== ["anthropic-messages", "models-dev-anthropic"].includes(input.adapter_id)) return false
  const lane = input.billing_lane ?? "metered_api"
  const local = lane === "local" && input.npm === "@ai-sdk/openai-compatible" &&
    ((input.family_id === "ollama" && input.adapter_id === "ollama") ||
     (input.family_id === "openai-compatible" && input.adapter_id === "openai-chat"))
  if ((lane === "local") !== local || (!local && !/^https:\/\//i.test(input.endpoint)) ||
      (input.account_id === undefined) !== (input.credential_revision === undefined) || (!local && !input.account_id)) return false
  if (input.o08_host_tools?.some(({ image_results }) => image_results) &&
      !["anthropic-messages", "openai-chat"].includes(input.adapter_id)) return false
  if (!!(input.question_continuation || input.file_read_continuation || input.host_tools || input.o08_tool_policy) !== (input.tool_step_limit !== undefined)) return false
  if (!input.o08_tool_policy && input.tool_step_limit !== undefined && (input.tool_step_limit < 1 || input.tool_step_limit > 4)) return false
  const o08Names = [...(input.o08_registry_tools ?? []), ...(input.o08_mcp_tools?.map(({ name }) => name) ?? []),
    ...(input.o08_host_tools?.map(({ name }) => name) ?? [])]
  if (input.o08_registry_revision && !input.o08_tool_policy) return false
  if (input.gcf_session_view_revision && !input.o08_registry_tools?.includes("gcf_preview")) return false
  const o08HostApproval = input.o08_host_tools?.some(({ permission }) => !!permission)
  if ((input.actor_id === "main" && o08HostApproval && !input.o08_permissions) || (input.o08_permissions && (!input.o08_tool_policy ||
      (!input.o08_registry_tools?.length && !o08HostApproval)))) return false
  const apiToolTransport = input.adapter_id === "mimo-native"
    ? input.family_id === "xiaomi" && lane !== "local" && input.npm === "@ai-sdk/openai-compatible"
    : lane === "metered_api" && ["openai-chat", "models-dev-openai-compatible", "anthropic-messages", "models-dev-anthropic"].includes(input.adapter_id)
  if (!!input.o08_tool_policy !== !!input.o08_registry_tools || (o08Names.length > 0 && !input.o08_tool_policy) || (input.o08_tool_policy && (
      (!input.oauth_method && !local && !apiToolTransport) ||
    input.question_continuation || input.file_read_continuation || input.host_tools ||
      (!o08Names.length && input.actor_id === "main") || new Set(o08Names).size !== o08Names.length))) return false
  if (input.guarded_context && (input.host_tools ||
    (!input.oauth_method && !local && !apiToolTransport))) return false
  if ((input.question_continuation || input.file_read_continuation || input.host_tools) && (
    (!input.oauth_method && !local && !apiToolTransport))) return false
  if (input.oauth_method === "anthropic.claude_subscription") {
    return input.npm === "@ai-sdk/anthropic" && input.family_id === "anthropic" && input.adapter_id === "anthropic-messages" &&
      lane === "subscription" && input.endpoint === CLAUDE_PROFILE.apiBaseURL
  }
  if (input.oauth_method || input.npm === "@ai-sdk/openai" || input.adapter_id === "openai-responses") {
    return input.oauth_method === "openai.chatgpt_subscription" && input.npm === "@ai-sdk/openai" && input.adapter_id === "openai-responses" &&
      input.family_id === "openai" && lane === "subscription" && input.endpoint === CODEX_API_BASE
  }
  if (input.adapter_id !== "mimo-native") return local || (lane === "metered_api" && input.adapter_id !== "ollama")
  return lane !== "local" && input.family_id === "xiaomi" && !!resolveMimoEndpoint({ lane, connectionURL: input.endpoint })
})
export const NativeProviderIngress = providerIngress.refine((proof) => proof.actor_id === "main" &&
  (!proof.o08_tool_policy || Object.keys(proof.o08_tool_policy).length <= o08RosterLimit))
const childIngress = providerIngress.refine((proof) => proof.actor_id !== "main" &&
  !!proof.o08_tool_policy && !proof.guarded_context)
export const NativeChildIngress = childIngress.refine((proof) =>
  !!proof.o08_permissions || !proof.o08_host_tools?.some(({ permission }) => !!permission))
export const NativeDetachedChildIngress = childIngress.refine((proof) =>
  !proof.o08_permissions && !proof.o08_host_tools?.some(({ name }) => name.startsWith("browser_")))
export type NativeProviderIngress = z.output<typeof NativeProviderIngress>

type OwnedIngress = {
  readonly beginFallbackProbe?: (model: object) => OwnedAnthropicAttempt | undefined
  readonly recordFallbackTerminal?: (error: unknown) => Promise<OwnedIngress | undefined>
  readonly model: Provider.Model
  readonly provider: Provider.Info
  readonly scope: AccountSelection.Scope
  readonly requestOptions?: NativeProviderIngress["request_options"]
  readonly gcfSessionViewRevision?: string
  readonly callback: DriverCredentialCallback
  readonly signal: AbortSignal
  readonly detached: boolean
  readonly cancellation: AbortSignal
  readonly o08?: O08ToolBridge
  readonly userMessageID: string
  readonly fetch: typeof fetch
  readonly publishHistory?: (message: Parameters<typeof publishNativeHistory>[0]["message"], parts: Parameters<typeof publishNativeHistory>[0]["parts"]) => Promise<void>
  readonly queryHistory?: (callID: string, toolSignal: AbortSignal) => ((operation: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>) | undefined
  readonly useSkill?: (callID: string, toolSignal: AbortSignal, action: "list" | "load", args: object) => Promise<unknown>
}

const turns = new Map<string, OwnedIngress>()
const scopeOwners = new WeakMap<AccountSelection.Scope, OwnedIngress>()

export function nativeIngressForScope(scope: AccountSelection.Scope | undefined) {
  return scope && scopeOwners.get(scope)
}

function actorKey(sessionID: string, actorID: string) {
  return JSON.stringify([sessionID, actorID])
}

export function nativeIngressForActor(sessionID: string, actorID: string) {
  return turns.get(actorKey(sessionID, actorID))
}

export function detachedNativeWorkers(sessionID: string) {
  return [...turns.values()].flatMap(({ detached, o08 }) =>
    detached && o08?.identity.sessionID === sessionID && o08.identity.actorID && o08.identity.innerTurnID
      ? [{ ...o08.identity, actorID: o08.identity.actorID, innerTurnID: o08.identity.innerTurnID }] : [])
}

export function nativePermissionAdmission(sessionID: string, rootOperationID: string, callID: string, assistantMessageID: string,
  writerSessionID = sessionID) {
  for (const turn of turns.values()) {
    if (turn.signal.aborted || turn.o08?.identity.sessionID !== writerSessionID ||
        turn.o08.identity.rootOperationID !== rootOperationID ||
        (writerSessionID !== sessionID && turn.o08.checkpoint?.source.sessionID !== sessionID)) continue
    const admission = turn.o08.admission(callID)
    if (admission?.assistantMessageID === assistantMessageID) return admission
  }
}

export function nativeIngressForTurn(sessionID: string, providerID: ProviderID, modelID: ModelID, actorID = "main") {
  const active = nativeIngressForActor(sessionID, actorID)
  return active && active.model.providerID === providerID && active.model.id === modelID ? active : undefined
}

/** Bind one short-lived account scope to one assistant request without installing it in a provider catalog. */
export function ownNativeProviderIngress(
  proof: NativeProviderIngress,
  userMessageID: string,
  callback: DriverCredentialCallback,
  parentSignal: AbortSignal,
  authorizedToolCall: () => { id: string; callID: string; name: string } | undefined,
  o08?: O08ToolBridge,
  detached = false,
) {
  const lifetime = new AbortController()
  const signal = AbortSignal.any([lifetime.signal, parentSignal])
  const key = actorKey(proof.engine_session_id, proof.actor_id)
  const providerID = ProviderID.make(proof.connection_id)
  const modelID = ModelID.make(proof.model_id)
  const baseURL = new URL(proof.endpoint).href.replace(/\/+$/, "")
  const anthropic = proof.npm === "@ai-sdk/anthropic"
  const lane = proof.billing_lane ?? "metered_api"
  const codex = proof.oauth_method === "openai.chatgpt_subscription"
  const claude = proof.oauth_method === "anthropic.claude_subscription"
  const target = `${baseURL}${codex ? "/responses" : anthropic ? "/messages" : "/chat/completions"}`
  const fallbackID = proof.primary_fallback_attempt
  if (fallbackID && (!anthropic || lane !== "metered_api" || proof.actor_id !== "main" ||
    proof.adapter_id !== "anthropic-messages" || proof.family_id !== "anthropic" ||
    target !== "https://api.anthropic.com/v1/messages" || codex || claude || detached)) {
    throw new Error("Native fallback profile is unavailable")
  }
  let fallbackProbe: OwnedAnthropicAttempt | undefined
  let disposeAlternative: (() => void) | undefined
  const proofHash = credentialIngressHash(proof)
  const placeholder = `native-dispatch-${randomBytes(16).toString("hex")}`
  const modality = { text: true, audio: false, image: false, video: false, pdf: false }
  const acceptsToolImages = proof.o08_host_tools?.some(({ image_results }) => image_results) === true
  const model: Provider.Model = {
    id: modelID, providerID, name: modelID,
    api: { id: modelID, url: baseURL, npm: proof.npm },
    capabilities: { temperature: proof.temperature_supported ?? true, reasoning: !!proof.request_options?.reasoning_effort, efforts: proof.request_options?.reasoning_effort ? [proof.request_options.reasoning_effort] : undefined, attachment: acceptsToolImages || !!proof.foreground_media, toolcall: proof.tool_step_limit !== undefined,
      input: { ...modality, image: acceptsToolImages || proof.foreground_media?.includes("image") === true,
        audio: proof.foreground_media?.includes("audio") === true, pdf: proof.foreground_media?.includes("pdf") === true }, output: modality, interleaved: false },
    limit: { context: proof.context_limit, output: proof.output_limit },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    status: "active", options: {}, headers: {}, release_date: "",
  }
  const provider: Provider.Info = {
    id: providerID, name: providerID, source: "config", env: [], models: { [modelID]: model },
    options: {
      baseURL,
      _openclankConnectionID: providerID,
      _openclankBillingLane: lane,
      _openclankFamilyID: proof.family_id,
      _openclankAdapterID: proof.adapter_id,
    },
  }
  const keyless = lane === "local" && proof.account_id === undefined
  const scope: AccountSelection.Scope = keyless ? { connectionID: providerID, billingLane: lane, credentialRequired: false } : {
    connectionID: providerID, billingLane: lane, credentialRequired: true,
    accountID: proof.account_id, credentialRevision: proof.credential_revision,
    credential: codex || claude ? { type: "oauth", access: placeholder, refresh: "", expires: Number.MAX_SAFE_INTEGER } : { type: "api", key: placeholder },
  }
  let attempts = 0
  const attemptLimit = proof.o08_tool_policy && proof.tool_step_limit === 0 ? Infinity : (proof.tool_step_limit ?? 0) + 1
  let oauthRevision: number | undefined
  let oauthSeed: NativeOAuthCredential | undefined
  let guardedSnippet: string | undefined
  const settledTools = new Set<string>()
  const admittedTools = new Set<string>()
  if (proof.file_read_continuation) admittedTools.add("read_file")
  if (proof.question_continuation) admittedTools.add("question")
  for (const tool of proof.host_tools ?? []) admittedTools.add(tool.name)
  const ownedFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const current = () => turns.get(key) === active && !signal.aborted && !init?.signal?.aborted
  const denied = (reason?: string) => new Error(reason
    ? `Native provider request does not match its live admission (${reason})`
    : "Native provider request does not match its live admission")
    if (attempts >= attemptLimit) throw denied("attempt limit")
    if (!current()) throw denied("expired admission")
    if (!init || init.method !== "POST" || typeof init.body !== "string" ||
        (input instanceof Request ? input.url : String(input)) !== target) throw denied("request endpoint or method")
    const headers = new Headers(init.headers)
    const authenticationHeader = anthropic ? "x-api-key" : "authorization"
    const authValue = (key: string) => anthropic ? key : `Bearer ${key}`
    if (headers.get(authenticationHeader) !== (keyless ? null : authValue(placeholder)) ||
      ["authorization", "api-key", "x-api-key", "x-goog-api-key", "proxy-authorization", "chatgpt-account-id", ANTHROPIC_WORKSPACE_HEADER]
        .some((key) => key !== authenticationHeader && headers.has(key)) ||
        (anthropic && headers.get("anthropic-version") !== "2023-06-01")) throw denied("request headers")
    let recallBodyHash: string | undefined
    const approved = attempts > 0 ? authorizedToolCall() : undefined
    const o08Results = attempts > 0 ? o08?.pending() : undefined
    let body
    try {
      body = JSON.parse(init.body)
    } catch {
      throw denied("request JSON")
    }
    const requireO08Results = (messages: unknown, results: O08ToolReceipt[]) => {
      if (!results.length || !Array.isArray(messages)) throw denied("no settled tool results")
      const expectedImages = results.filter(({ imagesSHA256 }) => imagesSHA256)
      let tail = messages
      if (!anthropic && expectedImages.length) {
        const attachmentMessage = messages.at(-1)
        const content = attachmentMessage?.content
        if (!acceptsToolImages || codex || attachmentMessage?.role !== "user" || !Array.isArray(content) ||
            content[0]?.type !== "text" || content[0]?.text !== SYNTHETIC_ATTACHMENT_PROMPT) throw denied()
        const remainingImages = new Map(expectedImages.map((receipt) => [
          `Tool "${receipt.toolName}" call ${receipt.toolCallID} completed:`, receipt.imagesSHA256,
        ]))
        for (let i = 1; i < content.length;) {
          const marker = content[i++]
          const expected = marker?.type === "text" ? remainingImages.get(marker.text) : undefined
          if (!expected) throw denied()
          remainingImages.delete(marker.text)
          const images = []
          while (content[i]?.type === "image_url") {
            const url = content[i++]?.image_url?.url
            const inline = typeof url === "string" && /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url)
            if (!inline || images.length >= 4) throw denied()
            images.push({ mime: inline[1]!, data: inline[2]! })
          }
          if (!images.length || o08ImagesSHA256(images) !== expected) throw denied()
        }
        if (remainingImages.size) throw denied()
        tail = messages.slice(0, -1)
      }
      const last = tail.at(-1)
      const suffix = anthropic
        ? last?.role === "user" && Array.isArray(last.content) ? last.content : []
        : tail.slice(tail.findLastIndex((item) => codex ? item?.type !== "function_call_output" : item?.role !== "tool") + 1)
      if (suffix.length !== results.length) throw denied("incomplete settled tool results")
      const remaining = new Map(results.map((item) => [item.toolCallID, item]))
      for (const result of suffix) {
        if (anthropic && (result?.type !== "tool_result" || result.is_error !== undefined)) throw denied()
        const receipt = remaining.get(codex ? result?.call_id : anthropic ? result?.tool_use_id : result?.tool_call_id)
        let output = codex ? result?.output : result?.content
        if (anthropic && receipt?.imagesSHA256) {
          if (!acceptsToolImages || !anthropic || !Array.isArray(output) || output.length < 2 || output.length > 5 ||
              output[0]?.type !== "text" || typeof output[0].text !== "string") throw denied()
          const images = output.slice(1).map((part) => {
            if (part?.type !== "image" || part.source?.type !== "base64" || typeof part.source.data !== "string" ||
                !["image/png", "image/jpeg", "image/webp"].includes(part.source.media_type)) throw denied()
            return { mime: part.source.media_type, data: part.source.data }
          })
          if (o08ImagesSHA256(images) !== receipt.imagesSHA256) throw denied()
          output = output[0].text
        }
        if (typeof output !== "string" || !receipt || o08SHA256(output) !== receipt.outputSHA256) throw denied("changed tool result")
        remaining.delete(receipt.toolCallID)
      }
    }
    {
      if (proof.guarded_context && attempts === 0) {
        const snippet = verifyNativeRecallWire(body, proof.guarded_context.textSHA256, codex ? "responses" : anthropic ? "anthropic" : "chat")
        guardedSnippet = snippet
        recallBodyHash = createHash("sha256").update(init.body).digest("hex")
      } else if (guardedSnippet && JSON.stringify(body).includes(JSON.stringify(guardedSnippet).slice(1, -1))) {
        throw new Error("Guarded context preface was replayed")
      }
      if (!body || body.model !== proof.model_id || body.stream !== true || (codex && (body.store !== false || body.previous_response_id !== undefined))) throw denied("request model or stream")
      const lastMessage = Array.isArray(body.messages) ? body.messages.at(-1) : undefined
      const lastInput = Array.isArray(body.input) ? body.input.at(-1) : undefined
      const matchesResult = codex
        ? lastInput?.type === "function_call_output" && lastInput.call_id === approved?.callID
        : anthropic
        ? lastMessage?.role === "user" && Array.isArray(lastMessage.content) && lastMessage.content.length === 1 &&
          lastMessage.content[0]?.type === "tool_result" && lastMessage.content[0]?.tool_use_id === approved?.callID
        : lastMessage?.role === "tool" && lastMessage.tool_call_id === approved?.callID
      if (o08) {
        admittedTools.clear()
        for (const name of o08.providerTools()) admittedTools.add(name)
      }
      if (!admittedTools.size && body.tools?.length) throw denied("unexpected tools")
      if (admittedTools.size && (
        (body.tools !== undefined && (!Array.isArray(body.tools) || body.tools.length > admittedTools.size ||
          body.tools.some((tool: { type?: string; name?: string; function?: { name?: string } }) => anthropic
            ? !admittedTools.has(tool?.name ?? "") || (tool.type !== undefined && tool.type !== "custom")
            : tool?.type !== "function" || !admittedTools.has((codex ? tool.name : tool.function?.name) ?? "")))) ||
        (attempts > 0 && !o08 && (!approved || !admittedTools.has(approved.name) || settledTools.has(approved.id) || !matchesResult))
      )) throw denied("tool policy or previous result")
      if (o08 && (!Array.isArray(body.tools) || new Set(body.tools.map((tool: {
        name?: string; function?: { name?: string }
      }) => anthropic || codex ? tool.name : tool.function?.name)).size !== admittedTools.size)) throw denied("incomplete tool roster")
      if (o08Results) {
        requireO08Results(codex ? body.input : body.messages, o08Results)
      }
    }
    const continuation = attempts++ > 0
    if (approved) settledTools.add(approved.id)
    const abort = init.signal ? AbortSignal.any([signal, init.signal]) : signal
    const receipts = o08 && o08Results ? { receipts: o08Results, bodyHash: o08SHA256(init.body) } : undefined
    if (receipts) o08?.consume(receipts.receipts)
    if (codex || claude) {
      const credential = await (async () => {
        if (continuation) {
          if (receipts && oauthSeed) return oauthSeed
          if (!approved || oauthRevision === undefined) throw denied()
          return continueNativeOAuthDispatch(callback, proof.ingress_id, proofHash, oauthRevision, approved.id, abort)
        }
        const initial = await authorizeNativeOAuthDispatch(callback, proof.ingress_id, proofHash, proof.credential_revision!, abort, claude)
        oauthRevision = initial.revision
        if (o08) oauthSeed = initial.credential
        return initial.credential
      })()
      if (!current()) throw denied()
      const upstream = (async (input, options) => {
        if (!current() || String(input) !== target) throw denied()
        if (continuation && guardedSnippet && (typeof options?.body !== "string" ||
          options.body.includes(JSON.stringify(guardedSnippet).slice(1, -1)))) throw denied()
        if (receipts) {
          if (oauthRevision === undefined || typeof options?.body !== "string") throw denied()
          const outgoing = JSON.parse(options.body)
          requireO08Results(codex ? outgoing?.input : outgoing?.messages, receipts.receipts)
          const fresh = await continueNativeOAuthDispatch(callback, proof.ingress_id, proofHash, oauthRevision,
            { receipts: receipts.receipts, bodyHash: o08SHA256(options.body) }, abort)
          if (!current() || fresh.accountId !== credential.accountId) throw denied()
          const outgoingHeaders = new Headers(options.headers)
          outgoingHeaders.set("authorization", `Bearer ${fresh.access}`)
          return globalThis.fetch(target, { ...options, headers: outgoingHeaders, redirect: "error" })
        }
        if (proof.guarded_context && !continuation) {
          if (typeof options?.body !== "string" || !oauthRevision) throw denied()
          verifyNativeRecallWire(JSON.parse(options.body), proof.guarded_context.textSHA256, codex ? "responses" : "anthropic")
          const bodyHash = createHash("sha256").update(options.body).digest("hex")
          await callback.authorizeGuardedOAuth(proof.ingress_id, proofHash, bodyHash, oauthRevision, abort)
          if (!current()) throw denied()
          const response = await globalThis.fetch(target, { ...options, redirect: "error" })
          if (response.ok && current()) await callback.confirmGuardedRecall(proof.ingress_id, proofHash, bodyHash, abort).catch(() => false)
          return response
        }
        return globalThis.fetch(target, { ...options, redirect: "error" })
      }) as typeof fetch
      if (claude) {
        const send = createManagedClaudeFetch(credential, upstream, undefined, async (credential) => ({
          accountUUID: credential.accountId, sessionID: proof.engine_session_id, deviceID: await getInstallationID(),
          platform: process.platform === "linux" ? "Linux" : process.platform === "darwin" ? "MacOS" : "Windows",
          architecture: process.arch, runtime: "bun", runtimeVersion: Bun.version,
        }))
        return send(target, { ...init, headers, signal: abort, redirect: "error" })
      }
      const { createManagedCodexFetch } = await import("./provider")
      if (!current()) throw denied()
      const send = createManagedCodexFetch(credential, upstream)
      return send(target, { ...init, headers, signal: abort, redirect: "error" })
    }
    const sendWithAPIKey = (key: string, metadata?: Record<string, string>) => {
      if (!current()) throw denied("expired API-key admission")
      if (proof.adapter_id === "mimo-native" && (lane === "local" || resolveMimoEndpoint({
        lane, connectionURL: baseURL, credentialURL: metadata?.base_url,
      })?.url !== baseURL)) throw denied("credential endpoint")
      headers.set(authenticationHeader, authValue(key))
      if (anthropic) {
        const workspace = anthropicApiWorkspace({
          familyID: proof.family_id, adapterID: proof.adapter_id, billingLane: "metered_api",
        }, { type: "api", key, metadata }, baseURL)
        if (workspace) headers.set(ANTHROPIC_WORKSPACE_HEADER, workspace)
      }
      const options = { ...init, headers, signal: abort, redirect: "error" as const }
      return fallbackID ? observeAnthropicFailure(globalThis.fetch, target, options) : globalThis.fetch(target, options)
    }
    const operation = continuation
      ? approved?.name === "read_file" && proof.file_read_continuation ? "provider.http.file_read_continue"
        : approved?.name === "question" ? "provider.http.question_continue" : "provider.http.host_tool_continue"
      : recallBodyHash ? "provider.http.guarded_recall" : "provider.http"
    let response: Response
    if (keyless) {
      await callback.authorizeKeyless(proof.ingress_id, proofHash, receipts
        ? { operation: "provider.http.o08_continue", o08_method: "continue", o08_payload: JSON.stringify(receipts.receipts), body_sha256: receipts.bodyHash }
        : { operation, ...(recallBodyHash && {body_sha256: recallBodyHash}), ...(approved?.id && {tool_result_id: approved.id}) }, abort)
      if (!current()) throw denied()
      response = await globalThis.fetch(target, { ...init, headers, signal: abort, redirect: "error" })
    } else if (receipts) {
      return callback.continueO08(proof.ingress_id, proofHash, receipts.receipts, receipts.bodyHash, sendWithAPIKey, abort)
    } else {
      response = await callback.useApiKey(proof.ingress_id, sendWithAPIKey, abort, proofHash, operation, recallBodyHash, approved?.id)
    }
    if (response.ok && recallBodyHash && current()) {
      // The provider has accepted the request. Never resend it on a lost acknowledgement.
      await callback.confirmGuardedRecall(proof.ingress_id, proofHash, recallBodyHash, abort).catch(() => false)
    }
    return response
  }
  if (turns.has(key)) throw new Error("Native provider admission already active")
  const active: OwnedIngress = { provider, model, scope, requestOptions: proof.request_options, gcfSessionViewRevision: proof.gcf_session_view_revision,
    callback, signal, detached, cancellation: parentSignal, o08, userMessageID, fetch: ownedFetch as typeof fetch,
    ...(fallbackID && {
      beginFallbackProbe: (language: object) => {
        if (fallbackProbe || signal.aborted || turns.get(key) !== active || !isPinnedAnthropicModel(language)) return
        fallbackProbe = ownAnthropicFailureProbe(() => turns.get(key) === active && !signal.aborted && attempts <= 1)
        return fallbackProbe
      },
      recordFallbackTerminal: async (error: unknown) => {
        if (!fallbackProbe?.current() || fallbackProbe.probe.localOutcome?.error !== error || !fallbackProbe.take()) return
        const result = await callback.recordPrimaryFallbackTerminal(proof.ingress_id, proofHash, fallbackID, signal)
        if (result.accepted !== true || turns.get(key) !== active || signal.aborted) return
        const alternate = NativeProviderIngress.safeParse(result.alternative)
        if (!alternate.success) return
        const next = alternate.data
        if (next.engine_session_id !== proof.engine_session_id || next.root_operation_id !== proof.root_operation_id ||
          next.execution_revision !== proof.execution_revision || next.interaction_mode !== proof.interaction_mode ||
          next.binding_id === proof.binding_id ||
          next.ingress_id === proof.ingress_id || next.account_id === proof.account_id ||
          next.model_route_id === proof.model_route_id || next.primary_fallback_attempt ||
          next.oauth_method || next.billing_lane === "subscription" || next.npm !== "@ai-sdk/anthropic" ||
          next.family_id !== "anthropic" || next.adapter_id !== "anthropic-messages" ||
          next.endpoint !== "https://api.anthropic.com/v1" || next.tool_step_limit !== undefined ||
          next.guarded_context || next.foreground_media || next.history_source !== proof.history_source) return
        turns.delete(key)
        try {
          disposeAlternative = ownNativeProviderIngress(next, userMessageID, callback, signal, () => undefined)
          return turns.get(key)
        } catch (error) {
          turns.set(key, active)
          throw error
        }
      },
    }),
    ...(proof.skills_source && { useSkill: (callID, toolSignal, action, args) => {
      const receipt = o08?.admission(callID)
      if (!receipt || (receipt.toolName !== "skill" && receipt.toolName !== "skill_search")) return Promise.resolve(undefined)
      return callback.useSkill(proof.ingress_id, proofHash, { callID, receiptID: receipt.receiptID, action, arguments: args },
        AbortSignal.any([signal, toolSignal]))
    } }),
    ...(proof.history_source && { publishHistory: (message, parts) => publishNativeHistory({
      identity: { engine_session_id: proof.engine_session_id, root_operation_id: proof.root_operation_id,
        actor_id: proof.actor_id, execution_revision: proof.execution_revision },
      userMessageID, leaseID: proof.ingress_id, ingressHash: proofHash, signal, callback, message, parts,
    }), queryHistory: (callID, toolSignal) => {
      const receipt = o08?.admission(callID)
      if (receipt?.toolName !== "history") return
      const abort = AbortSignal.any([signal, toolSignal])
      return (operation, args) => callback.queryHistory(proof.ingress_id, proofHash,
        { operation, arguments: args, callID, receiptID: receipt.receiptID }, abort)
    } }),
  }
  turns.set(key, active)
  scopeOwners.set(scope, active)
  return () => {
    fallbackProbe?.deny()
    disposeAlternative?.()
    lifetime.abort()
    scopeOwners.delete(scope)
    if (turns.get(key) === active) turns.delete(key)
  }
}
