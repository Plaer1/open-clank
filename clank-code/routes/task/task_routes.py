"""CRUD routes for scheduled tasks."""

import json
import logging
import re
import secrets
import sqlite3
import uuid
from datetime import datetime
from typing import Optional, Dict, Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from core.database import SessionLocal, ScheduledTask, TaskRun
from core.constants import internal_api_base
from src.auth_helpers import effective_user, require_user
from src.constants import DATA_DIR, EMAIL_URGENCY_CACHE_DIR
from src.openclank.file_policy import FilePolicyRepository
from src.openclank.workspace_policy_service import (
    WorkspacePolicyServiceError,
    resolve_owned_workspace,
)
from src.task_action_policy import (
    ADMIN_ONLY_TASK_ACTIONS,
    is_admin_only_task_action,
    owner_has_admin_task_privileges,
)
from src.task_scheduler import compute_next_run, HOUSEKEEPING_DEFAULTS, RETIRED_ACTIONS
from routes.prefs_routes import _load_for_user, _save_for_user

logger = logging.getLogger(__name__)


def _observation_policy_generation(repository) -> int:
    """Read the existing Files policy epoch without expiration or DDL."""
    import sqlite3
    from pathlib import Path
    path = Path(repository.db_path)
    if not path.is_absolute() or path.is_symlink() or not path.is_file():
        raise ValueError('Files policy source unavailable')
    with sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=.1) as connection:
        connection.execute('PRAGMA query_only=ON')
        row = connection.execute('SELECT generation FROM file_policy_meta WHERE singleton=1').fetchone()
    if not row or type(row[0]) is not int or row[0] < 0:
        raise ValueError('Files policy epoch unavailable')
    return row[0]


def _json_string_list(raw) -> list[str]:
    if raw in (None, ""):
        return []
    try:
        value = json.loads(raw) if isinstance(raw, str) else raw
    except (TypeError, ValueError):
        return []
    if not isinstance(value, list):
        return []
    return sorted({str(item).strip() for item in value if str(item).strip()})


def _maybe_cascade_calendar_event(task) -> None:
    """Delete the linked calendar event when a cookbook_serve task is
    removed. Two lookup strategies:

      1. PRIMARY — `cookbook_event_uid` marker stashed in task.prompt
         by cookbookSchedule.js right after creating the event. Direct
         UID match, no ambiguity.

      2. FALLBACK — for tasks created before the marker was wired up
         (or when the PATCH to add the marker failed silently), scan
         the Cookbook calendar for events whose summary equals the
         task name and delete the matches.

    Best-effort throughout: errors are logged but never block the task
    deletion itself."""
    if not task or task.task_type != "action" or task.action != "cookbook_serve":
        return

    import httpx
    from core.middleware import (
        INTERNAL_TOOL_HEADER,
        INTERNAL_TOOL_OWNER_HEADER,
        INTERNAL_TOOL_TOKEN,
    )
    headers = {INTERNAL_TOOL_HEADER: INTERNAL_TOOL_TOKEN}
    if task.owner:
        headers[INTERNAL_TOOL_OWNER_HEADER] = task.owner

    # Strategy 1: explicit UID marker in prompt.
    event_uid = ""
    if task.prompt:
        try:
            cfg = json.loads(task.prompt)
            if isinstance(cfg, dict):
                event_uid = (cfg.get("cookbook_event_uid") or "").strip()
        except Exception:
            pass

    def _try_delete(uid: str) -> bool:
        try:
            with httpx.Client(timeout=10) as client:
                r = client.delete(
                    f"{internal_api_base()}/api/calendar/events/{uid}",
                    headers=headers,
                )
                if r.status_code >= 400:
                    logger.info(
                        f"task delete: cascade calendar event {uid} returned "
                        f"HTTP {r.status_code}"
                    )
                    return False
                return True
        except Exception as e:
            logger.warning(f"task delete: cascade calendar event {uid} failed: {e}")
            return False

    if event_uid:
        _try_delete(event_uid)
        return

    # Strategy 2: scan the Cookbook calendar for matching summaries.
    # Only runs for tasks missing the marker (old tasks or PATCH failures).
    if not task.name:
        return
    try:
        with httpx.Client(timeout=10) as client:
            # Find the Cookbook calendar.
            cal_r = client.get(f"{internal_api_base()}/api/calendar/calendars", headers=headers)
            if cal_r.status_code >= 400:
                return
            cals = (cal_r.json() or {}).get("calendars", [])
            cookbook_cal = next(
                (c for c in cals if (c.get("name") or "").lower() == "cookbook"),
                None,
            )
            if not cookbook_cal:
                return
            cal_href = cookbook_cal.get("href") or cookbook_cal.get("id") or ""
            # List events in a wide window to catch recurring + upcoming.
            from datetime import datetime as _dt, timedelta as _td, timezone as _tz
            now = _dt.now(_tz.utc)
            start = (now - _td(days=30)).isoformat()
            end = (now + _td(days=365)).isoformat()
            ev_r = client.get(
                f"{internal_api_base()}/api/calendar/events",
                params={"start": start, "end": end, "calendar": cal_href},
                headers=headers,
            )
            if ev_r.status_code >= 400:
                return
            events = (ev_r.json() or {}).get("events", [])
            # Match by exact summary. Tasks named "Serve: <model>" are
            # created from the schedule modal; the event's summary mirrors
            # the task name 1:1 by design.
            target = (task.name or "").strip()
            uids_to_delete = set()
            for ev in events:
                if (ev.get("summary") or "").strip() != target:
                    continue
                uid = ev.get("uid") or ev.get("id") or ""
                # Strip the "::occurrence" suffix on recurring expansions —
                # we want to delete the MASTER once, not each instance.
                if "::" in uid:
                    uid = uid.split("::", 1)[0]
                if uid:
                    uids_to_delete.add(uid)
            for uid in uids_to_delete:
                _try_delete(uid)
            if uids_to_delete:
                logger.info(
                    f"task delete: cascade matched {len(uids_to_delete)} calendar event(s) "
                    f"by summary fallback for task {task.id} ({target!r})"
                )
    except Exception as e:
        logger.warning(f"task delete: cascade fallback scan failed: {e}")


class NoticeCreate(BaseModel):
    kind: str
    workspace: str | None = None
    resource_ref: str | None = None
    url: str | None = None
    interval: int = 86400
    source: str | None = None
    comparison: str | None = None
    threshold: float | None = None
    cooldown: int = 1800


class TaskCreate(BaseModel):
    name: Optional[str] = None
    prompt: Optional[str] = None
    task_type: str = "llm"                        # "llm" | "action" | "research"
    action: Optional[str] = None                  # builtin action name
    schedule: Optional[str] = None                # "once" | "daily" | "weekly" | "monthly" | "cron"
    scheduled_time: str = "09:00"                 # HH:MM
    scheduled_day: Optional[int] = None           # day-of-week (0=Mon) or day-of-month
    scheduled_date: Optional[str] = None          # ISO datetime for "once"
    cron_expression: Optional[str] = None         # cron string e.g. "*/5 * * * *"
    trigger_type: str = "schedule"                # "schedule" | "event" | "webhook"
    trigger_event: Optional[str] = None           # e.g. "session_created"
    trigger_count: Optional[int] = None           # fire every N events
    output_target: str = "session"
    model: Optional[str] = None
    endpoint_url: Optional[str] = None
    endpoint_id: Optional[str] = None
    provider_model_route_id: Optional[str] = None
    workspace: Optional[str] = None
    workspace_id: Optional[str] = None
    copal_workspace: str = "default"
    allowed_tools: Optional[list[str]] = None
    interaction_policy: str = "fail_on_interaction"
    max_tool_calls: Optional[int] = 20
    then_task_id: Optional[str] = None            # chain: run this task after success
    notifications_enabled: Optional[bool] = None  # None lets action-specific defaults apply
    character_id: Optional[str] = None             # built-in persona id (PERSONAS) — biases output voice


class TaskUpdate(BaseModel):
    name: Optional[str] = None
    prompt: Optional[str] = None
    task_type: Optional[str] = None
    action: Optional[str] = None
    schedule: Optional[str] = None
    scheduled_time: Optional[str] = None
    scheduled_day: Optional[int] = None
    scheduled_date: Optional[str] = None
    cron_expression: Optional[str] = None
    trigger_type: Optional[str] = None
    trigger_event: Optional[str] = None
    trigger_count: Optional[int] = None
    output_target: Optional[str] = None
    model: Optional[str] = None
    endpoint_url: Optional[str] = None
    endpoint_id: Optional[str] = None
    provider_model_route_id: Optional[str] = None
    workspace: Optional[str] = None
    workspace_id: Optional[str] = None
    copal_workspace: Optional[str] = None
    allowed_tools: Optional[list[str]] = None
    interaction_policy: Optional[str] = None
    max_tool_calls: Optional[int] = None
    then_task_id: Optional[str] = None
    notifications_enabled: Optional[bool] = None
    character_id: Optional[str] = None


def _display_task_name(t: ScheduledTask) -> str:
    defs = HOUSEKEEPING_DEFAULTS.get(t.action) if t.action else None
    if defs and (t.name or "") in set(defs.get("legacy_names") or []):
        return defs["name"]
    return t.name


_PROGRESS_ONLY = frozenset({
    "Starting…", "Starting...", "_Running…_", "_Running..._",
    "Queued — waiting for a free slot…", "Queued — waiting for Open Clank to be idle…",
    "Waiting for user answer…", "Resuming…", "Resuming after answer…",
})


def _run_result(run: TaskRun):
    # Older stopped runs retain the last scheduler progress message in result.
    # Project the terminal reason without rewriting history or losing partial work.
    if run.status == "aborted":
        reason = run.error or "Stopped"
        partial = (run.result or "").strip()
        if not partial or partial in _PROGRESS_ONLY or partial == reason:
            return reason
        return f"{reason}\n\n{partial}"
    if run.status in {"skipped", "error", "failed"} and (run.result or "").strip() in _PROGRESS_ONLY:
        return run.error or run.status
    return run.result


def _task_to_dict(t: ScheduledTask, include_last_run_result: bool = False) -> dict:
    defs = HOUSEKEEPING_DEFAULTS.get(t.action) if t.action else None
    d = {
        "id": t.id,
        "account_provenance": "bound" if t.host_account_id else "legacy_unverified",
        "cache_clear_capability": {"available": False, "reason": "Cache ownership cannot be confirmed; nothing will be cleared"},
        "name": _display_task_name(t),
        "prompt": t.prompt,
        "task_type": t.task_type or "llm",
        "action": t.action,
        "schedule": t.schedule,
        "scheduled_time": t.scheduled_time,
        "scheduled_day": t.scheduled_day,
        "scheduled_date": t.scheduled_date.isoformat() + "Z" if t.scheduled_date else None,
        "cron_expression": t.cron_expression,
        "trigger_type": t.trigger_type or "schedule",
        "trigger_event": t.trigger_event,
        "trigger_count": t.trigger_count,
        "trigger_counter": t.trigger_counter or 0,
        "next_run": t.next_run.isoformat() + "Z" if t.next_run else None,
        "last_run": t.last_run.isoformat() + "Z" if t.last_run else None,
        "status": t.status,
        "output_target": t.output_target,
        "session_id": t.session_id,
        "crew_member_id": getattr(t, "crew_member_id", None),
        "character_id": getattr(t, "character_id", None),
        "model": t.model,
        "endpoint_url": t.endpoint_url,
        "endpoint_id": getattr(t, "endpoint_id", None),
        "provider_model_route_id": getattr(t, "provider_model_route_id", None),
        "workspace": getattr(t, "workspace", None),
        "workspace_id": getattr(t, "workspace_id", None),
        "copal_workspace": getattr(t, "copal_workspace", None) or "default",
        "allowed_tools": _json_string_list(getattr(t, "allowed_tools", None)),
        "interaction_policy": getattr(t, "interaction_policy", None) or "fail_on_interaction",
        "max_tool_calls": getattr(t, "max_tool_calls", None),
        "run_count": t.run_count or 0,
        "then_task_id": t.then_task_id,
        "notifications_enabled": bool(getattr(t, "notifications_enabled", True)),
        "webhook_token": t.webhook_token if (t.trigger_type or "schedule") == "webhook" else None,
        "created_at": t.created_at.isoformat() + "Z" if t.created_at else None,
        "updated_at": t.updated_at.isoformat() + "Z" if t.updated_at else None,
    }
    # Built-in housekeeping tasks (identified by their action) are flagged so
    # the UI can mark them and offer "revert to default" once altered.
    d["is_builtin"] = defs is not None
    if defs:
        default_names = {defs["name"], *set(defs.get("legacy_names") or [])}
        d["is_modified"] = (
            (t.name or "") not in default_names
            or (t.schedule or "") != (defs["schedule"] or "")
            or (t.scheduled_time or "") != (defs["scheduled_time"] or "")
            or (t.cron_expression or "") != (defs["cron_expression"] or "")
        )
    else:
        d["is_modified"] = False
    if include_last_run_result and t.runs:
        last = t.runs[0]  # ordered desc by started_at
        d["last_run_status"] = last.status
        d["last_run_result"] = (_run_result(last) or last.error or "")[:500]
    return d


def _run_to_dict(r: TaskRun) -> dict:
    return {
        "id": r.id,
        "task_id": r.task_id,
        "started_at": r.started_at.isoformat() + "Z" if r.started_at else None,
        "finished_at": r.finished_at.isoformat() + "Z" if r.finished_at else None,
        "status": r.status,
        "result": _run_result(r),
        "error": r.error,
        "tokens_used": r.tokens_used,
        "model": r.model,
    }


def _run_research_id(task: ScheduledTask) -> str:
    if (task.task_type or "llm") == "research" and task.session_id:
        return task.session_id
    return ""


def _resolve_run_endpoint(db, task: ScheduledTask, run: TaskRun) -> str:
    """Return the nonsecret managed-engine endpoint for a normalized task."""
    route_id = getattr(task, "provider_model_route_id", None)
    try:
        if not route_id and getattr(task, "session_id", None):
            from core.database import Session as DbSession
            sess = db.query(DbSession).filter(DbSession.id == task.session_id).first()
            route_id = getattr(sess, "provider_model_route_id", None) if sess else None
    except Exception:
        pass
    if not route_id:
        return ""
    from src.openclank.chat_routing import MANAGED_ENGINE_PUBLIC_URL
    return MANAGED_ENGINE_PUBLIC_URL


def setup_task_routes(task_scheduler) -> APIRouter:
    router = APIRouter(prefix="/api/tasks", tags=["tasks"])

    def _owner(request: Request):
        # This CRUD surface has no delegated token scope gate. Internal
        # capabilities must forward the authenticated human account owner.
        require_user(request)
        owner = str(effective_user(request) or "").strip().lower()
        if not owner:
            raise HTTPException(401, "Authenticated task owner is required")
        return owner

    async def _task_scope(request: Request):
        from src.openclank.account_request_barrier import _current_admission
        owner = _owner(request)
        auth = getattr(request.app.state, 'auth_manager', None)
        barrier = getattr(request.app.state, 'account_request_barrier', None)
        admission = _current_admission.get()
        account = auth.account_id(owner) if auth is not None and getattr(request.state, 'authenticated', False) else None
        if (not account or barrier is None or not await barrier.is_live(owner, admission)
                or auth.account_id(owner) != account or auth.username_for_account_id(account) != owner):
            raise HTTPException(409, 'Task account unavailable')
        return owner, account

    def _task_scope_filter(owner, account):
        from src.openclank.task_observations import task_account_scope
        if account is None:
            return (ScheduledTask.owner == owner, ScheduledTask.host_account_id.is_(None))
        return task_account_scope(owner, account, include_legacy=True)

    def _task_expected(task, owner, account):
        from src.openclank.task_execution_context import manual_task_sha256
        return {'owner': owner, 'account': account, 'bound_account': task.host_account_id,
                'status': task.status, 'spec': manual_task_sha256(task)}

    def _task_agent_contract(
        db,
        req,
        owner: str | None,
        request: Request,
        *,
        current=None,
    ) -> dict:
        """Validate the durable identity/authority used by a headless Agent run."""
        from src.openclank.chat_routing import (
            ChatRouteUnavailable,
            MANAGED_ENGINE_PUBLIC_URL,
            resolve_chat_route,
        )
        from src.tool_policy import known_tool_names

        fields_set = getattr(req, "model_fields_set", set())
        endpoint_id = (
            req.endpoint_id
            if "endpoint_id" in fields_set
            else getattr(current, "endpoint_id", None)
        )
        endpoint_url = (
            req.endpoint_url
            if "endpoint_url" in fields_set
            else getattr(current, "endpoint_url", None)
        )
        route_id = (
            req.provider_model_route_id
            if "provider_model_route_id" in fields_set
            else getattr(current, "provider_model_route_id", None)
        )
        if "endpoint_id" in fields_set and not endpoint_id and "provider_model_route_id" not in fields_set:
            route_id = None
        selected_model = (
            req.model
            if "model" in fields_set
            else getattr(current, "model", None)
        )
        if endpoint_id or route_id:
            try:
                route = resolve_chat_route(
                    owner=owner,
                    endpoint_id=endpoint_id,
                    model_id=selected_model,
                    model_route_id=route_id,
                )
            except ChatRouteUnavailable as exc:
                raise HTTPException(400, str(exc)) from exc
            endpoint_id = route.public_endpoint_id
            endpoint_url = MANAGED_ENGINE_PUBLIC_URL
            route_id = route.model_route_id
        elif endpoint_url:
            raise HTTPException(
                400,
                "Headless Agent tasks require a managed model selection, not a raw endpoint URL",
            )

        fields_set = getattr(req, "model_fields_set", set())
        workspace_field_set = "workspace" in fields_set
        workspace_id_field_set = "workspace_id" in fields_set
        workspace = (
            req.workspace
            if workspace_field_set
            else getattr(current, "workspace", None)
        )
        workspace_id = (
            req.workspace_id
            if workspace_id_field_set
            else getattr(current, "workspace_id", None)
        )
        workspace = str(workspace or "").strip()
        workspace_id = str(workspace_id or "").strip()

        if workspace_field_set and workspace_id_field_set and workspace and workspace_id:
            raise HTTPException(400, "Choose a Workspace ID or a legacy raw path, not both")
        if workspace_id_field_set:
            # Selecting or clearing the stable lane also clears any stale raw
            # path unless the request explicitly chooses that compatibility
            # lane instead.
            workspace = "" if not workspace_field_set else workspace
        elif workspace_field_set:
            # An explicit legacy path selection replaces a prior stable ID.
            workspace_id = ""

        effective_workspace = ""
        if workspace_id:
            auth_manager = getattr(
                getattr(getattr(request, "app", None), "state", None),
                "auth_manager",
                None,
            )
            try:
                binding = resolve_owned_workspace(
                    FilePolicyRepository(),
                    workspace_id=workspace_id,
                    owner_username=str(owner or ""),
                    auth_manager=auth_manager,
                    purpose="agent_workspace",
                )
            except WorkspacePolicyServiceError as error:
                raise HTTPException(403, "Workspace is unavailable") from error
            effective_workspace = binding.path
            # Physical paths are derived for this validation only. The task
            # row persists the opaque ID, not a second copy of its authority.
            workspace = ""
        elif workspace:
            if not owner_has_admin_task_privileges(owner):
                raise HTTPException(403, "Only an administrator can grant a task workspace")
            from src.tool_execution import vet_workspace
            workspace = vet_workspace(workspace)
            if not workspace:
                raise HTTPException(400, "Invalid or unsafe task workspace")
            effective_workspace = workspace

        copal_workspace = (
            req.copal_workspace
            if "copal_workspace" in getattr(req, "model_fields_set", set())
            else getattr(current, "copal_workspace", None) or "default"
        )
        if not re.fullmatch(r"^[A-Za-z0-9._-]{1,64}$", str(copal_workspace or "")):
            raise HTTPException(400, "Invalid Copal workspace")

        raw_tools = (
            req.allowed_tools
            if "allowed_tools" in getattr(req, "model_fields_set", set())
            else _json_string_list(getattr(current, "allowed_tools", None))
        )
        allowed_tools = sorted({str(item).strip() for item in (raw_tools or []) if str(item).strip()})
        unknown = set(allowed_tools) - known_tool_names()
        if unknown:
            raise HTTPException(400, f"Unknown task tools: {', '.join(sorted(unknown))}")

        # Scheduled agents use the same server-projected Rust lifetools lane as
        # chat. Validate the durable allowlist against the current workspace
        # AgentScope now and again immediately before every run.
        from src.tool_security import unavailable_strict_agent_tools
        unavailable = set(allowed_tools) & unavailable_strict_agent_tools(
            owner,
            effective_workspace or None,
            workspace_id=workspace_id,
        )
        if unavailable:
            raise HTTPException(
                409,
                "Scheduled task tools are outside the current brokered AgentScope: "
                + ", ".join(sorted(unavailable)),
            )

        interaction_policy = (
            req.interaction_policy
            if "interaction_policy" in getattr(req, "model_fields_set", set())
            else getattr(current, "interaction_policy", None) or "fail_on_interaction"
        )
        if interaction_policy != "fail_on_interaction":
            raise HTTPException(400, "Scheduled tasks must use fail_on_interaction")

        max_tool_calls = (
            req.max_tool_calls
            if "max_tool_calls" in getattr(req, "model_fields_set", set())
            else getattr(current, "max_tool_calls", None) or 20
        )
        if not 1 <= int(max_tool_calls) <= 1000:
            raise HTTPException(400, "max_tool_calls must be between 1 and 1000")
        return {
            "endpoint_id": endpoint_id or None,
            "endpoint_url": endpoint_url or None,
            "provider_model_route_id": route_id or None,
            "workspace": workspace or None,
            "workspace_id": workspace_id or None,
            "copal_workspace": copal_workspace or "default",
            "allowed_tools": json.dumps(allowed_tools),
            "interaction_policy": "fail_on_interaction",
            "max_tool_calls": int(max_tool_calls),
        }

    async def _generate_task_name(prompt: str, owner: Optional[str] = None) -> str:
        """Use LLM to generate a short task name from the prompt."""
        try:
            from core.database import Session as DbSession
            from src.openclank.chat_routing import share_id_from_endpoint
            from src.openclank.modality_facade import complete_text
            db = SessionLocal()
            try:
                q = db.query(DbSession).filter(
                    DbSession.provider_model_route_id.isnot(None),
                )
                if owner is not None:
                    q = q.filter(DbSession.owner == owner)
                else:
                    q = q.filter(DbSession.owner.is_(None))
                recent = q.order_by(DbSession.created_at.desc()).first()
                model_route_id = (
                    getattr(recent, "provider_model_route_id", None)
                    if recent else None
                )
                grant_id = (
                    share_id_from_endpoint(getattr(recent, "endpoint_id", None))
                    if recent else None
                )
            finally:
                db.close()

            result = await complete_text(
                owner=owner or "local-installation",
                messages=[
                    {"role": "system", "content": "Generate a short title (3-5 words, no quotes) for this scheduled task. Reply with ONLY the title, nothing else."},
                    {"role": "user", "content": prompt[:500]},
                ],
                purpose="tasks",
                model_route_id=model_route_id,
                grant_id=grant_id,
                root_operation_id=f"task-name:{uuid.uuid4().hex}",
                max_output_tokens=20,
            )
            title = result.strip().strip('"\'').strip()
            return title[:60] if title else prompt[:50].strip()
        except Exception:
            first = prompt.split('\n')[0].split('.')[0].strip()
            return first[:50] if first else "Untitled Task"

    @router.get("")
    async def list_tasks(request: Request, status: Optional[str] = None,
                         include_last_run: bool = False):
        user, account = await _task_scope(request)
        db = SessionLocal()
        try:
            q = db.query(ScheduledTask).filter(*_task_scope_filter(user, account))
            if user:
                q = q.filter(ScheduledTask.owner == user)
            if status:
                q = q.filter(ScheduledTask.status == status)
            tasks = q.order_by(ScheduledTask.created_at.desc()).all()
            return {"tasks": [_task_to_dict(t, include_last_run_result=include_last_run) for t in tasks if t.action not in RETIRED_ACTIONS]}
        finally:
            db.close()

    @router.get("/observations/{source}")
    async def observe_tasks(request: Request, source: str, limit: int = 50,
                            cursor: str | None = None, workspace_id: str | None = None):
        """Read owner-qualified routine/run/wait metadata without scheduler maintenance."""
        owner = _owner(request)
        if source not in {"scheduler_routine", "scheduler_run", "scheduler_wait"} or not 1 <= limit <= 100:
            raise HTTPException(400, {"code": "INVALID_OBSERVATION_REQUEST", "message": "Invalid source or page limit"})
        auth_manager = getattr(request.app.state, 'auth_manager', None)
        barrier = getattr(request.app.state, 'account_request_barrier', None)
        account = auth_manager.account_id(owner) if auth_manager and getattr(request.state, 'authenticated', False) else None
        if (not account or not barrier or auth_manager.username_for_account_id(account) != owner
                or not workspace_id):
            raise HTTPException(503, {"code": "OBSERVATION_UNAVAILABLE", "message": "Account or workspace authority is unavailable"})
        canonical_workspace = None
        if workspace_id is not None:
            if not workspace_id.strip() or workspace_id != workspace_id.strip() or len(workspace_id) > 256:
                raise HTTPException(400, {"code": "INVALID_OBSERVATION_REQUEST", "message": "Invalid workspace"})
            repository = getattr(request.app.state, "files_policy_repository", None)
            auth_manager = getattr(request.app.state, "auth_manager", None)
            if repository is None or auth_manager is None:
                raise HTTPException(503, {"code": "WORKSPACE_SCOPE_UNAVAILABLE", "message": "Workspace authority is unavailable"})
            try:
                binding = resolve_owned_workspace(repository, workspace_id=workspace_id, owner_username=owner,
                    auth_manager=auth_manager, purpose="app_folder", observation_only=True)
                canonical_workspace = binding.workspace.id
            except WorkspacePolicyServiceError as exc:
                raise HTTPException(403, {"code": "WORKSPACE_SCOPE_UNAVAILABLE", "message": "Workspace is unavailable"}) from exc
            except Exception as exc:
                raise HTTPException(503, {"code": "WORKSPACE_SCOPE_UNAVAILABLE", "message": "Workspace authority is unavailable"}) from exc
        from src.openclank.orchestration_projection import ProjectionError
        from src.openclank.task_observations import scheduler_observations
        async with barrier.admitted(owner):
            if auth_manager.account_id(owner) != account or auth_manager.username_for_account_id(account) != owner:
                raise HTTPException(409, {"code": "OBSERVATION_STALE", "message": "Account changed"})
            try:
                generation = _observation_policy_generation(repository)
            except Exception as exc:
                raise HTTPException(503, {"code": "OBSERVATION_UNAVAILABLE", "message": "Files policy is unavailable"}) from exc
            db = SessionLocal()
            try:
                page = scheduler_observations(db, owner=owner, source=source, limit=limit, cursor=cursor,
                                              workspace_id=canonical_workspace, account_id=account,
                                              policy_generation=generation,
                                              live_wait=getattr(task_scheduler, "_task_live_pending", None))
            except ProjectionError as exc:
                raise HTTPException(exc.status, {"code": exc.code, "message": str(exc)}) from exc
            finally:
                db.close()
            if canonical_workspace is not None:
                try:
                    current = resolve_owned_workspace(repository, workspace_id=workspace_id, owner_username=owner,
                        auth_manager=auth_manager, purpose="app_folder", observation_only=True)
                    if (current != binding or _observation_policy_generation(repository) != generation
                            or auth_manager.account_id(owner) != account
                            or auth_manager.username_for_account_id(account) != owner):
                        raise WorkspacePolicyServiceError("Workspace changed during observation")
                except WorkspacePolicyServiceError as exc:
                    raise HTTPException(403, {"code": "WORKSPACE_SCOPE_UNAVAILABLE", "message": "Workspace is unavailable"}) from exc
                except Exception as exc:
                    raise HTTPException(503, {"code": "WORKSPACE_SCOPE_UNAVAILABLE", "message": "Workspace authority is unavailable"}) from exc
            return JSONResponse(page, headers={'Cache-Control': 'private, no-store'})

    @router.get("/onboarding")
    async def get_tasks_onboarding(request: Request):
        user = _owner(request)
        prefs = _load_for_user(user) or {}
        return {
            "opened": bool(prefs.get("tasks_opened")),
            "enabled": bool(prefs.get("tasks_enabled")),
        }

    @router.post("/onboarding")
    async def update_tasks_onboarding(request: Request, body: dict):
        user, account = await _task_scope(request)
        prefs = _load_for_user(user) or {}
        prefs["tasks_opened"] = True
        enable = bool(body.get("enabled"))
        if enable:
            prefs["tasks_enabled"] = True
        _save_for_user(user, prefs)
        if user:
            await task_scheduler.ensure_defaults(user, account_id=account)

        resumed = 0
        if enable:
            db = SessionLocal()
            try:
                tasks = db.query(ScheduledTask).filter(
                    *_task_scope_filter(user, account),
                    ScheduledTask.task_type == "action",
                    ScheduledTask.action.in_(list(HOUSEKEEPING_DEFAULTS.keys())),
                ).all()
                for task in tasks:
                    defs = HOUSEKEEPING_DEFAULTS.get(task.action or "")
                    if defs and defs.get("ship_paused"):
                        continue
                    if task.status == "active":
                        continue
                    task.status = "active"
                    if (task.trigger_type or "schedule") == "schedule":
                        task.next_run = compute_next_run(
                            task.schedule,
                            task.scheduled_time,
                            task.scheduled_day,
                            task.scheduled_date,
                            cron_expression=task.cron_expression,
                        )
                    resumed += 1
                db.commit()
            finally:
                db.close()
        return {"ok": True, "opened": True, "enabled": bool(prefs.get("tasks_enabled")), "resumed": resumed}

    # Actions that execute shell/SSH commands or cross into admin-only
    # Cookbook serving surfaces — restricted to admins.
    # Non-admin users cannot create tasks with these action types via the
    # API. See review CRIT-C.
    _ADMIN_ONLY_ACTIONS = ADMIN_ONLY_TASK_ACTIONS

    def _is_admin(user: str | None) -> bool:
        return owner_has_admin_task_privileges(user)

    def _require_admin_for_task_action(user: str | None, task_type: str | None, action: str | None) -> None:
        if action in RETIRED_ACTIONS:
            raise HTTPException(410, "This scheduled action has been retired")
        if is_admin_only_task_action(task_type, action) and not _is_admin(user):
            raise HTTPException(403, f"Action '{action}' requires admin privileges")

    def _validate_then_task_id(db, then_task_id: Optional[str], user: Optional[str], account: Optional[str], current_task_id: Optional[str] = None) -> Optional[str]:
        target_id = (then_task_id or "").strip()
        if not target_id:
            return None
        if current_task_id and target_id == current_task_id:
            raise HTTPException(400, "Task cannot chain to itself")
        q = db.query(ScheduledTask).filter(ScheduledTask.id == target_id)
        if user:
            q = q.filter(*_task_scope_filter(user, account))
        target = q.first()
        if not target:
            raise HTTPException(404, "Chained task not found")
        return target.id

    @router.post("")
    async def create_task(request: Request, req: TaskCreate):
        user = _owner(request)
        from src.openclank.account_request_barrier import _current_admission
        auth = getattr(request.app.state, 'auth_manager', None)
        barrier = getattr(request.app.state, 'account_request_barrier', None)
        admission = _current_admission.get()
        account = auth.account_id(user) if auth is not None and getattr(request.state, 'authenticated', False) else None
        if account and auth.username_for_account_id(account) != user:
            raise HTTPException(409, 'Task account changed')

        # Validate
        if req.task_type in ("llm", "research") and not req.prompt:
            raise HTTPException(400, "Prompt is required for LLM/research tasks")
        if req.task_type == "action" and not req.action:
            raise HTTPException(400, "Action name is required for action tasks")
        # Block shell-executing action types for non-admins. action_run_local
        # uses subprocess.run(shell=True) and ssh_command / run_script run
        # arbitrary commands.
        _require_admin_for_task_action(user, req.task_type, req.action)
        if req.trigger_type == "schedule" and not req.schedule:
            raise HTTPException(400, "Schedule is required for schedule-triggered tasks")
        if req.trigger_type == "schedule" and req.schedule == "cron" and not req.cron_expression:
            raise HTTPException(400, "Cron expression is required for cron schedule")
        if req.trigger_type == "schedule" and req.schedule == "cron" and req.cron_expression:
            try:
                from croniter import croniter
                croniter(req.cron_expression)
            except Exception:
                raise HTTPException(400, "Invalid cron expression")
        if req.trigger_type == "event" and not req.trigger_event:
            raise HTTPException(400, "Event name is required for event-triggered tasks")
        if req.trigger_type == "event" and not req.trigger_count:
            raise HTTPException(400, "Trigger count is required for event-triggered tasks")

        # Auto-generate name
        name = req.name
        if not name:
            if req.task_type == "action":
                from src.builtin_actions import BUILTIN_ACTION_INFO
                name = BUILTIN_ACTION_INFO.get(req.action, req.action or "Action Task")
            elif req.prompt:
                name = await _generate_task_name(req.prompt, owner=user)
            else:
                name = "Untitled Task"

        # Compute next_run for schedule-triggered tasks
        next_run = None
        sched_date = None
        if req.trigger_type == "schedule":
            if req.schedule == "once" and req.scheduled_date:
                try:
                    sched_date = datetime.fromisoformat(req.scheduled_date.replace("Z", "+00:00")).replace(tzinfo=None)
                except ValueError:
                    raise HTTPException(400, "Invalid scheduled_date format")
            next_run = compute_next_run(
                req.schedule, req.scheduled_time,
                req.scheduled_day, sched_date,
                cron_expression=req.cron_expression,
            )

        # Generate webhook token if needed
        webhook_token = None
        if req.trigger_type == "webhook":
            webhook_token = secrets.token_urlsafe(32)

        task_id = str(uuid.uuid4())
        if account and (barrier is None or not await barrier.is_live(user, admission)
                or auth.account_id(user) != account or auth.username_for_account_id(account) != user):
            raise HTTPException(409, 'Task account changed')
        db = SessionLocal()
        try:
            then_task_id = _validate_then_task_id(db, req.then_task_id, user, account)
            agent_contract = (
                _task_agent_contract(db, req, user, request)
                if req.task_type in ("llm", "research")
                else {
                    "endpoint_id": req.endpoint_id or None,
                    "endpoint_url": req.endpoint_url or None,
                    "provider_model_route_id": req.provider_model_route_id or None,
                    "workspace": None,
                    "workspace_id": None,
                    "copal_workspace": req.copal_workspace or "default",
                    "allowed_tools": "[]",
                    "interaction_policy": "fail_on_interaction",
                    "max_tool_calls": 20,
                }
            )
            notifications_enabled = (
                False if req.task_type == "action" and req.notifications_enabled is None
                else bool(req.notifications_enabled) if req.notifications_enabled is not None
                else True
            )
            # Validate chained task belongs to same owner
            if req.then_task_id:
                chain_target = db.query(ScheduledTask).filter(
                    ScheduledTask.id == req.then_task_id, *_task_scope_filter(user, account)
                ).first()
                if not chain_target:
                    raise HTTPException(400, "Chained task not found")
                if chain_target.owner != user:
                    raise HTTPException(403, "Cannot chain to another user's task")
            task = ScheduledTask(
                id=task_id,
                owner=user,
                host_account_id=account,
                name=name,
                prompt=req.prompt,
                task_type=req.task_type,
                action=req.action,
                schedule=req.schedule,
                scheduled_time=req.scheduled_time,
                scheduled_day=req.scheduled_day,
                scheduled_date=sched_date,
                cron_expression=req.cron_expression,
                trigger_type=req.trigger_type,
                trigger_event=req.trigger_event,
                trigger_count=req.trigger_count,
                trigger_counter=0,
                next_run=next_run,
                status="active" if (req.trigger_type in ("event", "webhook") or next_run) else "completed",
                output_target=req.output_target,
                model=req.model or None,
                **agent_contract,
                then_task_id=then_task_id,
                webhook_token=webhook_token,
                notifications_enabled=notifications_enabled,
                character_id=(req.character_id or None),
            )
            db.add(task)
            db.commit()
            db.refresh(task)
            return _task_to_dict(task)
        finally:
            db.close()

    @router.get("/notices")
    async def list_change_notices(request: Request):
        from src.openclank.change_notices import SENSORS, WatchRevoked, file_scope
        owner, account = await _task_scope(request)
        state = request.app.state
        store = task_scheduler.notice_store
        watches = []
        for row in store.list(account) if store.path.exists() else []:
            config = row['config']
            item = {key: row[key] for key in ('id', 'status', 'changed')}
            item['can_resume'] = row['status'] in {'paused', 'revoked'}
            item.update(kind=config['kind'], interval=config['interval'], cooldown=config['cooldown'],
                        has_baseline=row['baseline'] is not None)
            if config['kind'] == 'file':
                try:
                    file_scope(getattr(state, 'files_policy_repository', None), state.auth_manager,
                               account, owner, config)
                    item.update(label=config['relative'], workspace=config['workspace_name'], can_open=True)
                except WatchRevoked:
                    item.update(label='Workspace file', status='revoked')
            elif config['kind'] == 'web':
                item.update(label=config['url'])
            elif config['kind'] == 'sensor':
                label, unit, *_ = SENSORS[config['source']]
                item.update(label=label, unit=unit, source=config['source'],
                            comparison=config['comparison'], threshold=config['threshold'])
            watches.append(item)
        return JSONResponse({'watches': watches, 'notices': store.notices(account) if watches else []},
                            headers={'Cache-Control': 'private, no-store'})

    @router.get("/notices/sensors")
    async def list_notice_sensors(request: Request):
        import asyncio
        from src.openclank.change_notices import SENSORS, sensor_reading
        owner, account = await _task_scope(request)
        if not request.app.state.auth_manager.is_admin(owner):
            raise HTTPException(403, "Device sensor access is unavailable")
        sensors = []
        for source, (label, unit, low, high, _) in SENSORS.items():
            value = await asyncio.to_thread(sensor_reading, source)
            sensors.append({'source': source, 'label': label, 'unit': unit, 'minimum': low, 'maximum': high,
                            'available': value is not None})
        if await _task_scope(request) != (owner, account) or not request.app.state.auth_manager.is_admin(owner):
            raise HTTPException(403, "Device sensor access is unavailable")
        return JSONResponse({'sensors': sensors}, headers={'Cache-Control': 'private, no-store'})

    def notice_file_context(request, owner, account, token=None):
        from src.openclank.files_facade import ProviderContext
        from src.openclank.resource_refs import resolve_resource_ref
        state = request.app.state
        repository = getattr(state, 'files_policy_repository', None)
        factory = getattr(state, 'files_facade_state_factory', None)
        if repository is None or not callable(factory):
            raise HTTPException(503, "Files access is unavailable")
        generation = repository.generation()
        workspace = 'default'
        if token:
            reference = resolve_resource_ref(token, expected_owner_subject_id=account,
                                             current_policy_generation=generation)
            workspace = reference.workspace_id or workspace
        auth = state.auth_manager
        broad = auth.filesystem_access_eligible(owner, account) and repository.full_filesystem_access(account)['human']
        return repository, factory(workspace), ProviderContext(account, owner, generation, bool(broad), workspace)

    @router.post("/notices")
    async def create_change_notice(body: NoticeCreate, request: Request):
        import asyncio
        from src.openclank.change_notices import file_config, file_scope, sensor_config
        from src.openclank.files_facade import FilesFacadeError
        from src.openclank.resource_refs import ResourceRefError
        owner, account = await _task_scope(request)
        auth = request.app.state.auth_manager
        try:
            if body.kind == 'file' and body.workspace and body.resource_ref:
                if len(body.workspace) > 256 or len(body.resource_ref) > 16384:
                    raise ValueError("Invalid file selection")
                repository, facade, context = notice_file_context(request, owner, account, body.resource_ref)
                target = await facade.workspace_target(context, resource_ref=body.resource_ref)
                config = await asyncio.to_thread(file_config, repository, auth, account, owner, body.workspace, target)
                file_scope(repository, auth, account, owner, config)
                if repository.generation() != context.policy_generation:
                    raise ValueError("Files access changed. Choose the file again.")
            elif body.kind == 'web':
                from src.openclank.web_notice import web_config
                config = web_config(body.url, body.interval)
            elif body.kind == 'sensor':
                if not auth.is_admin(owner):
                    raise HTTPException(403, "Device sensor access is unavailable")
                config = sensor_config(body.source, body.comparison, body.threshold, body.cooldown)
            else:
                raise ValueError("Choose a notice source")
            if await _task_scope(request) != (owner, account):
                raise HTTPException(409, "Task account changed")
            return {'id': task_scheduler.notice_store.create(account, config)}
        except (FilesFacadeError, ResourceRefError, WorkspacePolicyServiceError, OSError):
            raise HTTPException(400, "The selected file is unavailable") from None
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None

    @router.post("/notices/{watch_id}/open-file")
    async def open_watched_file(watch_id: str, request: Request):
        import asyncio
        from pathlib import Path
        from src.openclank.change_notices import WatchRevoked, file_fingerprint, file_scope
        from src.openclank.files_facade import FilesFacadeError
        owner, account = await _task_scope(request)
        store = task_scheduler.notice_store
        row = store.get(account, watch_id) if store.path.exists() else None
        if not row or row['config']['kind'] != 'file':
            raise HTTPException(404, "File watch is unavailable")
        config = row['config']
        auth = request.app.state.auth_manager
        try:
            repository, facade, context = notice_file_context(request, owner, account)
            binding, epoch = file_scope(repository, auth, account, owner, config)
            if str(Path(binding.path).resolve(strict=True)) != config['root'] or context.policy_generation != epoch:
                raise WatchRevoked("File access changed")
            await asyncio.to_thread(file_fingerprint, config['root'], config['relative'],
                                    expected_root=config['root_identity'])
            resource = await facade.host_resource_for_path(context, path=str(Path(config['root'], config['relative'])))
            current = store.get(account, watch_id)
            if (resource.get('kind') != 'file' or await _task_scope(request) != (owner, account)
                    or not current or current['generation'] != row['generation']
                    or file_scope(repository, auth, account, owner, config) != (binding, epoch)):
                raise WatchRevoked("File access changed")
            return JSONResponse({'ref': resource['ref']}, headers={'Cache-Control': 'private, no-store'})
        except (FilesFacadeError, OSError, ValueError):
            raise HTTPException(404, "The watched file is unavailable") from None

    @router.put("/notices/{watch_id}/sensor")
    async def edit_sensor_notice(watch_id: str, body: NoticeCreate, request: Request):
        from src.openclank.change_notices import sensor_config
        owner, account = await _task_scope(request)
        if not request.app.state.auth_manager.is_admin(owner):
            raise HTTPException(403, "Device sensor access is unavailable")
        store = task_scheduler.notice_store
        row = store.get(account, watch_id) if store.path.exists() else None
        if not row or row['config']['kind'] != 'sensor':
            raise HTTPException(404, "Sensor watch is unavailable")
        try:
            config = sensor_config(row['config']['source'], body.comparison, body.threshold, body.cooldown)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
        if not store.edit_sensor(row, config):
            raise HTTPException(409, "The sensor watch changed. Refresh and try again.")
        return {'ok': True}

    @router.patch("/notices/{watch_id}/{operation}")
    async def change_notice_watch(watch_id: str, operation: str, request: Request):
        owner, account = await _task_scope(request)
        store = task_scheduler.notice_store
        if operation not in {'pause', 'resume', 'remove'}:
            raise HTTPException(404, "Watch operation is unavailable")
        if not store.path.exists() or not store.change(account, watch_id, operation):
            raise HTTPException(404, "Watch is unavailable")
        return {'ok': True}

    @router.delete("/notices/{watch_id}/{generation}/{sequence}")
    async def acknowledge_change_notice(watch_id: str, generation: int, sequence: int, request: Request):
        owner, account = await _task_scope(request)
        store = task_scheduler.notice_store
        if store.path.exists():
            store.acknowledge(account, watch_id, generation, sequence)
        return {'ok': True}

    @router.get("/notifications")
    async def get_notifications(request: Request, include_wait_badge: bool = False):
        """Return and clear pending task-run notifications for the
        current user. Anonymous callers get nothing (prevents
        cross-tenant drain — see review CRIT-B)."""
        user, account = await _task_scope(request)
        if not user:
            return {"notifications": []}
        with SessionLocal() as db:
            def permitted(note):
                task_id = note.get('task_id')
                return bool(task_id and db.query(ScheduledTask.id).filter(
                    ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first())
            notes = task_scheduler.pop_notifications(owner=user, predicate=permitted)
        result = {"notifications": notes}
        if include_wait_badge:
            result["wait_pending"] = bool(_task_waits(user, account, first_only=True))
            store = getattr(task_scheduler, "notice_store", None)
            try:
                result["notice_pending"] = store.has_unread(account) if store and store.path.exists() else False
            except (OSError, RuntimeError, sqlite3.Error):
                logger.warning("Could not read task notice badge", exc_info=True)
        return result

    @router.get("/waits")
    async def list_task_waits(request: Request, wait_id: str | None = None):
        """List pending task wait requests for the current user (S12).

        Surfaces waiting questions/permissions so the toast/badge can open
        the original task chat and the user can answer there.
        """
        user, account = await _task_scope(request)
        if wait_id is not None and (not wait_id or len(wait_id) > 512):
            raise HTTPException(400, "Invalid task request")
        return {"waits": _task_waits(user, account, wait_id=wait_id)}

    def _task_waits(user, account, *, first_only=False, wait_id=None):
        if not user:
            return []
        try:
            from core.database import SessionLocal as _SL, TaskWaitRequest
            db = _SL()
            try:
                query = (
                    db.query(TaskWaitRequest)
                    .join(ScheduledTask, ScheduledTask.id == TaskWaitRequest.task_id)
                    .join(TaskRun, (TaskRun.id == TaskWaitRequest.run_id) & (TaskRun.task_id == ScheduledTask.id))
                    .filter(TaskWaitRequest.owner == user, TaskWaitRequest.state == "waiting",
                            ScheduledTask.owner == user, ScheduledTask.host_account_id == account)
                    .order_by(TaskWaitRequest.created_at.desc())
                )
                if wait_id is not None:
                    query = query.filter(TaskWaitRequest.id == wait_id).limit(1)
                rows = query.all()
                import json as _json
                waits = []
                for r in rows:
                    try:
                        payload = _json.loads(r.payload or "{}")
                    except Exception:
                        payload = {}
                    binding = payload.get('_openclank_native_wait') if isinstance(payload, dict) else None
                    live = None
                    if isinstance(binding, dict) and account:
                        try:
                            live = task_scheduler._task_live_pending(owner=user, session_id=r.session_id,
                                account_id=account, kind=r.kind, request_id=binding.get('request_id'),
                                root_operation_id=f'turn-task-run:{r.run_id}')
                        except Exception:
                            live = None
                    available = bool(live and live[0] == binding)
                    if not available:
                        continue
                    display = {key:payload[key] for key in ('question','questions','options','permission_type','detail','blocking') if isinstance(payload, dict) and key in payload}
                    display.update(request_id=r.id, session_id=r.session_id)
                    waits.append({
                        "id": r.id,
                        "task_id": r.task_id,
                        "run_id": r.run_id,
                        "session_id": r.session_id,
                        "kind": r.kind,
                        "state": r.state,
                        "available": available,
                        "display": display,
                        "question": payload.get("question") or payload.get("title") or "Task needs your answer",
                        "created_at": r.created_at.isoformat() if r.created_at else None,
                    })
                    if first_only:
                        break
                return waits
            finally:
                db.close()
        except Exception:
            logger.exception("Failed to list task waits")
            return []

    @router.post("/waits/{wait_id}/answer")
    async def answer_task_wait(request: Request, wait_id: str):
        """Answer a waiting task question/permission (S12).

        Consumes the wait exactly once (CAS). Routes the answer to the
        owner-checked original session/request. Resumes the waiting run
        without hijacking any foreground chat.
        """
        user = _owner(request)
        if not user:
            raise HTTPException(401, "Authentication required")
        from src.openclank.account_request_barrier import _current_admission
        auth = getattr(request.app.state, 'auth_manager', None)
        barrier = getattr(request.app.state, 'account_request_barrier', None)
        admission = _current_admission.get()
        account = auth.account_id(user) if auth is not None else None
        if not account or auth.username_for_account_id(account) != user:
            raise HTTPException(401, 'Account unavailable')
        body = await request.json()
        if (barrier is None or not await barrier.is_live(user, admission)
                or auth.account_id(user) != account or auth.username_for_account_id(account) != user):
            raise HTTPException(409, 'Account changed')
        session_id = str(body.get("session_id") or "")
        answers = body.get("answers")
        rejected = bool(body.get("rejected"))
        from core.database import SessionLocal as _SL, TaskWaitRequest
        db = _SL()
        try:
            row = (db.query(TaskWaitRequest)
                   .join(ScheduledTask, ScheduledTask.id == TaskWaitRequest.task_id)
                   .join(TaskRun, (TaskRun.id == TaskWaitRequest.run_id) & (TaskRun.task_id == ScheduledTask.id))
                   .filter(TaskWaitRequest.id == wait_id, TaskWaitRequest.owner == user,
                           ScheduledTask.owner == user, ScheduledTask.host_account_id == account).first())
            if not row:
                raise HTTPException(404, "Wait request not found")
            if row.owner != user:
                raise HTTPException(403, "Access denied")
            if row.state != "waiting":
                raise HTTPException(409, "Wait request already consumed or cancelled")
            if session_id and row.session_id != session_id:
                raise HTTPException(409, "Session mismatch")
            task_id = row.task_id
            run_id = row.run_id
            row_session = row.session_id
        finally:
            db.close()

        ok = await task_scheduler.resume_task_from_wait(
            task_id=task_id,
            run_id=run_id,
            wait_id=wait_id,
            owner=user,
            session_id=row_session,
            answer_payload={"answers": answers, "rejected": rejected, "option_id": body.get("option_id")},
        )
        if ok == 'resolved_unrecorded':
            raise HTTPException(503, 'Answer accepted; task wait bookkeeping is unavailable')
        if not ok:
            raise HTTPException(409, "Wait request is stale, invalid, or already answered")
        return {"ok": True}

    @router.post("/{task_id}/clear-cache")
    async def clear_task_cache(request: Request, task_id: str):
        """Refuse caches lacking immutable host-account provenance."""
        user, account = await _task_scope(request)
        with SessionLocal() as db:
            task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first()
            if not task:
                raise HTTPException(404, "Task not found")
            if task.action not in {"summarize_emails", "draft_email_replies", "email_auto_translate",
                                   "extract_email_events", "learn_sender_signatures", "check_email_urgency"}:
                raise HTTPException(400, "This task has no clearable cache")
        raise HTTPException(503, "Cache cannot be cleared because its account provenance is unavailable")

    @router.get("/{task_id}")
    async def get_task(request: Request, task_id: str):
        user, account = await _task_scope(request)
        db = SessionLocal()
        try:
            task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first()
            if not task:
                raise HTTPException(404, "Task not found")
            if user and task.owner != user:
                raise HTTPException(403, "Access denied")
            return _task_to_dict(task)
        finally:
            db.close()

    @router.put("/{task_id}")
    async def update_task(request: Request, task_id: str, req: TaskUpdate):
        user, account = await _task_scope(request)
        db = SessionLocal()
        try:
            if db.get_bind().dialect.name == 'sqlite':
                db.connection().exec_driver_sql('BEGIN IMMEDIATE')
            task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first()
            if not task:
                raise HTTPException(404, "Task not found")
            if user and task.owner != user:
                raise HTTPException(403, "Access denied")
            if task.host_account_id:
                auth = getattr(request.app.state, 'auth_manager', None)
                if (auth is None or auth.account_id(user) != task.host_account_id
                        or auth.username_for_account_id(task.host_account_id) != user):
                    raise HTTPException(409, "Task account changed")

            next_task_type = req.task_type if req.task_type is not None else task.task_type
            next_action = req.action if req.action is not None else task.action
            _require_admin_for_task_action(user, next_task_type, next_action)
            agent_contract = (
                _task_agent_contract(db, req, user, request, current=task)
                if next_task_type in ("llm", "research")
                else None
            )

            if req.name is not None:
                task.name = req.name
            if req.prompt is not None:
                task.prompt = req.prompt
            if req.task_type is not None:
                task.task_type = req.task_type
            if req.action is not None:
                task.action = req.action
            if req.output_target is not None:
                task.output_target = req.output_target
            if req.model is not None:
                task.model = req.model or None
            if agent_contract is not None:
                for field, value in agent_contract.items():
                    setattr(task, field, value)
            elif req.endpoint_url is not None:
                task.endpoint_url = req.endpoint_url or None
                task.endpoint_id = req.endpoint_id or None
            if req.trigger_type is not None:
                # Generate webhook token when switching to webhook trigger
                if req.trigger_type == "webhook" and not task.webhook_token:
                    task.webhook_token = secrets.token_urlsafe(32)
                task.trigger_type = req.trigger_type
            if req.trigger_event is not None:
                task.trigger_event = req.trigger_event
            if req.trigger_count is not None:
                task.trigger_count = req.trigger_count
            if req.then_task_id is not None:
                task.then_task_id = _validate_then_task_id(db, req.then_task_id, user, account, current_task_id=task.id)
            if req.notifications_enabled is not None:
                task.notifications_enabled = bool(req.notifications_enabled)
            if req.character_id is not None:
                # Empty string clears the persona; non-empty stores the id.
                task.character_id = req.character_id or None
            if req.cron_expression is not None:
                if req.cron_expression:
                    try:
                        from croniter import croniter
                        croniter(req.cron_expression)
                    except Exception:
                        raise HTTPException(400, "Invalid cron expression")
                task.cron_expression = req.cron_expression or None

            # Recompute next_run if schedule changed
            schedule_changed = False
            if req.schedule is not None:
                task.schedule = req.schedule
                schedule_changed = True
            if req.scheduled_time is not None:
                task.scheduled_time = req.scheduled_time
                schedule_changed = True
            if req.scheduled_day is not None:
                task.scheduled_day = req.scheduled_day
                schedule_changed = True
            if req.scheduled_date is not None:
                try:
                    task.scheduled_date = datetime.fromisoformat(
                        req.scheduled_date.replace("Z", "+00:00")
                    ).replace(tzinfo=None)
                except ValueError:
                    raise HTTPException(400, "Invalid scheduled_date format")
                schedule_changed = True

            if req.cron_expression is not None:
                schedule_changed = True

            if schedule_changed and task.status == "active" and (task.trigger_type or "schedule") == "schedule":
                task.next_run = compute_next_run(
                    task.schedule, task.scheduled_time,
                    task.scheduled_day, task.scheduled_date,
                    cron_expression=task.cron_expression,
                )

            db.commit()
            db.refresh(task)
            return _task_to_dict(task)
        finally:
            db.close()

    @router.delete("/{task_id}")
    async def delete_task(request: Request, task_id: str):
        user, account = await _task_scope(request)
        db = SessionLocal()
        try:
            task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first()
            if not task:
                raise HTTPException(404, "Task not found")
            if user and task.owner != user:
                raise HTTPException(403, "Access denied")
            expected, revision = _task_expected(task, user, account), task.updated_at
            db.expunge(task)
            db.rollback()
            # Cascade: cookbook_serve tasks may have a linked calendar
            # event (created via the "Create event in calendar" toggle
            # in the schedule modal). If so, delete the calendar event
            # too so the calendar doesn't end up holding a phantom event
            # for a task that no longer exists.
            _maybe_cascade_calendar_event(task)
            if db.get_bind().dialect.name == 'sqlite':
                db.connection().exec_driver_sql('BEGIN IMMEDIATE')
            current = db.query(ScheduledTask).filter(ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first()
            auth = getattr(request.app.state, 'auth_manager', None)
            if (not current or current.updated_at != revision or _task_expected(current, user, account) != expected
                    or not auth or auth.account_id(user) != account or auth.username_for_account_id(account) != user):
                raise HTTPException(409, 'Task changed; calendar cascade may already have completed')
            db.delete(current)
            db.commit()
            return {"ok": True}
        finally:
            db.close()

    @router.post("/{task_id}/pause")
    async def pause_task(request: Request, task_id: str):
        user, account = await _task_scope(request)
        db = SessionLocal()
        try:
            if db.get_bind().dialect.name == 'sqlite':
                db.connection().exec_driver_sql('BEGIN IMMEDIATE')
            task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first()
            if not task:
                raise HTTPException(404, "Task not found")
            if user and task.owner != user:
                raise HTTPException(403, "Access denied")
            from src.openclank.task_schedule_control import apply_schedule
            apply_schedule(db, owner=user, account=account, task_id=task_id,
                           action="pause", include_legacy=True)
            db.commit()
            return {"ok": True, "status": "paused"}
        finally:
            db.close()

    @router.post("/{task_id}/resume")
    async def resume_task(request: Request, task_id: str):
        user, account = await _task_scope(request)
        db = SessionLocal()
        try:
            if db.get_bind().dialect.name == 'sqlite':
                db.connection().exec_driver_sql('BEGIN IMMEDIATE')
            task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first()
            if not task:
                raise HTTPException(404, "Task not found")
            if user and task.owner != user:
                raise HTTPException(403, "Access denied")
            _require_admin_for_task_action(user, task.task_type, task.action)
            from src.openclank.task_schedule_control import apply_schedule
            try:
                task = apply_schedule(db, owner=user, account=account, task_id=task_id,
                                      action="resume", include_legacy=True)
            except ValueError:
                raise HTTPException(409, "Schedule has no available future occurrence")
            db.commit()
            return {"ok": True, "status": "active", "next_run": task.next_run.isoformat() + "Z" if task.next_run else None}
        finally:
            db.close()

    @router.post("/{task_id}/revert")
    async def revert_task(request: Request, task_id: str):
        """Reset a built-in (housekeeping) task to its default config."""
        user, account = await _task_scope(request)
        db = SessionLocal()
        try:
            if db.get_bind().dialect.name == 'sqlite':
                db.connection().exec_driver_sql('BEGIN IMMEDIATE')
            task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first()
            if not task:
                raise HTTPException(404, "Task not found")
            if user and task.owner != user:
                raise HTTPException(403, "Access denied")
            defs = HOUSEKEEPING_DEFAULTS.get(task.action) if task.action else None
            if not defs:
                raise HTTPException(400, "Not a built-in task")
            task.name = defs["name"]
            task.schedule = defs["schedule"]
            task.scheduled_time = defs["scheduled_time"]
            task.scheduled_day = None
            task.scheduled_date = None
            task.cron_expression = defs["cron_expression"]
            task.trigger_type = defs.get("trigger_type", "schedule")
            task.trigger_event = defs.get("trigger_event")
            task.trigger_count = defs.get("trigger_count")
            task.trigger_counter = 0
            task.prompt = None
            task.model = None
            task.endpoint_url = None
            task.endpoint_id = None
            task.provider_model_route_id = None
            task.status = "paused" if defs.get("ship_paused") else "active"
            task.next_run = None
            if task.trigger_type == "schedule":
                task.next_run = compute_next_run(
                    defs["schedule"], defs["scheduled_time"], None, None,
                    cron_expression=defs["cron_expression"],
                )
            db.commit()
            db.refresh(task)
            return {"ok": True, "task": _task_to_dict(task)}
        finally:
            db.close()

    @router.post("/{task_id}/run")
    async def run_task_now(request: Request, task_id: str, force: bool = False):
        user, account = await _task_scope(request)
        db = SessionLocal()
        try:
            task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first()
            if not task:
                raise HTTPException(404, "Task not found")
            if user and task.owner != user:
                raise HTTPException(403, "Access denied")
            _require_admin_for_task_action(user, task.task_type, task.action)
            expected = _task_expected(task, user, account)
        finally:
            db.close()
        started = await task_scheduler.run_task_now(task_id, force=force, manual_expected=expected)
        if not started:
            raise HTTPException(409, "Task is already running")
        return {"ok": True, "message": "Task queued for admission; it may be skipped if account or configuration changes"}

    @router.post("/{task_id}/stop")
    async def stop_task_now(request: Request, task_id: str):
        user, account = await _task_scope(request)
        db = SessionLocal()
        try:
            task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first()
            if not task:
                raise HTTPException(404, "Task not found")
            if user and task.owner != user:
                raise HTTPException(403, "Access denied")
            unresolved = db.query(TaskRun.id).filter(TaskRun.task_id == task_id,
                TaskRun.status.in_(('outcome_unknown', 'issued_waiting', 'issued_resuming'))).first()
            if unresolved:
                raise HTTPException(409, 'Task outcome is unknown; stop cannot confirm settlement')
            expected = _task_expected(task, user, account)
        finally:
            db.close()
        stopped = await task_scheduler.stop_task(task_id, manual_expected=expected)
        if not stopped:
            raise HTTPException(409, "Task stop unavailable or changed; outcome may be unknown")
        return {"ok": True, "message": "Task stop requested; remote or detached work may remain unknown"}

    @router.get("/runs/recent")
    async def list_recent_runs(request: Request, limit: int = 50, max_result_chars: int = 6000):
        """Recent task runs across ALL tasks for this owner. Drives the Activity view."""
        user, account = await _task_scope(request)
        limit = max(1, min(limit, 200))
        max_result_chars = max(500, min(max_result_chars, 20000))
        db = SessionLocal()
        try:
            q = db.query(TaskRun, ScheduledTask).join(
                ScheduledTask, TaskRun.task_id == ScheduledTask.id
            )
            if user:
                # Strict owner scope — was previously OR'ing in `owner IS NULL`
                # rows for "legacy single-user" back-compat, but that leaks any
                # legacy/migrated task's full result text to every authenticated
                # user. _migrate_assign_legacy_owner runs on startup to claim
                # legacy rows for the admin, so the OR-NULL path is no longer
                # needed for any sane deploy.
                q = q.filter(*_task_scope_filter(user, account))
            # Pull a little extra before de-duping. When auth is bypassed on a
            # local browser session, legacy/default tasks from multiple owners
            # can be visible together; the built-in urgent-email scanner then
            # produces several identical "no email accounts configured" rows in
            # the same minute. Keep the task records intact, but collapse those
            # duplicate Activity rows for display.
            rows = q.order_by(TaskRun.started_at.desc()).limit(limit * 3).all()
            deduped = []
            seen_urgency_rows = set()
            for r, t in rows:
                if (t.action or "") == "check_email_urgency":
                    ts = r.started_at.replace(second=0, microsecond=0) if r.started_at else None
                    text = (_run_result(r) or r.error or "").strip()
                    key = (ts, r.status or "", text)
                    if key in seen_urgency_rows:
                        continue
                    seen_urgency_rows.add(key)
                deduped.append((r, t))
                if len(deduped) >= limit:
                    break

            def _clip_run(r: TaskRun) -> dict:
                d = _run_to_dict(r)
                for key in ("result", "error"):
                    val = d.get(key)
                    if isinstance(val, str) and len(val) > max_result_chars:
                        d[key] = val[:max_result_chars].rstrip() + "\n\n[Activity preview truncated]"
                return d

            return {
                "has_more": len(rows) > len(deduped),
                "runs": [
                    {
                        **_clip_run(r),
                    "retired": t.action in RETIRED_ACTIONS,
                        "task_name": _display_task_name(t),
                        "task_type": t.task_type or "llm",
                        "action": t.action,
                        "cache_clear_capability": {"available": False, "reason": "Cache ownership cannot be confirmed; nothing will be cleared"},
                        # Model + endpoint the task ran on, so the Activity
                        # view's "Open in chat" can reuse the same model.
                        "model": r.model or t.model or "",
                        "endpoint_url": _resolve_run_endpoint(db, t, r),
                        "session_id": t.session_id or "",
                        "research_id": _run_research_id(t),
                        # Where the task delivered its result — the Activity tab
                        # uses this to filter notification rows in/out.
                        "output_target": t.output_target or "session",
                    }
                    for r, t in deduped
                ]
            }
        finally:
            db.close()

    @router.get("/{task_id}/runs")
    async def list_runs(request: Request, task_id: str, limit: int = 20, offset: int = 0):
        user, account = await _task_scope(request)
        db = SessionLocal()
        try:
            task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first()
            if not task:
                raise HTTPException(404, "Task not found")
            if user and task.owner != user:
                raise HTTPException(403, "Access denied")
            runs = db.query(TaskRun).filter(TaskRun.task_id == task_id)\
                .order_by(TaskRun.started_at.desc())\
                .offset(offset).limit(limit).all()
            total = db.query(TaskRun).filter(TaskRun.task_id == task_id).count()
            return {"runs": [_run_to_dict(r) for r in runs], "total": total}
        finally:
            db.close()

    @router.get("/{task_id}/runs/{run_id}/usage")
    async def read_run_usage(request: Request, task_id: str, run_id: str):
        owner, account = await _task_scope(request)
        if any(not value.strip() or len(value) > 512 for value in (task_id, run_id)):
            raise HTTPException(404, "Task run not found")

        from routes.stats_routes import _run_bounded
        from services.stats.task_usage import task_run_usage

        def read(cancel_event, deadline):
            with SessionLocal() as db:
                return task_run_usage(db, owner=owner, account=account, task_id=task_id, run_id=run_id,
                                      cancel_event=cancel_event, deadline=deadline)

        result = await _run_bounded(read)
        if await _task_scope(request) != (owner, account):
            raise HTTPException(409, "Task account changed")
        if result is None:
            raise HTTPException(404, "Task run not found")
        return JSONResponse(result, headers={"Cache-Control": "private, no-store"})

    @router.get("/meta/output-targets")
    async def list_output_targets(request: Request):
        """List available output targets — only delivery/send tools, not all MCP tools."""
        _owner(request)
        targets = [
            {"value": "session", "label": "Session", "description": "Save result to a chat session"},
            {"value": "notification", "label": "Notification", "description": "Push a browser notification with the result (also saved to the session for history)"},
            {"value": "email", "label": "Email me", "description": "Send result through your configured SMTP account"},
        ]
        # Only include tools whose NAME clearly indicates an outbound delivery
        # action — match by verb in the tool name, not by any mention of "email"
        # in the description (which falsely picked up search_email, list_email,
        # etc.). Also exclude read/search/list tools whose names happen to start
        # with a delivery verb.
        _DELIVERY_VERBS = ("send", "notify", "post", "publish", "draft", "dispatch", "deliver")
        _NON_DELIVERY = (
            "search", "list", "get", "find", "read", "fetch", "view",
            "tag", "label", "move", "archive", "delete", "mark", "schedule",
        )
        try:
            from src.tool_utils import get_mcp_manager
            mcp = get_mcp_manager()
            if mcp:
                for tool in mcp.get_all_tools():
                    name_lower = tool.get("name", "").lower()
                    if any(x in name_lower for x in _NON_DELIVERY):
                        continue
                    if not any(v in name_lower for v in _DELIVERY_VERBS):
                        continue
                    targets.append({
                        "value": tool["qualified_name"],
                        "label": f"{tool['server_name']} → {tool['name']}",
                        "description": tool.get("description", ""),
                    })
        except Exception:
            pass
        return {"targets": targets}

    @router.get("/meta/actions")
    async def list_actions(request: Request):
        """List available built-in actions."""
        user = _owner(request)
        from src.builtin_actions import BUILTIN_ACTION_INFO
        return {"actions": [
            {"name": name, "description": desc}
            for name, desc in BUILTIN_ACTION_INFO.items()
            if name not in _ADMIN_ONLY_ACTIONS or _is_admin(user)
        ]}

    @router.get("/meta/events")
    async def list_events(request: Request):
        """List available event triggers."""
        _owner(request)
        return {"events": [
            {"name": "session_created", "description": "Fires when a new chat session is created"},
            {"name": "message_sent", "description": "Fires when a user sends a message"},
            {"name": "document_created", "description": "Fires when a document is created"},
            {"name": "memory_added", "description": "Fires when a memory is added"},
            {"name": "research_completed", "description": "Fires when a research report completes"},
            {"name": "email_received", "description": "Fires when new inbox mail is observed"},
            {"name": "skill_added", "description": "Fires when a new skill is created"},
        ]}

    @router.post("/{task_id}/webhook/{token}")
    async def webhook_trigger(request: Request, task_id: str, token: str):
        """Bearer request still requires the task's original bound account."""
        with SessionLocal() as db:
            task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id,
                ScheduledTask.webhook_token == token, ScheduledTask.status == "active").first()
            if not task:
                raise HTTPException(404, "Not found")
            owner, account = task.owner, task.host_account_id
        auth = getattr(request.app.state, 'auth_manager', None)
        barrier = getattr(request.app.state, 'account_request_barrier', None)
        if not owner or not account or auth is None or barrier is None:
            raise HTTPException(503, 'Webhook task account unavailable')
        from src.openclank.account_request_barrier import AccountRequestFenced
        try:
            async with barrier.admitted(owner):
                with SessionLocal() as db:
                    if db.get_bind().dialect.name == 'sqlite':
                        db.connection().exec_driver_sql('BEGIN IMMEDIATE')
                    task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id,
                        ScheduledTask.webhook_token == token, ScheduledTask.status == "active").first()
                    if (not task or task.owner != owner or task.host_account_id != account
                            or auth.account_id(owner) != account or auth.username_for_account_id(account) != owner):
                        raise HTTPException(503, 'Webhook task account unavailable')
                    if (is_admin_only_task_action(task.task_type, task.action)
                            and not owner_has_admin_task_privileges(owner)):
                        task.status = "paused"
                        task.next_run = None
                        db.commit()
                        raise HTTPException(403, f"Action '{task.action}' requires admin privileges")
                    expected = _task_expected(task, owner, account)
                started = await task_scheduler.run_task_now(task_id, manual_expected=expected)
                if not started:
                    raise HTTPException(409, "Task is already running or changed")
                return {"ok": True, "message": "Task queued for account admission; it may be skipped if authority changes"}
        except AccountRequestFenced as exc:
            raise HTTPException(503, 'Webhook task account unavailable') from exc

    @router.post("/{task_id}/webhook-regenerate")
    async def regenerate_webhook(request: Request, task_id: str):
        user, account = await _task_scope(request)
        db = SessionLocal()
        try:
            if db.get_bind().dialect.name == 'sqlite':
                db.connection().exec_driver_sql('BEGIN IMMEDIATE')
            task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id, *_task_scope_filter(user, account)).first()
            if not task:
                raise HTTPException(404, "Task not found")
            if user and task.owner != user:
                raise HTTPException(403, "Access denied")
            task.webhook_token = secrets.token_urlsafe(32)
            db.commit()
            return {"ok": True, "webhook_token": task.webhook_token}
        finally:
            db.close()

    # --- PARSE NATURAL LANGUAGE → TASK DRAFT (AI) ---
    @router.post("/parse")
    async def parse_task(request: Request) -> Dict[str, Any]:
        """Turn a free-form description ("every weekday at 7am research the top
        AI news and summarize it") into a structured task draft the frontend
        can pre-fill the form with. Returns a draft only — the user reviews and
        saves it, so a misread schedule never goes live unreviewed."""
        from src.openclank.modality_facade import complete_text
        from src.text_helpers import strip_think as _strip_think
        import json as _json, re as _re
        from datetime import datetime as _dt

        body = await request.json()
        desc = (body.get("description") or "").strip()
        if not desc:
            return {"success": False, "message": "Nothing to parse"}
        user = _owner(request)

        now = _dt.now()
        # Give the model the current date/time + weekday so relative phrasing
        # ("tomorrow", "every Monday", "in an hour") resolves correctly.
        ctx = now.strftime("%Y-%m-%d %H:%M (%A)")
        sys = (
            "You convert a user's description of a recurring or one-off task into "
            "STRICT JSON for a task scheduler. The current local date/time is "
            f"{ctx}. Output ONLY a JSON object, no prose, no markdown fences.\n\n"
            "Schema (omit fields you can't infer):\n"
            "{\n"
            '  "task_type": "llm" | "research",  // "research" if it asks to research/investigate/find out; else "llm"\n'
            '  "name": "short 3-6 word title",\n'
            '  "prompt": "the instruction the AI should run on schedule (or the research question)",\n'
            '  "schedule": "daily" | "weekly" | "monthly" | "once" | "cron",\n'
            '  "scheduled_time": "HH:MM",        // 24h LOCAL time\n'
            '  "scheduled_day": 0,               // weekly: 0=Mon..6=Sun; monthly: 1..31\n'
            '  "scheduled_date": "YYYY-MM-DDTHH:MM",  // only for "once"\n'
            '  "cron_expression": "m h dom mon dow",  // only if schedule is "cron"\n'
            '  "output_target": "session" | "email" | "notification"  // use email when the user asks to email the result\n'
            "}\n\n"
            "Rules: default schedule to 'daily' if a time is given without a frequency. "
            "Default scheduled_time to '09:00' if none is stated. For 'every weekday' "
            "use cron '0 H * * 1-5'. Keep the prompt actionable and self-contained."
        )
        try:
            raw = await complete_text(
                owner=user or "local-installation",
                messages=[{"role": "system", "content": sys},
                          {"role": "user", "content": desc[:1000]}],
                purpose="tasks",
                root_operation_id=f"task-parse:{uuid.uuid4().hex}",
                temperature=0.2,
                max_output_tokens=400,
            )
            text = _strip_think(raw or "", prose=False, prompt_echo=False).strip()
            if text.startswith("```"):
                text = text.strip("`")
                if text.lower().startswith("json"):
                    text = text[4:].lstrip()
            # Pull the first {...} block in case the model added stray text.
            m = _re.search(r"\{.*\}", text, _re.S)
            draft = _json.loads(m.group(0) if m else text)
            if not isinstance(draft, dict):
                raise ValueError("not an object")
            # Whitelist + light validation so the frontend gets clean fields.
            out: Dict[str, Any] = {}
            if draft.get("task_type") in ("llm", "research"):
                out["task_type"] = draft["task_type"]
            else:
                out["task_type"] = "llm"
            for k in ("name", "prompt", "cron_expression", "scheduled_date"):
                if isinstance(draft.get(k), str) and draft[k].strip():
                    out[k] = draft[k].strip()
            if draft.get("schedule") in ("daily", "weekly", "monthly", "once", "cron"):
                out["schedule"] = draft["schedule"]
            else:
                out["schedule"] = "daily"
            st = draft.get("scheduled_time")
            if isinstance(st, str) and _re.match(r"^\d{1,2}:\d{2}$", st.strip()):
                out["scheduled_time"] = st.strip()
            if isinstance(draft.get("scheduled_day"), int):
                out["scheduled_day"] = draft["scheduled_day"]
            if draft.get("output_target") in ("session", "email", "notification"):
                out["output_target"] = draft["output_target"]
            out["trigger_type"] = "schedule"
            if not out.get("prompt"):
                return {"success": False, "message": "Could not extract a task instruction"}
            return {"success": True, "draft": out}
        except Exception as e:
            logger.error(f"parse_task failed: {e}")
            return {"success": False, "message": str(e)}

    return router
