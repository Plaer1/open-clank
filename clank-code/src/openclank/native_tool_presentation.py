"""Public descriptions for trusted native tool receipts."""

import json

_DESCRIPTIONS = {
    "actor": "Coordinate an agent",
    "api_call": "Call an external service",
    "bash": "Run a shell command",
    "browser_status": "Check connected devices and browser access",
    "browser_control": "Control the selected phone or browser",
    "browser_observe": "Read from the selected phone or browser",
    "control_desktop": "Interact with the desktop",
    "cron": "Manage scheduled work",
    "edit_file": "Edit an existing file",
    "get_workspace": "Check the active workspace",
    "glob": "Find files by name",
    "grep": "Search file contents",
    "history": "Look up conversation history",
    "inspect_desktop": "Inspect the desktop",
    "list_sessions": "List chat sessions",
    "ls": "List directory contents",
    "manage_bg_jobs": "Manage a background job",
    "manage_files": "Manage workspace files",
    "mcp_tool_search": "Find available tools",
    "media_job": "Manage a media job",
    "memory": "Look up or update memory",
    "read_file": "Read a file",
    "search_code": "Search workspace code",
    "skill": "Load a skill",
    "skill_search": "Find available skills",
    "task": "Manage a task",
    "update_plan": "Update the plan",
    "web_search": "Search the web",
    "webfetch": "Read a web page",
    "workflow_artifact": "Manage a workflow artifact",
    "write_file": "Write a file",
}


def describe_native_tool(tool: str) -> str:
    """Only use application-owned text, even for shell and connector calls."""
    if tool.startswith("mcp__"):
        return "Run a connected tool"
    return _DESCRIPTIONS.get(tool, "Run a native tool")


def describe_native_host_result(tool: str, output: str) -> tuple[int | None, str]:
    """Project status from Host envelopes without showing their payload."""
    try:
        result = json.loads(output)
    except (TypeError, ValueError):
        return 0, ""
    if not isinstance(result, dict):
        return 0, ""
    code = result.get("exit_code")
    if tool == "bash":
        if ((result.get("job_id") and result.get("promoted") is True)
                or (code == 0 and isinstance(result.get("session"), dict))):
            return None, "The shell is running as a background job."
        state = result.get("state")
        outcomes = {
            "launch_refused": "The shell could not start.",
            "timed_out": "The shell reached its runtime limit.",
            "cancelled": "The shell was cancelled.",
            "unknown": "The shell did not report a final result.",
        }
        if isinstance(state, str) and state in outcomes:
            return 1, outcomes[state]
        if type(code) is int and -255 <= code <= 255 and code != 0:
            return code, f"Shell exited with code {code}."
    if (type(code) is int and code != 0) or result.get("error"):
        return 1, "The tool reported an error."
    return 0, ""
