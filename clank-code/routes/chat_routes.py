"""Chat routes — /api/chat, /api/chat_stream, /api/inject_context, /api/search."""

import asyncio
import hashlib
import json
import os
import re
import time
import logging
import uuid
from datetime import datetime
from dataclasses import replace
from typing import Dict, Any, AsyncGenerator, List, Optional

from fastapi import APIRouter, Request, Response, HTTPException, Form, Query
from fastapi.responses import StreamingResponse
from sqlalchemy import insert, literal, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from pydantic import ValidationError

from core.models import ChatMessage
from src import agent_runs
from src.openclank import native_browser_recovery
from src.chat_helpers import coerce_message_and_session
from src.endpoint_resolver import ResolvedModelTarget
from src.model_dispatch import agent_error_payload, stream_agent_target, stream_chat_target
from src.session_search import search_session_messages
from src.prompt_security import untrusted_context_message
from core.exceptions import SessionNotFoundError
from src.auth_helpers import effective_user, get_current_user
from routes.session_routes import _verify_session_owner
from routes.document_helpers import _owner_session_filter
from core.database import SessionLocal, get_session_mode, set_session_mode
from core.database import BrowserTurnReceipt, Session as DBSession, ChatMessage as DBChatMessage
from core.database import Document as DBDocument
from core.log_safety import redact_url
from routes.research_routes import _resolve_research_endpoint
from routes.prefs_routes import _load_for_user as _load_prefs_for_user
from routes.chat_helpers import (
    build_chat_context,
    media_input_counts,
    save_assistant_response,
    run_post_response_tasks,
    _enforce_chat_privileges,
    _is_casual_low_signal,
    _session_is_research_spinoff,
)
from src.action_intents import classify_tool_intent as _classify_tool_intent
from src.image_model_ids import looks_like_image_generation_model
from src.tool_policy import (
    BROWSER_TOOL_NAMES,
    WEB_TOOL_NAMES,
    build_effective_tool_policy,
    is_web_search_explicitly_denied,
    normalize_turn_policy_snapshot,
    resolve_turn_policy,
    web_search_enabled_for_turn,
)
from src.openclank.chat_routing import (
    ChatRouteUnavailable,
    MANAGED_ENGINE_PUBLIC_URL,
    resolve_chat_route,
)
from src.openclank.filesystem_registry import FilesystemRegistryError, FilesystemRootRegistry
from src.openclank.file_policy import FilePolicyError, FilePolicyRepository
from src.openclank.workspace_policy_service import (
    WorkspacePolicyServiceError,
    resolve_owned_workspace,
)

logger = logging.getLogger(__name__)

# Track active streams for partial-save safety net
_active_streams: Dict[str, dict] = {}


def _research_allowed_for_turn(allow_web_search, privileges, policy):
    return (not is_web_search_explicitly_denied(allow_web_search)
            and privileges.get("can_use_research") is True
            and not policy.blocks("trigger_research")
            and not policy.blocks("manage_research"))


def _require_detached_admission() -> None:
    try:
        agent_runs.require_admission_open()
    except agent_runs.RunAdmissionClosed as exc:
        raise HTTPException(503, {"code": "server_shutting_down", "message": str(exc)}) from exc


def _browser_turn_marker(request: Request) -> str | None:
    value = request.headers.get("X-Client-Turn-ID")
    if value is None:
        return None
    if (not getattr(request.state, "authenticated", False) or getattr(request.state, "api_token", False)
            or getattr(request.state, "internal_tool_authenticated", False)):
        raise HTTPException(403, "Browser turn recovery requires an authenticated browser session")
    try:
        marker = uuid.UUID(value)
    except ValueError:
        marker = None
    if marker is None or marker.version != 4 or str(marker) != value:
        raise HTTPException(400, "Invalid browser turn marker")
    return value


_preparing_browser_roots: set[str] = set()


def _correlated_turn_status(session_id: str, owner: str, marker: str) -> dict:
    # Keep supporting pre-receipt turns whose only durable marker is in the transcript.
    from sqlalchemy import text
    with SessionLocal() as db:
        matches = db.execute(text("""
            SELECT m.id FROM chat_messages m JOIN sessions s ON s.id=m.session_id
            WHERE s.id=:session AND s.owner=:owner AND m.role='user'
              AND length(m.id)=37 AND m.id GLOB 'root_*'
              AND substr(m.id,6) NOT GLOB '*[^0-9a-f]*'
              AND CASE WHEN json_valid(m.metadata) THEN
                  json_extract(m.metadata,'$.client_turn_id')=:marker AND
                  json_extract(m.metadata,'$.root_operation_id')=m.id END
            LIMIT 2
        """), {"session": session_id, "owner": owner, "marker": marker}).scalars().all()
        receipt = db.execute(select(BrowserTurnReceipt.root_id).join(
            DBSession, DBSession.id == BrowserTurnReceipt.session_id
        ).where(BrowserTurnReceipt.session_id == session_id, BrowserTurnReceipt.marker == marker,
                DBSession.owner == owner)).scalar_one_or_none()
    if len(matches) > 1:
        raise HTTPException(409, "Browser turn marker matches multiple messages")
    run = agent_runs.get_run(session_id)
    root = receipt or (matches[0] if matches else None)
    native = root is not None and native_browser_recovery.is_tracked(session_id, owner, root)
    if (run and run.owner == owner.strip().lower() and run.client_turn_id == marker
            and (not native or not run.settled.done() or run.status == "done")):
        return {"status": "streaming" if run.status == "running" else run.status,
                "client_turn_id": marker, "run_id": run.run_id}
    if native:
        return {"status": "native_recovery", "client_turn_id": marker, "root_id": root}
    if matches:
        return {"status": "saved", "client_turn_id": marker, "message_id": matches[0]}
    if receipt:
        return {"status": "preparing" if receipt in _preparing_browser_roots else "interrupted",
                "client_turn_id": marker, "root_id": receipt}
    raise HTTPException(404, "No matching turn for this session")


def _claim_browser_turn(session_id, owner, marker, body, form):
    # Hash parsed fields so a multipart boundary change has no effect. Keep the
    # order of repeated values and omit the prompt and attachment data from the receipt.
    fields = {key: form.getlist(key) for key in form}
    if any(not isinstance(value, str) for values in fields.values() for value in values):
        raise HTTPException(400, "Attach uploaded file references to this message")
    digest = hashlib.sha256(json.dumps([body, fields], sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    try:
        existing = _correlated_turn_status(session_id, owner, marker)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        existing = None
    root_id = "root_" + uuid.uuid4().hex
    with SessionLocal() as db:
        if existing is None:
            # Recheck the session owner in the write statement. Deleting or
            # moving the session between the HTTP check and this insert fails closed.
            source = select(DBSession.id, literal(marker), literal(digest), literal(root_id)).where(
                DBSession.id == session_id, DBSession.owner == owner)
            try:
                result = db.execute(insert(BrowserTurnReceipt).from_select(
                    ["session_id", "marker", "request_hash", "root_id"], source))
                if result.rowcount != 1:
                    raise HTTPException(404, "Session not found")
                db.commit()
            except IntegrityError:
                db.rollback()
                if db.get(BrowserTurnReceipt, (session_id, marker)) is None:
                    raise
            else:
                _preparing_browser_roots.add(root_id)
                return root_id
        receipt = db.get(BrowserTurnReceipt, (session_id, marker))
        if receipt and receipt.request_hash != digest:
            raise HTTPException(409, {"code": "turn_marker_conflict",
                                     "message": "This send identifier belongs to a different request."})
    status = existing or _correlated_turn_status(session_id, owner, marker)
    raise HTTPException(409, {"code": "turn_already_received",
                              "message": "The Host already received this send. Check the original turn.",
                              **status})


def _server_approved_plan_state(session_id: str, owner: str) -> dict:
    """Return only the persisted plan state whose revision/digest is approved."""
    try:
        from src.plan_approval import approved_plan_state

        return approved_plan_state(session_id, owner)
    except (KeyError, ValueError, TypeError):
        return {}


def _server_approved_plan(session_id: str, owner: str) -> str:
    """Return only a plan whose persisted revision and digest are approved."""
    plan_state = _server_approved_plan_state(session_id, owner)
    plan = str(plan_state.get("plan") or "").strip()
    if plan:
        return plan[:8192]
    todos = plan_state.get("todos")
    if not isinstance(todos, list):
        return ""
    lines = []
    for todo in todos:
        if isinstance(todo, dict):
            text = str(todo.get("content") or todo.get("title") or todo.get("text") or "").strip()
            status = str(todo.get("status") or "pending").lower()
        else:
            text = str(todo or "").strip()
            status = "pending"
        if text:
            lines.append(f"- [{'x' if status in {'done', 'completed'} else ' '}] {text}")
    return "\n".join(lines)[:8192]


def _resolved_session_target(sess, *, lifecycle):
    try:
        route = resolve_chat_route(
            owner=getattr(sess, "owner", None),
            endpoint_id=getattr(sess, "endpoint_id", None),
            model_id=getattr(sess, "model", None),
            model_route_id=getattr(sess, "provider_model_route_id", None),
        )
        # The grant is capability metadata, never a credential. It is resolved
        # again by the host callback before every managed attempt.
        sess.provider_grant_id = route.provider_grant_id
        sess.provider_model_route_id = route.model_route_id
        capabilities = dict(route.capabilities or {})
        capabilities.setdefault("chat", True)
        tool_call = capabilities.get("tool_call")
        if route.billing_lane == "local":
            # /v1/models can advertise text generation without declaring tool support.
            capabilities["tools"] = tool_call if isinstance(tool_call, bool) else None
        else:
            capabilities.setdefault("tools", tool_call if isinstance(tool_call, bool) else True)
        capabilities.setdefault("stream", True)
        capabilities.setdefault("auxiliary", True)
        return ResolvedModelTarget(
            transport="acp",
            endpoint_url=MANAGED_ENGINE_PUBLIC_URL,
            model_id=route.runtime_model,
            endpoint_id=route.connection_id,
            provider_id=route.connection_id,
            headers={},
            capabilities=capabilities,
            lifecycle=lifecycle,
        )
    except ChatRouteUnavailable as exc:
        raise HTTPException(400, str(exc)) from exc


def _stream_set(session_id: str, **fields) -> None:
    """Update fields on the active-stream entry for `session_id`, or
    no-op if the entry has already been popped. Using .get() avoids a
    KeyError race between `if x in d` and `d[x]["k"] = v` if a sibling
    finally pops the key in between (which becomes possible the moment
    a coroutine cancellation reaches an inner cleanup before the
    outermost cleanup runs)."""
    rec = _active_streams.get(session_id)
    if rec is None:
        return
    rec.update(fields)


def _agent_error_from_sse(frame: str) -> Optional[dict]:
    """Extract the safe typed payload from one Agent error SSE frame."""
    if not frame.startswith("event: error"):
        return None
    for line in frame.splitlines():
        if not line.startswith("data: "):
            continue
        try:
            payload = json.loads(line[6:])
        except (TypeError, ValueError):
            return None
        if not isinstance(payload, dict):
            return None
        return {
            key: payload[key]
            for key in (
                "code", "error", "phase", "retryable", "status", "actions", "details"
            )
            if key in payload
        }
    return None


async def _agent_terminal_frames(source):
    """A clean iterator EOF alone cannot confirm that an agent finished a turn."""
    saw_error = False
    saw_done = False
    try:
        async for frame in source:
            if saw_done:
                continue
            saw_error |= frame.startswith("event: error")
            saw_done = frame.strip() == "data: [DONE]"
            yield frame
    except Exception as exc:
        if not saw_error and not saw_done:
            yield f"event: error\ndata: {json.dumps(agent_error_payload(exc))}\n\n"
            saw_error = True
    if not saw_done:
        if not saw_error:
            error = {"code": "AGENT_STREAM_INTERRUPTED", "error": "The agent stream closed before confirming completion.",
                     "phase": "transport", "status": 502, "retryable": False}
            yield f"event: error\ndata: {json.dumps(error)}\n\n"
        yield "data: [DONE]\n\n"


def _transcript_revision(session_id: str) -> int:
    db = SessionLocal()
    try:
        row = db.query(DBSession.transcript_revision).filter(DBSession.id == session_id).first()
        return int(row.transcript_revision or 0) if row else 0
    finally:
        db.close()


def _immutable_account_id(request: Request, owner: str | None) -> str | None:
    """Resolve the immutable subject used by Files ResourceRefs.

    Chat's owner field is intentionally the username for transcript and model
    attribution. Files capabilities are sealed to the account subject, so a
    help attachment must use the auth manager's stable account ID instead.
    """
    username = str(owner or "").strip().lower()
    if not username:
        return None
    auth_manager = getattr(getattr(request, "app", None), "state", None)
    auth_manager = getattr(auth_manager, "auth_manager", None)
    account_id = getattr(auth_manager, "account_id", None)
    try:
        resolved = account_id(username) if callable(account_id) else None
    except Exception:
        resolved = None
    if resolved:
        return str(resolved)
    return None


def _agent_memory_read_allowed(
    prefs: dict,
    *,
    incognito: bool = False,
    no_memory: bool = False,
) -> bool:
    """Resolve the one per-turn read/write memory authority sent to ACP."""
    if incognito or no_memory or not prefs.get("memory_enabled", True):
        return False
    from src.memory_gate import memory_mode

    return memory_mode(prefs) != "off"


def _turn_envelope(
    *,
    session_id: str,
    owner: str | None,
    workspace: str,
    authority_workspace_id: str = "",
    model: str,
    mode: str,
    incognito: bool,
    disabled_tools=(),
    allowed_tools=None,
    forced_tools=(),
    max_tool_calls: int = 0,
    max_rounds: int = 0,
    preset=None,
    active_document=None,
    active_email=None,
    no_memory: bool = False,
    memory_read_allowed: bool = True,
    compare_mode: bool = False,
    is_admin: bool = False,
    active_copal_context: dict | None = None,
    active_copal_help_context: dict | None = None,
    provider_grant_id: str | None = None,
    root_operation_id: str | None = None,
    _factory_account_id: str | None = None,
    account_shell_enabled: bool = False,
) -> dict:
    document = None
    if active_document is not None:
        document = {
            "id": getattr(active_document, "id", ""),
            "title": getattr(active_document, "title", ""),
            "language": getattr(active_document, "language", ""),
            "version": getattr(active_document, "version_count", 0),
        }
    envelope = {
        "transcript_revision": 0 if incognito else _transcript_revision(session_id),
        "owner": owner or "",
        "workspace": workspace or "",
        "authority_workspace_id": authority_workspace_id or "",
        "account_shell_enabled": account_shell_enabled,
        "model": model,
        "mode": mode or "agent",
        # ACP's provider-native names are an implementation detail.  The
        # public interaction mode is captured per turn; the bridge maps Chat
        # and Agent to build, while Plan maps to plan.
        "provider_mode": "plan" if mode == "plan" else "build",
        "incognito": bool(incognito),
        "no_memory": bool(no_memory),
        "memory_read_allowed": bool(memory_read_allowed),
        "compare_mode": bool(compare_mode),
        "is_admin": bool(is_admin),
        "disabled_tools": sorted(str(name) for name in (disabled_tools or ())),
        "allowed_tools": (
            sorted(str(name) for name in allowed_tools)
            if allowed_tools is not None
            else None
        ),
        "forced_tools": sorted(str(name) for name in (forced_tools or ())),
        "max_tool_calls": max(0, int(max_tool_calls or 0)),
        # max_rounds is NOT mirrored into the envelope: the native loop
        # consumes it directly and no ACP consumer exists (identity Slice 04
        # rule — envelope fields are consumed or absent, never decorative).
        "system_prompt": getattr(preset, "system_prompt", "") if preset else "",
        "persona": getattr(preset, "character_name", "") if preset else "",
        "copal_workspace": str(
            (active_copal_context or {}).get("workspace") or "default"
        ),
        "active_resources": {
            "document": document,
            "email": dict(active_email) if active_email else None,
            "copal": dict(active_copal_context) if active_copal_context else None,
            "copal_help": dict(active_copal_help_context) if active_copal_help_context else None,
        },
    }
    if _factory_account_id and preset is not None and not incognito and not no_memory and not compare_mode:
        from src.default_persona import bind_factory_envelope
        proof = bind_factory_envelope(getattr(preset, '_factory_session', None), owner=owner, account_id=_factory_account_id,
            chat_id=session_id, root_operation_id=root_operation_id, system_prompt=envelope['system_prompt'])
        if proof is not None:
            envelope['_private_factory_persona'] = proof
    if provider_grant_id:
        envelope["provider_grant_id"] = provider_grant_id
    if root_operation_id:
        # This is minted by the server for one root user turn and persisted
        # with that user message. It is deliberately not derived from the
        # longer-lived chat session ID.
        envelope["root_operation_id"] = root_operation_id
    return envelope


def _parse_active_copal_context(value: object) -> dict | None:
    """Validate the browser's bounded Copal pointer and untrusted fields.

    The pointer is never authorization or content. The Copal read adapter
    revalidates owner/workspace/kind/existence before any tool action.
    """
    if value in (None, ""):
        return None
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except json.JSONDecodeError as exc:
            raise HTTPException(400, "active_copal_context must be JSON") from exc
    if not isinstance(value, dict):
        raise HTTPException(400, "active_copal_context must be an object")
    if set(value) != {"workspace", "view", "resourceKind", "resourceId"}:
        raise HTTPException(400, "active_copal_context must contain exactly workspace, view, resourceKind, resourceId")
    workspace = str(value.get("workspace") or "")
    view = value.get("view")
    kind = value.get("resourceKind")
    resource_id = value.get("resourceId")
    if not re.fullmatch(r"^[A-Za-z0-9._-]{1,64}$", workspace):
        raise HTTPException(400, "active_copal_context workspace is invalid")
    if view is not None and view not in {"notes", "wiki", "timeline", "galaxy", "graph", "mind", "bases", "treehouse", "todo"}:
        raise HTTPException(400, "active_copal_context view is invalid")
    if kind is not None and (not isinstance(kind, str) or not re.fullmatch(r"^[a-z][a-z0-9-]{0,63}$", kind)):
        raise HTTPException(400, "active_copal_context resourceKind is invalid")
    if resource_id is not None and (not isinstance(resource_id, str) or not re.fullmatch(r"^[A-Za-z0-9_-]{1,128}$", resource_id)):
        raise HTTPException(400, "active_copal_context resourceId is invalid")
    if view is None and kind is None and resource_id is None:
        return None
    return {"workspace": workspace, "view": view, "resourceKind": kind, "resourceId": resource_id}


_ACTIVE_COPAL_HELP_FIELDS = frozenset({
    "workspace", "surface", "view", "resourceKind", "resourceId",
    "resourceRef", "pinnedResourceId", "pinnedResourceRef", "pinned", "selection", "baseId", "baseQuery",
    "taskId", "taskQuery", "courseId", "lessonId", "lessonTitle",
})
_ACTIVE_COPAL_HELP_VIEWS = frozenset({
    "notes", "wiki", "timeline", "galaxy", "graph", "mind", "bases",
    "treehouse", "todo", "editor", "files", "tasks",
})


def _parse_active_copal_help_context(value: object) -> dict | None:
    """Validate the visible, one-shot help attachment from the composer.

    This is deliberately a separate contract from ``active_copal_context``.
    The latter is the four-field pointer used by read_copal; help adds only
    bounded UI hints.  No account, path, body, URL or capability is accepted
    from the browser.  Resource identity is revalidated below using the same
    owner-scoped read adapter as the ordinary pointer.
    """
    if value in (None, ""):
        return None
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except json.JSONDecodeError as exc:
            raise HTTPException(400, "active_help_context must be JSON") from exc
    if not isinstance(value, dict):
        raise HTTPException(400, "active_help_context must be an object")
    extras = set(value) - _ACTIVE_COPAL_HELP_FIELDS
    if extras:
        raise HTTPException(400, f"active_help_context has unsupported field(s): {', '.join(sorted(extras))}")
    workspace = str(value.get("workspace") or "")
    if not re.fullmatch(r"^[A-Za-z0-9._-]{1,64}$", workspace):
        raise HTTPException(400, "active_help_context workspace is invalid")
    surface = str(value.get("surface") or "").strip().lower()
    view = str(value.get("view") or "").strip().lower()
    if surface not in {"editor", "files", "timeline", "graph", "tasks", "treehouse"}:
        raise HTTPException(400, "active_help_context surface is invalid")
    if view not in _ACTIVE_COPAL_HELP_VIEWS:
        raise HTTPException(400, "active_help_context view is invalid")
    if surface != "files" and (value.get("resourceRef") or value.get("pinnedResourceRef")):
        raise HTTPException(400, "Files resource references require the Files help surface")
    if not isinstance(value.get("pinned", False), bool):
        raise HTTPException(400, "active_help_context pinned is invalid")

    def _bounded_id(name: str, limit: int = 128) -> str | None:
        item = value.get(name)
        if item in (None, ""):
            return None
        if not isinstance(item, str) or not re.fullmatch(r"^[A-Za-z0-9_.:-]{1,%d}$" % limit, item):
            raise HTTPException(400, f"active_help_context {name} is invalid")
        return item

    def _bounded_resource_ref(name: str) -> str | None:
        item = value.get(name)
        if item in (None, ""):
            return None
        # Files ResourceRefs are URL-safe opaque capabilities. They are
        # accepted only for the Files surface and are consumed internally for
        # revalidation; they are removed before context reaches the model.
        if (
            not isinstance(item, str)
            or len(item) > 16_384
            or not re.fullmatch(r"rr1\.[A-Za-z0-9_-]{16,16380}={0,2}", item)
        ):
            raise HTTPException(400, f"active_help_context {name} is invalid")
        return item

    def _bounded_text(name: str, limit: int) -> str | None:
        item = value.get(name)
        if item in (None, ""):
            return None
        if not isinstance(item, str) or len(item) > limit or any(ord(char) < 32 and char not in "\t\n\r" for char in item):
            raise HTTPException(400, f"active_help_context {name} is invalid")
        return item

    result = {
        "workspace": workspace,
        "surface": surface,
        "view": view,
        "resourceKind": _bounded_id("resourceKind", 64),
        "resourceId": _bounded_id("resourceId"),
        "resourceRef": _bounded_resource_ref("resourceRef"),
        "pinnedResourceId": _bounded_id("pinnedResourceId"),
        "pinnedResourceRef": _bounded_resource_ref("pinnedResourceRef"),
        "pinned": bool(value.get("pinned", False)),
        "selection": _bounded_text("selection", 512),
        "baseId": _bounded_id("baseId"),
        "baseQuery": _bounded_text("baseQuery", 512),
        "taskId": _bounded_id("taskId"),
        "taskQuery": _bounded_text("taskQuery", 512),
        "courseId": _bounded_id("courseId"),
        "lessonId": _bounded_id("lessonId"),
        "lessonTitle": _bounded_text("lessonTitle", 200),
    }
    return result


async def _revalidate_active_copal_help_context(
    context: dict | None,
    *,
    active_copal_context: dict | None,
    owner: str | None,
    bridge: object | None = None,
    owner_subject_id: str | None = None,
    files_policy_generation: int | None = None,
) -> dict | None:
    """Keep only help fields whose owner/workspace identity is still live."""
    if not context:
        return None
    if (
        active_copal_context
        and context.get("surface") != "files"
        and context.get("workspace") != active_copal_context.get("workspace")
    ):
        return {**context, "resourceId": None, "resourceRef": None, "pinnedResourceId": None, "pinnedResourceRef": None, "selection": None, "baseId": None, "baseQuery": None, "taskId": None, "taskQuery": None}

    async def _valid_pointer(resource_id: str | None, resource_ref: str | None) -> tuple[bool, str | None]:
        if not resource_id and not resource_ref:
            return False, None
        # Files selections use the same sealed ResourceRef authority as the
        # Files API. Stable public IDs are display identity only; without the
        # current opaque ref they cannot be used to infer a provider record.
        if context["surface"] == "files":
            if not resource_ref or not owner_subject_id:
                return False, None
            try:
                from src.openclank.resource_refs import resolve_resource_ref

                generation = files_policy_generation
                if generation is None:
                    try:
                        generation = int(FilePolicyRepository().generation())
                    except Exception:
                        return False, None
                ref = resolve_resource_ref(
                    resource_ref,
                    expected_owner_subject_id=owner_subject_id,
                    current_policy_generation=int(generation),
                    required_capability="stat",
                )
                if ref.workspace_id and str(ref.workspace_id) != context.get("workspace"):
                    return False, None
                if resource_id and resource_id != ref.stable_id:
                    return False, None
                return True, ref.stable_id
            except Exception:
                logger.info("Files help context ref was stale or revoked", exc_info=True)
                return False, None
        from src.openclank.copal_tools import read_copal
        pointer = {
            "workspace": context["workspace"],
            "view": "todo" if context["surface"] == "tasks" else context["view"],
            "resourceKind": context.get("resourceKind"),
            "resourceId": resource_id,
        }
        # Only published topic identifiers are valid TreeHouse context.
        if context["surface"] == "treehouse":
            try:
                result = await read_copal(
                    {"action": "treehouse.get", "workspace": context["workspace"]},
                    owner=owner,
                    bridge=bridge,
                )
                topics = result["data"]
                target = topics["aliases"].get(resource_id, resource_id)
                return any(
                    target == category["id"] or any(
                        target == group["id"] or any(target == topic["id"] for topic in group["topics"])
                        for group in category["groups"]
                    ) for category in topics["categories"]
                ), target
            except Exception:
                return False, None
        try:
            validated = await _revalidate_active_copal_context(pointer, owner=owner, bridge=bridge)
            return bool(validated and validated.get("resourceId") == resource_id), resource_id
        except Exception:
            return False, None

    valid_active, active_id = await _valid_pointer(context.get("resourceId"), context.get("resourceRef"))
    valid_pinned, pinned_id = await _valid_pointer(context.get("pinnedResourceId"), context.get("pinnedResourceRef"))
    result = dict(context)
    if not valid_active:
        result.update({"resourceId": None, "resourceRef": None, "selection": None, "baseId": None, "baseQuery": None, "taskId": None, "taskQuery": None})
    else:
        result["resourceId"] = active_id or result.get("resourceId")
        # Opaque capabilities are checked by the server and then deliberately
        # dropped so the model receives a stable public identity, never a
        # replayable Files token.
        result["resourceRef"] = None
    if not valid_pinned:
        result["pinnedResourceId"] = None
        result["pinnedResourceRef"] = None
        result["pinned"] = False
    else:
        result["pinnedResourceId"] = pinned_id or result.get("pinnedResourceId")
        result["pinnedResourceRef"] = None
    if result.get("baseId") and result.get("baseId") != result.get("resourceId"):
        result["baseId"] = None
        result["baseQuery"] = None
    if result.get("taskId") and result.get("taskId") != result.get("resourceId"):
        result["taskId"] = None
    if result.get("surface") != "treehouse" and not result.get("resourceId"):
        result["courseId"] = None
        result["lessonId"] = None
        result["lessonTitle"] = None
    return result


async def _revalidate_active_copal_context(
    context: dict | None,
    *,
    owner: str | None,
    bridge: object | None = None,
) -> dict | None:
    """Revalidate an active Copal pointer before it reaches an agent.

    The browser sends identifiers only.  Shape validation above is not an
    existence or ownership check, so resource-bearing pointers are resolved
    through the same bounded read adapter the agent will use.  Invalid or
    unavailable resources fail closed by retaining only the view/workspace
    projection context; raw ids are never handed to the model as if valid.
    """
    if not context or not context.get("resourceId"):
        return context

    view = context.get("view")
    resource_kind = context.get("resourceKind")
    actions: list[str] = []
    from src.openclank.copal_tools import CopalReadError, read_copal

    if view == "notes" and resource_kind == "note":
        actions = ["notes.get"]
    elif view == "wiki" and resource_kind == "wiki":
        actions = ["wiki.get"]
    elif view == "mind" and resource_kind == "mind-source":
        actions = ["mind.get_outline"]
    elif view == "bases" and resource_kind == "base":
        actions = ["bases.get"]
    elif view == "timeline" and resource_kind == "timeline":
        # Timeline selection can point at either an event or the track
        # registry depending on which control most recently had focus.
        actions = ["timeline.event.get", "timeline.track.get"]
    elif view == "todo" and resource_kind == "todo-projection":
        # Todo selections are a projection over exact note-block IDs rather
        # than a separate document kind.  Validate the bounded projection and
        # retain the ID only when it is present in the current owner scope.
        try:
            result = await read_copal(
                {
                    "action": "todo.list",
                    "workspace": context["workspace"],
                    "limit": 100,
                },
                owner=owner,
                bridge=bridge,
            )
            rows = (result or {}).get("data") or []
            if any(
                isinstance(row, dict) and row.get("id") == context["resourceId"]
                for row in rows
            ):
                return context
        except Exception:
            logger.warning(
                "active Todo context could not be revalidated for %s/%s",
                context.get("workspace"),
                context.get("resourceId"),
                exc_info=True,
            )
        return {**context, "resourceId": None}
    else:
        # Projection-only selections have no canonical stable target to
        # revalidate.  Keep the workspace/view signal but discard the id.
        return {**context, "resourceId": None}

    for action in actions:
        try:
            await read_copal(
                {
                    "action": action,
                    "workspace": context["workspace"],
                    "id": context["resourceId"],
                },
                owner=owner,
                bridge=bridge,
            )
            return context
        except CopalReadError as exc:
            if exc.code != "not_found":
                logger.warning(
                    "active Copal context rejected for %s/%s: %s",
                    context.get("workspace"),
                    context.get("resourceId"),
                    exc.code,
                )
                break
        except Exception:
            # A bridge outage must not turn a browser-supplied id into trusted
            # model context.  The next explicit read can report the outage.
            logger.warning(
                "active Copal context could not be revalidated for %s/%s",
                context.get("workspace"),
                context.get("resourceId"),
                exc_info=True,
            )
            break

    return {**context, "resourceId": None}


def _insert_acp_resource_context(messages: list[dict], label: str, value: str, *, native_context=None) -> None:
    if not value:
        return
    index = next(
        (i for i in range(len(messages) - 1, -1, -1) if messages[i].get("role") == "user"),
        len(messages),
    )
    context = untrusted_context_message(label, value)
    messages.insert(index, context)
    if native_context is not None:
        native_context.append(context["content"])


def _message_plain_text(content: Any) -> str:
    if isinstance(content, list):
        parts: List[str] = []
        for block in content:
            if isinstance(block, dict):
                text = block.get("text")
                if isinstance(text, str):
                    parts.append(text)
            elif isinstance(block, str):
                parts.append(block)
        return " ".join(parts)
    return str(content or "")


def _last_user_plain_text(messages: List[Dict[str, Any]]) -> str:
    for msg in reversed(messages or []):
        if msg.get("role") == "user":
            return _message_plain_text(msg.get("content"))
    return ""


def _ensure_current_request_is_latest_user(messages: List[Dict[str, Any]], current_message: str) -> List[Dict[str, Any]]:
    """Defensively keep detached streams grounded on the request that created them."""
    current = str(current_message or "").strip()
    if not current:
        return messages
    latest = _last_user_plain_text(messages).strip()
    if latest == current or current in latest or latest in current:
        return messages
    logger.warning(
        "[chat_stream] latest user context mismatch; appending current request for model call. latest=%r current=%r",
        latest[:120],
        current[:120],
    )
    repaired = list(messages or [])
    repaired.append({"role": "user", "content": current})
    return repaired


_WEB_FOLLOWUP_RE = re.compile(
    r"^\s*(?:(?:can|could|would|will)\s+you\s+)?"
    r"(?:check|try\s+again|look(?:\s+now|\s+it\s+up)?|search(?:\s+now|\s+online|\s+it)?|"
    r"do\s+it|again|approved|approve(?:d)?|yes|ok(?:ay)?|proceed|go\s+ahead|"
    r"send(?:\s+it)?|submit(?:\s+it)?|email(?:\s+them|\s+it)?)\??\s*$",
    re.I,
)
_RECENT_BROWSER_CONTEXT_RE = re.compile(
    r"\b(?:browser|browse|open\s+(?:the\s+)?(?:site|page|url|link)|click|"
    r"fill(?:\s+out)?|submit|send\s+(?:the\s+)?form|contact\s+form|web\s*form|"
    r"form\s+submission|playwright|automation)\b",
    re.I,
)


def _recent_session_text(sess, limit: int = 8, max_chars: int = 2000) -> str:
    history = getattr(sess, "history", None) or getattr(sess, "_history", None) or []
    chunks: List[str] = []
    for msg in history[-limit:]:
        content = getattr(msg, "content", None)
        if content is None and isinstance(msg, dict):
            content = msg.get("content")
        text = _message_plain_text(content).strip()
        if text:
            chunks.append(text)
    return " ".join(chunks)[-max_chars:]




def _is_contextual_browser_followup(message: str, sess) -> bool:
    """Treat short retry replies as browser tasks when recent context was forms/browser automation."""
    if not message or not _WEB_FOLLOWUP_RE.search(message):
        return False
    return bool(_RECENT_BROWSER_CONTEXT_RE.search(_recent_session_text(sess, limit=12, max_chars=4000)))


def _resolve_request_workspace(request, raw_value, *, owner: str | None = None) -> tuple:
    """Resolve the posted workspace for this request: (workspace, rejected).

    Privilege is checked BEFORE the path ever touches the filesystem. Admins
    retain the legacy vetting path. Standard users may bind only a folder that
    is already inside an assigned, readable agent root; containment is checked
    lexically before vet_workspace() resolves or stats the candidate. Invalid
    non-admin values are dropped uniformly so this request field cannot become
    a host-path oracle.

    vet_workspace rejects non-directories, sensitive roots (.ssh, .gnupg,
    ...), and filesystem roots; on rejection there is no confinement and the
    default tool-path allowlist applies. The rejected value is surfaced so the
    stream can tell an admin client (which believes a workspace is active)
    that it was dropped.
    """
    requested = (raw_value or "").strip()
    if not requested:
        return "", ""
    owner = str(owner or get_current_user(request) or "")
    account = _immutable_account_id(request, owner)
    registry = FilesystemRootRegistry()
    if not account or not registry.full_filesystem_choices(owner, account)["agent"]:
        candidate = os.path.abspath(os.path.expanduser(requested))
        try:
            assignments = registry.visibility_for_subject(owner)
            visible = [
                item for item in assignments
                if item.get("root", {}).get("kind") == "recursive_directory"
                and "read" in set(item.get("capabilities") or [])
                and "read" in set(item.get("root", {}).get("capabilities") or [])
                and item.get("root", {}).get("enabled")
                and item.get("root", {}).get("availability") == "available"
                and registry._contains(str(item["root"].get("canonical_path") or ""), candidate)
            ]
            if not visible:
                return "", ""
            from src.tool_execution import vet_workspace
            workspace = vet_workspace(candidate) or ""
            if not workspace or not any(
                registry._contains(str(item["root"].get("canonical_path") or ""), workspace)
                for item in visible
            ):
                return "", ""
            # Keep the existing owner AgentBinding requirement: a human app
            # assignment alone cannot mint model-directed file authority.
            agent_scope = registry.agent_scope(owner, active_workspace=workspace, app_visibility=assignments)
            if not agent_scope.get("approved_root_ids"):
                return "", ""
            return workspace, ""
        except (FilesystemRegistryError, OSError, ValueError):
            return "", ""
    from src.tool_execution import vet_workspace
    workspace = vet_workspace(requested) or ""
    return workspace, (requested if not workspace else "")


def _canonical_workspace_path(
    request: Request,
    workspace_id: str,
    *,
    owner: str | None = None,
) -> str:
    """Resolve an opaque Workspace ID to its server-owned path and authority."""
    effective_owner = str(owner or get_current_user(request) or "").strip().lower()
    auth_manager = getattr(getattr(request.app, "state", None), "auth_manager", None)
    try:
        binding = resolve_owned_workspace(
            FilePolicyRepository(),
            workspace_id=workspace_id,
            owner_username=effective_owner,
            auth_manager=auth_manager,
            purpose="agent_workspace",
        )
        return binding.path
    except WorkspacePolicyServiceError:
        return ""


def _selected_chat_workspace_id(
    stored_workspace_id: str | None,
    *,
    supplied: bool,
    requested_workspace_id: str | None,
) -> str:
    """Choose a turn Workspace without letting input override chat state."""
    stored = str(stored_workspace_id or "").strip()
    requested = str(requested_workspace_id or "").strip()
    if stored and supplied and requested != stored:
        raise HTTPException(
            409,
            "This chat is bound to a different Workspace; reload the chat before sending",
        )
    return stored or (requested if supplied else "")


def _resolve_chat_workspace_binding(
    request: Request,
    *,
    selected_workspace_id: str,
    stored_workspace_id: str,
    workspace_id_supplied: bool,
    requested_legacy_workspace: str | None,
    owner: str | None,
) -> tuple[str, str]:
    """Resolve this turn's stable Workspace or vetted legacy path.

    A server-derived stable path may legitimately be a filesystem root; the
    final native-tool door re-resolves its ID and exact cwd. Only the legacy
    raw-path compatibility lane passes through ``vet_workspace`` here.
    """
    if selected_workspace_id:
        canonical_workspace = _canonical_workspace_path(
            request,
            selected_workspace_id,
            owner=owner,
        )
        if not canonical_workspace:
            raise HTTPException(
                409 if stored_workspace_id else 403,
                "Workspace access changed; choose an available Workspace",
            )
        return canonical_workspace, ""
    if not workspace_id_supplied:
        return _resolve_request_workspace(
            request,
            requested_legacy_workspace,
            owner=owner,
        )
    return "", ""


def _clear_orphaned_session_endpoint(sess, owner: str | None = None) -> bool:
    """Return whether a stored normalized route is no longer executable.

    This check is deliberately non-mutating. Revocation/disable is enforced at
    dispatch, while historical session provenance remains readable.
    """
    if not getattr(sess, "provider_model_route_id", None):
        return bool(getattr(sess, "model", "") or getattr(sess, "endpoint_id", None))
    try:
        resolve_chat_route(
            owner=owner or getattr(sess, "owner", None),
            endpoint_id=getattr(sess, "endpoint_id", None),
            model_id=getattr(sess, "model", None),
            model_route_id=getattr(sess, "provider_model_route_id", None),
        )
        return False
    except ChatRouteUnavailable:
        return True
    except Exception:
        logger.warning("Could not validate normalized session route", exc_info=True)
        return False


def _is_image_generation_session(sess, owner: str | None = None) -> bool:
    """Whether the selected normalized route explicitly supports image work."""
    model = (getattr(sess, "model", "") or "").strip()
    if looks_like_image_generation_model(model):
        return True
    try:
        route = resolve_chat_route(
            owner=owner or getattr(sess, "owner", None),
            endpoint_id=getattr(sess, "endpoint_id", None),
            model_id=model,
            model_route_id=getattr(sess, "provider_model_route_id", None),
        )
        return any(operation.startswith("image.") for operation in route.operations)
    except ChatRouteUnavailable:
        return False


def _first_image_attachment(chat_handler, att_ids: List[str], owner: str | None = None) -> Optional[Dict[str, Any]]:
    """Return the first attached image file that this owner can read."""
    upload_handler = getattr(chat_handler, "upload_handler", None)
    if not upload_handler:
        return None
    for att_id in att_ids or []:
        try:
            info = upload_handler.resolve_upload(att_id, owner=owner)
        except Exception as e:
            logger.warning("Failed to resolve image edit upload %s", att_id, exc_info=e)
            continue
        if not info:
            continue
        name = info.get("name") or info.get("original_name") or info.get("id") or ""
        mime = info.get("mime", "")
        try:
            if upload_handler.is_image_file(name, mime):
                return info
        except Exception:
            continue
    return None


def _recover_empty_session_model(sess, session_id: str, owner: str | None = None) -> bool:
    """Repair display fields from the session's stable normalized route ID."""
    current_model = (getattr(sess, "model", "") or "").strip()
    route_id = str(getattr(sess, "provider_model_route_id", None) or "").strip()
    if not route_id:
        return False
    try:
        route = resolve_chat_route(
            owner=owner or getattr(sess, "owner", None),
            endpoint_id=getattr(sess, "endpoint_id", None),
            model_id=current_model or None,
            model_route_id=route_id,
        )
        if (
            current_model == route.provider_model_id
            and getattr(sess, "endpoint_id", None) == route.public_endpoint_id
            and getattr(sess, "endpoint_url", "") == MANAGED_ENGINE_PUBLIC_URL
            and not getattr(sess, "headers", None)
        ):
            return False
        db = SessionLocal()
        try:
            db_session_q = db.query(DBSession).filter(DBSession.id == session_id)
            if owner:
                db_session_q = db_session_q.filter(DBSession.owner == owner)
            db_session = db_session_q.first()
            if db_session:
                db_session.model = route.provider_model_id
                db_session.endpoint_id = route.public_endpoint_id
                db_session.endpoint_url = MANAGED_ENGINE_PUBLIC_URL
                db_session.provider_model_route_id = route.model_route_id
                db_session.headers = {}
                db_session.updated_at = datetime.utcnow()
                db.commit()
        finally:
            db.close()
        sess.model = route.provider_model_id
        sess.endpoint_id = route.public_endpoint_id
        sess.endpoint_url = MANAGED_ENGINE_PUBLIC_URL
        sess.provider_model_route_id = route.model_route_id
        sess.provider_grant_id = route.provider_grant_id
        sess.headers = {}
        logger.info("Repaired normalized route metadata for session %s", session_id)
        return True
    except ChatRouteUnavailable:
        return False
    except Exception as exc:
        logger.warning("Failed to recover normalized route for %s: %s", session_id, exc)
        return False


def _reconcile_selected_route_from_request(
    request: Request,
    sess,
    session_id: str,
    form_data,
    owner: str | None = None,
) -> bool:
    """Apply the model route the browser selected before streaming.

    The frontend creates a pending chat first and only materializes it on first
    send. Startup/default-model refreshes can race with that UI state, so the
    stream request includes the route selected at click/send time. The posted
    URL is compatibility metadata only and can never authorize a network hop.
    """
    selected_model = str(form_data.get("selected_model") or "").strip()
    selected_endpoint_id = str(form_data.get("selected_endpoint_id") or "").strip()
    selected_endpoint_url = str(form_data.get("selected_endpoint_url") or "").strip()
    selected_route_id = str(form_data.get("selected_model_route_id") or "").strip()
    if not any((selected_model, selected_endpoint_id, selected_endpoint_url, selected_route_id)):
        return False

    if selected_endpoint_url and selected_endpoint_url != MANAGED_ENGINE_PUBLIC_URL:
        raise HTTPException(400, {"code": "selection_invalid", "message": "Selected route did not come from the provider catalogue"})
    stored_route_id = getattr(sess, "provider_model_route_id", None)
    matches_stored = bool(stored_route_id) and all(
        not posted or posted == stored
        for posted, stored in (
            (selected_model, getattr(sess, "model", None)),
            (selected_endpoint_id, getattr(sess, "endpoint_id", None)),
            (selected_route_id, stored_route_id),
        )
    )
    if not matches_stored and not (selected_model and selected_endpoint_id):
        raise HTTPException(400, {"code": "selection_incomplete", "message": "Choose a provider connection and model before changing this chat's selection"})
    try:
        route = resolve_chat_route(
            owner=owner or getattr(sess, "owner", None),
            endpoint_id=getattr(sess, "endpoint_id", None) if matches_stored else selected_endpoint_id,
            model_id=getattr(sess, "model", None) if matches_stored else selected_model,
            model_route_id=stored_route_id if matches_stored else selected_route_id or None,
        )
    except ChatRouteUnavailable as exc:
        raise HTTPException(400, {"code": "selection_invalid", "message": str(exc)}) from exc

    if (
        route.model_route_id == getattr(sess, "provider_model_route_id", None)
        and route.public_endpoint_id == getattr(sess, "endpoint_id", None)
        and route.provider_model_id == getattr(sess, "model", None)
        and getattr(sess, "endpoint_url", "") == MANAGED_ENGINE_PUBLIC_URL
        and not getattr(sess, "headers", None)
    ):
        sess.provider_grant_id = route.provider_grant_id
        return False

    db = SessionLocal()
    try:
        db_query = db.query(DBSession).filter(DBSession.id == session_id)
        if owner:
            db_query = db_query.filter(DBSession.owner == owner)
        db_session = db_query.first()
        if db_session is None:
            manager = getattr(getattr(request.app, "state", None), "session_manager", None)
            ghost = getattr(manager, "sessions", {}).get(session_id)
            if not (getattr(sess, "incognito", False) and ghost is sess and getattr(sess, "owner", None) == owner):
                raise HTTPException(404, "Session not found")
        else:
            db_session.model = route.provider_model_id
            db_session.endpoint_url = MANAGED_ENGINE_PUBLIC_URL
            db_session.endpoint_id = route.public_endpoint_id
            db_session.provider_model_route_id = route.model_route_id
            db_session.headers = {}
            db_session.updated_at = datetime.utcnow()
            db.commit()
    finally:
        db.close()
    sess.model = route.provider_model_id
    sess.endpoint_url = MANAGED_ENGINE_PUBLIC_URL
    sess.endpoint_id = route.public_endpoint_id
    sess.provider_model_route_id = route.model_route_id
    sess.provider_grant_id = route.provider_grant_id
    sess.headers = {}
    logger.info(
        "Reconciled normalized provider route for %s: model=%r connection=%s",
        session_id,
        route.provider_model_id,
        route.connection_id,
    )
    return True


def _owned_incognito_ghost(manager, sess, owner: str) -> bool:
    if not (getattr(sess, "incognito", False) and getattr(sess, "owner", None) == owner
            and getattr(manager, "sessions", {}).get(getattr(sess, "id", None)) is sess):
        return False
    db = SessionLocal()
    try:
        return db.query(DBSession.id).filter(DBSession.id == sess.id).first() is None
    finally:
        db.close()


def _resolve_turn_model_request_options(
    sess, owner: str, raw_selection: Any, *, incognito: bool = False, queued: bool = False,
):
    """Validate one turn's Thinking choice against its current authorized route."""
    route_id = str(getattr(sess, "provider_model_route_id", None) or "").strip()
    if not route_id:
        if raw_selection not in (None, ""):
            raise HTTPException(409, "Model options are unavailable for this chat route")
        return None
    try:
        route = resolve_chat_route(
            owner=owner,
            endpoint_id=getattr(sess, "endpoint_id", None),
            model_id=getattr(sess, "model", None),
            model_route_id=route_id,
        )
        from src.openclank.chat_routing import request_option_route_id
        from src.openclank.provider_request_options import (
            ProviderRequestOptionError,
            persist_session_request_options,
            project_request_options,
            restore_session_request_options,
            validate_request_option_selection,
        )

        option_route_id = request_option_route_id(route)
        descriptors = project_request_options(
            route.capabilities,
            catalog_revision=route.catalog_revision,
            source="engine-catalog",
        )
        selection = None
        if raw_selection not in (None, ""):
            if isinstance(raw_selection, str):
                try:
                    raw_selection = json.loads(raw_selection)
                except (TypeError, json.JSONDecodeError) as exc:
                    raise HTTPException(400, "Invalid model option selection") from exc
            if not isinstance(raw_selection, dict):
                raise HTTPException(400, "Invalid model option selection")
            options = validate_request_option_selection(
                route_id=option_route_id,
                catalog_revision=route.catalog_revision,
                descriptors=descriptors,
                selection=raw_selection,
            )
            if not incognito and not queued:
                persist_session_request_options(
                    sess.id, owner, route_id=route.model_route_id, option_route_id=option_route_id,
                    catalog_revision=route.catalog_revision, descriptors=descriptors, selection=raw_selection,
                )
        else:
            options = {} if incognito else restore_session_request_options(
                sess.id,
                owner,
                route_id=route.model_route_id,
                option_route_id=option_route_id,
                catalog_revision=route.catalog_revision,
                descriptors=descriptors,
                fallback_for_stale=True,
            )
        if not options and descriptors:
            options = {"reasoning_effort": descriptors[0]["default"]}
        selection = {
            "route_id": option_route_id,
            "catalog_revision": route.catalog_revision,
            "options": options,
            "provider_model_route_id": route.model_route_id,
            "provider_model_id": route.provider_model_id,
        }
        return selection
    except HTTPException:
        raise
    except Exception as exc:
        from src.openclank.provider_request_options import ProviderRequestOptionError
        if isinstance(exc, (ChatRouteUnavailable, ProviderRequestOptionError)):
            raise HTTPException(409, str(exc)) from exc
        logger.warning("Could not resolve turn model options: %s", type(exc).__name__)
        raise HTTPException(409, "Model options are unavailable for the current route") from exc


def _set_user_time_from_request(request: Request) -> None:
    """Copy browser timezone headers into the per-request context.

    This is intentionally ephemeral: it is used only while building prompts
    and running tools for this request. It is not persisted or logged.
    """
    try:
        tz_offset = request.headers.get("x-tz-offset")
        tz_name = request.headers.get("x-tz-name")
        from src.user_time import clear_user_time_context, set_user_tz_name, set_user_tz_offset

        clear_user_time_context()
        if tz_offset is not None:
            set_user_tz_offset(tz_offset)
        if tz_name:
            set_user_tz_name(tz_name)
    except Exception:
        pass


def setup_chat_routes(
    session_manager,
    chat_handler,
    chat_processor,
    memory_manager,
    research_handler,
    upload_handler,
    memory_vector=None,
    webhook_manager=None,
    skills_manager=None,
) -> APIRouter:
    router = APIRouter(tags=["chat"])
    from routes.vibe_check_routes import install as install_review_routes

    install_review_routes(router, _verify_session_owner, session_manager)

    def _model_option_view(session_id: str, request: Request):
        _verify_session_owner(request, session_id)
        sess = session_manager.get_session(session_id)
        owner = effective_user(request) or ""
        route_id = str(getattr(sess, "provider_model_route_id", None) or "").strip()
        if not route_id:
            raise HTTPException(409, "This chat has no authorized model route yet")
        try:
            route = resolve_chat_route(
                owner=owner,
                endpoint_id=getattr(sess, "endpoint_id", None),
                model_id=getattr(sess, "model", None),
                model_route_id=route_id,
            )
            from src.openclank.chat_routing import request_option_route_id
            from src.openclank.provider_request_options import (
                ProviderRequestOptionError,
                project_request_options,
                restore_session_request_options,
                validate_request_option_selection,
            )
            public_route_id = request_option_route_id(route)
            descriptors = project_request_options(
                route.capabilities,
                catalog_revision=route.catalog_revision,
                source="engine-catalog",
            )
            if not descriptors:
                return {"route_id": public_route_id, "catalog_revision": route.catalog_revision,
                        "descriptors": [], "selection": None}
            if getattr(sess, "incognito", False):
                manager = getattr(request.app.state, "session_manager", None)
                if not _owned_incognito_ghost(manager, sess, owner):
                    raise HTTPException(404, "Session not found")
                return {"route_id": public_route_id, "catalog_revision": route.catalog_revision,
                        "descriptors": descriptors, "selection": None}
            options = restore_session_request_options(
                session_id, owner, route_id=route.model_route_id,
                option_route_id=public_route_id, catalog_revision=route.catalog_revision,
                descriptors=descriptors,
                fallback_for_stale=True,
            )
            db = SessionLocal()
            try:
                db_row = db.query(DBSession).filter(
                    DBSession.id == session_id, DBSession.owner == owner
                ).first()
                stored_state = dict(getattr(db_row, "mimo_state", None) or {}) if db_row else {}
            finally:
                db.close()
            stored = stored_state.get("model_request_options")
            selection = None if stored is None else {
                "route_id": public_route_id,
                "catalog_revision": route.catalog_revision,
                "options": options,
            }
            return {"route_id": public_route_id, "catalog_revision": route.catalog_revision,
                    "descriptors": descriptors, "selection": selection}
        except HTTPException:
            raise
        except Exception as exc:
            from src.openclank.provider_request_options import ProviderRequestOptionError
            if isinstance(exc, (ChatRouteUnavailable, ProviderRequestOptionError)):
                raise HTTPException(409, str(exc)) from exc
            logger.warning("Model option projection unavailable: %s", type(exc).__name__)
            raise HTTPException(409, "Model options are unavailable for this chat route") from exc

    @router.get("/api/session/{session_id}/model-options")
    async def get_chat_model_options(session_id: str, request: Request):
        return _model_option_view(session_id, request)

    @router.patch("/api/session/{session_id}/model-options")
    async def set_chat_model_options(session_id: str, request: Request):
        view = _model_option_view(session_id, request)
        if not view["descriptors"]:
            raise HTTPException(409, "Thinking options are unavailable for this model")
        try:
            payload = await request.json()
        except Exception as exc:
            raise HTTPException(400, "Invalid model option selection") from exc
        if not isinstance(payload, dict) or not isinstance(payload.get("selection"), dict):
            raise HTTPException(400, "A route-bound model option selection is required")
        sess = session_manager.get_session(session_id)
        owner = effective_user(request) or ""
        if getattr(sess, "incognito", False):
            validated = _resolve_turn_model_request_options(sess, owner, payload["selection"], incognito=True)
            return {**view, "selection": {key: validated[key] for key in ("route_id", "catalog_revision", "options")}}
        route = resolve_chat_route(
            owner=owner,
            endpoint_id=getattr(sess, "endpoint_id", None),
            model_id=getattr(sess, "model", None),
            model_route_id=str(getattr(sess, "provider_model_route_id", None) or ""),
        )
        from src.openclank.chat_routing import request_option_route_id
        from src.openclank.provider_request_options import persist_session_request_options
        try:
            persist_session_request_options(
                session_id, owner, route_id=route.model_route_id,
                option_route_id=request_option_route_id(route),
                catalog_revision=route.catalog_revision,
                descriptors=view["descriptors"], selection=payload["selection"],
            )
        except Exception as exc:
            raise HTTPException(409, str(exc)) from exc
        return _model_option_view(session_id, request)

    # ------------------------------------------------------------------ #
    # POST /api/chat_stream
    # ------------------------------------------------------------------ #
    @router.post("/api/chat_stream")
    async def chat_stream(request: Request) -> StreamingResponse:
        try:
            return await _chat_stream(request)
        finally:
            ticket = getattr(request.state, "followup_foreground_start", None)
            if ticket:
                followups.foreground_ready(ticket)
                request.state.followup_foreground_start = None
            root = getattr(request.state, "browser_claim_root", None)
            if root:
                _preparing_browser_roots.discard(root)

    from src.openclank.browser_followups import BrowserFollowups
    followups = BrowserFollowups(chat_stream, _verify_session_owner, session_manager)
    followups.install(router)
    lifecycle_context = getattr(session_manager, 'lifecycle_context', None)
    if lifecycle_context is not None:
        lifecycle_context.browser_followups = followups

    async def _chat_stream(request: Request) -> StreamingResponse:
        # This handler is entered inside the middleware's account admission.
        # Freeze before the first await; a later lookup must not adopt a new
        # account that happens to reuse the same username.
        _tui_guard = getattr(request.state, 'tui_turn_guard', None)
        if _tui_guard is not None:
            from src.openclank.tui_turns import TuiTurnGuard
            if type(_tui_guard) is not TuiTurnGuard:
                raise HTTPException(403, 'TUI turn unavailable')
        _connector_guard = getattr(request.state, 'connector_turn_guard', None)
        if _connector_guard is not None and _tui_guard is not None:
            raise HTTPException(403, 'Conflicting turn authorities')
        if _connector_guard is not None:
            from src.openclank.connector_turns import ConnectorTurnGuard
            if type(_connector_guard) is not ConnectorTurnGuard:
                raise HTTPException(403, 'Connector turn unavailable')
        _channel_guard = None
        if getattr(request.state, 'api_token', False) and getattr(request.state, 'api_token_client_kind', None) == 'channel':
            from dataclasses import replace
            from src.openclank.channels.turn_guard import ChannelTurnGuard, current_channel_turn
            _channel_owner = effective_user(request)
            _auth = getattr(request.app.state, 'auth_manager', None)
            _account = _auth.account_id(_channel_owner) if _auth and _channel_owner else None
            try:
                _claimed = current_channel_turn.get()
                if (type(_claimed) is not ChannelTurnGuard or _claimed.owner != _channel_owner
                        or _claimed.account != _account):
                    raise PermissionError("Channel event origin unavailable")
                _current = request.app.state.capture_original_credential(request, _channel_owner, _account)
                _channel_guard = replace(_claimed, credential_current=_current)
                _channel_guard.assert_current()
            except Exception as exc:
                raise HTTPException(403, 'Channel credential unavailable') from exc
        schedule = getattr(request.state, "native_cron_occurrence", None)
        if schedule is not None:
            from src.openclank.native_chat_cron import NativeCronOccurrence
            if (type(schedule) is not NativeCronOccurrence or schedule.app is not request.app
                    or any((_connector_guard, _tui_guard, _channel_guard)) or not schedule.current()):
                raise HTTPException(403, "Scheduled Chat authorization unavailable")
        client_turn_id = schedule.marker if schedule is not None else _browser_turn_marker(request)
        if client_turn_id and (_tui_guard is not None or _connector_guard is not None or _channel_guard is not None):
            raise HTTPException(400, "Browser turn marker unavailable for this caller")
        if client_turn_id:
            from src.readiness import native_foreground_readiness
            native_status = native_foreground_readiness(
                getattr(request.app.state, "mimo_supervisor", None),
                getattr(request.app.state, "native_foreground_startup_error", None),
                native_process=getattr(request.app.state, "native_foreground_process", None),
            )
            if native_status is not None and not native_status["ok"]:
                raise HTTPException(503, {"code": "native_foreground_startup_unavailable",
                                          "message": native_status["error"]})
        _input_owner = (_connector_guard.owner if _connector_guard is not None else
                        _tui_guard.owner if _tui_guard is not None else
                        _channel_guard.owner if _channel_guard is not None else getattr(request.state, 'current_user', None))
        _input_account = None
        from src.openclank.account_request_barrier import _current_admission
        _input_admission = _current_admission.get()
        _input_barrier = getattr(request.app.state, 'account_request_barrier', None)
        try:
            auth = getattr(request.app.state, 'auth_manager', None)
            if (schedule is not None or getattr(request.state, 'authenticated', False)) and auth is not None and isinstance(_input_owner, str):
                candidate = auth.account_id(_input_owner)
                if candidate and auth.username_for_account_id(candidate) == _input_owner:
                    _input_account = candidate
        except Exception:
            pass
        # Retain the actual ingress credential only as a private in-process check.
        _original_credential_current = None
        _original_credential_factory = getattr(request.app.state, 'capture_original_credential', None)
        try:
            capture = _original_credential_factory
            if _input_account and callable(capture):
                candidate = capture(request, _input_owner, _input_account)
                if callable(candidate) and candidate():
                    _original_credential_current = candidate
        except Exception:
            pass
        if schedule is not None:
            if (_input_owner, _input_account) != (schedule.owner, schedule.account):
                raise HTTPException(403, "Scheduled Chat account changed")
            _original_credential_current = schedule.current
        if _tui_guard is not None and (_input_owner != _tui_guard.owner or _input_account != _tui_guard.account
                or _original_credential_current is None or _tui_guard.current() is not True):
            raise HTTPException(403, 'Original TUI admission unavailable')
        # Capture the original human account admission before any await.  A
        # missing private profile keeps the ordinary chat path unchanged.
        _provider_policy_admission = None
        _provider_policy_store = getattr(request.app.state, 'provider_store', None)
        if (_connector_guard is None and _provider_policy_store is not None and getattr(request.state, 'authenticated', False)
                and not getattr(request.state, 'api_token', False)
                and not getattr(request.state, 'internal_tool_authenticated', False)):
            from src.openclank.provider_human_policy import capture_human_provider_policy
            _provider_policy_admission = capture_human_provider_policy(request, _provider_policy_store)
        body = None
        try:
            if request.headers.get("content-type", "").startswith("application/json"):
                try:
                    body = await request.json()
                except json.JSONDecodeError as e:
                    raise HTTPException(400, f"Invalid JSON: {e}")
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(400, f"Request parsing error: {e}")

        _set_user_time_from_request(request)

        form_data = await request.form()
        message = form_data.get("message")
        session = form_data.get("session")
        attachments = form_data.get("attachments")
        use_web = form_data.get("use_web") or (body or {}).get("use_web")
        use_research = form_data.get("use_research") or (body or {}).get("use_research")
        time_filter = form_data.get("time_filter")
        preset_id = form_data.get("preset_id")
        # Issue #3229: API callers send JSON, not FormData.  Read from the
        # JSON body as fallback so callers who send {"allow_bash": true}
        # actually get bash enabled.
        allow_bash = form_data.get("allow_bash") or (body or {}).get("allow_bash")
        allow_web_search = form_data.get("allow_web_search", (body or {}).get("allow_web_search"))
        use_rag = form_data.get("use_rag")
        search_context = form_data.get("search_context")  # pre-fetched web search results (compare mode)
        raw_model_options = form_data.get("model_options")
        if raw_model_options in (None, "") and isinstance(body, dict):
            raw_model_options = body.get("model_options")
        buddy_help = form_data.get("buddy_help")
        buddy_selection = form_data.get("buddy_selection")
        buddy_system_prompt = ""
        if buddy_selection is not None and buddy_help != "Selected text":
            raise HTTPException(400, "Buddy selection requires selected text help.")
        if buddy_help is not None:
            from src.openclank.official_docs import buddy_help_prompt
            if not _input_account or getattr(request.state, "api_token", False) or _connector_guard or _tui_guard:
                raise HTTPException(403, "Buddy help requires an active browser account.")
            try:
                buddy_system_prompt = buddy_help_prompt(buddy_help, form_data.get("buddy_locale"))
            except ValueError as exc:
                raise HTTPException(400, str(exc)) from exc
            message = f"Buddy help · {buddy_help}"
            if buddy_help == "Selected text":
                if not isinstance(buddy_selection, str) or not buddy_selection.strip() or len(buddy_selection) > 2000:
                    raise HTTPException(400, "Buddy selection must contain up to 2,000 characters.")
                message += "\n\n" + buddy_selection
            use_web = use_research = attachments = search_context = preset_id = None
            allow_bash = allow_web_search = use_rag = "false"
        active_copal_context = _parse_active_copal_context(
            form_data.get("active_copal_context") or (body or {}).get("active_copal_context")
        )
        active_copal_help_context = _parse_active_copal_help_context(
            form_data.get("active_help_context") or (body or {}).get("active_help_context")
        )
        raw_appearance = form_data.get("deliverable_appearance")
        if raw_appearance in (None, "") and isinstance(body, dict):
            raw_appearance = body.get("deliverable_appearance")
        deliverable_appearance = None
        if raw_appearance not in (None, ""):
            from src.openclank.deliverable_appearance import validate_deliverable_appearance
            try: deliverable_appearance = validate_deliverable_appearance(raw_appearance)
            except (TypeError, ValueError): raise HTTPException(400, "Invalid deliverable appearance")
        compare_mode = str(form_data.get("compare_mode") or (body or {}).get("compare_mode") or "").lower() == "true"
        if not compare_mode:
            _require_detached_admission()
        incognito = str(form_data.get("incognito") or (body or {}).get("incognito") or "").lower() == "true"
        observe_code_activity = str(form_data.get('observe_code_activity') or (body or {}).get('observe_code_activity') or '').lower() == 'true'
        plan_mode = str(form_data.get("plan_mode") or (body or {}).get("plan_mode") or "").lower() == "true"
        requested_mode = str(form_data.get("mode") or (body or {}).get("mode") or "").lower()
        # "plan" as a mode value is the modern spelling of the legacy
        # plan_mode=true form flag.
        if requested_mode == "plan":
            plan_mode = True
        if requested_mode not in ("", "agent", "chat", "plan"):
            raise HTTPException(400, f"Unsupported mode: {requested_mode!r}")
        # chat = read-only tool surface with no plan machinery; plan = the
        # same surface plus the plan directive and plan files; agent = full
        # tool scope.
        if buddy_help and (incognito or compare_mode or not session):
            raise HTTPException(400, "Buddy help requires a regular chat.")
        plan_mode = plan_mode and not buddy_help
        chat_mode = "chat" if buddy_help else ("plan" if plan_mode else (requested_mode or "agent"))
        if buddy_help:
            active_copal_context = active_copal_help_context = None
            observe_code_activity = False
            deliverable_appearance = None
        # Capture the stable Workspace assertion now, but resolve it only after
        # session ownership and the stored session binding are known below.
        workspace_id_supplied = (
            "workspace_id" in form_data
            or bool(isinstance(body, dict) and "workspace_id" in body)
        )
        requested_workspace_id = str(
            form_data.get("workspace_id") or (body or {}).get("workspace_id") or ""
        ).strip()
        requested_legacy_workspace = (
            form_data.get("workspace") or (body or {}).get("workspace")
        )
        workspace = ""
        selected_workspace_id = ""
        workspace_rejected = ""
        # Approval is resolved from the owner/session-scoped server state after
        # the session is verified below. Browser-supplied plan text is never
        # trusted as an execution capability.
        approved_plan = ""
        approved_plan_identity = None
        user_requested_agent = True
        _search_enabled = web_search_enabled_for_turn(allow_web_search, use_web)
        _tool_intent = None
        _explicit_web_intent = False
        _explicit_browser_intent = False
        active_doc_id = "" if buddy_help else form_data.get("active_doc_id", "").strip()
        logger.info(f"[doc-inject] chat_mode={chat_mode}, active_doc_id={active_doc_id!r}")

        # Active email reader — when the user has an email open in the UI, the
        # frontend passes its uid/folder/account so "reply", "summarize this",
        # etc. resolve to the real email instead of the agent inventing a
        # fake markdown draft.
        active_email_uid = "" if buddy_help else form_data.get("active_email_uid", "").strip()
        active_email_folder = form_data.get("active_email_folder", "INBOX").strip() or "INBOX"
        active_email_account = form_data.get("active_email_account", "").strip()
        active_email_ctx: Optional[Dict[str, str]] = None
        try:
            # Attachment-only sends: skip the message-required check when the
            # user has attached one or more files (the attachment IS the action).
            _has_atts = (
                bool(body and isinstance(body.get("attachments"), list) and body["attachments"])
                or bool(form_data.get("attachments"))
            )
            message, session = coerce_message_and_session(
                body, message, session, session_manager, allow_empty=_has_atts,
            )
            _tool_intent = _classify_tool_intent(message) if isinstance(message, str) else None
            _explicit_browser_intent = bool(re.search(
                r"\b(?:browser|browse|playwright|click|website|webpage)\b",
                str(message or ""),
                re.IGNORECASE,
            ))
            # Verify ownership AFTER coerce (which may resolve a default session)
            # but BEFORE loading. Prevents cross-user session hijack.
            if schedule is not None:
                if session != schedule.chat or not schedule.current():
                    raise HTTPException(403, "Scheduled Chat destination changed")
            else:
                _verify_session_owner(request, session)
            sess = session_manager.get_session(session)
            owner = effective_user(request)
            if _tui_guard is not None and (session != _tui_guard.session_id or owner != _tui_guard.owner
                    or incognito or compare_mode or _tui_guard.current() is not True):
                raise HTTPException(403, 'Original TUI turn changed')
            if _channel_guard is not None and (session != _channel_guard.session or owner != _channel_guard.owner
                    or incognito or compare_mode):
                raise HTTPException(403, "Original channel turn changed")
            if schedule is not None and (schedule.chat != session or owner != schedule.owner or chat_mode != "chat"
                                     or incognito or compare_mode or not schedule.current()):
                raise HTTPException(403, "Scheduled Chat destination changed")
            is_ghost = bool(getattr(sess, "incognito", False))
            if is_ghost != incognito or (is_ghost and not _owned_incognito_ghost(session_manager, sess, owner)):
                raise HTTPException(409, "Session privacy mode changed; select the matching chat")
            if not incognito and not compare_mode and not getattr(request.state, "queued_followup", False):
                request.state.followup_foreground_start = followups.foreground_start(session)
            browser_root = None
            if (not client_turn_id and not incognito and not compare_mode
                    and not any((_connector_guard, _tui_guard, _channel_guard))
                    and getattr(request.state, "authenticated", False) and not getattr(request.state, "api_token", False)
                    and not getattr(request.state, "internal_tool_authenticated", False)):
                client_turn_id = str(uuid.uuid4())
            if client_turn_id and not incognito and not compare_mode:
                # Reserve before routing updates, preprocessing, tools or prompt delivery.
                try:
                    browser_root = _claim_browser_turn(session, owner, client_turn_id, body, form_data)
                except SQLAlchemyError as exc:
                    raise HTTPException(503, {"code": "turn_receipt_unavailable",
                        "message": "The Host could not confirm this send in storage. Check the original turn."}) from exc
                request.state.browser_claim_root = browser_root
                runtime = getattr(getattr(request.app.state, 'mimo_supervisor', None), '_s05_foreground_runtime', None)
                if getattr(runtime, 'foreground_only', False):
                    request.state.fresh_browser_runtime = runtime
            if not plan_mode and not buddy_help:
                approved_plan = _server_approved_plan(session, owner or "")
                if approved_plan and chat_mode == "agent":
                    approved_plan_state = _server_approved_plan_state(session, owner or "")
                    approved_plan_identity = (approved_plan_state.get("revision"), approved_plan_state.get("digest"))
            stored_workspace_id = str(
                getattr(sess, "workspace_id", None) or ""
            ).strip()
            selected_workspace_id = _selected_chat_workspace_id(
                stored_workspace_id,
                supplied=workspace_id_supplied,
                requested_workspace_id=requested_workspace_id,
            )
            workspace, workspace_rejected = _resolve_chat_workspace_binding(
                request,
                selected_workspace_id=selected_workspace_id,
                stored_workspace_id=stored_workspace_id,
                workspace_id_supplied=workspace_id_supplied,
                requested_legacy_workspace=requested_legacy_workspace,
                owner=owner,
            )
            active_copal_context = await _revalidate_active_copal_context(
                active_copal_context,
                owner=owner,
                bridge=getattr(request.app.state, "copal_bridge", None),
            )
            active_copal_help_context = await _revalidate_active_copal_help_context(
                active_copal_help_context,
                active_copal_context=active_copal_context,
                owner=owner,
                bridge=getattr(request.app.state, "copal_bridge", None),
                owner_subject_id=_immutable_account_id(request, owner),
            )
            _reconcile_selected_route_from_request(request, sess, session, form_data, owner=owner)
            if _clear_orphaned_session_endpoint(sess, owner=owner):
                raise HTTPException(400, {"code": "selection_invalid",
                    "message": "Selected model endpoint was removed. Pick another model in Settings."})
            # Issue #587: picker shows a model from the endpoint cache but
            # s.model never made it onto the DB row (first-send race after
            # endpoint setup, or a previous endpoint delete/recreate). Pull
            # the first cached model off the matching endpoint so the
            # upstream isn't called with model="" (which surfaces as a
            # generic 401/503).
            _recover_empty_session_model(sess, session, owner=owner)
            if not getattr(sess, "model", "").strip():
                raise HTTPException(
                    400,
                    {"code": "selection_invalid",
                     "message": "No model selected for this chat. Open the model picker and choose one before sending."},
                )
        except SessionNotFoundError as e:
            raise HTTPException(404, str(e))
        except (ValueError, ValidationError):
            raise HTTPException(400, "Invalid request parameters")

        # Always reset between requests so a stale active-email pointer from
        # a previous turn (different reader closed, different account, etc.)
        # can't leak in when the user has no email open this turn.
        try:
            from src.tool_implementations import clear_active_email
            clear_active_email()
        except Exception:
            pass
        if active_email_uid:
            active_email_ctx = {
                "uid": active_email_uid,
                "folder": active_email_folder,
                "account": active_email_account,
            }
            # Try to enrich with subject + from so the agent's system prompt
            # block can quote them. Best-effort: a stale cache is fine, a
            # missing email just means we pass uid/folder/account only.
            try:
                from routes.email_routes import _read_cache_get, _read_cache_key
                _ck = _read_cache_key(active_email_account or None, active_email_folder, active_email_uid, owner=get_current_user(request))
                _cached_email = _read_cache_get(_ck)
                if _cached_email and isinstance(_cached_email, dict):
                    active_email_ctx["subject"] = str(_cached_email.get("subject") or "")
                    active_email_ctx["from"] = str(
                        _cached_email.get("from_address")
                        or _cached_email.get("from")
                        or _cached_email.get("from_name")
                        or ""
                    )
                    _body_preview = (_cached_email.get("body") or "")[:2000]
                    if _body_preview:
                        active_email_ctx["body_preview"] = _body_preview
            except Exception as _e:
                logger.debug(f"[email-inject] cache enrich skipped: {_e}")
            # Stash so email tools can resolve "this email" without UID guessing.
            try:
                from src.tool_implementations import set_active_email
                set_active_email(
                    uid=active_email_uid,
                    folder=active_email_folder,
                    account=active_email_account or None,
                    subject=active_email_ctx.get("subject"),
                    sender=active_email_ctx.get("from"),
                )
            except Exception as _e:
                logger.debug(f"[email-inject] set_active_email failed: {_e}")
            logger.info(
                "[email-inject] active_email uid=%s folder=%s account=%s subject=%r",
                active_email_uid, active_email_folder, active_email_account or "(default)",
                active_email_ctx.get("subject", ""),
            )

        # ------------------------------------------------------------------ #
        # Privilege gates that must fire BEFORE any LLM work / token spend.
        #   1. allowed_models — reject if session.model isn't in the user's
        #      configured allowlist (empty list = "no restriction").
        #   2. max_messages_per_day — count user-role ChatMessage rows owned
        #      by this user in the last UTC day; 429 if at/over the cap.
        auth = getattr(request.app.state, "auth_manager", None)
        if not owner or auth is None or auth.get_privileges(owner).get("can_use_agent") is not True:
            raise HTTPException(403, {"code": "agent_disabled", "message": "Agent access is disabled for this account."})
        _enforce_chat_privileges(request, sess)

        # Provider credentials are leased only inside the managed engine. A
        # canonical chat session never reconstructs or persists auth headers.
        sess.headers = {}
        try:
            model_target = _resolved_session_target(sess, lifecycle="ephemeral" if incognito else "persistent")
        except HTTPException as exc:
            raise HTTPException(exc.status_code, {"code": "selection_invalid", "message": exc.detail}) from exc
        model_request_options = _resolve_turn_model_request_options(
            sess, owner or "", raw_model_options, incognito=incognito,
            queued=bool(getattr(request.state, "queued_followup", False)),
        ) if model_target.transport == "acp" else None
        # One root identity spans the main chat operation and every model
        # child/tool operation it launches. It is persisted in the user
        # message metadata by build_chat_context; a session ID is never used
        # as an operation ID because sessions contain many independent roots.
        root_operation_id = (_connector_guard.root_id if _connector_guard is not None else
                             _tui_guard.root_id if _tui_guard is not None else
                             _channel_guard.root_id if _channel_guard is not None else browser_root or f"root_{uuid.uuid4().hex}")
        _style_turn = None
        _review_prior = {}
        if not incognito and _input_account and _input_owner == owner:
            # Capture the canonical row once for this root, under its original named account.
            from src.default_persona import capture_style_turn
            with SessionLocal() as _style_db:
                _style_row = _style_db.query(DBSession).filter(DBSession.id == session, DBSession.owner == owner).first()
                if _style_row is None:
                    raise HTTPException(409, 'Chat style is unavailable')
                _review_prior = (_style_row.mimo_state or {}).get("guided_review_v1") or {}
            _style_turn = capture_style_turn(owner=owner, account_id=_input_account, chat_id=session,
                    root_operation_id=root_operation_id, mode=_style_row.response_style, revision=_style_row.response_style_revision)

        # Check for research_pending BEFORE mode persist overwrites it
        do_research = str(use_research).lower() == "true"
        if not do_research and not buddy_help:
            if get_session_mode(session) == 'research_pending':
                if _connector_guard is not None:
                    raise HTTPException(409, 'Connector turn cannot start a pending research workflow')
                do_research = True
                logger.info(f"Session {session} in research_pending — auto-triggering research")

        att_ids = []
        if not buddy_help and body and isinstance(body.get("attachments"), list):
            att_ids = [str(x) for x in body["attachments"]]
        elif attachments:
            try:
                att_ids = [str(x) for x in json.loads(attachments)]
            except Exception as e:
                logger.warning("Failed to parse attachments JSON, ignoring attachments", exc_info=e)

        image_generation_session = _is_image_generation_session(sess, owner=effective_user(request))
        if buddy_help and image_generation_session:
            raise HTTPException(400, "Buddy needs a chat model to explain this.")
        no_memory = bool(buddy_help) or str(form_data.get("no_memory") or (body or {}).get("no_memory") or (body or {}).get("noMemory") or "").lower() == "true"
        _turn_memory_prefs = _load_prefs_for_user(owner) or {}
        review_turn = None
        review_active = False
        temporary_review = sess if incognito else None
        review_workspace = "" if incognito else selected_workspace_id or ""
        if incognito:
            _review_prior = getattr(sess, "guided_review_v1", None) or {}
        if ((browser_root or (incognito and not compare_mode)) and _input_account and _input_owner == owner
                and _original_credential_current and not buddy_help and not workspace_rejected
                and not request.headers.get("X-OpenClank-Replayed-Input")
                and not any((_connector_guard, _channel_guard, _tui_guard, schedule))
                and isinstance(message, str)):
            from src.openclank import treehouse_tutor, vibe_check

            course_request = treehouse_tutor.parse_request(message)
            vibe_enabled = not incognito
            review_running = _review_prior.get("status") in vibe_check.RUNNING
            revision_header = request.headers.get("X-OpenClank-Review-Revision")
            expected = int(revision_header) if revision_header and re.fullmatch(r"[0-9]{1,15}", revision_header) else None
            if expected is not None and (not review_running or not (vibe_enabled or _review_prior.get("kind") == "course")):
                raise HTTPException(409, {"code": "review_conflict", "message": "The review ended before this reply. Check the current chat status."})
            if (course_request or vibe_check.explicit(message)
                    or (review_running and _review_prior.get("kind") == "course")
                    or vibe_enabled and (review_running
                        or (_turn_memory_prefs.get("vibe_check_suggest") is True and not do_research and not image_generation_session)
                        or (_turn_memory_prefs.get("vibe_check_phrases") is True and vibe_check.phrase_topic(message)))):
                if image_generation_session:
                    raise HTTPException(409, {"code": "review_conflict", "message": "Choose a chat model for this review."})
                review_prefs = {} if incognito else _turn_memory_prefs
                if do_research:
                    review_prefs = {**review_prefs, "vibe_check_suggest": False}
                try:
                    review_turn = vibe_check.prepare(
                        chat=session, owner=owner, account=_input_account, workspace=review_workspace,
                        root=root_operation_id, text=message, prefs=review_prefs,
                        current=_original_credential_current, expected=expected, course_request=course_request,
                        course_workspace=(active_copal_context or {}).get("workspace") or "default",
                        temporary=temporary_review,
                    )
                except vibe_check.ReviewConflict as exc:
                    raise HTTPException(409, {"code": "review_conflict", "message": str(exc)}) from exc
                review_active = bool(review_turn and review_turn.active)
                if review_active:
                    do_research = False
                    use_web = False
                    use_rag = False
                    no_memory = True
                    _explicit_web_intent = False
                    _explicit_browser_intent = False
                    _tool_intent = None
                    approved_plan = None
        turn_policy_snapshot = normalize_turn_policy_snapshot({
            "version": 1,
            "mode": chat_mode,
            "allowBash": None if allow_bash is None else str(allow_bash).lower() == "true",
            "allowWebSearch": None if allow_web_search is None else str(allow_web_search).lower() == "true",
            "useWeb": str(use_web).lower() == "true",
            "useResearch": do_research,
            "compareMode": compare_mode,
            "incognito": incognito,
            "noMemory": no_memory,
        })
        # Freeze the authenticated root identity and choices independently of
        # optional capture. Missing identity leaves only seed bootstrap unavailable.
        _seed_account = None
        _seed_target = None
        _seed_pool = None
        _seed_owner = effective_user(request) or owner
        if not incognito and not no_memory and not compare_mode:
            try:
                from src.openclank.chat_source_bridge import canonical_source_provider
                from src.openclank.memory_job_admission import SingleHostProfile, TargetAuthority
                _seed_auth = getattr(request.app.state, "auth_manager", None)
                _seed_supervisor = getattr(request.app.state, "mimo_supervisor", None)
                _seed_profile = getattr(request.app.state, "s05_profile", None)
                _seed_provider = canonical_source_provider(request.app.state)
                _seed_account = _seed_auth.account_id(_seed_owner) if _seed_auth else None
                if (not _seed_account or _seed_auth.username_for_account_id(_seed_account) != _seed_owner
                        or _seed_supervisor is None or type(_seed_profile) is not SingleHostProfile
                        or _seed_provider is None or _seed_profile.provider is not _seed_provider
                        or not _seed_provider._host_bounded_write_available()):
                    raise ValueError("seed root authority unavailable")
                _seed_pool = _seed_supervisor.owner_lifecycle_pool()
                _seed_target = await asyncio.wait_for(asyncio.to_thread(
                    TargetAuthority(auth_manager=_seed_auth,supervisor=_seed_pool).resolve,_seed_account), timeout=0.05)
            except Exception:
                _seed_account = _seed_target = _seed_pool = None
        memory_read_allowed = _agent_memory_read_allowed(
            _turn_memory_prefs,
            incognito=incognito,
            no_memory=no_memory,
        )
        pre_context_tool_policy = build_effective_tool_policy(
            last_user_message=message,
        )
        allow_tool_preprocessing = not review_active and not buddy_help and not incognito and not pre_context_tool_policy.block_all_tool_calls and _connector_guard is None and _channel_guard is None

        if (_connector_guard is not None or _channel_guard is not None) and memory_manager.process_inline_memory_command(message)[0]:
            raise HTTPException(409, 'Inline memory commands are unavailable for this external turn')
        memory_response = None
        if not review_active and not pre_context_tool_policy.blocks("manage_memory"):
            is_memory_cmd, _ = memory_manager.process_inline_memory_command(message)
            if is_memory_cmd:
                from src.auth_helpers import require_privilege
                require_privilege(request, "can_manage_memory")
            memory_response = await chat_handler.handle_memory_command(
                sess,
                message,
                owner=owner,
                incognito=incognito,
                no_memory=no_memory,
            )
        if memory_response:
            async def inline_memory_stream():
                yield f'data: {json.dumps({"delta": memory_response})}\n\n'
                yield "data: [DONE]\n\n"

            return StreamingResponse(inline_memory_stream(), media_type="text/event-stream")

        # Optional origin evidence is captured before message persistence.
        # Missing schema/policy leaves normal chat working with unknown origin.
        origin_admission = None
        if not incognito and _channel_guard is None:
            try:
                from src.openclank.chat_source_bridge import HostOriginAdmission, origin_available
                from src.openclank.conversation_archive import get_conversation_archive
                from src.openclank.memory_policy import STORE
                with SessionLocal() as origin_db:
                    if origin_available(origin_db):
                        origin_owner = effective_user(request) or owner
                        auth = getattr(request.app.state, "auth_manager", None)
                        privileges = auth.get_privileges(origin_owner) if auth else {}
                        memory_privilege = bool(privileges.get("can_manage_memory", True))
                        snapshot = STORE.effective_snapshot(origin_owner, read_privilege=memory_privilege,
                            write_privilege=memory_privilege, incognito=incognito, no_memory=no_memory, compare_mode=compare_mode)
                        if snapshot.get("eligibility_state") != "available" or type(snapshot.get("capture_allowed")) is not bool or not isinstance(snapshot.get("fingerprint"), str) or not re.fullmatch(r"[0-9a-f]{64}", snapshot["fingerprint"]):
                            raise ValueError("memory policy snapshot unavailable")
                        account = get_conversation_archive().resolve_owner(origin_owner)
                        origin_admission = HostOriginAdmission(account, session, root_operation_id,
                            json.dumps(turn_policy_snapshot, sort_keys=True, separators=(",", ":")),
                            snapshot["fingerprint"], snapshot["capture_allowed"])
            except Exception:
                logger.warning("host origin admission unavailable")
        # Build disabled-tools set from frontend toggles + user privileges
        disabled_tools = set()
        if is_web_search_explicitly_denied(allow_web_search):
            disabled_tools.update({"trigger_research", "manage_research"})
        # The shared resolver applies the frozen request toggles after all
        # live authority denies have been assembled below.
        _explicit_web_intent = _explicit_web_intent or bool(_tool_intent and _tool_intent.category == "web")
        if _explicit_web_intent:
            # A direct lookup/search request should not drift into personal
            # tools or shell fallbacks. It can only use web_search/web_fetch
            # when the request's explicit web setting enabled them.
            disabled_tools.update({
                "bash", "python",
                "search_chats", "manage_skills", "manage_memory", "recall_memory",
                "read_file", "write_file", "edit_file",
                "create_document", "edit_document", "update_document",
                "send_email", "reply_to_email",
                "manage_notes", "manage_calendar", "manage_tasks",
                "api_call",
            })

        # Active email reader open → strip the tools that let the agent drift
        # away from the visible email or skip review. The only allowed compose
        # path is ui_control open_email_reply, which opens the same draft editor
        # as the Reply button with the generated body pre-filled. This prevents
        # the model from falling back to direct SMTP when it botches a draft
        # call, and prevents fake email-shaped documents.
        if active_email_ctx and active_email_ctx.get("uid"):
            disabled_tools.update({
                "create_document",
                "send_email",
                "reply_to_email",
                "mcp__email__send_email",
                "mcp__email__reply_to_email",
            })

        # Every optional capability is explicitly granted by the active account policy.
        _user = owner
        auth = getattr(request.app.state, "auth_manager", None)
        _privs = auth.get_privileges(_user) if auth and _user else {}
        if _privs.get("can_use_agent") is not True:
            raise HTTPException(403, {"code": "agent_disabled", "message": "Agent access is disabled for this account."})
        if _privs.get("can_use_bash") is not True:
            disabled_tools.update({"bash", "python"})
        if _privs.get("can_use_browser") is not True:
            disabled_tools.update({"browser", "builtin_browser"})
        if _privs.get("can_use_documents") is not True:
            disabled_tools.update({"create_document", "edit_document", "update_document", "suggest_document"})
        if _privs.get("can_generate_images") is not True:
            disabled_tools.add("generate_image")
        if _privs.get("can_manage_memory") is not True:
            disabled_tools.update({"manage_memory", "recall_memory", "manage_skills"})

        # Native OpenCode file/search tools never inherit authority from
        # the child process CWD. The current owner/workspace projection exposes
        # only Rust-backed private file lifetools. Process execution retains its
        # OS boundary and interactive approval policy.
        from src.tool_security import unavailable_strict_agent_tools
        disabled_tools.update(unavailable_strict_agent_tools(_user, workspace, workspace_id=selected_workspace_id, chat_id=session))

        # Global admin disabled tools
        from src.settings import get_setting
        _global_disabled = get_setting("disabled_tools", [])
        if _global_disabled and isinstance(_global_disabled, list):
            disabled_tools.update(_global_disabled)
        if "browser" in disabled_tools:
            disabled_tools.update(BROWSER_TOOL_NAMES)

        _nonmode_policy = build_effective_tool_policy(disabled_tools=disabled_tools, last_user_message=message)
        _theme_status_only = bool(not review_active and not buddy_help and (chat_mode in ('plan','chat') or compare_mode) and not incognito
            and not _nonmode_policy.block_all_tool_calls and not _nonmode_policy.blocks('theme_emoji_assets'))
        _theme_native_resolution = resolve_turn_policy(turn_policy_snapshot, disabled_tools=disabled_tools,
            last_user_message=message, memory_read_allowed=memory_read_allowed, theme_status_only=True) if _theme_status_only else None
        policy_resolution = resolve_turn_policy(
            turn_policy_snapshot,
            disabled_tools=disabled_tools,
            last_user_message=message,
            memory_read_allowed=memory_read_allowed,
        )
        allowed_tools = [] if buddy_help else (set(policy_resolution.allowed_tools) if policy_resolution.allowed_tools is not None else None)
        tool_policy = policy_resolution.policy
        if review_active:
            allowed_tools = []
            tool_policy = replace(tool_policy, block_all_tool_calls=True, disable_mcp=True, mode="guide_only")
        disabled_tools = tool_policy.all_disabled_names()
        effective_do_research = bool(
            do_research and policy_resolution.research_requested
            and _research_allowed_for_turn(allow_web_search, _privs, tool_policy)
        )

        # The composer enables web access by default. Only a requested lookup
        # needs to force web tools into this turn's catalog.
        web_lookup_requested = _explicit_web_intent or web_search_enabled_for_turn(None, use_web)
        intent_tools = set(WEB_TOOL_NAMES) if _search_enabled and web_lookup_requested else set()
        if _explicit_browser_intent:
            intent_tools.update(BROWSER_TOOL_NAMES)
        intent_tools = {
            name for name in intent_tools
            if not tool_policy.blocks(name) and (allowed_tools is None or name in allowed_tools)
        }

        personal_context_allowed = bool(
            memory_read_allowed and allow_tool_preprocessing and not compare_mode
            and not _is_casual_low_signal(message) and not _session_is_research_spinoff(sess)
            and not tool_policy.blocks("recall_memory")
            and (allowed_tools is None or "recall_memory" in allowed_tools)
        )
        # Query active document — prefer explicit ID from frontend, fall back to session lookup
        active_doc = None
        _doc_db = SessionLocal()
        try:
            if active_doc_id:
                logger.info(f"[doc-inject] active_doc_id from frontend: {active_doc_id}")
                # Scope to the caller's documents. The session and in-memory
                # fallbacks below are already owner/session-bound; this
                # explicit-id path looked up by id alone, so a user could
                # inject another user's document by passing its id.
                _doc_q = _doc_db.query(DBDocument).filter(DBDocument.id == active_doc_id)
                active_doc = _owner_session_filter(_doc_q, _user).first()
                if active_doc:
                    doc_session = active_doc.session_id
                    doc_owner = getattr(active_doc, "owner", None)
                    if doc_owner and _user and doc_owner != _user:
                        logger.warning(
                            "[doc-inject] ignoring active_doc_id %s owned by another user",
                            active_doc_id,
                        )
                        active_doc = None
                    else:
                        # NOTE: previously dropped the doc when doc.session_id
                        # != current chat session — but that broke the common
                        # case of "open an email draft from one chat, ask a
                        # different chat to write into it". The frontend only
                        # sends active_doc_id for docs currently visible in
                        # the UI, and we already owner-checked above, so trust
                        # the explicit signal. We just log the mismatch and
                        # re-bind the doc to the current session so future
                        # turns find it via the session-fallback path too.
                        if not review_active and doc_session and doc_session != session:
                            logger.info(
                                "[doc-inject] cross-session active_doc_id %s (was session %s, now %s) — accepting and rebinding",
                                active_doc_id, doc_session, session,
                            )
                            try:
                                active_doc.session_id = session
                                _doc_db.commit()
                            except Exception as _e:
                                _doc_db.rollback()
                                logger.warning(f"[doc-inject] session rebind failed: {_e}")
                        logger.info(f"[doc-inject] found by ID: title={active_doc.title!r}, lang={active_doc.language!r}, is_active={active_doc.is_active}, content_len={len(active_doc.current_content or '')}")
                else:
                    logger.warning(f"[doc-inject] NOT FOUND by ID {active_doc_id}")
            if not buddy_help and not active_doc:
                _email_doc_q = _doc_db.query(DBDocument).filter(
                    DBDocument.session_id == session,
                    DBDocument.is_active == True,
                    DBDocument.language == "email",
                )
                active_doc = _owner_session_filter(_email_doc_q, _user).order_by(DBDocument.updated_at.desc()).first()
                if active_doc:
                    logger.info(f"[doc-inject] found email draft by session fallback: title={active_doc.title!r}")
            if not buddy_help and not active_doc:
                _session_doc_q = _doc_db.query(DBDocument).filter(
                    DBDocument.session_id == session,
                    DBDocument.is_active == True
                )
                active_doc = _owner_session_filter(_session_doc_q, _user).order_by(DBDocument.updated_at.desc()).first()
                if active_doc:
                    logger.info(f"[doc-inject] found by session fallback: title={active_doc.title!r}")
            # Last resort: the document the agent itself just created/edited
            # (tracked in-memory by the tool layer). This rescues docs that
            # got orphaned from their session (session_id NULL) — otherwise
            # neither lookup above can associate them with this conversation,
            # so the agent never sees what it just wrote. Guarded so we never
            # leak a doc that belongs to a DIFFERENT session.
            if not buddy_help and not active_doc:
                try:
                    from src.agent_tools.document_tools import get_active_document
                    _mem_id = get_active_document()
                    if _mem_id:
                        _mem_q = _doc_db.query(DBDocument).filter(DBDocument.id == _mem_id)
                        cand = _owner_session_filter(_mem_q, _user).first()
                        if cand and (not cand.session_id or cand.session_id == session):
                            active_doc = cand
                            logger.info(f"[doc-inject] found by in-memory active id: title={active_doc.title!r} (session_id={cand.session_id!r})")
                except Exception as _e:
                    logger.debug(f"[doc-inject] in-memory fallback failed: {_e}")
            if not buddy_help and not active_doc:
                logger.info(f"[doc-inject] no active doc for session {session}")
            if active_doc:
                _doc_db.expunge(active_doc)
        except Exception as e:
            logger.warning(f"Failed to query active document: {e}")
        finally:
            _doc_db.close()

        _native_supervisor = getattr(request.app.state, "mimo_supervisor", None)
        guarded_lane = getattr(_native_supervisor, "guarded_native_foreground", None)
        legacy_process = getattr(request.app.state, "native_foreground_process", None)
        guarded_native_requested = (
            (body or {}).get("native_guarded_foreground") is True
            if body is not None else form_data.get("native_guarded_foreground") == "true"
        )
        _native_file_requested = not review_active and (
            (body or {}).get("native_files_read") is True
            if body is not None
            else form_data.get("native_files_read") == "true"
        )
        _native_question_requested = not review_active and (
            (body or {}).get("native_manual_question") is True
            if body is not None else form_data.get("native_manual_question") == "true"
        )
        from src.openclank.native_chat_memory import native_recall_chat, native_recall_store

        # Choose the guarded secondary before admission. Specialized requests
        # keep their explicit policy contracts; a native failure is terminal.
        copal_intent = not review_active and (bool(active_copal_context or active_copal_help_context) or bool(re.search(
            r"\b(?:copal|timeline|wiki|galaxy|graph|mind|bases?|treehouse|meatbag tasks)\b",
            str(message or ""),
            re.IGNORECASE,
        )))
        tool_free = (allowed_tools is not None and not allowed_tools) or (
            model_target.capabilities.get("tools") is False or tool_policy.block_all_tool_calls
            or (chat_mode == "chat" and model_target.capabilities.get("tools") is None)
        )
        # Even a default selection carries identity and catalog metadata. Only
        # nonempty options need an engine-side option override.
        signed_in_chat = bool((schedule is not None or getattr(request.state, "authenticated", False))
                              and not getattr(request.state, "api_token", False)
                              and not getattr(request.state, "internal_tool_authenticated", False))
        regular_native_mode = chat_mode in {"chat", "agent", "plan"} and (schedule is None or chat_mode == "chat")
        require_native_chat = bool(signed_in_chat and regular_native_mode and model_target.transport == "acp"
                                   and not any((incognito, compare_mode, do_research, effective_do_research,
                                                _connector_guard, _tui_guard, _channel_guard)))
        if require_native_chat and legacy_process is not None and guarded_lane is None:
            _native_supervisor = legacy_process.supervisor
        native_route_failure = None
        if require_native_chat and guarded_lane is None and getattr(_native_supervisor, "backend_name", None) != "rust":
            raise HTTPException(503, {"code": "native_chat_runtime_unavailable",
                "message": "The native Chat runtime is unavailable. Check application readiness and retry this send."})
        native_tool_names = []
        native_tool_supervisor = guarded_lane.native if guarded_lane is not None else _native_supervisor
        if (chat_mode == "chat" and not tool_free and not getattr(sess, "provider_grant_id", None)
            and getattr(native_tool_supervisor, "backend_name", None) == "rust"
            and getattr(native_tool_supervisor, "_managed_provider", False)
            and ((no_memory and not memory_read_allowed) or guarded_lane is not None)
            and allowed_tools is not None):
            from src.openclank.native_chat_tools import NATIVE_HOST_CHAT_TOOLS

            native_tool_names = sorted(name for name in allowed_tools if not tool_policy.blocks(name)
                                       and (name != "question" or not tool_policy.blocks("ask_user")))
            supported = {"question", "read_file"}
            if guarded_lane is None or not memory_read_allowed:
                supported.update(NATIVE_HOST_CHAT_TOOLS)
            # Guarded recall still uses the workspace-relative read transport.
            # The Host Files dispatcher also serves grants on personal chats.
            requires_workspace_read = guarded_lane is not None and memory_read_allowed and "read_file" in native_tool_names
            if not set(native_tool_names) <= supported or (requires_workspace_read and not (selected_workspace_id and workspace)):
                native_tool_names = []
        guarded_o08_candidate = bool(
            (guarded_lane is not None or require_native_chat and legacy_process is not None)
            and not tool_free and not native_tool_names
            and model_target.capabilities.get("tools") is True
        )
        ordinary_native = bool(
            (client_turn_id or require_native_chat) and regular_native_mode and model_target.transport == "acp"
            and (tool_free or native_tool_names or guarded_o08_candidate)
            and (chat_mode != "plan" or guarded_o08_candidate or review_active)
            and _input_owner == owner and _original_credential_current is not None
            and not any((incognito, compare_mode, do_research, effective_do_research,
                         approved_plan and chat_mode != "agent", _connector_guard, _tui_guard,
                         _channel_guard, _native_file_requested, _native_question_requested))
        )
        native_fallback_selected = False
        native_fallback_unavailable = None
        if ordinary_native and _provider_policy_admission is not None and not getattr(sess, "provider_grant_id", None):
            from src.openclank.provider_human_policy import run_human_provider_policy
            route_policy = await run_human_provider_policy(_provider_policy_admission, lambda held:
                _provider_policy_store.human_cross_model_policy(held, sess.provider_model_route_id))
            if route_policy["saved_enabled"]:
                if route_policy["route_profile_readiness"] != "route_profile_ready":
                    native_fallback_unavailable = "saved_route_profile"
                elif not tool_free:
                    native_fallback_unavailable = "active_tools"
                elif not no_memory or memory_read_allowed or att_ids:
                    native_fallback_unavailable = "turn_context"
                elif (chat_mode != "chat" or model_request_options is None or not require_native_chat
                      or not getattr(native_tool_supervisor, "_managed_provider", False)):
                    native_fallback_unavailable = "runtime_capability"
                else:
                    native_fallback_selected = True
        if ordinary_native and (native_tool_names or guarded_lane is not None or legacy_process is not None):
            from src.openclank.native_managed_provider import supports_foreground_route

            try:
                normal_route = await asyncio.to_thread(
                    resolve_chat_route, owner=owner, endpoint_id=getattr(sess, "endpoint_id", None),
                    model_id=getattr(sess, "model", None), model_route_id=getattr(sess, "provider_model_route_id", None),
                )
            except ChatRouteUnavailable:
                ordinary_native = False
                native_route_failure = ("native_chat_provider_route_unavailable", "Restore access to the selected provider model or choose another owned Chat route.")
            else:
                ordinary_native = supports_foreground_route(normal_route, tools=bool(native_tool_names or guarded_o08_candidate), owner=owner,
                                                            guarded_recall=guarded_lane is not None and personal_context_allowed)
                if not ordinary_native:
                    native_route_failure = ("native_chat_provider_capability_unavailable", "The selected provider route cannot carry the current Chat tools or recall. Choose a compatible model route.")
        guarded_o08 = None
        if ordinary_native and guarded_o08_candidate:
            from routes.orchestration_routes import capture_guarded_o08_policy

            guarded_o08 = await capture_guarded_o08_policy(
                request, session_manager, owner=owner, chat=session,
                root=root_operation_id, account=_input_account, workspace_id=selected_workspace_id,
                value={"turnPolicy": turn_policy_snapshot, "text": message},
                tool_limit=get_setting("agent_max_tool_calls", 0),
                workspace=workspace, model=model_target.model_id,
                copal_workspace=str((active_copal_context or {}).get("workspace") or "default"),
                model_route=normal_route,
            )
            if schedule is not None and guarded_o08 is not None and not schedule.permits(guarded_o08.initial):
                raise HTTPException(403, "Scheduled Chat tool permissions changed")
            ordinary_native = guarded_o08 is not None
            if not ordinary_native:
                native_route_failure = ("native_chat_tool_roster_unavailable", "Native Chat could not verify the complete active tool roster. Check tool permissions and connector readiness.")
        ordinary_native_tools = bool(ordinary_native and native_tool_names)
        recall_shape = ordinary_native and (tool_free or guarded_o08 is not None or (ordinary_native_tools and guarded_lane is not None)) and native_recall_chat({
            "_native_recall_requested": True, "_private_personal_context_allowed": personal_context_allowed,
            "mode": chat_mode, "_private_native_mode": chat_mode,
            "no_memory": no_memory, "memory_read_allowed": memory_read_allowed,
            "allowed_tools": [], "disabled_tools": disabled_tools,
            "provider_grant_id": getattr(sess, "provider_grant_id", None),
        }, allow_shared=(guarded_lane is not None or legacy_process is not None) and (tool_free or guarded_o08 is not None))
        if guarded_lane is not None and recall_shape:
            recall_shape = bool(
                origin_admission is not None and origin_admission.capture_eligible
                and await asyncio.to_thread(guarded_lane.recall_source_supported, owner, selected_workspace_id)
            )
        # Capture still uses the guarded lane when this particular message
        # does not warrant a personal recall (for example, a greeting).
        guarded_without_recall = (guarded_lane is not None and ordinary_native
                                  and (tool_free or guarded_o08 is not None) and not personal_context_allowed)
        legacy_without_recall = bool(require_native_chat and legacy_process is not None and ordinary_native
                                     and (tool_free or guarded_o08 is not None) and not personal_context_allowed)
        auto_guarded = bool(ordinary_native and guarded_lane is not None
            and (not getattr(sess, "provider_grant_id", None) or tool_free or guarded_o08 is not None)
                            and ((no_memory and not memory_read_allowed) or recall_shape or guarded_without_recall))
        if require_native_chat and not ordinary_native and not _native_question_requested and not _native_file_requested:
            if _input_owner != owner or _original_credential_current is None:
                native_route_failure = ("native_chat_credential_unavailable", "Sign in again to start this native Chat turn.")
            elif buddy_help or (approved_plan and chat_mode != "agent"):
                native_route_failure = ("native_chat_interaction_unavailable", "This Chat interaction requires an available native workflow.")
            elif (chat_mode == "plan" and selected_workspace_id and
                  (not callable(getattr(request.app.state, "files_facade_factory", None))
                   or getattr(request.app.state, "history_supervisor", None) is None)):
                native_route_failure = ("native_chat_workspace_plan_unavailable",
                    "This workspace needs an available native Files and History plan writer before Plan mode can run.")
            code, detail = native_route_failure or ("native_chat_policy_unavailable", "The requested response style or tool policy is unavailable in native Chat.")
            raise HTTPException(409, {"code": code, "message": detail, "turn_admission": "rejected_before_save"})
        legacy_supported = bool(legacy_without_recall or (require_native_chat and legacy_process is not None
            and ordinary_native and ((no_memory and not memory_read_allowed)
                                     or (recall_shape and native_recall_store(request.app.state) is not None))))
        if auto_guarded or legacy_supported:
            from src.openclank.native_turn_state import native_history_eligible
            native_history_ready = await asyncio.to_thread(
                native_history_eligible, owner=owner, session_id=session, current_turn_id=root_operation_id,
            )
            if not native_history_ready:
                from src.openclank.foreground_admission import assert_foreground_credential
                from src.openclank.native_history_cutover import cutover_idle_acp_chat

                def migration_current():
                    if (_input_barrier is None or _input_admission is None
                            or getattr(request.app.state, "account_request_barrier", None) is not _input_barrier
                            or getattr(request.app.state, "auth_manager", None) is not auth
                            or getattr(request.state, "api_token", False)
                            or getattr(request.state, "internal_tool_authenticated", False)
                            or getattr(request.app.state, "capture_original_credential", None) is not _original_credential_factory):
                        return False
                    try:
                        assert_foreground_credential(owner=owner, account=_input_account, auth=auth,
                            barrier=_input_barrier, admission=_input_admission, credential_current=_original_credential_current)
                        return True
                    except Exception:
                        return False

                from src.openclank.agent_supervisor import AgentSupervisorAdmissionError
                try:
                    await cutover_idle_acp_chat(state=request.app.state, owner=owner, account=_input_account,
                        chat=session, is_current=migration_current, automatic=True, current_turn_id=root_operation_id)
                except AgentSupervisorAdmissionError as exc:
                    raise HTTPException(exc.status, {"code": exc.code, "message": str(exc)}) from exc
                except (OSError, ValueError, RuntimeError) as exc:
                    raise HTTPException(409, {"code": "NATIVE_HISTORY_TRANSFER_UNAVAILABLE",
                        "message": "The original history is intact. This send could not start in the native runtime."}) from exc
        use_guarded = guarded_native_requested or auto_guarded
        if use_guarded:
            if guarded_lane is None:
                raise HTTPException(503, "Native guarded foreground unavailable")
            _native_supervisor = guarded_lane.native
        native_recall = bool(recall_shape and getattr(_native_supervisor, "backend_name", None) == "rust"
            and getattr(_native_supervisor, "_managed_provider", False)
            and (use_guarded or native_recall_store(request.app.state) is not None))
        _native_file_read = bool(
            _native_file_requested
            and getattr(_native_supervisor, "backend_name", None) == "rust"
            and getattr(_native_supervisor, "_allow_workspace_files_read", False)
            and (not getattr(_native_supervisor, "_managed_provider", False)
                 or (guarded_lane is None and chat_mode == "chat" and model_target.capabilities.get("tools") is True))
            and model_target.transport == "acp" and model_target.capabilities.get("tools") is not False
            and chat_mode in {"chat", "agent"} and no_memory and not memory_read_allowed
            and selected_workspace_id and workspace and not tool_policy.blocks("read_file")
            and (allowed_tools is None or "read_file" in allowed_tools)
            and not any((
                incognito, compare_mode, effective_do_research, do_research, att_ids,
                active_doc, active_email_ctx, active_copal_context, active_copal_help_context,
                _explicit_browser_intent, getattr(sess, "provider_grant_id", None),
                _connector_guard, _tui_guard, _channel_guard, buddy_help,
            ))
            and _input_owner == owner and _original_credential_current is not None
        )
        if _native_file_requested and not _native_file_read:
            raise HTTPException(403, {"code": "native_files_unavailable", "message": "Native workspace Files access is unavailable"})
        _native_question = bool(
            _native_question_requested and not guarded_native_requested and not _native_file_requested
            and getattr(_native_supervisor, "_managed_provider", False)
            and getattr(_native_supervisor, "_allow_manual_question", False)
            and model_target.capabilities.get("tools") is True
            and not tool_policy.blocks("question") and (allowed_tools is None or "question" in allowed_tools)
            and not getattr(sess, "provider_grant_id", None)
            and not buddy_help and model_request_options is None
        )
        _native_plain_run = bool(
            getattr(_native_supervisor, "backend_name", None) == "rust"
            and model_target.transport == "acp"
            and (ordinary_native or guarded_native_requested or _native_question_requested or not client_turn_id)
            and regular_native_mode and (chat_mode == "chat" or ordinary_native)
            and ((no_memory and not memory_read_allowed) or native_recall
                                        or guarded_without_recall or legacy_without_recall)
            and (
                _native_question or ordinary_native_tools or guarded_o08 is not None
                or (ordinary_native and tool_free) or allowed_tools == []
                or allowed_tools == set()
                or (allowed_tools is None and model_target.capabilities.get("tools") is False)
            )
            and (not getattr(sess, "provider_grant_id", None) or getattr(_native_supervisor, "_managed_provider", False))
            and not any((
                incognito, compare_mode, effective_do_research, do_research,
                _connector_guard, _tui_guard, _channel_guard,
            ))
            and _input_owner == owner and _original_credential_current is not None
        )
        if getattr(request.state, "queued_followup", False) and not (_native_plain_run or _native_file_read):
            raise HTTPException(409, {"code":"native_queue_route_unavailable", "message":
                "The queued message could not run on the selected native route."})
        if _native_question_requested and not (_native_question and _native_plain_run):
            raise HTTPException(403, {"code": "native_question_unavailable", "message": "Native managed questions are unavailable"})
        if schedule is not None and not tool_free and guarded_o08 is None:
            raise HTTPException(409, "Scheduled Chat tool authority unavailable")
        if require_native_chat and not (_native_plain_run or _native_file_read):
            raise HTTPException(409, {"code": "native_chat_recall_unavailable",
                "message": "Native Chat could not verify the requested memory scope. Restore the available Chat workspace or turn off memory for this send."})
        if use_guarded and (
            not _native_plain_run or _native_file_requested or (getattr(sess, "provider_grant_id", None) and not tool_free and guarded_o08 is None)
        ):
            raise HTTPException(403, "Native guarded foreground requires a compatible tool-free Chat")
        if not incognito and not (_native_plain_run or _native_file_read):
            from src.openclank.native_turn_state import native_history_owned
            if await asyncio.to_thread(native_history_owned, owner=owner, session_id=session):
                raise HTTPException(409, {"code": "native_history_bound",
                    "message": "This chat uses native history. Its runtime cannot handle the selected settings. Restore the previous settings or start a new chat."})
        if getattr(_native_supervisor, "backend_name", None) == "rust" and not (_native_plain_run or _native_file_read):
            raise HTTPException(409, {"code": "native_capability_unavailable",
                "message": "The native runtime cannot preserve the tools, memory, or context requested for this turn."})

        # Build shared context (stream path uses enhanced_message for context preface)
        native_document_mode = None
        if _native_plain_run and att_ids:
            media_route = await asyncio.to_thread(resolve_chat_route, owner=owner,
                model_route_id=sess.provider_model_route_id, endpoint_id=sess.endpoint_id, model_id=sess.model)
            modalities = media_route.capabilities.get("modalities")
            model_inputs = modalities.get("input") if isinstance(modalities, dict) else None
            model_inputs = model_inputs if isinstance(model_inputs, list) else []
            accepts_pdf = (media_route.adapter_id in {"anthropic-messages", "openai-responses"}
                           and "pdf" in model_inputs)
            native_document_mode = "original-pdf" if accepts_pdf else "text"
        from src.context_compactor import settle_idle_compaction
        await settle_idle_compaction(sess)
        ctx = await build_chat_context(
            sess, request, chat_handler, chat_processor,
            message=message,
            session_id=session,
            preset_id=preset_id,
            att_ids=att_ids,
            use_web=use_web if _search_enabled else False,
            use_rag=use_rag,
            time_filter=time_filter,
            incognito=incognito,
            no_memory=not memory_read_allowed,
            search_context=search_context,
            compare_mode=compare_mode,
            webhook_manager=webhook_manager,
            use_enhanced_message=True,
            # Skills index only ships when the model can actually call
            # manage_skills (agent mode). In plain chat or incognito the
            # index would be useless / unwanted noise.
            agent_mode=(chat_mode == "agent" and not review_active),
            allow_tool_preprocessing=allow_tool_preprocessing,
            structured_resources=model_target.transport == "acp",
            native_document_mode=native_document_mode,
            root_operation_id=root_operation_id,
            origin_admission=origin_admission,
            **({"client_turn_id": client_turn_id} if client_turn_id else {}),
            before_user_message=_require_detached_admission if not compare_mode else None,
            model_request_options=model_request_options,
            provider_grant_id=getattr(sess, "provider_grant_id", None),
            # Protocol binding, not UI mode: ACP persistent sessions compact
            # in MiMo; host pre-dispatch compaction is skipped for them.
            has_persistent_engine=model_target.transport == "acp",
            hex_workspace=workspace,
            hex_workspace_id=selected_workspace_id,
            deliverable_appearance=deliverable_appearance,
            connector_guard=_connector_guard,
            channel_guard=_channel_guard,
            tui_guard=_tui_guard,
            buddy_help=buddy_help,
        )

        if ctx.user != _user or auth.get_privileges(_user).get("can_use_agent") is not True:
            raise HTTPException(403, "Agent access changed while preparing this turn.")

        _effective_mode = 'research' if effective_do_research else chat_mode
        set_session_mode(session, _effective_mode)

        _bind_run_admission = bool(not compare_mode and (_native_plain_run or _native_file_read or _connector_guard is not None or _tui_guard is not None
            or _channel_guard is not None or (
            _provider_policy_admission is not None and _original_credential_current is not None
            and model_target.transport == 'acp' and not incognito and not do_research
            and not getattr(sess, 'provider_grant_id', None) and model_request_options is not None
            and _input_owner == owner)))

        _native_browser_root = browser_root if client_turn_id and (_native_plain_run or _native_file_read) else None
        if _native_browser_root and not native_browser_recovery.claim(
            session, owner, _native_browser_root, account=_input_account,
        ):
            raise HTTPException(409, "Native browser turn identity is unavailable")

        async def stream_with_save() -> AsyncGenerator[str, None]:
            nonlocal _input_admission, _provider_policy_admission
            if _bind_run_admission:
                # Detached work owns its account admission, but keeps the exact
                # original ingress credential and never substitutes a later request.
                _input_admission = _current_admission.get()
                if (_input_barrier is None or _input_admission is None
                        or not await _input_barrier.is_live(_input_owner, _input_admission)
                        or getattr(request.app.state, 'capture_original_credential', None) is not _original_credential_factory
                        or not callable(_original_credential_current) or _original_credential_current() is not True
                        or (_connector_guard is not None and _connector_guard.current() is not True)):
                    raise ValueError('Original run admission unavailable')
                if (schedule is None and _provider_policy_store is not None and not getattr(request.state, 'api_token', False)
                        and not getattr(request.state, 'internal_tool_authenticated', False)):
                    from src.openclank.provider_human_policy import capture_human_provider_policy
                    _provider_policy_admission = capture_human_provider_policy(request, _provider_policy_store)
            # _effective_mode is read-only here; closure captures it from
            # the outer scope. (Was `nonlocal` but never reassigned.)
            research_sources = None
            web_sources = ctx.web_sources

            # Register active stream for partial-save safety net
            _active_streams[session] = {
                "status": "streaming",
                "partial": "",
                "query": message,
                "is_research": effective_do_research,
                "mode": _effective_mode,
                "root_operation_id": root_operation_id,
            }

            # The client sent a workspace the server refused to bind (deleted
            # folder, file path, sensitive dir, filesystem root). Tell it up
            # front so the UI can clear the pill instead of displaying a
            # confinement that is not actually in effect.
            if workspace_rejected:
                yield f"data: {json.dumps({'type': 'workspace_rejected', 'data': {'path': workspace_rejected}})}\n\n"

            if ctx.preprocessed.attachment_meta:
                yield f"data: {json.dumps({'type': 'attachments', 'data': ctx.preprocessed.attachment_meta})}\n\n"

            # Announce any docs auto-created during preprocess (e.g. fillable
            # PDF → editable markdown) so the editor pane switches to them
            # before the model starts streaming.
            for _opened in ctx.auto_opened_docs:
                yield (
                    f'data: {json.dumps({"type": "doc_update", **_opened})}\n\n'
                )

            if ctx.rag_sources:
                yield f"data: {json.dumps({'type': 'rag_sources', 'data': ctx.rag_sources})}\n\n"

            if web_sources:
                yield f"data: {json.dumps({'type': 'web_sources', 'data': web_sources})}\n\n"

            # Emit which memories were injected into context (captured before stream)
            if ctx.used_memories:
                yield f"data: {json.dumps({'type': 'memories_used', 'data': ctx.used_memories})}\n\n"

            # Run research as a background task (survives page refresh)
            if effective_do_research:
                _r_ep, _r_model, _r_headers = _resolve_research_endpoint(sess)
                _auth_keys = list(_r_headers.keys()) if _r_headers else []
                logger.info(f"Research endpoint resolved: model={_r_model}, endpoint={redact_url(_r_ep)}, auth_keys={_auth_keys}, sess_headers_keys={list(sess.headers.keys()) if isinstance(sess.headers, dict) else type(sess.headers)}")

                # Clarification round: only for very short/vague queries on first research message.
                # Skip in compare mode — each pane is a fresh session, so every one would
                # ask clarifying questions and the user would have to answer each pane
                # separately, breaking the parallel comparison.
                _prior_json = research_handler._get_session_json(session)
                _history_len = len(sess.history) if hasattr(sess, 'history') else 0
                _is_first_research = not _prior_json and _history_len <= 2 and not compare_mode

                if _is_first_research:
                    logger.info(f"First research message — asking clarifying questions for: {message[:60]}")
                    yield f'data: {json.dumps({"type": "model_info", "model": sess.model, "suffix": "Research"})}\n\n'
                    # Set DB mode to research_pending so the NEXT message auto-triggers research
                    set_session_mode(session, "research_pending")
                    ctx.messages.insert(0, {"role": "system", "content":
                        "The user wants to start deep web research. Before searching, ask 2-3 brief "
                        "clarifying questions to understand exactly what they want to know. For example: "
                        "what aspects matter most, are they comparing to something, what's their context "
                        "(moving, traveling, curiosity). Be conversational. Keep it short."
                    })
                    _skip_research = True
                else:
                    _skip_research = False

                if not _skip_research:
                    # Phase 2: Start actual research
                    def _on_research_done(_sid, _result, _sources, _findings):
                        """Persist research to DB when background task finishes."""
                        if incognito:
                            return
                        try:
                            _s = session_manager.get_session(_sid)
                            if not _s:
                                logger.warning(f"Session {_sid} expired before research completed")
                                return
                            _md = {"research": True, "model": _s.model}
                            if _sources:
                                _md["research_sources"] = _sources
                            if _findings:
                                _md["research_findings"] = _findings
                            save_assistant_response(
                                _s,
                                session_manager,
                                _sid,
                                _result,
                                _md,
                                research_sources=_sources,
                            )
                            logger.info(f"Research result persisted to DB for session {_sid}")
                        except Exception as _e:
                            logger.error(f"Failed to persist research to DB: {_e}")

                    # Check for prior research to continue from
                    _prior_report = ""
                    _prior_findings = None
                    _prior_urls = None
                    _prior_json = research_handler._get_session_json(session)
                    if _prior_json:
                        _prior_report = _prior_json.get("raw_report", "")
                        _prior_findings = _prior_json.get("raw_findings")
                        _src_urls = {s.get("url", "") for s in (_prior_json.get("sources") or []) if s.get("url")}
                        _prior_urls = _src_urls if _src_urls else None
                        if _prior_report:
                            logger.info(f"Continuing research for session {session} with {len(_src_urls)} prior URLs")

                    # Synthesize conversation into a focused research query
                    _research_query = await research_handler.synthesize_query(
                        sess, message, _r_ep, _r_model, _r_headers,
                    )
                    logger.info(f"Research query: {_research_query[:120]}")

                    research_handler.start_research(
                        session, _research_query, _r_ep, _r_model,
                        llm_headers=_r_headers,
                        prior_report=_prior_report,
                        prior_findings=_prior_findings,
                        prior_urls=_prior_urls,
                        on_complete=_on_research_done,
                        owner=_user,
                    )

                    _heartbeat_counter = 0
                    _last_progress = {}
                    _sent_avg = False
                    while True:
                        status = research_handler.get_status(session)
                        if not status or status["status"] != "running":
                            break
                        progress = status.get("progress", {})
                        if progress and progress != _last_progress:
                            _last_progress = progress
                            if not _sent_avg:
                                _sent_avg = True
                                progress = dict(progress)
                                progress["started_at"] = status.get("started_at")
                                avg = status.get("avg_duration")
                                if avg:
                                    progress["avg_duration"] = avg
                            yield f"data: {json.dumps({'type': 'research_progress', 'data': progress})}\n\n"
                            _heartbeat_counter = 0
                        else:
                            _heartbeat_counter += 1
                            yield f": heartbeat {_heartbeat_counter}\n\n"
                        await asyncio.sleep(1.0)

                    research_sources = research_handler.get_sources(session)
                    if research_sources:
                        yield f"data: {json.dumps({'type': 'research_sources', 'data': research_sources})}\n\n"

                    research_findings = research_handler.get_raw_findings(session)
                    if research_findings:
                        yield f"data: {json.dumps({'type': 'research_findings', 'data': research_findings})}\n\n"

                    # Signal frontend to fetch and render the research result
                    yield f"data: {json.dumps({'type': 'research_done', 'data': {'session_id': session}})}\n\n"
                    yield "data: [DONE]\n\n"
                    research_handler.clear_result(session)
                    _stream_set(session, status="done")
                    _active_streams.pop(session, None)
                    return

            # Consume side evidence after compaction and research-only returns.
            if (root_operation_id and not (incognito or compare_mode or buddy_help or no_memory
                    or effective_do_research or image_generation_session or review_active)
                    and schedule is None and _connector_guard is None and _channel_guard is None and _tui_guard is None):
                from src.openclank.side_chat import foreground_updates
                changes = foreground_updates(request, sess, ctx.user)
                from src.openclank.learning_context import foreground_snapshot
                snapshot = foreground_snapshot(request, sess, ctx.user)
                if snapshot:
                    changes.append(snapshot)
                if changes:
                    ctx.messages[-1:-1] = changes
                    ctx.foreground_context.extend(item["content"] for item in changes)
            messages = list(_ensure_current_request_is_latest_user(ctx.messages, message))
            foreground_context = list(ctx.foreground_context) if _native_plain_run else None
            foreground_files = []
            if _native_plain_run and att_ids:
                import base64
                import binascii
                from urllib.parse import unquote

                attachment_meta = ctx.preprocessed.attachment_meta
                if set(att_ids) != {item["id"] for item in attachment_meta}:
                    raise HTTPException(409, {"code": "native_chat_attachment_unavailable",
                        "message": "An attachment is unavailable to this chat. Upload it again before sending."})
                if any(item.get("native_status") == "unsupported" for item in attachment_meta):
                    raise HTTPException(409, {"code": "native_chat_attachment_model_unavailable",
                        "message": "Choose a model that accepts images to send this attachment."})
                parts = ctx.preprocessed.user_content if isinstance(ctx.preprocessed.user_content, list) else []
                delivered = 0
                for part in parts:
                    if not isinstance(part, dict):
                        continue
                    if part.get("type") == "image_url":
                        url = (part.get("image_url") or {}).get("url", "")
                        match = re.fullmatch(r"data:(image/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})", url)
                        if not match:
                            raise HTTPException(409, {"code": "native_chat_attachment_format_unavailable",
                                "message": "Attach a PNG, JPEG, WebP, or GIF image in native Chat."})
                        foreground_files.append({"mime": match[1], "data": match[2]})
                    elif part.get("type") == "audio":
                        url = (part.get("audio") or {}).get("url", "")
                        match = re.fullmatch(r"data:audio/(wav|x-wav|mpeg|mp3);base64,([A-Za-z0-9+/]+={0,2})", url)
                        if not match or "audio" not in model_inputs or media_route.adapter_id not in {"openai-chat", "models-dev-openai-compatible", "mimo-native"}:
                            raise HTTPException(409, {"code": "native_chat_audio_unavailable",
                                "message": "Choose an audio-capable Chat Completions model and attach a WAV or MP3, or attach its transcript."})
                        mime = "audio/wav" if match[1] in {"wav", "x-wav"} else "audio/mpeg"
                        foreground_files.append({"mime": mime, "data": match[2]})
                    elif part.get("type") == "resource":
                        resource = part.get("resource") or {}
                        if isinstance(resource.get("text"), str) and resource["text"].strip():
                            foreground_context.append(untrusted_context_message("attached resource", resource["text"])["content"])
                        elif isinstance(resource.get("blob"), str) and resource.get("mimeType") == "application/pdf":
                            foreground_files.append({"mime": "application/pdf", "data": resource["blob"],
                                                     "filename": unquote(str(resource.get("uri", "")).rsplit("/", 1)[-1])})
                        elif isinstance(resource.get("blob"), str) and str(resource.get("mimeType", "")).startswith("text/"):
                            try:
                                original = base64.b64decode(resource["blob"], validate=True).decode("utf-8")
                            except (binascii.Error, UnicodeDecodeError) as exc:
                                raise HTTPException(409, {"code": "native_chat_attachment_format_unavailable",
                                    "message": "Export the attached text as UTF-8 and attach it again."}) from exc
                            foreground_context.append(untrusted_context_message("attached text", original)["content"])
                        else:
                            raise HTTPException(409, {"code": "native_chat_attachment_format_unavailable",
                                "message": "Open this attachment as a document or attach its text or PDF export before sending."})
                    elif part.get("type") != "text":
                        raise HTTPException(409, {"code": "native_chat_attachment_format_unavailable",
                            "message": "This attachment modality is unavailable in native Chat. Attach a supported image, PDF, or text export."})
                    if part.get("type") in {"image_url", "audio", "resource"}:
                        delivered += 1
                if delivered != len(attachment_meta):
                    raise HTTPException(409, {"code": "native_chat_attachment_unavailable",
                        "message": "An attachment could not be delivered. Check its size and format, or upload it again before sending."})
            buddy_help_link = None
            native_buddy_context = None
            if buddy_help:
                if buddy_help == "Selected text":
                    evidence = buddy_selection
                    label = "Selected text"
                else:
                    from src.openclank.official_docs import run_buddy_help_tool
                    evidence, buddy_help_link = await asyncio.to_thread(run_buddy_help_tool, buddy_help)
                    label = "Open Clank Instruction Manual"
                if _native_plain_run:
                    # Retain the user's visible transcript in the Host. Only the
                    # topic is native history; the excerpt belongs to this request.
                    messages = [{"role": "user", "content": f"Buddy help · {buddy_help}"}]
                    foreground_context = []
                    native_buddy_context = {
                        "kind": "selected_text" if buddy_help == "Selected text" else "official_help",
                        "text": untrusted_context_message(label, evidence)["content"],
                    }
                else:
                    messages.append({"role": "user", "content": buddy_system_prompt})
                    if buddy_help != "Selected text":
                        _insert_acp_resource_context(messages, label, evidence)
            if active_copal_context:
                # Copal context is a bounded, server-revalidated pointer.  It
                # must reach classic Agent as well as ACP; the latter has an
                # additional active-document/email envelope path below.
                _insert_acp_resource_context(
                    messages,
                    "active Copal resource pointer",
                    json.dumps(active_copal_context, ensure_ascii=False),
                    native_context=foreground_context,
                )
            if active_copal_help_context:
                # Help context is also untrusted metadata.  It is visible to
                # the user before send, consumed once by the composer, and
                # revalidated above; it never contains document bodies/paths.
                _insert_acp_resource_context(
                    messages,
                    "active Copal help context",
                    json.dumps(active_copal_help_context, ensure_ascii=False),
                    native_context=foreground_context,
                )
            if model_target.transport == "acp":
                if active_doc is not None:
                    _insert_acp_resource_context(
                        messages,
                        "active document",
                        json.dumps({
                            "id": getattr(active_doc, "id", ""),
                            "title": getattr(active_doc, "title", ""),
                            "language": getattr(active_doc, "language", ""),
                            "content": getattr(active_doc, "current_content", "") or "",
                        }, ensure_ascii=False),
                        native_context=foreground_context,
                    )
                if active_email_ctx:
                    _insert_acp_resource_context(
                        messages,
                        "active email",
                        json.dumps(active_email_ctx, ensure_ascii=False),
                        native_context=foreground_context,
                    )
            if approved_plan:
                def approved_plan_current():
                    state = _server_approved_plan_state(session, _user)
                    if (approved_plan_identity is None or not state
                            or (state.get("revision"), state.get("digest")) != approved_plan_identity
                            or _server_approved_plan(session, _user) != approved_plan):
                        return False
                    if not selected_workspace_id:
                        return True
                    association = state.get("artifact_association")
                    if not isinstance(association, dict):
                        return False
                    member = (association.get("members") or {}).get("metaplan")
                    return (association.get("account_id") == _input_account
                            and association.get("workspace_id") == selected_workspace_id
                            and (association.get("plan_revision"), association.get("plan_digest")) == approved_plan_identity
                            and isinstance(member, dict) and member.get("pending_write") is None)

                if _native_plain_run and not approved_plan_current():
                    raise HTTPException(409, {"code": "native_chat_plan_approval_changed",
                        "message": "The approved plan changed before this turn. Review its current revision and send again."})
                _insert_acp_resource_context(messages, "approved plan", approved_plan,
                                             native_context=foreground_context)

            if review_turn:
                review_prefs = _load_prefs_for_user(_user) or {}
                if review_active and not vibe_check.still_current(
                        review_turn, chat=session, owner=_user, account=_input_account,
                        workspace=review_workspace, current=_original_credential_current, temporary=temporary_review):
                    raise HTTPException(409, "The review changed before this round.")
                if (not review_turn.suggestion or review_prefs.get("vibe_check_suggest") is True):
                    if model_target.transport != "acp":
                        messages.insert(0, {"role": "system", "content": review_turn.prompt})

            # Auto-compact notification
            if ctx.was_compacted:
                yield f"data: {json.dumps({'type': 'compacted', 'context_length': ctx.context_length, 'observed_at': int(time.time()*1000)})}\n\n"
            if ctx.context_trimmed and not ctx.was_compacted:
                yield f"data: {json.dumps({'type': 'context_trimmed', 'data': {'context_length': ctx.context_length, 'messages_before': ctx.context_messages_before_trim, 'messages_after': ctx.context_messages_after_trim, 'tokens_before': ctx.context_tokens_before_trim, 'tokens_after': ctx.context_tokens_after_trim}})}\n\n"

            full_response = ""
            thinking_response = ""
            last_metrics = None
            _execution_proofs = []
            _forward_pair_proofs = []
            _terminal_error_proofs = []
            _capture_privacy = []
            def _capture_execution_proof(proof):
                if isinstance(proof, dict) and proof.get('kind') == 'managed_terminal_error':
                    if proof.get('rootOperationID') == root_operation_id:
                        _terminal_error_proofs.append(proof.get('witness'))
                    return
                if isinstance(proof, dict) and proof.get('kind') == 'managed_forward_pair':
                    if proof.get('rootOperationID') == root_operation_id:
                        _forward_pair_proofs.append(proof.get('witness'))
                    return
                if isinstance(proof, dict) and proof.get("kind") == "managed_capture_privacy":
                    if proof.get("rootOperationID") == root_operation_id and type(proof.get("captureVeto")) is bool:
                        _capture_privacy.append(proof["captureVeto"])
                    return
                if (origin_admission is None or not origin_admission.capture_eligible or incognito or no_memory or compare_mode
                    or not isinstance(proof, dict) or proof.get("rootOperationID") != root_operation_id):
                    return
                from src.openclank.conversation_archive import get_conversation_archive
                if get_conversation_archive().resolve_owner(_user) != origin_admission.owner:
                    return
                encoded = json.dumps(proof, sort_keys=True, separators=(",", ":"), allow_nan=False)
                if not _execution_proofs:
                    _execution_proofs.append(encoded)
                elif _execution_proofs[0] != encoded:
                    _execution_proofs.append(None)  # conflicting proof must not be selected

            # Send model name early so the frontend can show it during streaming
            _model_suffix = "Research" if effective_do_research else None
            _model_info = {"type": "model_info", "model": sess.model}
            if _model_suffix:
                _model_info["suffix"] = _model_suffix
            if ctx.preset.character_name:
                _model_info["character_name"] = ctx.preset.character_name
            yield f'data: {json.dumps(_model_info)}\n\n'

            if _is_image_generation_session(sess, owner=_user):
                from src.settings import get_user_setting
                if tool_policy.blocks("generate_image"):
                    _blocked_msg = tool_policy.reason_for("generate_image")
                    yield f'data: {json.dumps({"delta": _blocked_msg})}\n\n'
                    yield "data: [DONE]\n\n"
                    _active_streams.pop(session, None)
                    return
                if not get_user_setting("image_gen_enabled", _user, True):
                    yield f'data: {json.dumps({"delta": "Image generation is disabled by the administrator."})}\n\n'
                    yield "data: [DONE]\n\n"
                    _active_streams.pop(session, None)
                    return
                from src.ai_interaction import do_edit_image, do_generate_image
                _user_msg = message or ""
                _image_upload = _first_image_attachment(chat_handler, att_ids, owner=_user)
                _image_tool_name = "edit_image" if _image_upload else "generate_image"
                yield f'data: {json.dumps({"type": "tool_start", "tool": _image_tool_name, "command": _user_msg[:100]})}\n\n'
                yield ": heartbeat\n\n"
                _progress_queue: asyncio.Queue = asyncio.Queue()

                async def _image_progress_callback(progress: Dict[str, Any]):
                    try:
                        _progress_queue.put_nowait(progress)
                    except Exception:
                        pass

                if _image_upload:
                    _img_task = asyncio.create_task(do_edit_image(
                        _user_msg,
                        _image_upload.get("path", ""),
                        model_spec=sess.provider_model_route_id,
                        session_id=session,
                        owner=_user,
                        size="1024x1024",
                        progress_callback=_image_progress_callback,
                        root_operation_id=root_operation_id,
                        idempotency_key=f"chat_image_edit_{root_operation_id}",
                        grant_id=getattr(sess, "provider_grant_id", None),
                    ))
                else:
                    _img_task = asyncio.create_task(do_generate_image(
                        f"{_user_msg}\n{sess.provider_model_route_id}\n512x512",
                        session,
                        owner=_user,
                        root_operation_id=root_operation_id,
                        idempotency_key=f"chat_image_generate_{root_operation_id}",
                        grant_id=getattr(sess, "provider_grant_id", None),
                    ))
                _img_started = time.time()
                _img_tick = 0
                while not _img_task.done():
                    try:
                        _progress = await asyncio.wait_for(_progress_queue.get(), timeout=2.0)
                    except asyncio.TimeoutError:
                        _progress = None
                    _img_tick += 1
                    _elapsed = int(time.time() - _img_started)
                    _label = "Editing image" if _image_upload else "Generating image"
                    yield ": image generation still running\n\n"
                    _progress_data = {"type": "tool_progress", "tool": _image_tool_name, "message": f"{_label}… {_elapsed}s", "elapsed": _elapsed, "tick": _img_tick}
                    if isinstance(_progress, dict) and _progress.get("total"):
                        _step = int(_progress.get("step") or 0)
                        _total = int(_progress.get("total") or 0)
                        _percent = _progress.get("percent")
                        _progress_data.update({
                            "step": _step,
                            "total": _total,
                            "percent": _percent,
                            "message": f"{_label}… {_step}/{_total}",
                        })
                    yield f'data: {json.dumps(_progress_data)}\n\n'
                _img_result = await _img_task
                _img_output = _img_result.get("results", _img_result.get("error", ""))
                _img_tool_data = {"type": "tool_output", "tool": _image_tool_name, "command": _user_msg[:100], "output": _img_output, "exit_code": 0 if "error" not in _img_result else 1}
                for _k in ("image_url", "image_id", "image_prompt", "image_model", "image_size", "image_quality"):
                    if _k in _img_result:
                        _img_tool_data[_k] = _img_result[_k]
                if _image_upload:
                    _img_tool_data["source_image"] = {
                        "id": _image_upload.get("id"),
                        "name": _image_upload.get("name") or _image_upload.get("original_name"),
                    }
                yield f'data: {json.dumps(_img_tool_data)}\n\n'
                if _img_result.get("image_url"):
                    _img_event = {"type": "generated_image", "url": _img_result.get("image_url")}
                    for _k in ("image_url", "image_id", "image_prompt", "image_model", "image_size", "image_quality"):
                        if _img_result.get(_k):
                            _img_event[_k] = _img_result[_k]
                    yield f'data: {json.dumps(_img_event)}\n\n'
                _desc = _img_result.get("results", _img_result.get("error", "Image generation complete"))
                full_response = _desc
                yield f'data: {json.dumps({"delta": _desc})}\n\n'
                # Save to session history
                _ev = {"round": 1, "tool": "generate_image", "command": _user_msg[:100], "output": _img_output, "exit_code": 0 if "error" not in _img_result else 1}
                for _ek in ("image_url", "image_id", "image_prompt", "image_model", "image_size", "image_quality"):
                    if _img_result.get(_ek):
                        _ev[_ek] = _img_result[_ek]
                if _channel_guard is not None:
                    from src.openclank.channels.bridge import GENERATED_IMAGE
                    _channel_image = _img_result.get("image_url")
                    if isinstance(_channel_image, str) and GENERATED_IMAGE.fullmatch(_channel_image):
                        _channel_guard.images.append(_channel_image)
                save_assistant_response(
                    sess,
                    session_manager,
                    session,
                    full_response,
                    {"model": sess.model},
                    tool_events=[_ev],
                    incognito=incognito,
                    **({"channel_guard": _channel_guard} if _channel_guard is not None and "error" not in _img_result else {}),
                )
                yield f'data: {json.dumps({"type": "metrics", "data": {"total_time": 0}})}\n\n'
                yield "data: [DONE]\n\n"
                _active_streams.pop(session, None)
                return
            else:
                # ── Agent mode: full agent loop with tools ──
                _agent_rounds = 0
                _agent_tool_calls = 0
                _agent_tool_events = []
                _answered_by = None  # set if the selected model failed and a fallback answered
                _requested_model = sess.model
                _actual_model = None
                _agent_error = None
                _terminal_saved = False
                try:
                    from src.settings import get_setting
                    from src.agent_tools import MAX_AGENT_ROUNDS as _DEFAULT_ROUNDS
                    # Per-message tool budget from settings; guard defensively in
                    # case settings.json was hand-edited to a non-numeric value
                    # (the HTTP admin endpoint validates, but direct edits bypass
                    # it). 0 = unlimited, matching auth_routes set_settings().
                    try:
                        _tool_budget = int(get_setting("agent_max_tool_calls", 0))
                    except (TypeError, ValueError):
                        _tool_budget = 0
                    # Per-message round cap from settings; clamp defensively in
                    # case settings.json was hand-edited to a bad value.
                    try:
                        _max_rounds = int(get_setting("agent_max_rounds", _DEFAULT_ROUNDS) or _DEFAULT_ROUNDS)
                    except (TypeError, ValueError):
                        _max_rounds = _DEFAULT_ROUNDS
                    _max_rounds = max(1, min(_max_rounds, 200))

                    # Intent is a hint for legacy tool selection. Native turns already have
                    # a policy-filtered roster. A word like "click" cannot require browser
                    # control or abort an already accepted turn when that tool is unavailable.
                    _forced_tools = None if _native_plain_run else (intent_tools or None)
                    if copal_intent and not _native_plain_run:
                        _forced_tools = set(_forced_tools or ()) | {"read_copal"}
                    # Approval remains the plan owner's revision/digest decision.
                    # The admitted workflow owns artifact creation separately.
                    if approved_plan and workspace:
                        _plan_state = _server_approved_plan_state(session, _user)
                        if not isinstance(_plan_state.get("artifact_association"), dict):
                            yield f'data: {json.dumps({"delta": "Plan artifact is unavailable until the workspace Files and History workflow is set up.\n"})}\n\n'

                    # Seal the authenticated input before using its narrow
                    # status-only native projection. A missing key/proof leaves
                    # the ordinary, more restrictive tool policy in place.
                    auth = getattr(request.app.state, 'auth_manager', None)
                    _input_owner_proof = None
                    try:
                        if (model_target.transport == 'acp' and auth is not None and _input_account
                                and _input_owner == _user and auth.account_id(_user) == _input_account
                                and auth.username_for_account_id(_input_account) == _user):
                            from src.openclank.transcript_projection import make_current_input_owner_receipt
                            _input_owner_proof = make_current_input_owner_receipt(
                                _user, _input_account, session, root_operation_id, theme_status_only=_theme_status_only,
                                code_activity_workspace_id=(selected_workspace_id if observe_code_activity and not incognito
                                    and selected_workspace_id else None))
                    except Exception:
                        logger.warning('current input owner proof unavailable')
                    _theme_input_current = bool(_theme_status_only and _input_owner_proof)
                    _agent_envelope = _turn_envelope(
                        session_id=session,
                        owner=_user,
                        workspace=workspace,
                        authority_workspace_id=selected_workspace_id,
                        account_shell_enabled=_privs.get("can_use_bash") is True,
                        model=sess.model,
                        mode=chat_mode,
                        incognito=incognito,
                        disabled_tools=_theme_native_resolution.policy.all_disabled_names() if _theme_input_current else disabled_tools,
                        allowed_tools=_theme_native_resolution.allowed_tools if _theme_input_current else allowed_tools,
                        forced_tools=_forced_tools,
                        max_tool_calls=_tool_budget,
                        max_rounds=_max_rounds,
                        preset=ctx.preset,
                        active_document=active_doc,
                        active_email=active_email_ctx,
                        no_memory=no_memory,
                        memory_read_allowed=memory_read_allowed,
                        compare_mode=compare_mode,
                        is_admin=False,
                        active_copal_context=active_copal_context,
                        active_copal_help_context=active_copal_help_context,
                        provider_grant_id=getattr(sess, "provider_grant_id", None),
                        root_operation_id=root_operation_id,
                        _factory_account_id=_input_account if _input_owner_proof is not None else None,
                    )
                    if _native_plain_run and ordinary_native and tool_free:
                        _agent_envelope["allowed_tools"] = []
                    if _native_plain_run:
                        _agent_envelope["_private_native_mode"] = chat_mode
                        if approved_plan:
                            _agent_envelope["_private_native_approved_plan_current"] = approved_plan_current
                        _agent_envelope["_private_native_foreground_context"] = foreground_context
                        _agent_envelope["_private_native_foreground_files"] = foreground_files
                    if _native_plain_run and guarded_o08 is not None:
                        _agent_envelope["allowed_tools"] = []
                        _agent_envelope["_private_native_o08_policy"] = guarded_o08
                    if _native_plain_run and ordinary_native_tools:
                        _agent_envelope["allowed_tools"] = native_tool_names
                        _agent_envelope["_native_chat_tools"] = True
                        def _native_tool_policy_current():
                            from routes.orchestration_routes import effective_receipt_policy_ceiling

                            ceiling = effective_receipt_policy_ceiling(
                                request, _user, session, {"turnPolicy": turn_policy_snapshot, "text": message}, session_manager,
                            )
                            disabled = set(ceiling["disabledTools"]) | set(ceiling["hiddenTools"])
                            names = set(native_tool_names)
                            if "question" in names:
                                names.add("ask_user")
                            return (not ceiling["blockAllToolCalls"] and "*" not in disabled and names.isdisjoint(disabled)
                                    and (ceiling["allowedTools"] is None
                                         or set(native_tool_names) <= set(ceiling["allowedTools"])))

                        _agent_envelope["_private_native_tool_policy_current"] = _native_tool_policy_current
                    if native_recall:
                        _agent_envelope["_native_recall_requested"] = True
                    if _native_file_read:
                        _agent_envelope["allowed_tools"] = ["read_file"]
                        _agent_envelope["native_files_read"] = True
                    if _native_question:
                        _agent_envelope["allowed_tools"] = ["question"]
                        _agent_envelope["native_manual_question"] = True
                    _agent_envelope["_private_personal_context_allowed"] = personal_context_allowed
                    if _native_browser_root:
                        _agent_envelope["_native_browser_root"] = _native_browser_root
                        if (_native_browser_root == getattr(request.state, 'browser_claim_root', None)
                                and getattr(request.state, 'fresh_browser_runtime', None) is not None):
                            _agent_envelope["_private_fresh_browser_runtime"] = request.state.fresh_browser_runtime
                    if review_turn and (not review_turn.suggestion or review_prefs.get("vibe_check_suggest") is True):
                        vibe_check.apply_guidance(_agent_envelope, review_turn)
                    if buddy_help:
                        _agent_envelope["system_prompt"] = buddy_system_prompt
                        _agent_envelope["interaction_policy"] = "guide_only"
                        if native_buddy_context is not None:
                            _agent_envelope["_private_native_buddy_context"] = native_buddy_context
                    if _input_owner_proof is not None and _original_credential_current is not None:
                        _agent_envelope['_private_original_credential_current'] = _original_credential_current
                        if not incognito and not no_memory and not compare_mode and getattr(ctx.preprocessed, "media_witnesses", None):
                            from src.openclank.media_source_evidence import _seal_turn
                            _media_source = _seal_turn(ctx.preprocessed.media_witnesses, owner=_user, account=_input_account,
                                chat=session, root=root_operation_id, current=_original_credential_current)
                            if _media_source is not None:
                                _agent_envelope['_private_media_source'] = _media_source
                                from src.openclank.media_source_evidence import _candidates_for_reads, _seal_image_views
                                _views = _candidates_for_reads(ctx.preprocessed.media_witnesses)
                                _media_views = _seal_image_views(_media_source, _views, owner=_user, account=_input_account,
                                    chat=session, root=root_operation_id, current=_original_credential_current)
                                if _media_views is not None: _agent_envelope['_private_media_views'] = _media_views
                    if _style_turn is not None:
                        _agent_envelope['_private_style_turn'] = _style_turn
                    _agent_envelope["turn_policy_snapshot"] = dict(turn_policy_snapshot)
                    # This proves the current input only, not prior chat history.
                    if _input_owner_proof is not None:
                        _agent_envelope['_host_current_input_owner'] = _input_owner_proof
                    supervisor = getattr(request.app.state, "mimo_supervisor", None)
                    install = getattr(supervisor, "set_managed_policy_installer", None)
                    if callable(install):
                        from routes.orchestration_routes import install_input_policy_resolver
                        from types import SimpleNamespace
                        policy_app = request.app
                        install(_user, lambda bridge: install_input_policy_resolver(SimpleNamespace(app=policy_app), bridge, session_manager))
                    if model_request_options is not None:
                        if _native_plain_run:
                            _agent_envelope["_private_native_model_options"] = model_request_options
                            _agent_envelope["_private_native_temperature"] = ctx.preset.temperature
                        else:
                            _agent_envelope["model_request_options"] = model_request_options
                    _agent_envelope["general_hex_snapshot_ref"] = {
                        "boundary_id": root_operation_id,
                        "snapshot_hash": ctx.general_hex_snapshot.get("snapshot_hash"),
                        "state": ctx.general_hex_snapshot.get("state", "available"),
                    }

                    # stream_agent_target -> run_agent is the one strict Agent
                    # admission door. It owns endpoint-to-ACP projection and
                    # converts expected preflight failures into terminal typed
                    # SSE results. Keeping a second route-level rewrite here
                    # bypassed that contract and turned admissions into 500s.
                    _provider_policy_selection = None
                    _provider_policy_intent = None
                    if _native_plain_run and native_fallback_unavailable:
                        _agent_envelope["_private_native_fallback_unavailable"] = native_fallback_unavailable
                    if (_provider_policy_admission is not None and model_target.transport == 'acp'
                            and not incognito and not compare_mode and not do_research
                            and not getattr(sess, 'provider_grant_id', None)
                            and model_request_options is not None and _input_owner == _user
                            and (not _native_plain_run or native_fallback_selected)):
                        from src.openclank.provider_human_policy import run_human_provider_policy
                        _policy_route = resolve_chat_route(owner=_user, endpoint_id=getattr(sess, 'endpoint_id', None),
                            model_id=getattr(sess, 'model', None), model_route_id=getattr(sess, 'provider_model_route_id', None))
                        if not _policy_route.shared:
                            _provider_policy_selection = await run_human_provider_policy(_provider_policy_admission,
                                lambda held: _provider_policy_store.capture_human_cross_model_selection(
                                    held, session, _policy_route, model_request_options))
                            _provider_policy_admission.assert_current()
                            if _native_plain_run:
                                if _provider_policy_selection is not None:
                                    _agent_envelope["_private_native_fallback_selection"] = _provider_policy_selection
                                    _provider_policy_selection = None
                            else:
                                from src.openclank.provider_human_policy import _captured_provider_policy_intent
                                _provider_policy_intent = _captured_provider_policy_intent(_provider_policy_admission, _provider_policy_selection)
                    if _channel_guard is not None:
                        _channel_guard.assert_current()
                    if _connector_guard is not None:
                        if _input_owner_proof is None or _original_credential_current is None:
                            raise ValueError('Connector original credential proof unavailable')
                        _agent_envelope['_private_connector_guard'] = _connector_guard
                    turn_cwd = workspace or None
                    if not turn_cwd and _native_plain_run:
                        from src.openclank.mimo_supervisor import personal_chat_directory
                        turn_cwd = str(personal_chat_directory(_user))
                    if model_target.transport == "acp" and ctx.preset.system_prompt:
                        # ACP carries the original persona in the authoritative envelope,
                        # including when turn-specific guidance or style extends it.
                        messages = [item for item in messages if not (
                            item.get("role") == "system" and item.get("content") == ctx.preset.system_prompt
                        )]
                    _chunk_source = stream_agent_target(
                        model_target,
                        messages,
                        session_id=session,
                        owner=_user,
                        cwd=turn_cwd,
                        supervisor=_native_supervisor,
                        temperature=ctx.preset.temperature,
                        max_tokens=ctx.preset.max_tokens,
                        prompt_type=preset_id,
                        max_tool_calls=_tool_budget,
                        max_rounds=_max_rounds,
                        context_length=ctx.context_length,
                        active_document=active_doc,
                        active_email=active_email_ctx,
                        disabled_tools=(_theme_native_resolution.policy.all_disabled_names() if _theme_input_current else disabled_tools) or None,
                        tool_policy=_theme_native_resolution.policy if _theme_input_current else tool_policy,
                        plan_mode=plan_mode,
                        approved_plan=approved_plan or None,
                        forced_tools=_forced_tools,
                        turn_envelope=_agent_envelope,
                        execution_proof_callback=None if (_native_plain_run or _native_file_read) else _capture_execution_proof,
                        _foreground_account_context=(_input_account, auth, _input_barrier, _input_admission),
                        _provider_policy_selection=_provider_policy_selection,
                        _provider_policy_intent=_provider_policy_intent,
                        _direct_account_only=_provider_policy_intent is not None,
                        uploaded_files=ctx.uploaded_files,
                    )
                    async for chunk in _agent_terminal_frames(_chunk_source):
                        if chunk.startswith("data: ") and not chunk.startswith("data: [DONE]"):
                            try:
                                data = json.loads(chunk[6:])
                                if "delta" in data:
                                    # Reasoning tokens arrive flagged thinking:true.
                                    # Forward them for the live indicator, but keep
                                    # them out of the saved reply (same as chat mode).
                                    if data.get("thinking"):
                                        thinking_response += data["delta"]
                                    else:
                                        full_response += data["delta"]
                                        _stream_set(session, partial=full_response)
                                    yield chunk
                                elif data.get("type") == "web_sources":
                                    web_sources = data.get("data", [])
                                    yield chunk
                                elif data.get("type") in (
                                    "tool_start", "tool_progress", "tool_output", "agent_step",
                                    "doc_stream_open", "doc_stream_delta",
                                    "doc_update", "doc_suggestions", "ui_control",
                                    "rounds_exhausted", "budget_exceeded",
                                    "loop_breaker_triggered",
                                    "intent_nudge_exhausted",
                                    "ask_user",
                                    "plan_update",
                                    "permission_request",
                                    "actor_accounting", "actor_accounting_failure",
                                    "user_replay", "usage", "commands_update",
                                    "mode_update", "config_update", "session_info",
                                    "protocol_error", "config_error",
                                ):
                                    if data.get("type") == "agent_step":
                                        _agent_rounds = max(_agent_rounds, data.get("round", 1))
                                    elif data.get("type") == "tool_start":
                                        _agent_tool_calls += 1
                                    elif data.get("type") == "tool_output":
                                        raw = data.get("data") if isinstance(data.get("data"), dict) else {}
                                        raw_input = raw.get("rawInput")
                                        event = {
                                            "id": data.get("id") or raw.get("toolCallId") or raw.get("tool_call_id"),
                                            "round": max(1, _agent_rounds or 1),
                                            "tool": data.get("tool") or raw.get("title") or "tool",
                                            "command": data.get("action_description") or (
                                                json.dumps(raw_input, ensure_ascii=False) if raw_input else ""
                                            ),
                                            "output": data.get("output") or "",
                                            "exit_code": data.get(
                                                "exit_code", 0 if data.get("status") == "completed" else 1,
                                            ),
                                            "structured": raw,
                                        }
                                        if isinstance(data.get("action_description"), str):
                                            event["action_description"] = data["action_description"]
                                        # This field is attached by the Host callback/event owner;
                                        # imported rows are never trusted by the Files resolver.
                                        if isinstance(data.get("resourceResult"), dict):
                                            event["resourceResult"] = data["resourceResult"]
                                        for block in raw.get("content") or []:
                                            if isinstance(block, dict) and block.get("type") == "diff":
                                                event["diff"] = {
                                                    "file": block.get("path") or "diff",
                                                    "text": block.get("newText") or "",
                                                }
                                                break
                                        _agent_tool_events.append(event)
                                    elif data.get("type") in ("permission_request", "ask_user") and _channel_guard is not None:
                                        try:
                                            await _channel_guard.notice()
                                        except Exception:
                                            logger.debug("Channel request notice unavailable")
                                    if data.get("type") == "ask_user":
                                        _agent_tool_events.append({
                                            "id": data.get("id") or (data.get("data") or {}).get("id"),
                                            "round": max(1, _agent_rounds or 1),
                                            "tool": "question",
                                            "output": "",
                                            "exit_code": 0,
                                            "ask_user": data.get("data") or {},
                                        })
                                    yield chunk
                                elif data.get("type") == "fallback":
                                    # Selected model failed; a fallback answered.
                                    # Forward the notice and remember the real
                                    # model so metrics reflect it, not the masked
                                    # selected model.
                                    _answered_by = data.get("answered_by") or _answered_by
                                    _actual_model = _actual_model or _answered_by
                                    data["selected_model"] = data.get("selected_model") or _requested_model
                                    yield chunk
                                elif data.get("type") == "model_actual":
                                    _actual_model = data.get("model") or _actual_model
                                    data["requested_model"] = _requested_model
                                    yield f'data: {json.dumps(data)}\n\n'
                                elif data.get("type") == "metrics":
                                    last_metrics = data.get("data", {})
                                    _reported_model = last_metrics.get("model")
                                    last_metrics["requested_model"] = last_metrics.get("requested_model") or _requested_model
                                    if last_metrics.get("actual_model_state") == "unknown":
                                        _actual_model = None
                                        last_metrics["model"] = None
                                        last_metrics["actual_model"] = None
                                    elif last_metrics.get("actual_model_state") == "verified_alternative":
                                        _actual_model = last_metrics.get("actual_model")
                                        last_metrics["model"] = _actual_model
                                    else:
                                        last_metrics["model"] = _reported_model or _actual_model or _answered_by or _requested_model
                                    if ctx.context_trimmed:
                                        last_metrics["context_trimmed"] = True
                                        last_metrics["context_messages_before_trim"] = ctx.context_messages_before_trim
                                        last_metrics["context_messages_after_trim"] = ctx.context_messages_after_trim
                                        last_metrics["context_tokens_before_trim"] = ctx.context_tokens_before_trim
                                        last_metrics["context_tokens_after_trim"] = ctx.context_tokens_after_trim
                                    yield f'data: {json.dumps({"type": "metrics", "data": last_metrics})}\n\n'
                            except json.JSONDecodeError:
                                yield chunk
                        elif chunk.startswith("event: "):
                            _parsed_error = _agent_error_from_sse(chunk)
                            if _parsed_error is None:
                                yield chunk
                            elif _agent_error is None:
                                # Keep the first cause. Publish it after the failed turn is saved.
                                _agent_error = _parsed_error
                        elif chunk == "data: [DONE]\n\n":
                            _has_tool_events = bool((last_metrics or {}).get("tool_events"))
                            if _agent_error is not None:
                                _metrics_to_save = {
                                    "agent_status": "error",
                                    "error": _agent_error,
                                    "model": None if (last_metrics or {}).get("actual_model_state") == "unknown" else (_actual_model or _requested_model),
                                    "actual_model_state": (last_metrics or {}).get("actual_model_state"),
                                    "requested_model": _requested_model,
                                }
                                _reason = _agent_error.get("error") or "The agent runtime ended the turn without an explanation."
                                _response_to_save = f"{full_response.rstrip()}\n\n{_reason}" if full_response.strip() else _reason
                                native_reply = None
                                if _native_browser_root:
                                    retained = native_browser_recovery.get(session, _user, _native_browser_root) or {}
                                    checkpoint = retained.get("checkpoint") or {}
                                    native_status = checkpoint.get("status")
                                    if native_status in {"error", "stopped"}:
                                        native_reply = native_browser_recovery.NativeBrowserReply(
                                            _user, _native_browser_root, native_status, _original_credential_current,
                                        )
                                        if native_status == "stopped":
                                            _metrics_to_save["stopped"] = True
                                _saved_id = save_assistant_response(
                                    sess,
                                    session_manager,
                                    session,
                                    _response_to_save,
                                    _metrics_to_save,
                                    character_name=ctx.preset.character_name,
                                    incognito=incognito,
                                    tool_events=_agent_tool_events or None,
                                    **({"native_reply": native_reply} if native_reply is not None else {}),
                                ) if not _native_browser_root or native_reply is not None else None
                                _terminal_saved = bool(_saved_id)
                                if _saved_id and not incognito:
                                    from src.agent_actor_accounting import close_agent_turn
                                    try:
                                        close_agent_turn(root_operation_id, _saved_id)
                                    except Exception:
                                        logger.exception("Could not close accounting for failed agent turn")
                                if (_saved_id and origin_admission is not None and origin_admission.capture_eligible
                                        and _input_owner == _user and _input_account == origin_admission.owner
                                        and not incognito and not no_memory and not compare_mode
                                        and len(_capture_privacy) == 1 and not _capture_privacy[0]
                                        and len(_terminal_error_proofs) == 1):
                                    try:
                                        from src.openclank.chat_source_bridge import associate_terminal_error
                                        await associate_terminal_error(state=request.app.state, owner=_user, account=_input_account,
                                            chat_id=session, root_id=root_operation_id, host_assistant_id=_saved_id,
                                            admission=_input_admission, barrier=_input_barrier, origin=origin_admission,
                                            credential_current=_original_credential_current, witness=_terminal_error_proofs[0])
                                    except Exception:
                                        logger.debug("terminal diagnostic association unavailable")
                                if _saved_id:
                                    _agent_error = {**_agent_error, "message_id": _saved_id}
                                _stream_set(session, status="error", error=_agent_error)
                                yield f"event: error\ndata: {json.dumps(_agent_error)}\n\n"
                                if _saved_id:
                                    yield f'data: {json.dumps({"type": "message_saved", "id": _saved_id})}\n\n'
                            elif full_response or _agent_tool_events or _has_tool_events:
                                _response_to_save = full_response or "Done."
                                _metrics_to_save = dict(last_metrics or {})
                                _metrics_to_save.update(media_input_counts(ctx.preprocessed.attachment_meta))
                                if buddy_help_link:
                                    _metrics_to_save["buddy_help_link"] = buddy_help_link
                                if thinking_response.strip() and not _metrics_to_save.get("thinking"):
                                    _metrics_to_save["thinking"] = thinking_response.strip()
                                native_reply = (
                                    native_browser_recovery.NativeBrowserReply(
                                        _user, _native_browser_root, "done", _original_credential_current,
                                    ) if _native_browser_root else None
                                )
                                _saved_id = save_assistant_response(
                                    sess, session_manager, session, _response_to_save, _metrics_to_save,
                                    character_name=ctx.preset.character_name,
                                    web_sources=web_sources,
                                    rag_sources=ctx.rag_sources,
                                    used_memories=ctx.used_memories,
                                    tool_events=_agent_tool_events or None,
                                    incognito=incognito,
                                    **({"native_reply": native_reply} if native_reply is not None else {}),
                                    **({"channel_guard": _channel_guard} if _channel_guard is not None
                                        and not _metrics_to_save.get("stopped") and not _metrics_to_save.get("error") else {}),
                                )
                                _terminal_saved = bool(_saved_id)
                                if (_terminal_saved and model_target.transport != "acp" and not incognito
                                        and not compare_mode and not _metrics_to_save.get("stopped")
                                        and not _metrics_to_save.get("error") and schedule is None
                                        and not any((_channel_guard, _connector_guard, _tui_guard))):
                                    from src.context_compactor import start_idle_compaction
                                    start_idle_compaction(sess, _user)
                                _user_body_candidate = None
                                if (_saved_id or temporary_review is not None) and review_turn and not _metrics_to_save.get("stopped"):
                                    try:
                                        vibe_check.complete(
                                            review_turn, chat=session, owner=_user, account=_input_account,
                                            workspace=review_workspace, text=full_response, temporary=temporary_review,
                                            current=_original_credential_current, prefs=_load_prefs_for_user(_user) or {},
                                        )
                                    except Exception as exc:
                                        logger.warning("Guided review could not record its completed round: %s", type(exc).__name__)
                                        yield f'data: {json.dumps({"delta": "\n\nThe review could not save this round. Your reply remains in the chat."})}\n\n'
                                if _saved_id:
                                    if origin_admission is not None and len(_capture_privacy) == 1 and not _capture_privacy[0] and not _metrics_to_save.get("stopped") and not _metrics_to_save.get("error"):
                                        try:
                                            from src.openclank.chat_source_bridge import complete_user_origin, deliver
                                            from src.openclank.conversation_archive import get_conversation_archive
                                            with SessionLocal() as origin_db:
                                                archive = get_conversation_archive()
                                                execution_snapshot = json.loads(_execution_proofs[0]) if len(_execution_proofs) == 1 and _execution_proofs[0] else None
                                                if complete_user_origin(origin_db, archive, owner=origin_admission.owner, chat_id=session, root_operation_id=root_operation_id, assistant_message_id=_saved_id,
                                                    execution_snapshot=execution_snapshot, provider_owner=_user,
                                                    forward_witness=_forward_pair_proofs[0] if len(_forward_pair_proofs) == 1 else None):
                                                    deliver(origin_db, archive, owner=origin_admission.owner, chat_id=session, message_id=root_operation_id, revision=1)
                                                    try:
                                                        scheduler = getattr(request.app.state, 'task_scheduler', None)
                                                        wake = getattr(scheduler, 'request_completed_turn_wake', None)
                                                        if callable(wake):
                                                            wake()
                                                    except Exception:
                                                        logger.warning('completed-turn wake unavailable')
                                                    # Keep only an exact reference and a deferred authority factory.
                                                    # Hydration happens after future S05 job admission, never here.
                                                    from src.memery_external_sources import CurrentHostUserSource, SourceRef
                                                    from src.openclank.memory_policy import STORE
                                                    from sqlalchemy import text
                                                    row = origin_db.execute(text("SELECT m.source_body_revision,m.source_body_hash,s.workspace_id FROM chat_messages m JOIN sessions s ON s.id=m.session_id WHERE m.id=:message AND m.session_id=:chat AND m.role='user' AND s.owner=:owner AND s.workspace_id IS :workspace"), {'message':root_operation_id, 'chat':session, 'owner':_user, 'workspace':None if selected_workspace_id == '' else selected_workspace_id}).first()
                                                    if row is not None and row[0] == 1 and row[1]:
                                                        ref = SourceRef(2 if row[2] is None else 1, "host_user_body", origin_admission.owner, session, "main", root_operation_id, "body", row[0], row[1], row[2], None)
                                                        def reader_factory():
                                                            return CurrentHostUserSource(owner=_user, auth_manager=getattr(request.app.state, "auth_manager", None), session_factory=SessionLocal, archive=archive, workspace_repository=getattr(request.app.state, "files_policy_repository", None), policy_store=STORE, guarded_preparation=getattr(getattr(getattr(request.app.state,'s05_profile',None),'provider',None),'_guarded_preparation',None))
                                                        _user_body_candidate = (ref, reader_factory)

                                        except Exception:
                                            logger.warning("host origin completion unavailable")
                                    if (origin_admission is not None and origin_admission.capture_eligible
                                            and _input_owner == _user and _input_account == origin_admission.owner
                                            and len(_capture_privacy) == 1 and not _capture_privacy[0]
                                            and not _metrics_to_save.get("stopped") and not _metrics_to_save.get("error")):
                                        try:
                                            from src.openclank.chat_source_bridge import associate_original_host_component
                                            await associate_original_host_component(state=request.app.state, owner=_user,
                                                account=_input_account, chat_id=session, root_id=root_operation_id,
                                                admission=_input_admission, barrier=_input_barrier, origin=origin_admission)
                                        except Exception:
                                            logger.debug("assistant component association unavailable")
                                    # Best effort, after the real root answer. This is
                                    # independent of source capture and never delays the stream.
                                    if (_saved_id and _seed_account and not incognito and not no_memory and not compare_mode
                                            and len(_capture_privacy) == 1 and not _capture_privacy[0]
                                            and not _metrics_to_save.get("stopped") and not _metrics_to_save.get("error")):
                                        async def _seed_questions_after_turn():
                                            try:
                                                from sqlalchemy import text as sql_text
                                                from src.openclank.chat_source_bridge import canonical_source_provider
                                                from src.openclank.memory_job_admission import SingleHostProfile, TargetAuthority
                                                from src.openclank.memory_policy_projection import policy_coordinator
                                                from src.openclank.session_map import OwnerSessionMap
                                                state=request.app.state
                                                supervisor=getattr(state,"mimo_supervisor",None)
                                                profile=getattr(state,"s05_profile",None)
                                                provider=canonical_source_provider(state)
                                                coordinator=policy_coordinator()
                                                barrier=getattr(state,"account_request_barrier",None)
                                                if (supervisor is None or type(profile) is not SingleHostProfile or provider is not _seed_provider
                                                        or profile.provider is not provider or barrier is None or coordinator is None
                                                        or not provider._host_bounded_write_available()):
                                                    return
                                                pool=supervisor.owner_lifecycle_pool()
                                                if pool is not _seed_pool or profile is not _seed_profile or supervisor is not _seed_supervisor:
                                                    return
                                                authority=TargetAuthority(auth_manager=_seed_auth,supervisor=pool)
                                                target=_seed_target
                                                if target is None or await asyncio.to_thread(authority.resolve,_seed_account)!=target:
                                                    return
                                                if target.memory_owner!=provider._scope(_seed_owner).owner or target.memory_workspace!=provider._workspace_id:
                                                    return
                                                mapping=OwnerSessionMap(pool._runtime_home(_seed_owner)/"session-map.json",_seed_owner)
                                                deadline=asyncio.get_running_loop().time()+2.0
                                                async with asyncio.timeout_at(deadline):
                                                    async with barrier.admitted(_seed_owner):
                                                        async with mapping.async_chat_admission_lock(session) as guard:
                                                            def current():
                                                                mapping.validate_chat_guard(session,guard)
                                                                profile.assert_current()
                                                                privileges=_seed_auth.get_privileges(_seed_owner)
                                                                if (canonical_source_provider(state) is not provider or profile.provider is not provider
                                                                        or getattr(state,"mimo_supervisor",None) is not supervisor
                                                                        or type(privileges) is not dict or privileges.get("can_manage_memory") is not True
                                                                        or _seed_auth.account_id(_seed_owner)!=_seed_account
                                                                        or _seed_auth.username_for_account_id(_seed_account)!=_seed_owner
                                                                        or authority.resolve(_seed_account)!=target):
                                                                    return False
                                                                with SessionLocal() as db:
                                                                    row=db.execute(sql_text("SELECT owner, EXISTS(SELECT 1 FROM chat_messages m WHERE m.session_id=sessions.id AND m.id=:root AND m.role='user'), EXISTS(SELECT 1 FROM chat_messages m WHERE m.session_id=sessions.id AND m.id=:answer AND m.role='assistant') FROM sessions WHERE id=:chat"),{"chat":session,"root":root_operation_id,"answer":_saved_id}).first()
                                                                return bool(row and row[0]==_seed_owner and row[1] and row[2])
                                                            if current():
                                                                seed_task=asyncio.create_task(provider._host_question_seed_bootstrap(owner=_seed_owner,account_id=_seed_account,request_key=root_operation_id,
                                                                    coordinator=coordinator,current=current,incognito=False,no_memory=False,write_deadline=deadline))
                                                                cancelled=False
                                                                while not seed_task.done():
                                                                    try: await asyncio.shield(seed_task)
                                                                    except asyncio.CancelledError: cancelled=True
                                                                seed_task.result()
                                                                if cancelled: raise asyncio.CancelledError
                                            except Exception:
                                                logger.debug("question seed bootstrap unavailable",exc_info=True)
                                        _seed_pool._schedule_background(_seed_questions_after_turn(), owner=_seed_owner)
                                    # Successful terminal answer only; the error and interrupted
                                    # save branches never enter this receipt producer.
                                    try:
                                        with SessionLocal() as achievement_db:
                                            user_persisted = achievement_db.query(DBChatMessage.id).filter(
                                                DBChatMessage.id == root_operation_id,
                                                DBChatMessage.session_id == session,
                                                DBChatMessage.role == "user",
                                            ).first() is not None
                                        if user_persisted and not _metrics_to_save.get("stopped") and not _metrics_to_save.get("error"):
                                            from src.openclank.achievement_producers import record_activity
                                            record_activity(request, "conversation.turn.completed", root_operation_id, {
                                                "userTurnPersisted": True, "assistantCompleted": True,
                                                "origin": "user_initiated", "conversationId": session, "sessionId": session,
                                            }, workspace_id=selected_workspace_id)
                                            record_activity(request, "chat.action.completed", root_operation_id, {
                                                "sessionId": session, "workspaceId": selected_workspace_id, "authorized": True,
                                            }, workspace_id=selected_workspace_id)
                                    except Exception:
                                        logger.warning("Completed chat achievement receipt unavailable")
                                    saved_event = {"type": "message_saved", "id": _saved_id}
                                    if buddy_help_link:
                                        saved_event["buddy_help_link"] = buddy_help_link
                                    yield f"data: {json.dumps(saved_event)}\n\n"
                                    _root_turn_id = str(_metrics_to_save.get("root_turn_id") or "")
                                    if _root_turn_id:
                                        from src.agent_actor_accounting import close_agent_turn

                                        _actor_accounting = close_agent_turn(_root_turn_id, _saved_id)
                                        yield f'data: {json.dumps({"type": "actor_accounting", "data": _actor_accounting})}\n\n'
                                        if _actor_accounting.get("state") == "unavailable":
                                            yield f'data: {json.dumps({"type": "actor_accounting_failure", "data": _actor_accounting})}\n\n'
                                run_post_response_tasks(
                                    sess, session_manager, session, message, _response_to_save,
                                    _metrics_to_save, ctx.uprefs, memory_manager, memory_vector, webhook_manager,
                                    incognito=incognito, compare_mode=compare_mode,
                                    character_name=ctx.preset.character_name,
                                                            agent_rounds=_agent_rounds,
                                    agent_tool_calls=_agent_tool_calls,
                                    skills_manager=skills_manager,
                                    owner=_user,
                                    extract_skills=(user_requested_agent and not no_memory and len(_capture_privacy) == 1 and not _capture_privacy[0]),
                                    allow_background_extraction=(not tool_policy.block_all_tool_calls),
                                    memory_provider=chat_processor.memory_provider,
                                    no_memory=(no_memory or len(_capture_privacy) != 1 or _capture_privacy[0]),
                                    root_operation_id=root_operation_id,
                                    user_body_candidate=_user_body_candidate,
                                )
                            if _agent_error is None:
                                _stream_set(session, status="done")
                            yield chunk
                except (asyncio.CancelledError, GeneratorExit):
                    # Client disconnected — save partial response. Wrap
                    # the save in its own try so an exception inside
                    # add_message / save_sessions doesn't mask the
                    # original CancelledError (which prevented the
                    # outer finally from running and left _active_streams
                    # with a stale entry).
                    try:
                        if (full_response or _agent_error) and not _native_browser_root and not incognito and not _terminal_saved:
                            reason = (_agent_error or {}).get("error")
                            partial = "\n\n".join(filter(None, [full_response.rstrip(), reason]))
                            logger.info("Client disconnected mid-stream for session %s, saving partial response (%d chars)", session, len(full_response))
                            save_assistant_response(
                                sess,
                                session_manager,
                                session,
                                partial,
                                {
                                    **({"error": _agent_error} if _agent_error else {}),
                                    "stopped": True,
                                    "model": None if (last_metrics or {}).get("actual_model_state") == "unknown" else (_actual_model or _answered_by or _requested_model),
                                    "actual_model_state": (last_metrics or {}).get("actual_model_state"),
                                    "requested_model": _requested_model,
                                },
                                tool_events=_agent_tool_events or None,
                                incognito=incognito,
                            )
                    except Exception:
                        logger.exception("Failed to save partial response on disconnect (session %s)", session)
                    raise
                finally:
                    _active_streams.pop(session, None)

        async def _safe_stream() -> AsyncGenerator[str, None]:
            """Wrapper that guarantees _active_streams cleanup even if stream_with_save
            raises before reaching a mode-specific finally block."""
            try:
                async for chunk in stream_with_save():
                    yield chunk
            except HTTPException as exc:
                if not isinstance(exc.detail, dict) or not str(exc.detail.get("code", "")).startswith("native_chat_"):
                    raise
                error = {"code": exc.detail["code"], "error": exc.detail["message"], "status": exc.status_code,
                         "phase": "admission", "retryable": exc.status_code >= 500}
                _stream_set(session, status="error", error=error)
                yield f"event: error\ndata: {json.dumps(error)}\n\n"
                yield "data: [DONE]\n\n"
            finally:
                _active_streams.pop(session, None)

        # Compare panes are short-lived, single-shot generations whose sessions
        # exist only to drive that one pane — there's nothing to "resume" and
        # the user expects the pane's Stop button (which aborts the fetch,
        # closing this SSE) to promptly cancel the upstream LLM call. Detaching
        # them would keep burning upstream tokens/compute after the pane is
        # stopped or the comparison is abandoned, and would surface a stale
        # "still streaming" /resume target for a session nobody will revisit.
        #
        # So: stream them directly (no agent_runs wrapping). Starlette cancels
        # the underlying async generator (raising CancelledError/GeneratorExit
        # inside it) as soon as it notices the client disconnected — which the
        # mode-specific except blocks above already handle by saving the
        # partial response exactly once. This stops the upstream call promptly
        # without waiting on the next streamed chunk.
        #
        # Normal chat/agent streams keep the DETACHED behavior below: they
        # survive the client closing the tab / navigating away. The SSE response just subscribes (replay
        # buffered output + live); dropping the SSE only removes a subscriber —
        # the run keeps going and saves the assistant message on completion
        # regardless. Reconnect via /api/chat/resume.
        if compare_mode:
            headers = {}
            if model_request_options is not None:
                headers["X-Model-Request-Options"] = json.dumps({
                    "route_id": model_request_options["route_id"],
                    "catalog_revision": model_request_options["catalog_revision"],
                    "options": model_request_options["options"],
                }, separators=(",", ":"))
            return StreamingResponse(_safe_stream(), media_type="text/event-stream", headers=headers)

        stream = _safe_stream()
        try:
            if _tui_guard is not None and (_tui_guard.current() is not True or _user != _tui_guard.owner):
                raise ValueError('Original TUI turn unavailable')
            run_options = ({'run_id':_connector_guard.run_id, 'replace_existing':False, 'bind_admission':True}
                if _connector_guard is not None else
                {'run_id':_tui_guard.run_id, 'replace_existing':False, 'bind_admission':True, 'tui_origin':_tui_guard}
                if _tui_guard is not None else {'bind_admission':True} if _bind_run_admission else {})
            if client_turn_id:
                run_options["client_turn_id"] = client_turn_id
            if _native_browser_root:
                run_options["run_id"] = _native_browser_root
            if schedule is not None or getattr(request.state, "queued_followup", False):
                run_options["replace_existing"] = False
            run = agent_runs.start(session, stream, owner=_user, **run_options)
            run.root_operation_id = root_operation_id
            if _tui_guard is not None:
                _tui_guard.publish_started(run)
        except agent_runs.RunAdmissionClosed as exc:
            await stream.aclose()
            raise HTTPException(503, {"code": "server_shutting_down", "message": str(exc)}) from exc
        except BaseException:
            await stream.aclose()
            raise
        headers = {"X-Agent-Run-ID": run.run_id}
        if model_request_options is not None:
            headers["X-Model-Request-Options"] = json.dumps({
                "route_id": model_request_options["route_id"],
                "catalog_revision": model_request_options["catalog_revision"],
                "options": model_request_options["options"],
            }, separators=(",", ":"))
        return StreamingResponse(
            agent_runs.subscribe(session, expected_run=run),
            media_type="text/event-stream",
            headers=headers,
        )

    # The TUI control plane invokes this exact canonical handler in-process.
    # Keeping the callable private to the assembled app avoids a second chat
    # implementation and avoids self-HTTP (which would duplicate auth and
    # leak a device credential into an internal request).
    setattr(router, "openclank_chat_stream_handler", chat_stream)

    # ------------------------------------------------------------------ #
    # GET /api/chat/resume — reconnect to a detached run that's still going
    # (e.g. after reopening a session whose agent kept running in the background)
    # ------------------------------------------------------------------ #
    async def recover_native_browser_turn(request, session_id, owner, root):
        record = native_browser_recovery.get(session_id, owner, root)
        if record is None:
            return ("unknown", None)
        if (not getattr(request.state, "authenticated", False) or getattr(request.state, "api_token", False)
                or getattr(request.state, "internal_tool_authenticated", False)):
            raise HTTPException(404, "No retained run for this session")

        auth = getattr(request.app.state, "auth_manager", None)
        capture = getattr(request.app.state, "capture_original_credential", None)
        account = record["account"]
        if auth is None or not callable(capture) or auth.account_id(owner) != account:
            raise HTTPException(404, "No retained run for this session")
        credential = capture(request, owner, account)

        def current():
            return bool(callable(credential) and credential() is True
                        and auth.account_id(owner) == account and auth.username_for_account_id(account) == owner)

        if not current():
            raise HTTPException(404, "No retained run for this session")
        if record.get("status") in {"done", "stopped", "error"}:
            return record["status"], record.get("assistant_id")
        checkpoint = record.get("checkpoint")
        if checkpoint:
            status, reply, failure = checkpoint["status"], checkpoint["reply"], checkpoint.get("error")
        else:
            from src.openclank.foreground_admission import native_foreground_supervisor

            supervisor = native_foreground_supervisor(request.app.state)
            status, reply, failure = await native_browser_recovery.passive_status(
                supervisor, session_id, owner, root, record, current=current,
            )
        if not current():
            raise HTTPException(404, "No retained run for this session")
        fresh = native_browser_recovery.get(session_id, owner, root)
        if fresh is None:
            return "unknown", None
        # No await from the final owner/record check through transcript settlement.
        # Concurrent reconnects in this Host must reuse the first saved reply.
        if fresh.get("status") in {"done", "stopped", "error"}:
            return fresh["status"], fresh.get("assistant_id")
        if fresh != record or status in {"pending", "unknown"}:
            return ("unknown" if fresh != record else status), None
        if status == "error":
            failure = dict(failure or {})
            if not failure.get("error"):
                code = failure.get("code")
                failure["error"] = (
                    f"The agent stopped ({code}). The saved event has no further details." if code else
                    "The agent stopped before finishing. No error details were saved for this turn."
                )
            reply = "\n\n".join(filter(None, [reply, failure["error"]]))
        if reply or status == "stopped":
            if not native_browser_recovery.at_transcript_tail(session_id, owner, root):
                return "unknown", None
            from src.openclank.conversation_archive import ArchiveUnavailableError
            try:
                sess = session_manager.get_session(session_id)
                if getattr(sess, "owner", None) != owner or not current():
                    raise HTTPException(404, "No retained run for this session")
                metrics = {"native_browser_recovered": True}
                if status == "stopped":
                    metrics["stopped"] = True
                if status == "error":
                    metrics["error"] = failure
                    metrics["agent_status"] = "error"
                native_reply = native_browser_recovery.NativeBrowserReply(owner, root, status, current, recovered=True)
                saved = save_assistant_response(sess, session_manager, session_id, reply, metrics, native_reply=native_reply)
            except (ArchiveUnavailableError, SessionNotFoundError, KeyError, RuntimeError, SQLAlchemyError, ValueError):
                return "unknown", None
            return (status, saved) if saved else ("unknown", None)
        native_reply = native_browser_recovery.NativeBrowserReply(owner, root, status, current, recovered=True)
        if not native_browser_recovery.settle_without_reply(session_id, native_reply):
            return "unknown", None
        return status, None

    @router.get("/api/chat/resume/{session_id}")
    async def chat_resume(request: Request, session_id: str) -> StreamingResponse:
        owner = _verify_session_owner(request, session_id)
        expected_run_id = request.headers.get("X-Agent-Run-ID")
        run = agent_runs.get_run(session_id)
        if (expected_run_id and (run is None or run.run_id != expected_run_id
                or run.settled.done() and run.status != "done")
                and native_browser_recovery.is_tracked(session_id, owner, expected_run_id)):
            status, assistant_id = await recover_native_browser_turn(request, session_id, owner, expected_run_id)
            if status in {"pending", "unknown"}:
                raise HTTPException(409, {"code": "native_turn_" + status, "message":
                    "The original native turn is still awaiting its terminal result." if status == "pending"
                    else "The original native turn outcome could not be verified."})

            async def recovered():
                for kind, fields in (
                    ("replay_gap", {}), ("replay_settled", {"status": status, "message_id": assistant_id}),
                ):
                    payload = json.dumps({"type": kind, "run_id": expected_run_id, **fields})
                    yield f"event: {kind}\ndata: {payload}\n\n"

            return StreamingResponse(recovered(), media_type="text/event-stream",
                                     headers={"X-Agent-Run-ID": expected_run_id})
        if run is None:
            raise HTTPException(404, "No retained run for this session")
        if (run.owner != str(effective_user(request) or "").strip().lower()
                or (expected_run_id is not None and run.run_id != expected_run_id)):
            raise HTTPException(409, "Original run is no longer retained for this session")
        raw_cursor = request.headers.get("last-event-id") or request.query_params.get("after") or "0"
        try:
            cursor = max(0, int(raw_cursor))
        except ValueError:
            raise HTTPException(400, "Invalid stream cursor")
        return StreamingResponse(
            agent_runs.subscribe(session_id, expected_run=run, after_seq=cursor if expected_run_id else 0),
            media_type="text/event-stream",
            headers={"X-Agent-Run-ID": run.run_id},
        )

    # ------------------------------------------------------------------ #
    # POST /api/chat/stop — cancel a detached run (Stop button). Closing the SSE
    # no longer stops it (it's detached), so the Stop button must call this.
    # ------------------------------------------------------------------ #
    @router.get("/api/chat/activity/{session_id}")
    async def chat_activity(request: Request, response: Response, session_id: str) -> Dict[str, Any]:
        from src.openclank.foreground_admission import native_foreground_supervisor
        from src.openclank.mapped_chat_workers import mapped_chat_workers

        owner = _verify_session_owner(request, session_id)
        mapped = await mapped_chat_workers(request, session_id, owner)
        native = native_foreground_supervisor(request.app.state)
        count = getattr(native, "native_chat_activity", None)
        response.headers["Cache-Control"] = "no-store"
        workers = mapped + (count(session_id, owner=owner) if callable(count) else 0)
        run = agent_runs.get_run(session_id)
        active = bool(run and run.owner == owner.strip().lower() and run.status == "running")
        return {"main_active": active, "active_workers": workers, "run_id": run.run_id if active else None}

    @router.post("/api/chat/stop/{session_id}")
    async def chat_stop(request: Request, session_id: str) -> Dict[str, Any]:
        from src import bg_jobs
        from src.openclank.foreground_admission import native_foreground_supervisor
        from src.openclank.mapped_chat_workers import mapped_chat_workers

        owner = _verify_session_owner(request, session_id)
        expected = request.headers.get("X-Agent-Run-ID")
        workers_only = request.headers.get("X-Chat-Stop-Scope") == "workers"
        run = agent_runs.get_run(session_id)
        if run and run.owner != owner.strip().lower():
            raise HTTPException(409, "The chat owner changed.")
        if expected and (not run or expected != run.run_id):
            raise HTTPException(409, "The selected run is no longer current.")
        if workers_only and run and run.status == "running":
            raise HTTPException(409, "A new main turn started. Check activity before stopping it.")

        def current():
            latest = agent_runs.get_run(session_id)
            # Eviction after completion doesn't change the target. A new run does.
            return latest is run or latest is None

        ready = asyncio.Event()
        waits_checked = False
        waits_cancelled = 0
        root = run.root_operation_id if run and not workers_only else None
        auth = getattr(request.app.state, 'auth_manager', None)
        account = auth.account_id(owner) if auth else None

        async def invalidate_watches(roots):
            nonlocal waits_checked, waits_cancelled
            if not current():
                raise HTTPException(409, "The selected run is no longer current.")
            if roots:
                if not account or auth.account_id(owner) != account or auth.username_for_account_id(account) != owner:
                    raise HTTPException(409, "The chat account changed.")
                try:
                    waits_cancelled = await asyncio.to_thread(bg_jobs.invalidate_bound_watches, account_id=account,
                                                              owner=owner, session_id=session_id, root_operation_ids=roots)
                except bg_jobs.JobStoreError as exc:
                    raise HTTPException(503, "Stop could not confirm background waits were cancelled.") from exc
            waits_checked = True
            ready.set()

        async def stop_mapped():
            try:
                return await mapped_chat_workers(request, session_id, owner, stop=True, current=current,
                                                 root_operation_id=root, before_stop=invalidate_watches)
            finally:
                ready.set()

        async def stop_native():
            await ready.wait()
            cancel = getattr(native_foreground_supervisor(request.app.state), "cancel_active_turn", None)
            if not waits_checked or not callable(cancel) or not current():
                return False
            if workers_only:
                return await cancel(session_id, owner=owner, workers_only=True)
            return await cancel(session_id, owner=owner)

        with followups.stop_barrier(session_id):
            main = False
            try:
                # Native worker cancellation uses an actor-input lane that
                # can close when the pinned main stream is interrupted.
                native, mapped = await asyncio.wait_for(asyncio.gather(
                    stop_native(),
                    stop_mapped(),
                    return_exceptions=True), timeout=8)
            except asyncio.TimeoutError as exc:
                raise HTTPException(503, "Worker cancellation timed out. Check activity and retry.") from exc
            finally:
                if run and not workers_only and waits_checked:
                    main = agent_runs.stop(session_id, expected_run_id=run.run_id)
                    try:
                        settled = await asyncio.wait_for(asyncio.shield(run.settled), timeout=4)
                    except asyncio.TimeoutError as exc:
                        raise HTTPException(503, "Main turn cleanup timed out. Check activity and retry.") from exc
                    if not settled:
                        raise HTTPException(503, "Main turn cleanup could not be confirmed. Check activity and retry.")
                    # A worker failure must not strand a confirmed pre-dispatch main stop.
                    if (expected == run.run_id == run.root_operation_id
                            and run.client_turn_id and run.status == "stopped"):
                        await asyncio.to_thread(
                            native_browser_recovery.settle_browser_stop_before_dispatch, session_id, owner,
                            run.run_id, marker=run.client_turn_id, current=current,
                        )
            for result in (native, mapped):
                if isinstance(result, HTTPException):
                    raise result
                if isinstance(result, asyncio.CancelledError):
                    raise result
                if isinstance(result, Exception):
                    logger.warning("Chat worker cancellation could not be confirmed", exc_info=result)
                    raise HTTPException(503, "Stop could not confirm all workers had stopped. Check activity and retry.")
            return {"stopped": bool(main or native or mapped or waits_cancelled), "run_id": run.run_id if run else None}

    # ------------------------------------------------------------------ #
    # POST /api/session/{session_id}/permission — resolve a pending mimo
    # permission prompt (C1). The prompt waits forever server-side; this is
    # the only way a blocked turn proceeds. Lifetime choices are once, chat,
    # workspace, always, or reject.
    # ------------------------------------------------------------------ #
    from src.openclank.native_browser_interaction import browser_native_interaction

    @router.post("/api/session/{session_id}/actor-input/{actor_id}/{operation}")
    async def native_actor_input(request: Request, session_id: str, actor_id: str, operation: str):
        from src.openclank.agent_supervisor import AgentSupervisorAdmissionError
        from src.openclank.native_turn_state import native_history_owned

        actions = {"questions": "LIST_QUESTIONS", "receipts": "LIST_RECEIPTS",
                   "answer": "ADMIT", "cancel": "CANCEL", "resume": "RESUME",
                   "workers": "LIST_WORKERS", "inspect": "INSPECT_WORKER", "steer": "STEER_WORKER"}
        if operation not in actions or not 1 <= len(actor_id) <= 200:
            raise HTTPException(404, "Unknown actor operation")
        owner = _verify_session_owner(request, session_id)
        supervisor, current = browser_native_interaction(request, owner)
        if supervisor is None or not current() or not native_history_owned(owner=owner, session_id=session_id):
            raise HTTPException(404, "Native session is unavailable")
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > 65536:
                raise HTTPException(413, "Actor input exceeds the size limit")
            raw.extend(chunk)
        try:
            arguments = json.loads(raw)
        except (ValueError, UnicodeError):
            raise HTTPException(400, "Invalid actor input") from None
        if type(arguments) is not dict or not current():
            raise HTTPException(400, "Invalid actor input")
        try:
            # A native chat pins one immutable account/session/workspace binding.
            result = await supervisor.actor_input(session_id, owner=owner, actor_id=actor_id,
                action=actions[operation], arguments=arguments,
                revisions={"mapRevision": 1, "mappingRevision": 1, "workspaceRevision": 1})
        except AgentSupervisorAdmissionError as error:
            raise HTTPException(409 if error.code == "actor_input_conflict" else 503, str(error)) from error
        if not current():
            raise HTTPException(409, "Account changed while processing actor input")
        return result

    @router.post("/api/session/{session_id}/permission")
    async def resolve_permission(
        request: Request,
        session_id: str,
        request_id: str = Form(...),
        option_id: str = Form(...),
    ) -> Dict[str, Any]:
        if getattr(request.state, "api_token_client_kind", None) == "channel":
            raise HTTPException(403, "Respond to this request in Open Clank")
        _verify_session_owner(request, session_id)
        if option_id not in ("once", "chat", "workspace", "always", "reject"):
            raise HTTPException(400, "option_id must be once|chat|workspace|always|reject")
        owner = effective_user(request) or ""
        reusable = option_id in {"chat", "workspace", "always"}
        receipt = {"ok": True, "remembered_scope": option_id} if reusable else {"ok": True}
        if request_id.startswith("native_perm_"):
            supervisor, current = browser_native_interaction(request, owner)
            if supervisor is None or not current():
                raise HTTPException(409, "permission request stale, foreign, or already answered")
            handler = supervisor.native_permission_handler_for(owner)
            from src.openclank.native_permission_handler import ApprovalSaveError
            try:
                resolved = handler is not None and await handler.resolve(
                    request_id, option_id, owner=owner, session_id=session_id, current=current,
                )
            except ApprovalSaveError:
                raise HTTPException(503, "Could not save this approval. The action is still waiting.") from None
            if not resolved:
                raise HTTPException(409, "permission request stale, foreign, or already answered")
            return receipt
        if request_id.startswith("sudo_perm_"):
            from src.shell_policy import SHELL_ELEVATION_UNAVAILABLE

            raise HTTPException(410, SHELL_ELEVATION_UNAVAILABLE)
        sup = getattr(request.app.state, "mimo_supervisor", None)
        if getattr(sup, "backend_name", None) == "rust":
            handler = None
        elif sup and hasattr(sup, "permission_handler_for"):
            handler = sup.permission_handler_for(
                owner,
                request_id=request_id,
            )
        else:
            handler = getattr(sup, "permission_handler", None) if sup else None
        resolved = False
        settlements = []
        if handler is not None:
            pending = getattr(handler, "pending_requests", {}).get(request_id)
            if hasattr(handler, "resolve_for"):
                resolved = handler.resolve_for(
                    request_id,
                    option_id,
                    owner=owner,
                    session_id=session_id,
                )
            else:
                resolved = handler.resolve(request_id, option_id)
            if resolved and reusable and getattr(pending, "settled", None) is not None:
                settlements.append(pending.settled)
        if not resolved:
            from src.agent_tools.filesystem_tools import current_file_approval, resolve_file_approval
            # Managed pending requests carry an immutable account and exact
            # live source; legacy browser requests retain their prior scope.
            auth = getattr(request.app.state, 'auth_manager', None)
            try:
                account = auth.account_id(owner) if auth else None
                pending = current_file_approval(request_id, owner=owner, session_id=session_id, account_id=account or '')
                if pending is not None:
                    from src.openclank.account_request_barrier import _current_admission
                    from src.openclank.foreground_admission import assert_foreground_credential

                    barrier = getattr(request.app.state, 'account_request_barrier', None)
                    admission = _current_admission.get()
                    barrier.assert_live_admission(owner, admission)
                    credential = request.app.state.capture_original_credential(request, owner, account)
                    proof = dict(
                        owner=owner, account=account, auth=auth, barrier=barrier,
                        admission=admission, credential_current=credential,
                    )
                    assert_foreground_credential(**proof)
                    if not await pending.authority.current():
                        raise ValueError('approval authority unavailable')
                    assert_foreground_credential(**proof)
                    resolved = resolve_file_approval(request_id, option_id, owner=owner, session_id=session_id,
                                                     account_id=account, expected_pending=pending, settlements=settlements)
                else:
                    resolved = resolve_file_approval(request_id, option_id, owner=owner, session_id=session_id,
                                                     settlements=settlements)
            except Exception:
                resolved = False
        if not resolved:
            from src.shell_policy import resolve_shell_approval
            try:
                auth = getattr(request.app.state, 'auth_manager', None)
                shell_account = auth.account_id(owner) if auth else ""
            except Exception:
                shell_account = ""
            resolved = resolve_shell_approval(
                request_id,
                option_id,
                owner=owner,
                session_id=session_id,
                account_id=shell_account,
                settlements=settlements,
            )
        if not resolved:
            raise HTTPException(409, "permission request is stale, foreign, or already answered")
        if reusable:
            # Claiming the callback is not proof that the operation grant was saved.
            if not settlements:
                raise HTTPException(409, "Could not confirm saved approval")
            try:
                saved = await asyncio.wait_for(asyncio.shield(asyncio.wrap_future(settlements[0])), 10)
            except asyncio.TimeoutError:
                raise HTTPException(504, "Approval still processing. Check the chat before retrying.")
            if saved != option_id:
                raise HTTPException(409, "Approval could not be saved. The operation was not authorized.")
        return receipt

    @router.get("/api/mimo/permission-grants")
    async def list_permission_grants(request: Request) -> Dict[str, Any]:
        owner = effective_user(request) or ""
        sup = getattr(request.app.state, "mimo_supervisor", None)
        store = sup.grant_store_for(owner) if sup and hasattr(sup, "grant_store_for") else getattr(sup, "grant_store", None)
        if store is None:
            raise HTTPException(503, "permission grant store unavailable")
        return {"grants": store.list_records(owner=owner)}

    @router.post("/api/mimo/permission-grants/reset")
    async def reset_permission_grants(request: Request) -> Dict[str, Any]:
        """Reset Chat or Workspace-scoped approvals without touching sharing."""
        owner = effective_user(request) or ""
        body = await request.json()
        scope = str(body.get("scope") or "").strip().lower()
        if scope not in {"chat", "workspace"}:
            raise HTTPException(400, "scope must be chat or workspace")
        sup = getattr(request.app.state, "mimo_supervisor", None)
        store = sup.grant_store_for(owner) if sup and hasattr(sup, "grant_store_for") else getattr(sup, "grant_store", None)
        if store is None:
            raise HTTPException(503, "permission grant store unavailable")
        if scope == "chat":
            session_id = str(body.get("session_id") or "").strip()
            if not session_id:
                raise HTTPException(400, "session_id is required for a chat reset")
            _verify_session_owner(request, session_id)
            revoked = store.revoke_scope(owner=owner, session_id=session_id)
            pending = 0
            if getattr(sup, "backend_name", None) != "rust" and hasattr(sup, "permission_handler_for"):
                handler = sup.permission_handler_for(owner)
                if handler and hasattr(handler, "reject_scope"):
                    pending = handler.reject_scope(session_id=session_id)
            from src.agent_tools.filesystem_tools import (
                reject_file_approval_scope,
            )
            from src.shell_policy import reject_shell_approval_scope

            pending += reject_file_approval_scope(
                owner=owner,
                session_id=session_id,
            )
            pending += reject_shell_approval_scope(
                owner=owner,
                session_id=session_id,
            )
        else:
            workspace_id = str(body.get("workspace_id") or "").strip()
            if not workspace_id or len(workspace_id) > 256:
                raise HTTPException(
                    400,
                    "workspace_id is required for a workspace reset",
                )
            repository = FilePolicyRepository()
            auth_manager = getattr(
                getattr(request.app, "state", None), "auth_manager", None
            )
            account_id = (
                auth_manager.account_id(owner)
                if auth_manager is not None
                and callable(getattr(auth_manager, "account_id", None))
                else None
            )
            try:
                workspace_record = repository.get_workspace(workspace_id)
            except FilePolicyError as error:
                raise HTTPException(404, "Workspace was not found") from error
            if (
                not account_id
                or workspace_record.owner_subject_id != str(account_id)
            ):
                raise HTTPException(404, "Workspace was not found")
            legacy_workspace = ""
            try:
                location = repository.get_location(workspace_record.location_id)
                legacy_workspace = os.path.join(
                    location.canonical_path,
                    *(
                        workspace_record.relative_folder.split("/")
                        if workspace_record.relative_folder
                        else ()
                    ),
                )
            except FilePolicyError:
                # The stable identity remains resettable after its Location is
                # removed; only the old raw-path compatibility cleanup is lost.
                pass
            revoked = store.revoke_scope(
                owner=owner,
                workspace=legacy_workspace,
                workspace_id=workspace_id,
            )
            pending = 0
            if getattr(sup, "backend_name", None) != "rust" and hasattr(sup, "permission_handler_for"):
                handler = sup.permission_handler_for(owner)
                if handler and hasattr(handler, "reject_scope"):
                    pending = handler.reject_scope(
                        workspace=legacy_workspace,
                        authority_workspace_id=workspace_id,
                    )
            from src.agent_tools.filesystem_tools import (
                reject_file_approval_scope,
            )
            from src.shell_policy import reject_shell_approval_scope

            pending += reject_file_approval_scope(
                owner=owner,
                workspace=legacy_workspace,
                authority_workspace_id=workspace_id,
            )
            pending += reject_shell_approval_scope(
                owner=owner,
                workspace=legacy_workspace,
                authority_workspace_id=workspace_id,
            )
        from src.openclank.foreground_admission import native_foreground_supervisor
        native = native_foreground_supervisor(request.app.state)
        if hasattr(native, "native_permission_handler_for"):
            handler = native.native_permission_handler_for(owner)
            if handler:
                domain = {"session_id": session_id} if scope == "chat" else {"workspace_id": workspace_id}
                pending += await handler.reject_pending(owner=owner, **domain)
        return {"ok": True, "scope": scope, "revoked": revoked, "pending_rejected": pending}

    @router.post("/api/session/{session_id}/question")
    async def resolve_mimo_question(request: Request, session_id: str) -> Dict[str, Any]:
        _verify_session_owner(request, session_id)
        body = await request.json()
        request_id = str(body.get("request_id") or "")
        rejected = bool(body.get("rejected"))
        answers = body.get("answers")
        owner = effective_user(request) or ""
        sup = getattr(request.app.state, "mimo_supervisor", None)
        guarded = request_id.startswith("native_o08_question_")
        legacy_process = getattr(request.app.state, "native_foreground_process", None)
        handler = legacy_process.supervisor.question_handler_for(owner, request_id) if legacy_process is not None else None
        if guarded:
            supervisor, current = browser_native_interaction(request, owner)
            if supervisor is None or not current():
                raise HTTPException(409, {"code": "question_stale", "message": "This question is no longer waiting for an answer"})
            handler = supervisor.question_handler_for(owner, request_id=request_id)
        elif handler is None and sup and hasattr(sup, "question_handler_for"):
            handler = sup.question_handler_for(
                owner,
                request_id=request_id,
            )
        elif handler is None:
            handler = getattr(sup, "question_handler", None) if sup else None
        if handler is None:
            raise HTTPException(503, "question handler not available")
        outcome = handler.resolve_result(
            request_id,
            owner=owner,
            session_id=session_id,
            answers=answers,
            rejected=rejected,
            **({"current": current} if guarded else {}),
        )
        import inspect

        if inspect.isawaitable(outcome):
            outcome = await outcome
        if outcome == "invalid_answer":
            raise HTTPException(422, {"code": "question_invalid_answer", "message": "Choose a valid answer for every question"})
        if outcome != "accepted":
            raise HTTPException(409, {"code": "question_stale", "message": "This question is no longer waiting for an answer"})
        return {"ok": True}

    @router.delete("/api/mimo/permission-grants/{grant_id}")
    async def revoke_permission_grant(request: Request, grant_id: str) -> Dict[str, Any]:
        owner = effective_user(request) or ""
        sup = getattr(request.app.state, "mimo_supervisor", None)
        store = sup.grant_store_for(owner) if sup and hasattr(sup, "grant_store_for") else getattr(sup, "grant_store", None)
        if store is None:
            raise HTTPException(503, "permission grant store unavailable")
        if not store.revoke(grant_id, owner=owner):
            raise HTTPException(404, "permission grant not found")
        return {"ok": True}

    # ------------------------------------------------------------------ #
    # GET /api/chat/stream_status — check if a stream is active for a session
    # ------------------------------------------------------------------ #
    @router.get("/api/chat/stream_status/{session_id}")
    async def chat_stream_status(request: Request, session_id: str) -> Dict[str, Any]:
        owner = _verify_session_owner(request, session_id)
        marker = _browser_turn_marker(request)
        if marker is not None:
            result = _correlated_turn_status(session_id, owner, marker)
            if result["status"] != "native_recovery":
                return result
            root = result["root_id"]
            status, assistant_id = await recover_native_browser_turn(request, session_id, owner, root)
            if status == "done":
                return {"status": "saved", "client_turn_id": marker, "message_id": assistant_id or root}
            if status in {"stopped", "error"}:
                return {"status": status, "client_turn_id": marker, "run_id": root}
            return {"status": "native_" + status, "client_turn_id": marker, "root_id": root}
        # A detached run can still be going even if _active_streams was popped;
        # report it as active so the client knows to reconnect via /resume.
        # Read once via .get() to avoid a KeyError race between the membership
        # check and the indexed read if a sibling stream's finally pops the
        # entry in between (same pattern _stream_set already uses).
        rec = _active_streams.get(session_id)
        if rec is None:
            if agent_runs.is_active(session_id):
                return {"status": "streaming", "detached": True}
            if not getattr(request.state, "api_token", False) and not getattr(request.state, "internal_tool_authenticated", False):
                root = native_browser_recovery.latest_unsettled(session_id, owner)
                if root:
                    status, assistant_id = await recover_native_browser_turn(request, session_id, owner, root)
                    if status in {"done", "stopped", "error"}:
                        return {"status": "native_saved", "run_id": root, "terminal": status, "message_id": assistant_id}
                    return {"status": "native_" + status}
            raise HTTPException(404, "No active stream for this session")
        return rec

    # ------------------------------------------------------------------ #
    # POST /api/inject_context
    # ------------------------------------------------------------------ #
    @router.post("/api/inject_context/{session_id}")
    async def inject_context(request: Request, session_id: str, context: str = Form(...)) -> Dict[str, str]:
        _verify_session_owner(request, session_id)
        try:
            sess = session_manager.get_session(session_id)
            msg = untrusted_context_message("injected research context", f"Research Context: {context}")
            sess.add_message(ChatMessage(msg["role"], msg["content"], metadata=msg.get("metadata")))
            session_manager.save_sessions()
            return {"status": "context_injected"}
        except KeyError:
            raise HTTPException(404, "Session not found")

    # ------------------------------------------------------------------ #
    # GET /api/search — search across chat messages
    # ------------------------------------------------------------------ #
    @router.get("/api/search")
    async def search_messages(
        request: Request,
        q: str = Query("", min_length=0),
        limit: int = Query(20, ge=1, le=100),
    ) -> List[Dict[str, Any]]:
        if not q or not q.strip():
            return []

        _user = effective_user(request)
        return [
            result.to_dict()
            for result in search_session_messages(
                q,
                limit=limit,
                owner=_user,
                restrict_owner=_user is not None,
                include_legacy_owner=False,
            )
        ]

    # ------------------------------------------------------------------ #
    # POST /api/rewrite — lightweight rewrite of last AI message (no tools)
    # ------------------------------------------------------------------ #
    @router.post("/api/rewrite")
    async def rewrite_message(request: Request) -> StreamingResponse:
        """Rewrite the last AI message with an instruction (shorter/simpler/etc).

        Unlike the full chat pipeline, this does NOT run the agent loop or tools.
        It just asks the LLM to rewrite the given text.
        """
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, "Invalid JSON")

        session_id = body.get("session_id")
        original_text = body.get("original_text", "")
        instruction = body.get("instruction", "")

        if not session_id or not original_text or not instruction:
            raise HTTPException(400, "session_id, original_text, and instruction are required")

        rewrite_owner = _verify_session_owner(request, session_id)
        from src.openclank.chat_source_bridge import canonical_source_provider
        guarded_rewrite = canonical_source_provider(request.app.state) is not None
        rewrite_message_id = body.get('message_id')
        if guarded_rewrite and (not isinstance(rewrite_message_id,str) or not rewrite_message_id):
            raise HTTPException(400, 'Message identity is required')
        targeted_rewrite = isinstance(rewrite_message_id,str) and bool(rewrite_message_id)
        initial_roots = ()
        if targeted_rewrite:
            from src.openclank.chat_source_bridge import origin_available
            from src.openclank.conversation_archive import get_conversation_archive
            from sqlalchemy import text
            def rewrite_selection(db):
                target = db.query(DBChatMessage).join(DBSession, DBSession.id == DBChatMessage.session_id).filter(
                    DBChatMessage.id == rewrite_message_id, DBChatMessage.session_id == session_id,
                    DBChatMessage.role == 'assistant', DBSession.owner == rewrite_owner).first()
                if target is None or target.content != original_text:
                    raise ValueError('Message changed; refresh and try again')
                roots = ()
                if origin_available(db):
                    account = get_conversation_archive().resolve_owner(rewrite_owner)
                    roots = tuple(sorted(item[0] for item in db.execute(text("SELECT message_id FROM host_source_delivery_intent WHERE owner=:owner AND chat_id=:chat AND part_id='body' AND revision=1 AND origin_assistant_id=:message"), {'owner':account,'chat':session_id,'message':rewrite_message_id})))
                return roots
            def read_selection():
                with SessionLocal() as db:
                    return rewrite_selection(db)
            try:
                initial_roots = await asyncio.to_thread(read_selection)
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from exc

        try:
            sess = session_manager.get_session(session_id)
        except (KeyError, SessionNotFoundError):
            raise HTTPException(404, "Session not found")

        messages = [
            {"role": "system", "content": (
                "You are rewriting a previous response. Follow the instruction exactly. "
                "Output ONLY the rewritten text — no preamble, no explanation, no meta-commentary. "
                "Preserve any formatting (markdown, code blocks, lists) from the original."
            )},
            {"role": "user", "content": (
                f"Here is the original response:\n\n{original_text}\n\n"
                f"Instruction: {instruction}"
            )},
        ]
        rewrite_target = _resolved_session_target(sess, lifecycle="ephemeral")
        rewrite_root_operation_id = f"root_{uuid.uuid4().hex}"
        rewrite_envelope = {
            "root_operation_id": rewrite_root_operation_id,
            "provider_grant_id": getattr(sess, "provider_grant_id", None),
            "allowed_tools": [],
            "memory_read_allowed": False,
            "no_memory": True,
        }

        async def stream_rewrite() -> AsyncGenerator[str, None]:
            full_response = ""
            try:
                async for chunk in stream_chat_target(
                    rewrite_target,
                    messages,
                    session_id=f"rewrite-{rewrite_root_operation_id}",
                    owner=effective_user(request),
                    supervisor=getattr(request.app.state, "mimo_supervisor", None),
                    turn_envelope=rewrite_envelope,
                    temperature=0.7,
                    # 0 = let the server decide (no cap). A hardcoded 4096 made
                    # local reasoning models (Qwen3 / R1) burn the whole budget
                    # inside <think> and emit no rewrite — the bubble just hung
                    # on "Rewriting...". Same fix as the chat max_tokens cap.
                    max_tokens=0,
                    tools=None,
                ):
                    if chunk.startswith("data: ") and not chunk.startswith("data: [DONE]"):
                        try:
                            data = json.loads(chunk[6:])
                            if "delta" in data:
                                # Forward the chunk (so the client can show a
                                # thinking indicator) but DON'T fold reasoning
                                # tokens into the saved rewrite — only real
                                # content. reasoning_content arrives flagged
                                # with thinking:true.
                                if not data.get("thinking"):
                                    full_response += data["delta"]
                                yield chunk
                        except json.JSONDecodeError:
                            yield chunk
                    elif chunk.startswith("event: "):
                        yield chunk
                    elif chunk == "data: [DONE]\n\n":
                        # Update the last assistant message in session history.
                        # Strip reasoning-model <think> blocks so the persisted
                        # rewrite is just the rewritten text, not its scratchpad.
                        from src.research_utils import strip_thinking
                        full_response = strip_thinking(full_response).strip() or full_response
                        if full_response and targeted_rewrite:
                            from src.openclank.chat_source_bridge import guarded_source_mutation, withdraw_deleted_messages
                            from core.session_manager import _await_guarded_writer
                            def check_selection():
                                if read_selection() != initial_roots:
                                    raise ValueError('Message source changed; refresh and try again')
                            def commit_rewrite():
                                if source_guard is not None:
                                    source_guard.validate(provider=source_guard.provider,owner=rewrite_owner,chat_id=session_id)
                                    if canonical_source_provider(request.app.state) is not source_guard.provider:
                                        raise ValueError('Memory source authority changed')
                                elif canonical_source_provider(request.app.state) is not None:
                                    raise ValueError('Memory source authority changed')
                                with SessionLocal() as db:
                                    if db.get_bind().dialect.name == 'sqlite':
                                        db.connection().exec_driver_sql('BEGIN IMMEDIATE')
                                    db.query(DBSession).filter(DBSession.id == session_id, DBSession.owner == rewrite_owner).with_for_update().first()
                                    session_manager._lock_source_intents(db,session_id)
                                    if rewrite_selection(db) != initial_roots:
                                        raise ValueError('Message source changed; refresh and try again')
                                    target = db.query(DBChatMessage).filter_by(id=rewrite_message_id,session_id=session_id,role='assistant').first()
                                    archive = get_conversation_archive()
                                    account = archive.resolve_owner(rewrite_owner)
                                    if origin_available(db):
                                        withdraw_deleted_messages(db,archive,owner=account,chat_id=session_id,message_ids=(rewrite_message_id,))
                                    target.content = full_response
                                    if source_guard is not None:
                                        source_guard.validate(provider=source_guard.provider,owner=rewrite_owner,chat_id=session_id)
                                        if canonical_source_provider(request.app.state) is not source_guard.provider:
                                            raise ValueError('Memory source authority changed')
                                    elif canonical_source_provider(request.app.state) is not None:
                                        raise ValueError('Memory source authority changed')
                                    db.commit()
                            async with guarded_source_mutation(request,owner=rewrite_owner,chat_id=session_id,
                                    message_ids=tuple(sorted({rewrite_message_id,*initial_roots})),pre_fence=check_selection,
                                    _bulk=True,_pre_fence_offloop=True) as source_guard:
                                if guarded_rewrite and (source_guard is None or canonical_source_provider(request.app.state) is not source_guard.provider):
                                    raise ValueError('Memory source authority changed')
                                try:
                                    await _await_guarded_writer(commit_rewrite)
                                except asyncio.CancelledError:
                                    if session_manager.sessions.get(session_id) is sess:
                                        session_manager.sessions.pop(session_id,None)
                                    raise
                                current = session_manager.sessions.get(session_id)
                                if current is sess:
                                    matching = [item for item in sess.history if ((item.metadata or {}).get('_db_id') if isinstance(item,ChatMessage) else (item.get('metadata') or {}).get('_db_id')) == rewrite_message_id]
                                    if len(matching) == 1 and (matching[0].content if isinstance(matching[0],ChatMessage) else matching[0].get('content')) == original_text:
                                        if isinstance(matching[0],ChatMessage): matching[0].content = full_response
                                        else: matching[0]['content'] = full_response
                                    else:
                                        session_manager.sessions.pop(session_id,None)
                            from src.openclank.chat_source_bridge import digest
                            yield 'data: ' + json.dumps({'rewrite_commit':{'message_id':rewrite_message_id,'content_hash':digest(full_response),'content':full_response}}) + '\n\n'
                        elif full_response:
                            if canonical_source_provider(request.app.state) is not None:
                                raise ValueError('Memory source authority changed; refresh and try again')
                            for msg in reversed(sess.history):
                                if (isinstance(msg, ChatMessage) and msg.role == 'assistant') or \
                                   (isinstance(msg, dict) and msg.get('role') == 'assistant'):
                                    if isinstance(msg, ChatMessage):
                                        msg.content = full_response
                                    else:
                                        msg['content'] = full_response
                                    break
                            # Update in DB too
                            db = SessionLocal()
                            try:
                                db_msg = (
                                    db.query(DBChatMessage)
                                    .filter(DBChatMessage.session_id == session_id, DBChatMessage.role == 'assistant')
                                    .order_by(DBChatMessage.timestamp.desc())
                                    .first()
                                )
                                if db_msg:
                                    db_msg.content = full_response
                                    db.commit()
                            except Exception as e:
                                logger.warning("Failed to update rewritten message in DB: %s", e)
                                db.rollback()
                            finally:
                                db.close()
                            session_manager.save_sessions()
                        yield chunk
            except Exception as e:
                if targeted_rewrite:
                    logger.warning("Targeted rewrite did not complete")
                    error = {"error": "Rewrite could not be committed; refresh and try again", "status": 409}
                else:
                    logger.error("Rewrite stream error: %s", e)
                    error = {"error": str(e), "status": 500}
                yield f'event: error\ndata: {json.dumps(error)}\n\n'

        return StreamingResponse(stream_rewrite(), media_type="text/event-stream")

    return router
