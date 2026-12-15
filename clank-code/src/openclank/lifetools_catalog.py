"""Names and schemas exposed by the authenticated first-party lifetools bridge."""

import hashlib

from src.memery_provider import BROKER_MEMORY_TOOLS
from src.tool_schemas import FUNCTION_TOOL_SCHEMAS, OPENTHESIUS_BRIDGE_EXCLUDED_TOOLS


LIFETOOL_EXCLUSIONS = OPENTHESIUS_BRIDGE_EXCLUDED_TOOLS | {
    "web_search", "manage_rag", "web_fetch", "ask_user", "update_plan", "manage_memory", "recall_memory",
} | set(BROKER_MEMORY_TOOLS)


def lifetools_server_name(owner, session_id, workspace, authority_workspace_id, copal_workspace):
    key = f"{owner}\0{session_id}\0{workspace}\0{authority_workspace_id}\0{copal_workspace}"
    return f"lifetools_{hashlib.sha256(key.encode('utf-8')).hexdigest()[:12]}"


def lifetool_functions(*, browser_enabled, browser_mutations):
    for schema in FUNCTION_TOOL_SCHEMAS:
        function = schema.get("function", {})
        name = function.get("name")
        if not name or name in LIFETOOL_EXCLUSIONS:
            continue
        if name in {"browser_status", "browser_observe"} and not browser_enabled:
            continue
        if name == "browser_control" and not (browser_enabled and browser_mutations):
            continue
        yield function
