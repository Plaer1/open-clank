"""Per-owner permission mode: manual / yolo / auto (QOL-pass slice 5).

manual — current behavior: sensitive actions raise an interactive approval
         card and questions reach the user.
yolo   — permission requests auto-approve with once semantics (no durable
         grant is written; audit records still stand); the agent may still
         ask the user questions.
auto   — permission requests auto-approve. Interactive chats can ask
         for clarification in every permission mode.

The mode never widens scope: non-admin ceilings, incognito caps,
fail_on_interaction workloads, and durable-grant matching are all consulted
first and stay authoritative.
"""

from __future__ import annotations

import logging
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger(__name__)

MODES = ("manual", "yolo", "auto")
DEFAULT_MODE = "manual"
REVIEW_KEY = "permission_review"
REVIEW_VERSION = 1
REVIEW_CATEGORIES = {
    "file_list": "List files",
    "file_read": "Read files",
    "file_sensitive": "Read sensitive files",
    "file_create": "Create files",
    "file_edit": "Edit files",
    "file_overwrite": "Overwrite files",
    "file_move": "Move files",
    "file_delete": "Delete files",
    "shell_inspect": "Inspect through shell",
    "shell_execute": "Execute shell commands",
    "shell_input": "Send input to a running shell",
    "git_local": "Change local Git state",
    "git_remote": "Write to a Git remote",
    "desktop_observe": "Observe the desktop",
    "desktop_input": "Control the desktop",
    "elevation": "Elevate privileges",
    "credential_change": "Change credentials",
    "network_read": "Read from a network service",
    "network_send": "Send or change data on a network service",
    "mcp_call": "Call an MCP tool",
    "delegation": "Delegate to another actor",
}
HOST_REVIEW = ContextVar("verified_host_review_category", default=None)
DESKTOP_REVIEW_CATEGORIES = {
    "inspect_desktop": "desktop_observe",
    "capture_desktop": "desktop_observe",
    "control_desktop": "desktop_input",
}


def host_review_category(tool: str, args: dict) -> str | None:
    if tool in DESKTOP_REVIEW_CATEGORIES:
        return DESKTOP_REVIEW_CATEGORIES[tool]
    if tool == "manage_tokens":
        return None if args.get("action") == "list" else "credential_change"
    if tool.startswith("mcp__"):
        return "mcp_call"
    if tool in {"read_file", "read"}:
        path = args.get("path") or args.get("file_path") or args.get("filepath")
        if type(path) is str and sensitive_file_path(path):
            return "file_sensitive"
        return "file_read"
    if tool in {"ls", "list", "glob"}:
        return "file_list"
    if tool in {"grep", "search_code"}:
        from src.openclank.routine_search import search_review_category
        return search_review_category(tool, args)
    if tool in {"actor", "delegate", "task", "workflow"}:
        return "delegation"
    if tool in {"api_call", "app_api"}:
        method = args.get("method")
        return "network_read" if isinstance(method, str) and method.upper() in {"GET", "HEAD"} else "network_send"
    if tool in {"web_search", "webfetch", "websearch", "browser_observe", "list_emails", "read_email",
                "list_email_accounts", "search_hf_models", "trigger_research"}:
        return "network_read"
    if tool in {"browser_control", "send_email", "reply_to_email", "archive_email", "delete_email",
                "unsubscribe_email", "bulk_email", "mark_email_read", "publish_file", "send_to_session",
                "manage_webhooks", "manage_mcp", "manage_endpoints"}:
        return "network_send"
    return None
ROUTINE_CATEGORIES = frozenset({
    "file_list", "file_read", "file_create", "file_edit", "shell_inspect",
})
SCOPED_CATEGORIES = frozenset(REVIEW_CATEGORIES) - {"elevation", "credential_change", "shell_input"}
ALLOW_CATEGORIES = SCOPED_CATEGORIES - {"desktop_input", "desktop_observe", "file_sensitive"}
REVIEW_RECIPES = {
    "MiMo": {"profile": "routine", "overrides": {}},
    "Codex": {"profile": "routine", "overrides": {"shell_execute": "ask", "git_remote": "ask", "network_send": "ask"}},
    "Claude": {"profile": "strict", "overrides": {"file_create": "allow", "file_edit": "allow"}},
    "AGY": {"profile": "routine", "overrides": {"shell_execute": "ask"}},
    "Coven": {"profile": "routine", "overrides": {"desktop_observe": "ask", "desktop_input": "ask", "delegation": "ask"}},
    "Jiminy": {"profile": "routine", "overrides": {"shell_inspect": "allow"}},
}


def sensitive_file_path(path: str) -> bool:
    parts = tuple(part.lower() for part in Path(path).parts)
    return any(part in {"authorized_keys", "known_hosts", "id_ecdsa", ".gitconfig", ".bashrc", ".bash_profile",
                        ".bash_logout", ".zshrc", ".zprofile", ".zshenv", ".profile", ".tcshrc", ".cshrc", ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".env", ".netrc", ".npmrc", ".pypirc",
                        "credentials", "credentials.json", "secrets.json", "id_rsa", "id_ed25519"}
               or part.startswith(".env.") or part.endswith((".pem", ".p12", ".key")) for part in parts)


def validate_review_preference(value: object) -> dict:
    if not isinstance(value, dict) or set(value) != {"version", "profile", "overrides"}:
        raise ValueError("Invalid permission review preference")
    version, profile, overrides = value["version"], value["profile"], value["overrides"]
    if type(version) is not int or version != REVIEW_VERSION or profile not in ("legacy", "routine", "strict"):
        raise ValueError("Unknown permission review version or profile")
    if not isinstance(overrides, dict) or (profile == "legacy" and overrides):
        raise ValueError("Invalid permission review overrides")
    for category, action in overrides.items():
        if category not in REVIEW_CATEGORIES or action not in ("ask", "deny", "allow", "scoped"):
            raise ValueError("Invalid permission review category or action")
        if ((action == "allow" and category not in ALLOW_CATEGORIES)
                or (action == "scoped" and category not in SCOPED_CATEGORIES)):
            raise ValueError("This category requires separate authority or review")
    return {"version": version, "profile": profile, "overrides": dict(overrides)}


def review_preference(prefs: dict, *, fresh_eligible: bool = False) -> dict:
    if REVIEW_KEY in prefs:
        return validate_review_preference(prefs[REVIEW_KEY])
    profile = "routine" if fresh_eligible and "permission_mode" not in prefs else "legacy"
    return {"version": REVIEW_VERSION, "profile": profile, "overrides": {}}


def legacy_mode(prefs: dict) -> str:
    mode = str(prefs.get("permission_mode") or DEFAULT_MODE).strip().lower()
    return mode if mode in MODES else DEFAULT_MODE


def permission_mode_for_owner(owner: object) -> str:
    """Read the owner's permission mode preference. Fails closed to manual."""
    owner_key = str(owner or "").strip()
    if not owner_key:
        return DEFAULT_MODE
    try:
        from routes.prefs_routes import _load_for_user

        prefs = _load_for_user(owner_key) or {}
    except Exception as exc:
        logger.warning("permission_mode: prefs unreadable for owner: %s", exc)
        return DEFAULT_MODE
    return legacy_mode(prefs)


def auto_approves(owner: object) -> bool:
    """yolo/auto: permission requests resolve immediately, once semantics."""
    return permission_mode_for_owner(owner) in ("yolo", "auto")


@dataclass(frozen=True)
class ReviewDecision:
    action: str
    reason: str
    code: str = ""

    def choices(self, workspace_id: str) -> tuple[str, ...]:
        if self.action != "scoped":
            return ("once", "reject")
        return ("once", "chat", "workspace", "always", "reject") if workspace_id else ("once", "chat", "always", "reject")


def _load_review(owner: str) -> tuple[dict, str]:
    from routes.prefs_routes import _load_for_user
    from src.openclank.operation_approvals import ReadOnlyAuthSnapshot, _authority_paths

    if owner:
        try:
            prefs = _load_for_user(owner)
            fresh_eligible = False
            if not prefs.keys() & {REVIEW_KEY, "permission_mode"}:
                try:
                    fresh_eligible = ReadOnlyAuthSnapshot(_authority_paths()[1]).routine_review_default(owner)
                except FileNotFoundError:
                    pass
            return review_preference(prefs, fresh_eligible=fresh_eligible), legacy_mode(prefs)
        except Exception as exc:
            logger.warning("permission review: preferences unavailable: %s", exc)
    return review_preference({}), DEFAULT_MODE


def evaluate_review(
    owner: str,
    categories: str | tuple[str, ...],
    *,
    legacy_prompt: bool,
    forced_review: bool = False,
    fail_on_interaction: bool = False,
    reusable_scope: bool = True,
    preferences: tuple[dict, str] | None = None,
) -> ReviewDecision:
    """Review an operation after its caller checks the governing authority."""
    review, mode = _load_review(owner) if preferences is None else preferences
    return _review_decision(review, mode, (categories,) if isinstance(categories, str) else categories,
        legacy_prompt=legacy_prompt, forced_review=forced_review,
        fail_on_interaction=fail_on_interaction, reusable_scope=reusable_scope)


def engine_review_rules(owner: str, *, fail_on_interaction: bool) -> dict[str, str]:
    """Export only restrictions across the managed ACP prompt boundary."""
    review, mode = _load_review(owner)
    if review["profile"] == "legacy":
        return {}
    actions = {category: _review_decision(review, mode, (category,), legacy_prompt=False,
        forced_review=False, fail_on_interaction=fail_on_interaction, reusable_scope=True).action
        for category in REVIEW_CATEGORIES}
    return {category: action for category, action in actions.items() if action in {"ask", "deny", "scoped"}}


def _review_decision(review, mode, categories, *, legacy_prompt, forced_review, fail_on_interaction, reusable_scope):
    profile, overrides = review["profile"], review["overrides"]

    if any(overrides.get(category) == "deny" for category in categories):
        return ReviewDecision("deny", "Blocked by your review settings.", "override-deny")
    if forced_review or any(c in {"elevation", "credential_change", "shell_input"} for c in categories):
        decision = ReviewDecision("ask", "This operation requires review.", "required-review")
    elif profile == "legacy":
        if not legacy_prompt:
            return ReviewDecision("allow", "Existing permission behavior allows this operation.", "legacy-allow")
        decision = ReviewDecision("scoped", "Existing permission behavior applies.", "legacy-review")
        # Automatic mode cannot supply missing OS-facing desktop consent.
        if (mode in ("yolo", "auto") and not fail_on_interaction
                and not any(c in DESKTOP_REVIEW_CATEGORIES.values() for c in categories)):
            decision = ReviewDecision("allow", "Your existing permission mode allows this operation once.", "legacy-auto")
    elif any(overrides.get(category) == "ask" for category in categories):
        decision = ReviewDecision("ask", "Your review settings require approval.", "override-ask")
    elif categories and all(
        (category in ALLOW_CATEGORIES and overrides.get(category) == "allow")
        or (profile == "routine" and category in ROUTINE_CATEGORIES and category not in overrides)
        for category in categories
    ):
        if any(overrides.get(c) == "allow" for c in categories):
            return ReviewDecision("allow", "Your review exception allows this operation.", "override-allow")
        return ReviewDecision("allow", "Your review profile allows this routine operation.", "routine-allow")
    elif profile == "strict" and (not categories or any(overrides.get(c) not in ("allow", "scoped") for c in categories)):
        decision = ReviewDecision("ask", "Your Strict profile requires approval.", "strict-review")
    elif any(overrides.get(c) == "scoped" for c in categories):
        decision = ReviewDecision("scoped", "Ask until a matching approval is saved.", "override-scoped")
    else:
        decision = ReviewDecision("scoped" if reusable_scope else "ask", "Your Routine profile requires approval for this operation.", "routine-review")
    if decision.action == "scoped" and not reusable_scope:
        decision = ReviewDecision("ask", decision.reason, decision.code)
    if fail_on_interaction and decision.action != "allow":
        return ReviewDecision("deny", "This run cannot ask for approval.", "interaction-unavailable")
    return decision
