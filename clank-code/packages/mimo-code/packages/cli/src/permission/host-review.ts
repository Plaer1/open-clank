type HostAction = "ask" | "scoped" | "deny"
export type HostReview = Readonly<Record<string, HostAction>>
let lookup: (sessionID: string) => HostReview | undefined = () => undefined

export function installHostReviewLookup(resolve: typeof lookup): void {
  lookup = resolve
}

export function currentHostReview(sessionID: string, parentID?: string, actor?: HostReview): HostReview | undefined {
  const parent = parentID ? lookup(parentID) : undefined
  const current = lookup(sessionID)
  if (!parent && !current) return actor
  const rules: Record<string, HostAction> = Object.create(null)
  for (const authority of [actor, parent, current]) {
    for (const [category, action] of Object.entries(authority ?? {})) {
      if (rules[category] !== "deny" && (action !== "scoped" || !rules[category])) rules[category] = action
    }
  }
  return rules
}

export function parseHostReview(value: unknown): HostReview | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  const rules: Record<string, HostAction> = Object.create(null)
  for (const [category, action] of Object.entries(value)) {
    if (!/^[a-z_]{1,32}$/.test(category) || (action !== "ask" && action !== "scoped" && action !== "deny")) return
    rules[category] = action
  }
  return Object.keys(rules).length ? Object.freeze(rules) : undefined
}

const networkRead = new Set(["webfetch", "websearch", "web_search", "browser_observe", "read_email", "list_emails", "trigger_research"])
const networkSend = new Set(["api_call", "app_api", "browser_control", "send_email", "reply_to_email",
  "archive_email", "delete_email", "bulk_email", "unsubscribe_email", "publish_file", "send_to_session",
  "manage_mcp", "manage_tokens", "manage_webhooks"])
const mcp = /^mcp(?:__|_|:)/
const sensitive = /(?:^|[\\/])(?:\.ssh|\.aws|\.kube|\.gnupg|\.env(?:\.[^\\/]*)?|\.netrc|\.npmrc|credentials(?:\.json)?)(?:$|[\\/])|\.(?:pem|p12|key)$/i

export function hostReviewAction(
  rules: HostReview | undefined,
  permission: string,
  patterns: readonly string[],
  metadata?: Readonly<Record<string, unknown>>,
): { action: HostAction; category: string } | undefined {
  if (!rules) return
  const categories: string[] = []
  const firstParty = permission.startsWith("lifetools_")
    ? [...networkRead, ...networkSend, "read_file", "ls", "grep", "glob", "edit_file", "write_file"]
        .find((name) => permission.endsWith(`_${name}`))
    : permission
  const name = firstParty ?? permission
  if (/^lifetools_.+_(inspect|capture)_desktop$/.test(permission)) categories.push("desktop_observe")
  else if (/^lifetools_.+_control_desktop$/.test(permission)) categories.push("desktop_input")
  else if (name === "read" || name === "read_file") {
    categories.push(patterns.some((value) => sensitive.test(value)) ? "file_sensitive" : "file_read")
  } else if (name === "ls" || name === "list" || name === "glob") categories.push("file_list")
  else if (name === "grep" || name === "search_code") categories.push("file_sensitive")
  else if (name === "edit" || name === "edit_file") categories.push(metadata?.openclankTool === "write" ? "file_overwrite" : "file_edit")
  else if (name === "write" || name === "write_file") categories.push("file_overwrite")
  else if (name === "bash" || name === "bash_destructive") categories.push("shell_execute")
  else if (name === "bash_delete") categories.push("shell_execute", "file_delete")
  else if (name === "actor" || name === "task" || name === "workflow") categories.push("delegation")
  else if (networkRead.has(name)) categories.push("network_read")
  else if (networkSend.has(name)) categories.push(
    (name === "api_call" || name === "app_api") && (metadata?.method === "GET" || metadata?.method === "HEAD")
      ? "network_read" : "network_send",
  )
  else if (metadata?.openclankMcp === true || mcp.test(name)) categories.push("mcp_call")
  for (const action of ["deny", "ask", "scoped"] as const) {
    const category = categories.find((item) => rules[item] === action)
    if (category) return { action, category }
  }
}
