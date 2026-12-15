import type { DriverCredentialCallback } from "@/openclank-runtime/credential-client"
import { isNativeOAuthCredential, isNativeOAuthRefreshLease } from "@/openclank-runtime/credential-callback"
import type { O08ToolReceipt } from "@/openclank-runtime/o08-tool-bridge"
import { refreshCodexOAuthCredential } from "@/plugin/codex"
import { refreshClaudeCredential } from "@/plugin/claude"

const REFRESH_SKEW_MS = 120_000
const REFRESH_TIMEOUT_MS = 5_000

function authorizedCredential(input: Readonly<Record<string, unknown>>, revision: number) {
  if (Object.keys(input).length !== 2 || input.credential_revision !== revision || !isNativeOAuthCredential(input.auth)) {
    throw new Error("Native provider returned an invalid OAuth revision")
  }
  return input.auth
}

export async function authorizeNativeOAuthDispatch(
  callback: DriverCredentialCallback,
  ingressID: string,
  proofHash: string,
  initialRevision: number,
  signal: AbortSignal,
  claude = false,
) {
  let revision = initialRevision
  let credential = authorizedCredential(await callback.oauth(ingressID, proofHash, { operation: "provider.oauth.begin" }, signal), revision)
  if (credential.expires <= Date.now() + REFRESH_SKEW_MS) {
    const lease = await callback.oauth(ingressID, proofHash, {
      operation: "provider.oauth.refresh.acquire", credential_revision: revision,
    }, signal)
    const id = lease.refresh_lease_id
    const expiry = lease.expires_unix_ms
    if (Object.keys(lease).length !== 2 || !isNativeOAuthRefreshLease(id) ||
      typeof expiry !== "number" || !Number.isSafeInteger(expiry)) throw new Error("Native provider refresh lease is invalid")
    let committed = false
    try {
      // Leave enough time for the issuer exchange and a bounded callback commit.
      if (expiry <= Date.now() + REFRESH_TIMEOUT_MS + 3_000) throw new Error("Native provider refresh lease expires too soon")
      const refreshSignal = AbortSignal.any([signal, AbortSignal.timeout(REFRESH_TIMEOUT_MS)])
      const next = claude ? { type: "oauth" as const, ...await refreshClaudeCredential({
        refresh: credential.refresh, accountId: credential.accountId, signal: refreshSignal, timeoutMs: REFRESH_TIMEOUT_MS,
      }) } : await refreshCodexOAuthCredential(credential, refreshSignal)
      if (!isNativeOAuthCredential(next) || next.expires <= Date.now()) throw new Error("Native provider issuer returned an invalid OAuth result")
      // Once the issuer rotates a token, try to persist it even if the turn was cancelled.
      const result = await callback.oauth(ingressID, proofHash, {
        operation: "provider.oauth.refresh.commit", refresh_lease_id: id, credential_revision: revision, refresh_credential: next,
      })
      credential = authorizedCredential(result, revision + 1)
      revision++
      committed = true
    } finally {
      if (!committed) await callback.oauth(ingressID, proofHash, {
        operation: "provider.oauth.refresh.abort", refresh_lease_id: id, credential_revision: revision,
      }).catch(() => {})
    }
  }
  const admission = await callback.oauth(ingressID, proofHash, { operation: "provider.oauth.dispatch", credential_revision: revision }, signal)
  if (Object.keys(admission).length !== 1 || admission.admitted !== true || credential.expires <= Date.now()) {
    throw new Error("Native provider OAuth dispatch is unavailable")
  }
  return { credential, revision }
}

export async function continueNativeOAuthDispatch(
  callback: DriverCredentialCallback, ingressID: string, proofHash: string,
  revision: number, result: string | { receipts: O08ToolReceipt[]; bodyHash: string }, signal: AbortSignal,
) {
  const request = typeof result === "string"
    ? { operation: "provider.oauth.tool_continue" as const, credential_revision: revision, tool_result_id: result }
    : { operation: "provider.oauth.o08_continue" as const, credential_revision: revision, o08_method: "continue" as const,
      o08_payload: JSON.stringify(result.receipts), body_sha256: result.bodyHash }
  const credential = authorizedCredential(await callback.oauth(ingressID, proofHash, request, signal), revision)
  if (credential.expires <= Date.now()) throw new Error("Native provider OAuth continuation is unavailable")
  return credential
}
