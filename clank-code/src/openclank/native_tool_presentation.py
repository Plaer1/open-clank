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


def _unambiguous_object(pairs):
    parsed = dict(pairs)
    if len(parsed) != len(pairs):
        raise ValueError("Duplicate question fields")
    return parsed


def decode_question_list(value):
    """Only repair an encoded list in the native question schema. Never tool calls."""
    if not isinstance(value, str):
        return value
    if len(value) > 65536:
        raise ValueError("Encoded question too long")
    decoded = json.loads(value, object_pairs_hook=_unambiguous_object)
    if not isinstance(decoded, list):
        raise ValueError("Expected a question list")
    for prompt in decoded:
        if (not isinstance(prompt, dict) or set(prompt) - {"header", "question", "options", "multiple", "custom"}
                or not isinstance(prompt.get("question"), str)
                or any(type(prompt.get(flag, False)) is not bool for flag in ("custom", "multiple"))
                or not isinstance(prompt.get("header", ""), str)):
            raise ValueError("Ambiguous question schema")
    return decoded


def question_fields(raw):
    if not isinstance(raw, str) and isinstance(raw, list) and all(
            isinstance(prompt, dict) and not isinstance(prompt.get("options"), str) for prompt in raw):
        return raw  # Ordinary typed prompts keep their existing schema and extension fields.
    prompts = decode_question_list(raw)
    if not isinstance(prompts, list):
        raise ValueError("Expected a question list")
    result = []
    for prompt in prompts:
        if not isinstance(prompt, dict):
            raise ValueError("Expected a question object")
        options = prompt.get("options", [])
        if isinstance(options, str):
            if (len(options) > 65536 or set(prompt) - {"header", "question", "options", "multiple", "custom"}):
                raise ValueError("Unexpected encoded option fields")
            options = json.loads(options, object_pairs_hook=_unambiguous_object)
            prompt = dict(prompt, options=options)
        if not isinstance(options, list) or any(not isinstance(item, dict)
                or set(item) - {"label", "description"} or not isinstance(item.get("label"), str)
                or not isinstance(item.get("description", ""), str) for item in options):
            raise ValueError("Invalid option")
        result.append(prompt)
    return result
