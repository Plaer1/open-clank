import { createHash } from "node:crypto"

export type NativeOAuthCredential = {
  type: "oauth"
  access: string
  refresh: string
  expires: number
  accountId?: string
}

export type NativeOAuthOperation =
  | { operation: "provider.oauth.guarded_wire"; credential_revision: number; body_sha256: string }
  | { operation: "provider.oauth.begin" }
  | { operation: "provider.oauth.refresh.acquire" | "provider.oauth.dispatch"; credential_revision: number }
  | { operation: "provider.oauth.tool_continue"; credential_revision: number; tool_result_id: string }
  | { operation: "provider.oauth.refresh.renew" | "provider.oauth.refresh.abort"; refresh_lease_id: string; credential_revision: number }
  | { operation: "provider.oauth.refresh.commit"; refresh_lease_id: string; credential_revision: number; refresh_credential: NativeOAuthCredential }

export type NativeO08Operation =
  | { operation: "tool.chat.o08"; o08_method: "admit" | "invoke" | "status" | "settle" | "actor_register" | "actor_retire" | "optional_question" | "gcf" | "memory" | "workflow_snapshot" | "checkpoint_register"; o08_payload: string }
  | { operation: "provider.http.o08_continue"; o08_method: "continue"; o08_payload: string; body_sha256: string }
  | { operation: "provider.oauth.o08_continue"; o08_method: "continue"; o08_payload: string; body_sha256: string; credential_revision: number }

export type NativeHistoryOperation = { operation: "history.native.publish" | "history.native.query"; history_payload: string }
export type NativeSkillOperation = { operation: "skill.native.use"; skill_payload: string }

export type CredentialCallbackRequest = {
  schema_version: 1
  request_id: string
  lease_id: string
  owner_subject_id: string
  runtime_id: string
  runtime_epoch: string
  runtime_generation: number
  driver_pid: number
  driver_start_token: string
  operation: string
  body_sha256?: string
  tool_result_id?: string
  tool_name?: string
  tool_arguments?: string
  o08_method?: NativeO08Operation["o08_method"]
  o08_payload?: string
  history_payload?: string
  skill_payload?: string
  fallback_attempt_id?: string
  ingress_sha256?: string
  refresh_lease_id?: string
  credential_revision?: number
  refresh_credential?: NativeOAuthCredential
  request_sha256: string
}

export type CredentialCallbackResponse =
  | {
      schema_version: 1
      request_id: string
      lease_id: string
      ok: true
      credential_encoding: "canonical-json-utf8-base64url-nopad"
      credential_json_base64url: string
      expires_unix_ms: number
      uses_remaining: 1
      request_sha256: string
    }
  | {
      schema_version: 1
      request_id: string
      lease_id: string
      ok: false
      error: { code: string; safe_message: string; retryable: boolean }
      request_sha256: string
    }

const HEX32 = /^[0-9a-f]{32}$/
const HEX64 = /^[0-9a-f]{64}$/
const OPERATION = /^[a-z0-9_.:-]{1,128}$/
const FORBIDDEN = new Set(["credential", "password", "secret", "raw_path", "cwd"])

export function isNativeOAuthCredential(value: unknown): value is NativeOAuthCredential {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const auth = value as Record<string, unknown>
  const token = (value: unknown) => typeof value === "string" && /^[\x21-\x7e]{1,16384}$/.test(value)
  return Object.keys(auth).every((key) => ["type", "access", "refresh", "expires", "accountId"].includes(key)) &&
    auth.type === "oauth" && token(auth.access) && token(auth.refresh) &&
    typeof auth.expires === "number" && Number.isSafeInteger(auth.expires) && auth.expires >= 0 &&
    (auth.accountId === undefined || typeof auth.accountId === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(auth.accountId))
}

export function isNativeOAuthRefreshLease(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value)
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`
  }
  return JSON.stringify(value)
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex")
}

export function credentialCallbackBindingHash(binding: Readonly<{
  schema_version: 1
  registration_id: string
  callback_endpoint: string
  callback_nonce: string
  owner_subject_id: string
  runtime_id: string
  runtime_epoch: string
  runtime_generation: number
  driver_pid: number
  driver_start_token: string
}>): string {
  return sha256(canonical(binding))
}

export function credentialIngressHash(proof: Readonly<Record<string, unknown>>): string {
  return sha256(canonical(proof))
}

export function unsignedCredentialCallbackRequest(request: Omit<CredentialCallbackRequest, "request_sha256">): Record<string, unknown> {
  const { schema_version, ...rest } = request
  return { schema_version, ...rest }
}

export function credentialCallbackRequestHash(request: Omit<CredentialCallbackRequest, "request_sha256">): string {
  return sha256(canonical(unsignedCredentialCallbackRequest(request)))
}

export function encodeCredentialCallbackRequest(request: Omit<CredentialCallbackRequest, "request_sha256">): CredentialCallbackRequest {
  if (request.schema_version !== 1 || !HEX32.test(request.request_id) || !HEX32.test(request.runtime_epoch) || !OPERATION.test(request.operation)) {
    throw new Error("malformed credential callback request")
  }
  if (!Number.isSafeInteger(request.runtime_generation) || request.runtime_generation < 0 || !Number.isSafeInteger(request.driver_pid) || request.driver_pid < 1) {
    throw new Error("malformed credential callback request")
  }
  if (![request.lease_id, request.owner_subject_id, request.runtime_id, request.driver_start_token].every((value) => typeof value === "string" && value.length > 0 && value.length <= 128)) {
    throw new Error("malformed credential callback request")
  }
  if (request.ingress_sha256 !== undefined && !HEX64.test(request.ingress_sha256)) throw new Error("invalid credential ingress hash")
  const fallback = request.operation === "provider.cross_model.primary_terminal"
  if (fallback !== (request.fallback_attempt_id !== undefined) || (fallback &&
    (!request.ingress_sha256 || typeof request.fallback_attempt_id !== "string" || !HEX64.test(request.fallback_attempt_id)))) {
    throw new Error("invalid provider attempt binding")
  }
  if (request.tool_result_id !== undefined && (!request.ingress_sha256 ||
    !["provider.http.file_read_continue", "provider.http.question_continue", "provider.http.host_tool_continue", "provider.oauth.tool_continue", "tool.chat.invoke"].includes(request.operation) ||
    !/^(?:[0-9a-f]{32}|que_[A-Za-z0-9]{1,64})$/.test(request.tool_result_id))) throw new Error("invalid tool result binding")
  const tool = request.operation === "tool.chat.invoke"
  if (tool !== (request.tool_name !== undefined || request.tool_arguments !== undefined) || (tool && (
    typeof request.tool_name !== "string" || !/^[a-z_]{1,64}$/.test(request.tool_name) ||
    typeof request.tool_arguments !== "string" || Buffer.byteLength(request.tool_arguments) > 16 * 1024 ||
    !request.tool_result_id || !HEX32.test(request.tool_result_id)))) throw new Error("invalid Chat tool invocation")
  const history = request.operation === "history.native.publish" || request.operation === "history.native.query"
  if (history !== (request.history_payload !== undefined) || (history && (!request.ingress_sha256 ||
    typeof request.history_payload !== "string" || Buffer.byteLength(request.history_payload) > 16 * 1024))) {
    throw new Error("invalid History source publication")
  }
  const skill = request.operation === "skill.native.use"
  if (skill !== (request.skill_payload !== undefined) || (skill && (!request.ingress_sha256 ||
    typeof request.skill_payload !== "string" || !request.skill_payload || Buffer.byteLength(request.skill_payload) > 16 * 1024))) {
    throw new Error("invalid installed skill request")
  }
  const continueO08 = request.operation === "provider.http.o08_continue" || request.operation === "provider.oauth.o08_continue"
  const o08 = request.operation === "tool.chat.o08" || continueO08
  if (o08 !== (request.o08_method !== undefined || request.o08_payload !== undefined) || (o08 && (
    !request.ingress_sha256 || (continueO08 ? request.o08_method !== "continue" :
      (request.o08_method !== "admit" && request.o08_method !== "invoke" && request.o08_method !== "status" && request.o08_method !== "settle" &&
       request.o08_method !== "actor_register" && request.o08_method !== "actor_retire" && request.o08_method !== "optional_question" &&
       request.o08_method !== "gcf" && request.o08_method !== "memory" &&
       request.o08_method !== "workflow_snapshot" && request.o08_method !== "checkpoint_register")) ||
    typeof request.o08_payload !== "string" || Buffer.byteLength(request.o08_payload) > 16 * 1024))) {
    throw new Error("invalid Chat tool authority call")
  }
  const guarded = request.operation === "provider.oauth.guarded_wire" || request.operation === "provider.http.guarded_recall" || request.operation === "provider.context.admitted" || continueO08
  if (guarded !== (request.body_sha256 !== undefined) || (guarded && (!request.ingress_sha256 || !HEX64.test(request.body_sha256!)))) {
    throw new Error("invalid guarded context callback binding")
  }
  const revision = request.credential_revision !== undefined
  const lease = request.refresh_lease_id !== undefined
  const refresh = request.refresh_credential !== undefined
  if (request.credential_revision !== undefined && (!Number.isSafeInteger(request.credential_revision) ||
    request.credential_revision < 1 || request.credential_revision > 2_147_483_647)) throw new Error("invalid OAuth credential revision")
  if (lease && !isNativeOAuthRefreshLease(request.refresh_lease_id)) throw new Error("invalid OAuth refresh lease")
  if (refresh && !isNativeOAuthCredential(request.refresh_credential)) throw new Error("invalid OAuth refresh credential")
  if (request.operation.startsWith("provider.oauth.")) {
    const valid = request.ingress_sha256 && (
      request.operation === "provider.oauth.begin" && !revision && !lease && !refresh ||
      ["provider.oauth.refresh.acquire", "provider.oauth.dispatch", "provider.oauth.guarded_wire"].includes(request.operation) && revision && !lease && !refresh ||
      request.operation === "provider.oauth.tool_continue" && revision && !!request.tool_result_id && !lease && !refresh ||
      request.operation === "provider.oauth.o08_continue" && revision && !lease && !refresh ||
      ["provider.oauth.refresh.renew", "provider.oauth.refresh.abort"].includes(request.operation) && revision && lease && !refresh ||
      request.operation === "provider.oauth.refresh.commit" && revision && lease && refresh
    )
    if (!valid) throw new Error("invalid OAuth credential operation")
  } else if (revision || lease || refresh) throw new Error("invalid credential callback authorization")
  return { ...request, request_sha256: credentialCallbackRequestHash(request) }
}

export function parseCredentialCallbackRequest(value: unknown): CredentialCallbackRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("malformed credential callback request")
  const object = value as Record<string, unknown>
  const allowed = new Set([
    "schema_version", "request_id", "lease_id", "owner_subject_id", "runtime_id", "runtime_epoch",
    "runtime_generation", "driver_pid", "driver_start_token", "operation", "request_sha256", "ingress_sha256", "body_sha256", "tool_result_id", "tool_name", "tool_arguments",
    "refresh_lease_id", "credential_revision", "refresh_credential",
    "o08_method", "o08_payload", "history_payload", "skill_payload",
  ])
  if (Object.keys(object).some((key) => !allowed.has(key))) throw new Error("unknown credential callback field")
  if (typeof object.request_sha256 !== "string" || !HEX64.test(object.request_sha256)) throw new Error("invalid credential request hash")
  const request = encodeCredentialCallbackRequest({
    schema_version: object.schema_version as 1,
    request_id: object.request_id as string,
    lease_id: object.lease_id as string,
    owner_subject_id: object.owner_subject_id as string,
    runtime_id: object.runtime_id as string,
    runtime_epoch: object.runtime_epoch as string,
    runtime_generation: object.runtime_generation as number,
    driver_pid: object.driver_pid as number,
    driver_start_token: object.driver_start_token as string,
    operation: object.operation as string,
    ...(Object.hasOwn(object, "body_sha256") ? { body_sha256: object.body_sha256 as string } : {}),
    ...(Object.hasOwn(object, "tool_result_id") ? { tool_result_id: object.tool_result_id as string } : {}),
    ...(Object.hasOwn(object, "tool_name") ? { tool_name: object.tool_name as string } : {}),
    ...(Object.hasOwn(object, "tool_arguments") ? { tool_arguments: object.tool_arguments as string } : {}),
    ...(Object.hasOwn(object, "o08_method") ? { o08_method: object.o08_method as NativeO08Operation["o08_method"] } : {}),
    ...(Object.hasOwn(object, "o08_payload") ? { o08_payload: object.o08_payload as string } : {}),
    ...(Object.hasOwn(object, "history_payload") ? { history_payload: object.history_payload as string } : {}),
    ...(Object.hasOwn(object, "skill_payload") ? { skill_payload: object.skill_payload as string } : {}),
    ...(Object.hasOwn(object, "ingress_sha256") ? { ingress_sha256: object.ingress_sha256 as string } : {}),
    ...(Object.hasOwn(object, "refresh_lease_id") ? { refresh_lease_id: object.refresh_lease_id as string } : {}),
    ...(Object.hasOwn(object, "credential_revision") ? { credential_revision: object.credential_revision as number } : {}),
    ...(Object.hasOwn(object, "refresh_credential") ? { refresh_credential: object.refresh_credential as NativeOAuthCredential } : {}),
  })
  if (request.request_sha256 !== object.request_sha256) throw new Error("credential callback request hash mismatch")
  return request
}

export function parseCredentialCallbackResponse(value: unknown, maxEncodedBytes = 64000): CredentialCallbackResponse {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("malformed credential callback response")
  const object = value as Record<string, unknown>
  if (object.schema_version !== 1 || typeof object.request_id !== "string" || !HEX32.test(object.request_id) || typeof object.lease_id !== "string" || object.lease_id.length === 0 || object.lease_id.length > 128 || typeof object.request_sha256 !== "string" || !HEX64.test(object.request_sha256)) {
    throw new Error("malformed credential callback response")
  }
  if (object.ok === true) {
    const allowed = new Set(["schema_version", "request_id", "lease_id", "ok", "credential_encoding", "credential_json_base64url", "expires_unix_ms", "uses_remaining", "request_sha256"])
    if (Object.keys(object).some((key) => !allowed.has(key)) || object.credential_encoding !== "canonical-json-utf8-base64url-nopad" || typeof object.credential_json_base64url !== "string" || object.credential_json_base64url.length > maxEncodedBytes || !/^[A-Za-z0-9_-]+$/.test(object.credential_json_base64url) || object.uses_remaining !== 1 || typeof object.expires_unix_ms !== "number" || !Number.isSafeInteger(object.expires_unix_ms) || object.expires_unix_ms < 0) {
      throw new Error("malformed credential callback success")
    }
    return object as unknown as CredentialCallbackResponse
  }
  const allowed = new Set(["schema_version", "request_id", "lease_id", "ok", "error", "request_sha256"])
  if (Object.keys(object).some((key) => !allowed.has(key)) || object.ok !== false || !object.error || typeof object.error !== "object" || Array.isArray(object.error)) throw new Error("malformed credential callback error")
  const error = object.error as Record<string, unknown>
  if (Object.keys(error).some((key) => !["code", "safe_message", "retryable"].includes(key)) || typeof error.code !== "string" || !/^[a-z0-9_]{1,64}$/.test(error.code) || typeof error.safe_message !== "string" || error.safe_message.length === 0 || error.safe_message.length > 256 || typeof error.retryable !== "boolean") throw new Error("malformed credential callback error")
  return object as unknown as CredentialCallbackResponse
}

export function containsForbiddenCredentialField(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsForbiddenCredentialField)
  if (!value || typeof value !== "object") return false
  return Object.entries(value as Record<string, unknown>).some(([key, child]) => FORBIDDEN.has(key) || containsForbiddenCredentialField(child))
}
