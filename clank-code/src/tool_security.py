"""Server-side tool safety policy."""

from __future__ import annotations

import logging
import os
from typing import Optional, Set

logger = logging.getLogger(__name__)


# Every tool exposed by the built-in email MCP server
# (mcp_servers/email_server.py). Single source of truth: the fence tags
# (TOOL_TAGS), bare-name dispatch (tool_execution), native-call mapping
# (tool_schemas), and the non-admin blocklist below all derive from this set,
# so a tool added to the email server can't become reachable under its bare
# name without also being blocked for non-admins.
BUILTIN_EMAIL_TOOLS = frozenset({
    "list_email_accounts",
    "list_emails",
    "read_email",
    "search_emails",
    "scan_email_unsubscribes",
    "unsubscribe_email",
    "send_email",
    "reply_to_email",
    "draft_email",
    "draft_email_reply",
    "ai_draft_email_reply",
    "archive_email",
    "delete_email",
    "mark_email_read",
    "bulk_email",
    "download_attachment",
})


# Tools regular/public users must not execute directly. These either expose
# server/runtime access, sensitive user data, external messaging, persistent
# state changes, or generic loopback/integration surfaces. All email tools are
# included (SECURITY.md: email/MCP capabilities are privileged admin
# functionality).
NON_ADMIN_BLOCKED_TOOLS = BUILTIN_EMAIL_TOOLS | {
    "bash",
    "python",
    "manage_bg_jobs",
    "read_file",
    "write_file",
    "edit_file",
    "apply_patch",
    "manage_files",
    "grep",
    "glob",
    "gcf_arguments",
    "ls",
    "get_workspace",
    "search_chats",
    "manage_skills",
    "manage_tasks",
    "manage_endpoints",
    "manage_mcp",
    "manage_rag",
    "manage_webhooks",
    "manage_tokens",
    "manage_documents",
    "manage_settings",
    "theme_emoji_assets",
    "api_call",
    "app_api",
    "resolve_contact",
    "manage_contact",
    "manage_calendar",
    "vault_search",
    "vault_get",
    "vault_unlock",
    "download_model",
    "serve_model",
    "serve_preset",
    "stop_served_model",
    "cancel_download",
    "adopt_served_model",
}

# These tools are safe to expose to a regular account only after the server has
# a persisted administrator-issued filesystem visibility projection.  The
# handlers themselves still ask the Rust service to authorize every path and
# capability; this set only controls advertisement/dispatch.  Keeping the
# names in one place prevents a future tool from accidentally taking the
# legacy host-path fallback for a non-admin user.
SCOPED_FILE_TOOLS = frozenset({
    "read_file",
    "write_file",
    "edit_file",
    "manage_files",
    "ls",
    "glob",
    "grep",
})

# Names used by the embedded OpenCode worker itself. They are intentionally
# separate from Odysseus's public tool aliases because the strict worker can
# otherwise receive a native alias even when the public name is disabled.
STRICT_NATIVE_MIMO_TOOLS = frozenset({
    "read", "write", "edit", "apply_patch", "patch", "grep", "glob", "ls",
    "external_directory", "bash", "shell", "view_image", "lsp",
    "notebook_edit", "multiedit", "read_state", "change_directory",
})


# Plan mode: the agent may investigate but must not mutate anything. Only these
# read-only/inspection tools stay enabled; everything else (writes, sends,
# manage_*, model serving, MCP, etc.) is blocked. Allowlist rather than blocklist
# so any newly added tool defaults to BLOCKED in plan mode — fail safe.
#
# bash/python are deliberately NOT here: the shell can mutate (write files, hit
# the network) and can't be constrained to read-only at the tool layer, so plan
# mode blocks it outright rather than relying on a prompt to keep it well-behaved.
# Code/file discovery is covered by the dedicated read-only tools below
# (read_file, grep, glob, ls) instead of freestyle shell.
PLAN_MODE_READONLY_TOOLS = {
    "search_code",
    "json_preview",
    "toon_preview",
    "gcf_preview",
    "read_file",
    "grep",
    "glob",
    "gcf_arguments",
    "ls",
    "get_workspace",
    "web_search",
    "web_fetch",
    "search_chats",
    "list_models",
    "list_sessions",
    # Read-only email tools. list_email_accounts must be here because the
    # bare/qualified alias gate in execute_tool_block works both ways: it has
    # a native function schema, so plan mode's schema-derived bare denylist
    # contains it — and without this allowlist entry that bare entry would
    # also block the qualified mcp__email__list_email_accounts call that the
    # MCP read-only filter deliberately allows.
    "list_email_accounts",
    "list_emails",
    "read_email",
    # Explicitly read-only rather than allowed-by-omission: this PR makes
    # every BUILTIN_EMAIL_TOOLS name fence-taggable, so each one must be
    # classified — see the plan-mode partition test in
    # tests/test_email_registry_sync.py.
    "search_emails",
    "scan_email_unsubscribes",
    "list_served_models",
    "list_downloads",
    "list_cached_models",
    "search_hf_models",
    "list_serve_presets",
    "list_cookbook_servers",
    "resolve_contact",
    "chat_with_model",
    "ask_teacher",
    "read_copal",
    "browser_status",
    "browser_observe",
}


# Compare is an evaluation lane, so it gets a deliberately smaller positive
# authority than Plan. Unknown built-ins and every MCP tool stay denied unless
# they are added here after a server-side read-only audit.
COMPARE_READONLY_TOOLS = frozenset({
    "read_file",
    "grep",
    "glob",
    "gcf_arguments",
    "ls",
    "get_workspace",
    "web_search",
    "web_fetch",
    "list_models",
    "read_copal",
})


# The agent's tool gate is a DENYLIST: execute_tool_block blocks any tool whose
# name is in `disabled_tools`. Plan mode's policy is the opposite — an allowlist
# (PLAN_MODE_READONLY_TOOLS). To apply an allowlist through a denylist, plan mode
# returns the inverse: every known tool name minus the allowlist.
#
# Known tool names come from FUNCTION_TOOL_SCHEMAS, but that source is imperfect:
# some tools are only XML-invocable (e.g. manage_notes, generate_image) and never
# appear there, and the import can fail outright. Either gap would drop a mutating
# tool from the subtraction and silently leave it enabled. This set is the static
# backstop for both: union it in so known mutators are always subtracted, and so a
# failed import still blocks them (fail closed, never open). Only mutators belong
# here — read-only tools are covered by the allowlist. Keep in sync when adding
# new mutating tools.
_PLAN_MODE_KNOWN_MUTATORS = {
    "write_file", "edit_file", "apply_patch", "manage_files", "todowrite",
    "create_document", "edit_document", "update_document",
    "publish_file", "shared_text",
    "suggest_document", "manage_documents", "create_session", "manage_session",
    "send_to_session", "pipeline", "manage_memory", "manage_rag", "manage_skills", "workflow_artifact",
    "manage_tasks", "manage_notes", "manage_endpoints", "manage_mcp",
    "manage_webhooks", "manage_tokens", "manage_settings", "theme_emoji_assets", "manage_contact",
    "manage_copal",
    "manage_calendar", "api_call", "app_api", "ui_control",
    "send_email", "reply_to_email", "bulk_email", "delete_email",
    "archive_email", "mark_email_read", "unsubscribe_email",
    # The draft tools create documents and download_attachment writes to
    # disk — mutating. They have no native schemas (yet), so without these
    # static entries plan-mode safety for their bare fence tags would depend
    # entirely on the MCP read-only inventory being present and current.
    "draft_email", "draft_email_reply", "ai_draft_email_reply",
    "download_attachment",
    "download_model", "serve_model",
    "stop_served_model", "cancel_download", "adopt_served_model", "serve_preset",
    "generate_image", "edit_image", "trigger_research", "manage_research",
    # Shell is never read-only-safe; block it explicitly so it stays out of plan
    # mode even if the schema list fails to load.
    "bash", "python",
    # Controls shell processes (kill); plan mode can't run bash anyway.
    "manage_bg_jobs",
}


def plan_mode_disabled_tools() -> Set[str]:
    """Tool names to add to the denylist in plan mode.

    Plan mode allows PLAN_MODE_READONLY_TOOLS and the bounded workflow-artifact
    exception below. The gate is a denylist, so return the inverse: every known tool name minus the allowlist. Known names
    come from the function-tool schemas, backstopped by _PLAN_MODE_KNOWN_MUTATORS
    (see above) so XML-only tools and a failed schema import can't leave a mutator
    enabled. MCP tools are handled separately — the loop drops the MCP manager
    entirely in plan mode."""
    try:
        # agent_tools / tool_parsing / tool_schemas form a mutually-circular
        # cluster that only resolves cleanly when entered via agent_tools.
        # Import it first so the lazy schema import works even from a cold
        # import (e.g. tests) — not just after the app has wired everything up.
        import src.agent_tools  # noqa: F401
        from src.tool_schemas import FUNCTION_TOOL_SCHEMAS

        all_names = {
            (t.get("function") or {}).get("name")
            for t in FUNCTION_TOOL_SCHEMAS
        }
        all_names.discard(None)
    except Exception as exc:
        logger.warning("Unable to load tool schemas for plan-mode gating: %s", exc)
        all_names = set()
    # Subtract the allowlist from all known tool names (schema-derived plus the
    # static mutator backstop). Fail closed: if the schema import failed above,
    # the backstop alone still blocks known mutators.
    # This first-party tool can mutate only its admitted Clanker workflow
    # artifact set through Files/History, so drafts may precede approval.
    # Generic filesystem and product mutators remain denied in plan mode.
    return (all_names | _PLAN_MODE_KNOWN_MUTATORS) - PLAN_MODE_READONLY_TOOLS - {"workflow_artifact"}


def chat_mode_disabled_tools() -> Set[str]:
    """Tool names to deny in chat mode.

    Chat mode is plan mode's read-only surface without the plan machinery:
    same read-only tools and operation-gated workflow name as plan mode,
    but no PLAN_MODE_DIRECTIVE and no plan files are involved. The workflow
    Host callback refuses mutations in chat mode.
    Kept as a separate named entry point so the two modes can diverge without
    another route-level edit.
    """
    # workflow_artifact is operation-gated by its Host callback: chat may
    # read or reconcile status, while writes remain unavailable in chat.
    return plan_mode_disabled_tools()


def compare_mode_disabled_tools() -> Set[str]:
    """Return the denylist complement for the server-owned Compare allowlist."""
    try:
        import src.agent_tools  # noqa: F401
        from src.tool_schemas import FUNCTION_TOOL_SCHEMAS

        all_names = {
            (tool.get("function") or {}).get("name")
            for tool in FUNCTION_TOOL_SCHEMAS
        }
        all_names.discard(None)
    except Exception as exc:
        logger.warning("Unable to load tool schemas for Compare gating: %s", exc)
        all_names = set()
    return (all_names | _PLAN_MODE_KNOWN_MUTATORS) - COMPARE_READONLY_TOOLS


def email_tool_policy_names(tool_name: str) -> frozenset:
    """All policy-equivalent spellings of a tool name.

    A bare built-in email tool name and its MCP-qualified mcp__email__<name>
    form dispatch to the same email server tool, but policy sources spell
    them either way — plan mode and the MCP settings toggle write qualified
    names into denylists, chat-level toggles write bare ones. Every gate must
    match against the full alias set, or a call in one spelling slips past a
    denylist entry written in the other. RAG administration also accepts
    its historical qualified spelling.
    """
    if tool_name in {"manage_rag", "mcp__rag__manage_rag"}:
        return frozenset(("manage_rag", "mcp__rag__manage_rag"))
    if not isinstance(tool_name, str):
        return frozenset((tool_name,))
    if tool_name in BUILTIN_EMAIL_TOOLS:
        return frozenset((tool_name, f"mcp__email__{tool_name}"))
    if tool_name.startswith("mcp__email__"):
        bare = tool_name[len("mcp__email__"):]
        if bare in BUILTIN_EMAIL_TOOLS:
            return frozenset((tool_name, bare))
    return frozenset((tool_name,))


def is_public_blocked_tool(tool_name: Optional[str]) -> bool:
    """Return True when a non-admin/public user must not execute this tool.

    This is a security gate, so it fails CLOSED: a malformed non-string tool
    name can't be matched against the blocklist or the ``mcp__`` namespace, so
    it is treated as blocked rather than silently allowed through. ``None`` /
    empty string means there is no tool to gate.
    """
    if tool_name is None or tool_name == "":
        return False
    if not isinstance(tool_name, str):
        return True
    return tool_name in NON_ADMIN_BLOCKED_TOOLS or tool_name.startswith("mcp__")


def non_admin_filesystem_scope_available(owner: Optional[str]) -> bool:
    """Return whether *owner* has a server-issued file visibility scope.

    A registry file alone is not enough: an empty or disabled assignment must
    leave the user with no file tools advertised.  This check is deliberately
    conservative and is only an admission hint; the Rust service rechecks the
    immutable scope, root state, path, and capability for every operation.
    """
    if not owner or owner_is_admin_or_single_user(owner):
        return False
    try:
        from src.openclank.filesystem_registry import FilesystemRootRegistry

        registry_path = os.environ.get("OPEN_CLANK_FILES_REGISTRY")
        registry = (
            FilesystemRootRegistry(registry_path)
            if registry_path
            else FilesystemRootRegistry()
        )
        scope = registry.app_scope(str(owner), is_admin=False)
        return bool(scope.get("visible_root_ids"))
    except Exception as exc:
        logger.warning("Unable to evaluate non-admin filesystem scope: %s", exc)
        return False


def is_scoped_file_tool_allowed(tool_name: Optional[str], owner: Optional[str]) -> bool:
    """Whether a non-admin may reach a Rust-scoped file tool this turn."""
    return (
        isinstance(tool_name, str)
        and tool_name in SCOPED_FILE_TOOLS
        and non_admin_filesystem_scope_available(owner)
    )


def _owner_authority(owner: Optional[str]):
    """Read the current identity snapshot for a named, configured account."""
    if not owner or not str(owner).strip():
        return None
    try:
        from core.auth import is_reserved_username
        from src.constants import AUTH_FILE
        from src.openclank.operation_approvals import ReadOnlyAuthSnapshot

        username = str(owner).strip().lower()
        auth_path = os.environ.get("OPEN_CLANK_AUTHORITY_AUTH_PATH") or AUTH_FILE
        if is_reserved_username(username) or not os.path.isabs(auth_path):
            return None
        auth = ReadOnlyAuthSnapshot(auth_path)
        return auth if auth.account_id(username) else None
    except Exception as exc:
        logger.warning("Unable to evaluate owner admin status: %s", exc)
        return None


def owner_is_admin_or_single_user(owner: Optional[str]) -> bool:
    auth = _owner_authority(owner)
    return bool(auth and auth.is_admin(owner))


def owner_regular_agent_enabled(owner: Optional[str]) -> bool:
    auth = _owner_authority(owner)
    return bool(auth and auth.regular_agent_enabled(owner))


def blocked_tools_for_owner(owner: Optional[str]) -> Set[str]:
    """Tools to hide/disable for this owner under public-user policy."""
    if owner_is_admin_or_single_user(owner):
        return set()
    blocked = set(NON_ADMIN_BLOCKED_TOOLS)
    if owner_regular_agent_enabled(owner):
        blocked.discard("bash")
        blocked.discard("python")
    if non_admin_filesystem_scope_available(owner):
        blocked.difference_update(SCOPED_FILE_TOOLS)
    return blocked


def brokered_agent_file_tools(owner: Optional[str], active_workspace: Optional[str] = None, *, workspace_id: str = "", chat_id: str = "") -> Set[str]:
    """Return the file tools backed by this turn's Rust AgentScope.

    This is an advertisement/dispatch projection, not the authority check.
    Every operation is still re-authorized by ``odysseus-files``.  Deriving the
    set here keeps the strict worker honest: it only sees the private lifetools
    adapters that the current owner/workspace can actually exercise, while its
    direct OS file/search tools remain disabled below.
    """
    normalized_owner = str(owner or "").strip()
    if not normalized_owner:
        return set()
    try:
        from src.openclank.filesystem_registry import FilesystemRootRegistry

        configured = os.environ.get("OPEN_CLANK_FILES_REGISTRY")
        registry = FilesystemRootRegistry(configured) if configured else FilesystemRootRegistry()
        is_admin = owner_is_admin_or_single_user(normalized_owner)
        visibility = None if is_admin else registry.visibility_for_subject(normalized_owner)
        scope = registry.agent_scope(
            normalized_owner,
            str(active_workspace or "").strip() or None,
            app_visibility=visibility,
            workspace_id=workspace_id, chat_id=chat_id, workspace_focus=bool(chat_id),
        )
        root_capabilities = {
            str(root_id): set(map(str, capabilities or ()))
            for root_id, capabilities in (scope.get("root_capabilities") or {}).items()
        }
        if not root_capabilities:
            return set()
        approved_ids = set(map(str, scope.get("approved_root_ids") or ()))
        roots = {
            str(root.get("id")): root
            for root in registry.list(normalized_owner)
            if str(root.get("id")) in approved_ids
        }
        roots.update(scope.get("full_agent_roots") or {})
        allowed: Set[str] = set()
        if any("read" in capabilities for capabilities in root_capabilities.values()):
            allowed.add("read_file")
        if any(
            "read" in root_capabilities.get(root_id, set())
            and root.get("kind") == "recursive_directory"
            for root_id, root in roots.items()
        ):
            allowed.update({"ls", "glob", "grep"})
        # The current conflict-safe write/edit adapters read a snapshot before
        # mutation. Do not advertise them for a write-only binding and then
        # fail mysteriously on their first read.
        if any(
            {"read", "write"}.issubset(capabilities)
            for capabilities in root_capabilities.values()
        ):
            allowed.update({"write_file", "edit_file", "manage_files"})
        return allowed
    except Exception as exc:
        logger.warning("Unable to project brokered Agent file tools: %s", exc)
        return set()


def strict_native_agent_tools_blocked(owner: Optional[str]) -> Set[str]:
    """Return direct worker tools that never cross the strict Agent boundary.

    OpenCode's native file/search/process implementations operate on the child
    process OS view without the server's scope/approval projection, so the
    native aliases stay disabled; authorized operations are exposed through the
    brokered public tools. Process execution itself is NOT blocked here — per
    the 2026-08-14 owner security-model ruling, confinement is the OS boundary
    and model-directed processes are admitted through the approval gates.
    Explicit user-directed terminal routes remain separate principals.
    """
    del owner  # retained for the stable caller API
    return set(STRICT_NATIVE_MIMO_TOOLS)


def unavailable_strict_agent_tools(
    owner: Optional[str], active_workspace: Optional[str] = None, *, workspace_id: str = "", chat_id: str = "",
) -> Set[str]:
    """Return public tool names unavailable to one strict Agent turn.

    Native OpenCode aliases are intentionally absent: several of them share
    names with the public brokered tools (``grep``, ``glob``, ``ls``). The ACP
    policy layer disables every native alias structurally, then enables only
    the corresponding ``lifetools_*`` name when this public projection allows
    it. Process tools (``bash``/``python``/``manage_bg_jobs``) are available;
    destructive commands still pass through interactive approval.
    """
    brokered = brokered_agent_file_tools(owner, active_workspace, workspace_id=workspace_id, chat_id=chat_id)
    return set(SCOPED_FILE_TOOLS) - brokered
