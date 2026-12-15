import type { Auth } from "@/auth"

export const ANTHROPIC_WORKSPACE_HEADER = "anthropic-workspace-id"

export function anthropicApiWorkspace(
  route: { familyID: string; adapterID: string; billingLane: string },
  credential: Auth.Info | undefined,
  baseURL: unknown,
): string | undefined {
  if (route.familyID !== "anthropic" || route.adapterID !== "anthropic-messages" ||
      route.billingLane !== "metered_api" || credential?.type !== "api") return
  if (baseURL != null && (typeof baseURL !== "string" ||
      !/^https:\/\/api\.anthropic\.com(?:\/v1)?\/?$/.test(baseURL))) return
  const workspace = credential.metadata?.anthropic_workspace_id
  if (workspace === undefined) return
  if (!/^wrkspc_[a-zA-Z0-9]{1,128}$/.test(workspace)) throw new Error("Invalid Anthropic workspace ID")
  return workspace
}
