"""Host-owned MiMo timers. Job rows, occurrences and cancellation use the regular scheduler."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import text

from core.database import ScheduledTask, Session, SessionLocal, TaskRun
from src.task_scheduler import compute_next_run

_JOB = "native-cron-"
_EPOCH = uuid.uuid4().hex
_ACTIONS = {
    "schedule": {"cron", "prompt", "one_shot", "durable"},
    "loop": {"prompt", "delay_seconds", "reason"},
    "list": {"kind", "durable_only"}, "get": {"id"}, "delete": {"id"}, "rename": {"id", "prompt"},
}


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _witness(db, task):
    raw = db.execute(text("SELECT creation_witness_json FROM scheduled_tasks WHERE id=:id"), {"id": task.id}).scalar()
    if not raw:
        raise ValueError("Scheduled Chat origin unavailable")
    data = json.loads(raw)
    if (data.get("version") != "native-cron.v1" or task.task_type != "native_chat"
            or data["session"] != task.session_id or data["account"] != task.host_account_id
            or data["owner"] != task.owner or data["workspace"] != (task.workspace_id or "")
            or data["route"] != task.provider_model_route_id or data["prompt"] != task.prompt
            or data["schedule"] != task.schedule or data["expression"] != task.cron_expression
            or data["date"] != (task.scheduled_date.isoformat() if task.scheduled_date else None)):
        raise ValueError("Scheduled Chat origin changed")
    return data


def _set_witness(db, task, value):
    db.flush()
    db.execute(text("UPDATE scheduled_tasks SET creation_witness_json=:value WHERE id=:id"),
               {"value": _json(value), "id": task.id})


def _enabled():
    return (os.getenv("OPENCLANK_EXPERIMENTAL_CRON", "").lower() not in {"0", "false", "off", "no"}
            and os.getenv("OPENCLANK_DISABLE_CRON", "").lower() not in {"1", "true", "on", "yes"})


def _session(db, owner, account, chat, workspace, route, auth):
    if (not _enabled() or auth.account_id(owner) != account or auth.username_for_account_id(account) != owner
            or not auth.get_privileges(owner).get("can_use_agent") or auth.is_account_lifecycle_fenced(owner)):
        return None
    row = db.query(Session).filter_by(id=chat, owner=owner, archived=False).first()
    if row and (row.workspace_id or "") == workspace and row.provider_model_route_id == route:
        return row
    return None


def _jobs(db, owner, account, chat):
    return db.query(ScheduledTask).filter_by(owner=owner, host_account_id=account, session_id=chat, task_type="native_chat")


class NativeCronBinding:
    def __init__(self, *, state, owner, account, chat, workspace, route, choices, ceiling):
        self.state, self.owner, self.account = state, owner, account
        self.chat, self.workspace, self.route = chat, workspace, route
        self.choices, self.ceiling = choices, ceiling

    def operate(self, args, identity, call_id, current, *, ceiling=None):
        operation = args.get("operation")
        if set(args) != {"operation"} or not isinstance(operation, dict):
            raise ValueError("Invalid cron operation")
        action = operation.get("action")
        if action not in _ACTIONS or set(operation) - (_ACTIONS[action] | {"action", "session_id"}):
            raise ValueError("Invalid cron operation")
        if operation.get("session_id", identity["sessionID"]) != identity["sessionID"]:
            raise ValueError("Select the destination chat before scheduling a prompt")
        if not current():
            raise ValueError("Scheduled Chat permission changed")
        with SessionLocal() as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            source = _session(db, self.owner, self.account, self.chat, self.workspace, self.route, self.state.auth_manager)
            if not source:
                raise ValueError("Scheduled Chat destination unavailable")
            jobs = _jobs(db, self.owner, self.account, self.chat)
            if action == "list":
                rows = []
                for task in jobs.filter_by(status="active").order_by(ScheduledTask.created_at, ScheduledTask.id):
                    w = _witness(db, task)
                    if w["epoch"] not in (None, _EPOCH) or operation.get("durable_only") and w["epoch"]:
                        continue
                    if operation.get("kind", w["kind"]) == w["kind"]:
                        rows.append(f"{task.id} {w['kind']} — {task.prompt[:60]}")
                return "\n".join(rows) or "No scheduled jobs."
            if action in {"get", "delete", "rename"}:
                task = jobs.filter_by(id=operation.get("id"), status="active").first()
                if not task:
                    return "Job not found in this chat."
                w = _witness(db, task)
                if w["epoch"] not in (None, _EPOCH):
                    return "Job not found in this chat."
                if action == "get":
                    return _json({"id": task.id, "kind": w["kind"], "prompt": task.prompt, "cron": w["expression"],
                                  "durable": w["epoch"] is None, "next_run": str(task.next_run)})
                if action == "delete":
                    task.status, task.next_run = "cancelled", None
                else:
                    task.prompt = w["prompt"] = _prompt(operation)
                    _set_witness(db, task, w)
                if not current():
                    raise ValueError("Scheduled Chat permission changed")
                db.commit()
                return "Job cancelled." if action == "delete" else "Job updated."

            prompt = _prompt(operation)
            now = _now()
            job_id = _JOB + hashlib.sha256(_json([self.account, self.chat, identity, call_id]).encode()).hexdigest()
            if jobs.filter_by(id=job_id).first():
                raise ValueError("Scheduled operation already submitted")
            if action == "loop":
                seconds = operation.get("delay_seconds")
                if type(seconds) is not int or not 1 <= seconds <= 86400:
                    raise ValueError("Invalid loop delay")
                next_run = (now + timedelta(seconds=max(60, min(seconds, 3600)))).replace(second=0, microsecond=0)
                if next_run <= now:
                    next_run += timedelta(minutes=1)
                expression = None
                schedule = "once"
            else:
                expression = operation.get("cron")
                if (not isinstance(expression, str) or len(expression.split()) != 5
                        or not re.fullmatch(r"[0-9*/,\s-]{9,256}", expression)
                        or any(type(operation.get(k, False)) is not bool for k in ("one_shot", "durable"))):
                    raise ValueError("Expected a five-field UTC cron expression")
                next_run = compute_next_run("cron", None, after=now, cron_expression=expression)
                if next_run is None:
                    raise ValueError("No future UTC occurrence")
                schedule = "once" if operation.get("one_shot") else "cron"
            started = now
            if action == "loop":
                for old in jobs.filter_by(prompt=prompt).order_by(ScheduledTask.created_at.desc()):
                    w = _witness(db, old)
                    if w["kind"] != "loop" or w["epoch"] != _EPOCH:
                        continue
                    started = datetime.fromisoformat(w["started"])
                    if old.status == "active" and old.next_run is not None:
                        old.status, old.next_run = "completed", None
                    break
                if now - started >= timedelta(days=7):
                    db.commit()
                    return "Loop aged out."
            date = next_run if schedule == "once" else None
            task = ScheduledTask(id=job_id, task_type="native_chat", owner=self.owner, host_account_id=self.account,
                session_id=self.chat, name="Scheduled chat", prompt=prompt, workspace_id=self.workspace or None,
                provider_model_route_id=self.route, endpoint_id=source.endpoint_id, model=source.model,
                status="active", next_run=next_run, trigger_type="schedule", schedule=schedule,
                cron_expression=expression, scheduled_date=date, output_target="session",
                email_results=False, notifications_enabled=False)
            db.add(task)
            _set_witness(db, task, {"version": "native-cron.v1", "account": self.account, "owner": self.owner,
                "session": self.chat, "workspace": self.workspace, "route": self.route, "prompt": prompt,
                "choices": self.choices, "ceiling": dict(ceiling or self.ceiling), "kind": "loop" if action == "loop" else "cron",
                "epoch": None if operation.get("durable") and action == "schedule" else _EPOCH,
                "started": started.isoformat(), "schedule": schedule, "expression": expression,
                "date": date.isoformat() if date else None})
            if not current():
                raise ValueError("Scheduled Chat permission changed")
            db.commit()
            return f"Scheduled {job_id} for {next_run.isoformat()} UTC."


def _prompt(operation):
    value = operation.get("prompt")
    if not isinstance(value, str) or not value.strip() or len(value.encode()) > 65536:
        raise ValueError("Scheduled prompt is empty or too large")
    return value


class NativeCronOccurrence:
    def __init__(self, app, task, run_id, snapshot):
        self.app, self.task_id, self.run_id, self.snapshot = app, task.id, run_id, snapshot
        self.owner, self.chat, self.account = task.owner, task.session_id, task.host_account_id
        self.marker = str(uuid.UUID(bytes=hashlib.sha256((task.id + "\0" + run_id).encode()).digest()[:16], version=4))

    def current(self):
        try:
            state = self.app.state
            with SessionLocal() as db:
                t = _jobs(db, self.owner, self.account, self.chat).filter_by(id=self.task_id, status="active").first()
                if not t or _witness(db, t) != self.snapshot or self.snapshot["epoch"] not in (None, _EPOCH):
                    return False
                occ = db.query(TaskRun.id).filter_by(id=self.run_id, task_id=t.id, status="outcome_unknown").first()
                if not occ or not _session(db, self.owner, self.account, self.chat, t.workspace_id or "",
                                            t.provider_model_route_id, state.auth_manager):
                    return False
            from src.settings import get_setting
            from src.tool_security import blocked_tools_for_owner
            denied = set(get_setting("disabled_tools", []) or ()) | set(blocked_tools_for_owner(self.owner))
            return not ({"*", "cron"} & denied)
        except (ValueError, RuntimeError, OSError):
            return False

    def permits(self, ceiling):
        original = self.snapshot["ceiling"]
        if original.get("blockAllToolCalls") and not ceiling.get("blockAllToolCalls"):
            return False
        if set(original["disabledTools"] + original["hiddenTools"]) - set(ceiling["disabledTools"] + ceiling["hiddenTools"]):
            return False
        allowed, now = original.get("allowedTools"), ceiling.get("allowedTools")
        return allowed is None or (now is not None and set(now) <= set(allowed))


async def fire(app, task, run_id):
    from fastapi import Request
    from routes.tui_routes import _json_request_for_chat
    from src import agent_runs
    from src.builtin_actions import TaskDeferred
    if agent_runs.is_active(task.session_id):
        raise TaskDeferred("The originating chat is busy", delay_seconds=5)
    with SessionLocal() as db:
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        t = _jobs(db, task.owner, task.host_account_id, task.session_id).filter_by(id=task.id, status="active").first()
        if t is None:
            raise ValueError("Scheduled Chat is no longer active")
        snapshot = _witness(db, t)
        if snapshot["epoch"] not in (None, _EPOCH):
            t.status, t.next_run = "completed", None
            db.commit()
            raise ValueError("Session-only chat schedule expired")
        occurrence = db.query(TaskRun).filter_by(id=run_id, task_id=t.id, status="running").first()
        if occurrence is None:
            raise ValueError("Scheduled occurrence unavailable")
        if not t.next_run or t.next_run > _now() or snapshot.get("last_due") == t.next_run.isoformat():
            raise ValueError("Scheduled occurrence already handled or not due")
        due = t.next_run
        snapshot["last_due"] = due.isoformat()
        now = _now()
        recurring = t.schedule == "cron" and now - datetime.fromisoformat(snapshot["started"]) < timedelta(days=7)
        t.next_run = compute_next_run("cron", None, after=now, cron_expression=t.cron_expression) if recurring else None
        _set_witness(db, t, snapshot)
        occurrence.status, occurrence.error = "outcome_unknown", "Scheduled Chat completion not confirmed"
        db.commit()
    guard = NativeCronOccurrence(app, task, run_id, snapshot)
    async with app.state.account_request_barrier.admitted(task.owner):
        if not await asyncio.to_thread(guard.current):
            raise ValueError("Scheduled Chat authorization unavailable")
        choices = snapshot["choices"]
        req = Request({"type": "http", "app": app, "method": "POST", "path": "/", "headers": [],
                       "state": {"current_user": guard.owner, "native_cron_occurrence": guard}})
        payload = {"session": guard.chat, "mode": "chat",
            "message": f"[cron fire @ {due.isoformat()}Z] {snapshot['prompt']}",
            "no_memory": choices.get("noMemory", False), "allow_bash": choices.get("allowBash"),
            "allow_web_search": choices.get("allowWebSearch"), "use_web": choices.get("useWeb", False)}
        response = await app.state.openclank_chat_stream_handler(await _json_request_for_chat(req, payload))
        terminal = False
        async for chunk in response.body_iterator:
            frame = chunk.decode() if isinstance(chunk, bytes) else chunk
            if frame.startswith("event: error"):
                raise RuntimeError("Scheduled Chat returned an error")
            terminal |= "data: [DONE]" in frame
        run = agent_runs.get_run(guard.chat)
        if not terminal or not run or run.status != "done" or run.client_turn_id != guard.marker:
            raise RuntimeError("Scheduled Chat completion not confirmed")
        return "Delivered to the originating chat."
