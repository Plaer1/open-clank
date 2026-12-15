"""Closed application commands and the existing ACP compatibility translation."""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass
from enum import Enum
from typing import Any
from urllib.parse import quote, urlencode

from src.openclank.agent_supervisor import AgentSupervisorAdmissionError


class SessionAction(Enum):
    READ_GOAL = "read_goal"
    UPDATE_GOAL = "update_goal"
    VERIFY_GOAL = "verify_goal"
    READ_RECOVERY = "read_recovery"
    RESUME_RECOVERY = "resume_recovery"
    REBUILD = "rebuild"
    COMPACT = "compact"
    SIDE_QUESTION = "side_question"
    REVERT = "revert"
    UNREVERT = "unrevert"
    LIST_ACTORS = "list_actors"
    LIST_TASKS = "list_tasks"
    LIST_VISIBLE_CHILDREN = "list_visible_children"
    LIST_ACTOR_INPUTS = "list_actor_inputs"
    SUBMIT_ACTOR_INPUT = "submit_actor_input"
    CANCEL_ACTOR_INPUT = "cancel_actor_input"
    RESUME_ACTOR_INPUT = "resume_actor_input"
    LIST_ACTOR_QUESTIONS = "list_actor_questions"
    LIST_ACTOR_MESSAGES = "list_actor_messages"
    READ_ROOT_MESSAGES = "read_root_messages"


@dataclass(frozen=True)
class SessionCommand:
    action: SessionAction
    actor_id: str | None = None
    item_id: str | None = None
    before: str | None = None
    limit: int | None = None


@dataclass(frozen=True)
class SessionReply:
    status: int
    value: Any
    next_cursor: str | None = None
    valid_json: bool = True


def _acp_reply(response, max_response_bytes: int | None) -> SessionReply:
    if max_response_bytes is not None and len(response.content) > max_response_bytes:
        raise ValueError("Session command response exceeds the configured limit")
    try:
        value = response.json()
    except ValueError:
        return SessionReply(response.status_code, None, valid_json=False)
    headers = getattr(response, "headers", None) or {}
    return SessionReply(response.status_code, value, next_cursor=headers.get("X-Next-Cursor"))


_ROOT_ROUTES = {
    SessionAction.READ_GOAL: ("GET", "goal"),
    SessionAction.UPDATE_GOAL: ("POST", "goal"),
    SessionAction.VERIFY_GOAL: ("POST", "command"),
    SessionAction.READ_RECOVERY: ("GET", "recovery"),
    SessionAction.REBUILD: ("POST", "manual-rebuild"),
    SessionAction.COMPACT: ("POST", "summarize"),
    SessionAction.SIDE_QUESTION: ("POST", "ask"),
    SessionAction.REVERT: ("POST", "revert"),
    SessionAction.UNREVERT: ("POST", "unrevert"),
    SessionAction.LIST_ACTORS: ("GET", "actors"),
    SessionAction.LIST_TASKS: ("GET", "task"),
    SessionAction.LIST_VISIBLE_CHILDREN: ("GET", "children?visible=true"),
}
_CHILD_READ = {
    SessionAction.LIST_ACTORS, SessionAction.LIST_TASKS, SessionAction.LIST_ACTOR_INPUTS,
    SessionAction.LIST_ACTOR_QUESTIONS, SessionAction.LIST_ACTOR_MESSAGES,
}
_CHILD_WRITE = {
    SessionAction.SUBMIT_ACTOR_INPUT, SessionAction.CANCEL_ACTOR_INPUT, SessionAction.RESUME_ACTOR_INPUT,
}


def native_session_operation_unavailable(operation: str) -> AgentSupervisorAdmissionError:
    return AgentSupervisorAdmissionError(
        "NATIVE_SESSION_OPERATION_UNAVAILABLE_V1",
        f"{operation} is unavailable on the native session contract",
        phase="session",
        retryable=False,
        status=503,
    )


def _segment(value: str | None) -> str:
    if not isinstance(value, str) or not value or value in {".", ".."}:
        raise ValueError("A valid session selector is required")
    return quote(value, safe="")


def _page(command: SessionCommand, maximum: int) -> int:
    if type(command.limit) is not int or not 1 <= command.limit <= maximum:
        raise ValueError("Invalid session page limit")
    return command.limit


def _acp_route(command: SessionCommand) -> tuple[str, str]:
    action = command.action
    if action in _ROOT_ROUTES:
        return _ROOT_ROUTES[action]
    if action is SessionAction.RESUME_RECOVERY:
        return "POST", f"turn/{_segment(command.item_id)}/resume"
    if action is SessionAction.LIST_ACTOR_MESSAGES:
        query = {"limit": _page(command, 1000), "agent_id": command.actor_id}
        _segment(command.actor_id)
        if command.before:
            query["before"] = command.before
        return "GET", f"message?{urlencode(query, quote_via=quote)}"
    actor = f"actors/{_segment(command.actor_id)}"
    if action is SessionAction.LIST_ACTOR_QUESTIONS:
        query = {"limit": _page(command, 100)}
        if command.item_id:
            query["requestID"] = command.item_id
        if command.before:
            query["before"] = command.before
        return "GET", f"{actor}/questions?{urlencode(query, quote_via=quote)}"
    if action is SessionAction.LIST_ACTOR_INPUTS:
        return "GET", f"{actor}/input"
    if action is SessionAction.SUBMIT_ACTOR_INPUT:
        return "POST", f"{actor}/input"
    if action is SessionAction.CANCEL_ACTOR_INPUT:
        return "DELETE", f"{actor}/input/{_segment(command.item_id)}"
    if action is SessionAction.RESUME_ACTOR_INPUT:
        return "POST", f"{actor}/input/{_segment(command.item_id)}/resume"
    raise ValueError("Unsupported session command")


async def request_session(
    supervisor,
    host_session_id: str,
    command: SessionCommand,
    *,
    owner: str,
    child_session_id: str | None = None,
    payload: dict | None = None,
    timeout: float | None = None,
    before_issue=None,
    max_response_bytes: int | None = None,
) -> SessionReply:
    """Dispatch only declared operations. Caller owns account and session admission."""
    if type(command) is not SessionCommand or type(command.action) is not SessionAction:
        raise ValueError("Invalid session command")
    action = command.action
    if getattr(supervisor, "backend_name", None) == "rust":
        read = getattr(supervisor, "read_session_messages", None)
        if action is not SessionAction.READ_ROOT_MESSAGES or not callable(read) or child_session_id is not None:
            raise native_session_operation_unavailable(action.value)
        limit = _page(command, 50)
        if command.before is not None and (
            not isinstance(command.before, str) or not re.fullmatch(r"msg_[A-Za-z0-9]{1,128}", command.before)
        ):
            raise ValueError("Invalid native message cursor")
        if any(value is not None for value in (payload, before_issue, command.actor_id, command.item_id)):
            raise ValueError("Unsupported native message selector")
        async with asyncio.timeout(timeout or 20.0):
            page = await read(host_session_id, owner=owner, limit=limit, before=command.before)
        return SessionReply(200, page["messages"], next_cursor=page.get("next_cursor"))
    if action is SessionAction.READ_ROOT_MESSAGES:
        raise native_session_operation_unavailable(action.value)
    method, suffix = _acp_route(command)
    deadline = {"timeout": timeout} if timeout is not None else {}
    if child_session_id is not None:
        if before_issue is not None or action not in _CHILD_READ | _CHILD_WRITE:
            raise ValueError("Unsupported child session command")
        if action in _CHILD_READ and payload is None:
            read = getattr(supervisor, "session_child_http_request", None)
            if callable(read):
                response = await read(host_session_id, child_session_id, suffix, owner=owner, **deadline)
                return _acp_reply(response, max_response_bytes)
        if action in _CHILD_WRITE:
            write = getattr(supervisor, "session_child_input_request", None)
            if callable(write):
                response = await write(host_session_id, child_session_id, method, suffix, payload, owner=owner, **deadline)
                return _acp_reply(response, max_response_bytes)
        mutation = action in _CHILD_WRITE
        raise AgentSupervisorAdmissionError(
            "CHILD_INPUT_UNAVAILABLE" if mutation else "CHILD_SESSION_READ_UNAVAILABLE",
            "Verified child-session input is unavailable" if mutation else "Verified child-session reads are unavailable",
            phase="session", retryable=False, status=503,
        )
    request = getattr(supervisor, "session_http_request", None)
    if not callable(request):
        raise AgentSupervisorAdmissionError(
            "ENGINE_READ_UNAVAILABLE", "Managed engine reads are unavailable",
            phase="session", retryable=False, status=503,
        )
    preflight = {"before_issue": before_issue} if before_issue is not None else {}
    contents = {"payload": payload} if payload is not None else {}
    response = await request(host_session_id, method, suffix, owner=owner, **contents, **deadline, **preflight)
    return _acp_reply(response, max_response_bytes)
