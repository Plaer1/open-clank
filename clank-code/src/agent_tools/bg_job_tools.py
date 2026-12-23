"""Control detached shell jobs from the authorized owner, chat and workspace."""

import json
import os
import time
import asyncio
import hashlib
import inspect
from contextvars import ContextVar
from typing import Any, Dict, List

NATIVE_JOB_SOURCE = ContextVar("native_job_source", default=None)
_LIST_ACTIONS = {"list", "ls", "jobs"}
_POLL_ACTIONS = {"poll", "status", "show", "get"}
_TAIL_ACTIONS = {"output", "read", "tail"}
_KILL_ACTIONS = {"kill", "stop", "cancel", "terminate"}
_WRITE_ACTIONS = {"write", "send", "stdin"}
_DELETE_ACTIONS = {"delete", "remove"}


async def native_job_source(*, owner, account, chat, workspace, workspace_id, identity, model_route):
    """Project an admitted native tool part into a job reservation."""
    source = dict(owner=owner, account_id=account, session_id=chat, workspace=workspace,
                  workspace_id=workspace_id, engine_session_id=identity["sessionID"],
                  root_operation_id=identity["rootOperationID"], actor_id=identity["actorID"],
                  execution_revision=identity["executionRevision"], turn_id=identity["innerTurnID"],
                  message_id=identity.get("messageID") or identity["innerTurnID"], tool_call_id=identity["toolCallID"],
                  holder="native", generation=0, privacy="normal")
    scope = None
    if model_route is not None:
        from src.openclank.native_turn_state import native_bound_completion_source
        engine = await asyncio.to_thread(native_bound_completion_source, owner=owner, account=account, chat=chat,
                                         workspace_id=workspace_id, workspace=workspace,
                                         root=source["root_operation_id"], terminal=False)
        if engine:
            scope = dict(runtime="native", engine_session_id=engine,
                     route_id=model_route.model_route_id, grant_id=model_route.provider_grant_id,
                     connection_id=model_route.connection_id, model_id=model_route.provider_model_id)
    return source, scope


async def _current(check):
    result = check()
    return await result if inspect.isawaitable(result) else result


def _age(rec: Dict[str, Any]) -> str:
    start = rec.get("started_at")
    if not start:
        return "?"
    secs = int(time.time() - start)
    if secs < 60:
        return f"{secs}s"
    if secs < 3600:
        return f"{secs // 60}m"
    return f"{secs // 3600}h{(secs % 3600) // 60}m"


def _status_label(rec: Dict[str, Any]) -> str:
    status = rec.get("status", "?")
    cause = rec.get("outcome")
    if rec.get("timed_out") or cause == "timeout":
        return "timed out"
    if rec.get("killed") or cause == "cancelled":
        return "stopped (tree confirmed empty)" if rec.get("tree_empty") else "stop requested"
    if cause == "launch_refused":
        return "shell runtime unavailable"
    if cause == "output_incomplete":
        return "output drain incomplete"
    if cause == "reconciliation":
        return "reconciliation failed"
    if rec.get("died") or status == "unknown" or (status in ("done", "failed") and rec.get("exit_code") is None):
        return "terminal result unavailable"
    if status in ("done", "failed"):
        return f"{status} (exit {rec.get('exit_code')})"
    return status


def _row(rec: Dict[str, Any]) -> str:
    cmd = (rec.get("command") or "").strip().splitlines()[0][:80]
    return f"[{rec.get('id')}] {_status_label(rec)} | {_age(rec)} | {cmd}"


def _public_session(rec: Dict[str, Any]) -> Dict[str, Any]:
    started_at = rec.get("started_at")
    ended_at = rec.get("ended_at")
    elapsed_s = None
    if started_at:
        elapsed_s = max(0.0, float(ended_at or time.time()) - float(started_at))
    return {
        "id": rec.get("id"),
        "state": rec.get("status"),
        "status": rec.get("status"),
        "command": rec.get("command"),
        "owner": rec.get("owner"),
        "workspace": rec.get("workspace"),
        "started_at": started_at,
        "ended_at": ended_at,
        "elapsed_s": elapsed_s,
        "exit_code": rec.get("exit_code"),
        "signal": rec.get("signal"),
        "outcome": rec.get("outcome"),
        "child_exit_code": rec.get("child_exit_code"),
        "tree_empty": rec.get("tree_empty") is True,
        "containment": rec.get("containment"),
        "network": rec.get("network", "enabled"),
        "timed_out": bool(rec.get("timed_out")),
        "killed": bool(rec.get("killed")),
    }


class ManageBgJobsTool:
    async def execute(self, content: str, ctx: dict) -> dict:
        from src import bg_jobs

        session_id = ctx.get("session_id")
        raw = (content or "").strip()
        try:
            args = json.loads(raw) if raw else {}
        except (ValueError, TypeError):
            args = {}
        if not isinstance(args, dict):
            args = {}
        action = str(args.get("action", "list")).strip().lower()
        job_id = str(args.get("job_id") or args.get("id") or "").strip()
        owner = str(ctx.get("owner") or "")
        workspace = str(ctx.get("workspace") or "")

        if not session_id:
            return {"error": "manage_bg_jobs: no active chat session; background jobs are scoped to a chat.", "exit_code": 1}
        if not owner:
            return {"error": "manage_bg_jobs: no authenticated owner; background jobs are tenant-scoped.", "exit_code": 1}
        if not workspace:
            return {"error": "manage_bg_jobs: no active workspace; background jobs are workspace-scoped.", "exit_code": 1}

        scope = {
            "session_id": session_id,
            "owner": owner,
            "workspace": workspace,
        }
        native = NATIVE_JOB_SOURCE.get()
        bound_scope = None
        if native is not None:
            current, source, watch_scope = native
            workspace_id = ctx.get("authority_workspace_id")
            if (not await _current(current) or (owner, session_id, workspace, workspace_id) !=
                    (source["owner"], source["session_id"], source["workspace"], source["workspace_id"])):
                return {"error": "Native background job authority is unavailable.", "exit_code": 1}
            bound_scope = {**scope, "account_id": source["account_id"], "workspace_id": workspace_id}

        if action in _LIST_ACTIONS:
            bound_jobs = await asyncio.to_thread(bg_jobs.bound_shell_page, **bound_scope, recent=True) if bound_scope else []
            jobs: List[Dict[str, Any]] = await asyncio.to_thread(bg_jobs.list_for_scope, **scope)
            if not jobs and not bound_jobs:
                return {
                    "output": "No background jobs (shell sessions) in this chat.",
                    "exit_code": 0,
                    "sessions": [],
                    "page": {"cursor": 0, "next_cursor": None, "has_more": False},
                }
            jobs.sort(key=lambda r: r.get("started_at") or 0, reverse=True)
            try:
                cursor = max(0, int(args.get("cursor") or 0))
                limit = max(1, min(int(args.get("limit") or 20), 50))
            except (TypeError, ValueError):
                cursor, limit = 0, 20
            sessions = [{**job, "id": job["jobID"], "state": job["status"]} for job in bound_jobs]
            sessions += [_public_session(rec) for rec in jobs]
            descriptions = [f"[{job['jobID']}] {job['status']}" for job in bound_jobs] + [_row(rec) for rec in jobs]
            page = sessions[cursor:cursor + limit]
            next_cursor = cursor + len(page) if cursor + len(page) < len(sessions) else None
            lines = "\n".join(descriptions[cursor:cursor + limit])
            return {
                "output": f"{len(sessions)} shell session(s):\n{lines}",
                "exit_code": 0,
                "sessions": page,
                "page": {
                    "cursor": cursor,
                    "next_cursor": next_cursor,
                    "has_more": next_cursor is not None,
                    "total": len(sessions),
                },
            }

        if action == "start":
            command = str(args.get("command") or "").strip()
            if not command:
                return {"error": "manage_bg_jobs: start requires command.", "exit_code": 1}
            mode = args.get("watch_mode", "continue")
            if mode not in ("continue", "status_only") or not bound_scope and mode != "continue":
                return {"error": "The requested background wait mode is unavailable.", "exit_code": 1}
            try:
                import os
                from core.platform_compat import find_bash
                from src.shell_policy import (
                    contained_argv,
                    require_shell_approval,
                    shell_command_argv,
                )
                from src.tool_execution import isolated_worktree_ref_mutation_guard

                error = isolated_worktree_ref_mutation_guard(command, workspace)
                if error:
                    return {"error": error, "exit_code": 1}
                max_runtime_s = max(1, min(int(args.get("max_runtime_s") or bg_jobs.DEFAULT_MAX_RUNTIME_S), 24 * 3600))
                network = args.get("network")
                shell = os.getenv("OPEN_CLANK_SHELL") or find_bash() or (
                    os.environ.get("ComSpec", "cmd.exe")
                    if os.name == "nt"
                    else "/bin/bash"
                )
                _, containment = contained_argv(
                    shell_command_argv(shell, command),
                    workspace=workspace,
                    cwd=workspace,
                    network=network,
                )
                async def approval_current():
                    return await _current(current)

                approval_ctx = {**ctx, "approval_account_id": source["account_id"],
                                "approval_current": approval_current, "suppress_sudo_prompt": True} if bound_scope else ctx
                approval_binding = await require_shell_approval(
                    command,
                    ctx=approval_ctx,
                    cwd=workspace,
                    containment=containment,
                    shell=shell,
                    network=str(
                        network
                        or os.getenv("OPEN_CLANK_SHELL_NETWORK", "enabled")
                    ),
                )
                if bound_scope:
                    from core.session_manager import _await_guarded_writer

                    async def launch_current():
                        from core.models import get_session_manager_instance
                        manager = get_session_manager_instance()
                        gate = getattr(getattr(manager, "lifecycle_context", None), "browser_followups", None)
                        return not (gate is not None and gate.stopping.get(session_id)) and await _current(current)

                    if not await launch_current():
                        raise ValueError("Native source turn closed.")

                    rec = await _await_guarded_writer(
                        bg_jobs.reserve_bound_shell, source, command_sha256=hashlib.sha256(command.encode()).hexdigest(),
                        runtime_s=max_runtime_s, watch_mode=mode, watch_scope=watch_scope,
                    )
                    if rec["status"] == "reserved":
                        if not await launch_current():
                            await _await_guarded_writer(bg_jobs._settle_bound_not_issued, rec)
                            raise ValueError("Native source turn closed.")
                        rec = await _await_guarded_writer(
                            bg_jobs.launch, command, **scope, cwd=workspace, max_runtime_s=max_runtime_s,
                            network=network, approval_binding=approval_binding, tool_id="manage_bg_jobs",
                            history_context=bg_jobs.history_context_mapping(ctx.get("history_context")),
                            run_id=source["root_operation_id"], bound_reservation=rec,
                        )
                    watch = bg_jobs.bound_shell_watch(rec)
                    if watch["watchState"] == "armed" and watch["canContinue"]:
                        behavior = "The host will continue in this chat after verified completion."
                    else:
                        behavior = "Track its outcome in Chat status."
                    return {
                        "output": (f"Shell session `{rec['id']}` launch recorded. {behavior} "
                                   "End the turn without polling. Inspect it on request."),
                        "exit_code": 0,
                        "session": {"id": rec["id"], "state": rec["status"], **watch},
                    }
                rec = bg_jobs.launch(
                    command,
                    session_id=session_id,
                    owner=owner,
                    workspace=workspace,
                    cwd=workspace,
                    max_runtime_s=max_runtime_s,
                    network=network,
                    approval_binding=approval_binding,
                    history_context=bg_jobs.history_context_mapping(ctx.get("history_context")),
                    run_id=str(ctx.get("run_id") or ""),
                    task_id=str(ctx.get("task_id") or ""),
                    tool_id="manage_bg_jobs",
                )
            except Exception as exc:
                return {"error": f"manage_bg_jobs: {exc}", "exit_code": 1}
            return {
                "output": (f"Started shell session `{rec['id']}`. End the turn without polling. "
                           "Check progress or output when asked."),
                "exit_code": 0,
                "session": _public_session(rec),
            }

        if bound_scope and job_id:
            try:
                job = await asyncio.to_thread(bg_jobs.bound_shell_status, job_id, **bound_scope)
            except bg_jobs.JobStoreError:
                job = None
            if job is not None:
                if not await _current(current):
                    return {"error": "Native background job authority is unavailable.", "exit_code": 1}
                try:
                    from core.session_manager import _await_guarded_writer

                    if action in _POLL_ACTIONS:
                        return {"output": job["status"], "exit_code": 0, "session": job}
                    if action in _TAIL_ACTIONS:
                        frame = await asyncio.to_thread(bg_jobs.bound_shell_tail, job_id, **bound_scope,
                                                        cursor=int(args.get("cursor") or 0),
                                                        limit=int(args.get("limit") or 8192))
                        return {**frame, "exit_code": 0}
                    if action in _KILL_ACTIONS:
                        control = dict(sessionID=source["engine_session_id"], rootOperationID=source["root_operation_id"],
                                       actorID=source["actor_id"], executionRevision=source["execution_revision"],
                                       innerTurnID=source["turn_id"], messageID=source["message_id"],
                                       toolCallID=source["tool_call_id"], toolName="manage_bg_jobs")
                        digest = hashlib.sha256(raw.encode()).hexdigest()
                        result = await _await_guarded_writer(bg_jobs.request_bound_shell_terminate, job_id, **bound_scope,
                                                             control_identity=control, args_sha256=digest, cancel_watch=True)
                        return {"output": result, "exit_code": 0, "session": job}
                    if action == "retire":
                        result = await _await_guarded_writer(bg_jobs.retire_bound_shell, job_id, **bound_scope)
                        return {"output": result, "exit_code": 0}
                    if action == "wait":
                        timeout_s = max(0.0, min(float(args.get("timeout_s", 30)), 30))
                        active = {"reserved", "spawning", "running", "reconciling"}
                        job = await bg_jobs.wait_for_job(
                            job_id,
                            lambda: bg_jobs.bound_shell_status(job_id, **bound_scope),
                            lambda job: job["status"] in active,
                            timeout_s=timeout_s,
                            authorized=lambda: _current(current),
                        )
                        return {"output": job["status"], "exit_code": 0, "session": job,
                                "timed_out": job["status"] in active}
                    if action in _WRITE_ACTIONS:
                        from contextlib import contextmanager

                        data = args.get("data")
                        if type(data) is not str:
                            raise ValueError("Shell input unavailable.")
                        control = dict(kind="native", root=source["root_operation_id"], call=source["tool_call_id"])
                        digest = hashlib.sha256(raw.encode()).hexdigest()
                        nonce = await asyncio.to_thread(bg_jobs.bound_shell_input_target, job_id, **bound_scope)

                        @contextmanager
                        def issue_fence():
                            if inspect.iscoroutinefunction(current) or current() is not True:
                                raise ValueError("Native job input authority changed.")
                            yield

                        result = await _await_guarded_writer(
                            bg_jobs.request_bound_shell_input, job_id, **bound_scope, control_identity=control,
                            args_sha256=digest, payload=data.encode(), expected_nonce_hash=nonce, issue_fence=issue_fence,
                        )
                        return {"output": result, "exit_code": 0, "session": job}
                except (ValueError, TypeError, bg_jobs.JobStoreError):
                    return {"error": "The requested background job control is unavailable.", "exit_code": 1}
                return {"error": "Use status, tail, write, wait, stop or retire for this shell session.", "exit_code": 1}

        if action in _POLL_ACTIONS or action in _TAIL_ACTIONS or action in _KILL_ACTIONS or action in _WRITE_ACTIONS or action in _DELETE_ACTIONS or action == "wait":
            if not job_id:
                return {"error": f"manage_bg_jobs: action '{action}' requires a job_id (see action='list').", "exit_code": 1}
            rec = bg_jobs.get_scoped(job_id, **scope)
            if rec is None:
                return {"error": f"manage_bg_jobs: no shell session '{job_id}' in this scope.", "exit_code": 1}

            if action in _KILL_ACTIONS:
                if not bg_jobs.is_active(rec):
                    return {"output": f"Job `{job_id}` already {_status_label(rec)}; nothing to kill.", "exit_code": 0}
                killed = bg_jobs.kill(job_id, **scope)
                if killed is None:
                    return {"error": f"manage_bg_jobs: shell session '{job_id}' left this scope.", "exit_code": 1}
                return {"output": f"Job `{job_id}` {_status_label(killed)}.", "exit_code": 0,
                        "session": _public_session(killed)}

            if action in _DELETE_ACTIONS:
                if not bg_jobs.delete(job_id, **scope):
                    return {"error": f"manage_bg_jobs: shell session '{job_id}' left this scope.", "exit_code": 1}
                return {"output": f"Deleted shell session `{job_id}` and its retained output.", "exit_code": 0}

            if action in _WRITE_ACTIONS:
                data = str(args.get("data") or args.get("input") or "")
                if not data:
                    return {"error": "manage_bg_jobs: write requires data.", "exit_code": 1}
                if not bg_jobs.write(job_id, data, **scope):
                    return {"error": f"manage_bg_jobs: shell session '{job_id}' is not accepting input.", "exit_code": 1}
                return {"output": f"Wrote {len(data.encode('utf-8'))} bytes to `{job_id}`.", "exit_code": 0}

            if action == "wait":
                try:
                    raw_timeout = args.get("timeout_s")
                    timeout_s = max(
                        0.0,
                        min(float(30 if raw_timeout is None else raw_timeout), 30.0),
                    )
                except (TypeError, ValueError):
                    timeout_s = 30.0
                rec = await bg_jobs.wait_for_job(
                    job_id, lambda: bg_jobs.get_scoped(job_id, **scope),
                    bg_jobs.is_active, timeout_s=timeout_s,
                )
                if rec is None:
                    return {"error": f"manage_bg_jobs: no shell session '{job_id}' in this scope.", "exit_code": 1}
                return {
                    "output": f"Job `{job_id}` is {_status_label(rec or {})}.",
                    "exit_code": 0,
                    "session": _public_session(rec or {}),
                    "timed_out": bool(rec and bg_jobs.is_active(rec)),
                }

            if action in _POLL_ACTIONS:
                return {
                    "output": f"Job `{job_id}` is {_status_label(rec)} ({_age(rec)}).",
                    "exit_code": 0,
                    "session": _public_session(rec),
                }

            try:
                cursor = max(0, int(args.get("cursor") or 0))
                limit = max(1, min(int(args.get("limit") or 16384), 64 * 1024))
            except (TypeError, ValueError):
                cursor, limit = 0, 16384
            try:
                frame = bg_jobs.tail(
                    job_id,
                    cursor=cursor,
                    limit=limit,
                    **scope,
                )
            except KeyError:
                return {"error": f"manage_bg_jobs: shell session '{job_id}' left this scope.", "exit_code": 1}
            out = frame["output"]
            if os.name == "nt" and out:
                from src.openclank.shell_output import WindowsShellPreview
                from src.shell_policy import redact_text

                preview = WindowsShellPreview(lines=64)
                preview.feed(out)
                out = redact_text(preview.text())
            out = out or "(no output yet)"
            return {
                "output": f"Job `{job_id}` [{_status_label(rec)}, {_age(rec)}]\n\nOutput:\n{out}",
                "exit_code": 0,
                "frame": frame,
            }

        return {
            "error": (
                f"manage_bg_jobs: unknown action '{action}'. "
                "Use start, poll, write, wait, terminate, delete, list, or tail."
            ),
            "exit_code": 1,
        }
