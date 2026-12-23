"""Scoped plan-decision events in the existing editable Markdown ledger."""
from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone

from src.openclank.workflow_checks import _id, _text, _unique, approved_scope, current_task, requirements

_MARKER = "openclank-decision-v1"
_LINK_REQUIRED = {"deferral", "shortcut", "redeferral"}
_KINDS = _LINK_REQUIRED | {"correction", "supersession", "scope_request", "check_skipped"}
_MAX_LEDGER = 128 * 1024


def records(text):
    """Read only explicit event blocks. Preserve human prose and layouts."""
    from src.plan_files import _FENCE

    events = {}
    fence = ""
    content = None
    for line in text.splitlines():
        mark = _FENCE.match(line)
        if fence:
            if mark and mark[1][0] == fence[0] and len(mark[1]) >= len(fence) and not mark[2].strip():
                if content is not None:
                    event = json.loads("\n".join(content), object_pairs_hook=_unique)
                    if not isinstance(event, dict) or not re.fullmatch(r"workflowop_[a-f0-9]{64}", str(event.get("id", ""))) or event["id"] in events:
                        raise ValueError("Invalid or repeated decision event")
                    if len(events) >= 128:
                        raise ValueError("Decision ledger exceeds the event limit")
                    events[event["id"]] = event
                fence, content = "", None
            elif content is not None:
                content.append(line)
        elif mark:
            fence = mark[1]
            if mark[2].strip() == _MARKER:
                content = []
    if fence:
        # Appending here would change the interpretation of the existing Markdown.
        raise ValueError("Decision ledger has an unclosed code fence")
    return events


async def task_page(supervisor, *, owner, chat, engine_session, current=None):
    """Read existing task state from a ready mapped owner, without starting a worker."""
    rows = {}

    def add(items, limit):
        if not isinstance(items, list) or len(items) > limit:
            raise ValueError("Task page exceeds its scope")
        for row in items:
            if row.get("session_id") != engine_session or not re.fullmatch(r"T[0-9]+(?:\.[0-9]+)*", str(row.get("id", ""))) or row["id"] in rows:
                raise ValueError("Task identity changed")
            rows[row["id"]] = row

    try:
        if getattr(supervisor, "backend_name", None) == "rust":
            if not callable(current) or not current():
                return {}, "unavailable"
            page = await supervisor.actor_input(chat, owner=owner, actor_id="main", action="LIST_WORKERS",
                arguments={"limit": 1}, revisions={"mapRevision": 1, "mappingRevision": 1, "workspaceRevision": 1},
                current=current)
            add(page.get("tasks"), 50)
            if not current():
                return {}, "unavailable"
            return rows, "partial" if page.get("tasksPartial") else "complete"
        pool = supervisor.owner_lifecycle_pool()
        cursor = None
        for _ in range(2):
            response = await pool.session_observation_request(chat, engine_session, "task-history", 32, cursor, owner=owner, timeout=5)
            if response.status_code != 200 or len(response.content) > 512 * 1024:
                return {}, "unavailable"
            page = response.json()
            add(page.get("items"), 32)
            following = page.get("nextCursor")
            if following is None:
                return rows, "complete"
            if not isinstance(following, str) or following == cursor or len(following) > 64:
                return {}, "unavailable"
            cursor = following
    except (AttributeError, KeyError, OSError, RuntimeError, TypeError, ValueError):
        return {}, "unavailable"
    return rows, "partial"


def target_state(rows, coverage, target):
    row = rows.get(target)
    if not row:
        return "missing" if coverage == "complete" else "inaccessible"
    retired = row.get("cleanup_after")
    if row.get("archived") or type(retired) is int and retired <= int(time.time() * 1000):
        return "archived"
    if row.get("status") in {"done", "abandoned"}:
        return "closed" if row["status"] == "done" else "abandoned"
    return "open" if row.get("status") in {"open", "in_progress", "blocked"} else "inaccessible"


def append(text, *, payload, plan, context, chat, identity, operation, tasks, coverage):
    """Propose a deterministic scoped event. The Files writer owns the CAS."""
    data = json.loads(payload, object_pairs_hook=_unique)
    fields = {"slice", "criterion", "kind", "change", "reason", "followUpTaskID", "supersedes", "reconstructed"}
    if (not isinstance(data, dict) or set(data) != fields or not _id(data["slice"]) or not _id(data["criterion"])
            or not isinstance(data["kind"], str) or data["kind"] not in _KINDS or not _text(data["change"], 1024)
            or not _text(data["reason"], 1024) or type(data["reconstructed"]) is not bool):
        raise ValueError("Invalid plan decision")
    scope = approved_scope(plan, context.owner_subject_id, context.workspace_id)
    admitted = (plan.get("workflow_assignments") or {}).get(data["slice"])
    if (scope is None or not isinstance(admitted, dict) or any(admitted.get(k) != v for k, v in scope.items())
            or admitted.get("hostChatID") != chat or admitted["taskRef"]["sessionID"] != identity["sessionID"]
            or data["criterion"] not in admitted["criteria"] or current_task(tasks, admitted) is None):
        raise ValueError("Decision assignment or criterion unavailable")
    events = records(text)
    source = admitted["taskRef"]
    supersedes = data["supersedes"]
    if supersedes is not None or data["kind"] in {"correction", "supersession", "redeferral"}:
        old = events.get(supersedes) if isinstance(supersedes, str) else None
        if (not isinstance(old, dict) or old.get("taskRef", {}).get("sessionID") != source["sessionID"]
                or old.get("taskRef", {}).get("taskID") != source["taskID"] or old.get("criterion") != data["criterion"]):
            raise ValueError("Decision to amend is unavailable")
    if operation in events:
        previous = events[operation]
        if all(previous.get(k) == v for k, v in data.items()) and previous.get("taskRef") == source:
            return text
        raise ValueError("Decision operation changed")
    task_id = data["followUpTaskID"]
    if task_id is not None and (not isinstance(task_id, str) or not re.fullmatch(r"T[0-9]+(?:\.[0-9]+)*", task_id)
                                or task_id == source["taskID"]):
        raise ValueError("Invalid follow-up task ID")
    if data["kind"] in _LINK_REQUIRED and task_id is None:
        raise ValueError("Create a follow-up with the task tool or supply an existing open task ID")
    if task_id is not None and target_state(tasks, coverage, task_id) != "open":
        raise ValueError("Follow-up task is unavailable or no longer open")
    event = {**data, "id": operation, "version": 1, "taskRef": source,
             "actor": identity["actorID"], "recordedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
             "planRevision": scope["planRevision"], "planDigest": scope["planDigest"],
             "mode": "late_reconstruction" if data["reconstructed"] else "manual_report",
             "status": "pending_scope_revision" if data["kind"] == "scope_request" else "recorded"}
    encoded = json.dumps(event, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    changed = text + "\n\n```" + _MARKER + "\n" + encoded + "\n```\n"
    if len(changed.encode("utf-8")) > _MAX_LEDGER:
        raise ValueError("Decision ledger exceeds its write budget")
    return changed


async def review(*, plan, facade, context, root, current, tasks, coverage, verification, engine_session, offset=0):
    """Project a bounded page of current exceptions and report its coverage."""
    from src.openclank.workflow_memory_links import read_current_member

    members = (plan.get("artifact_association") or {}).get("members", {})
    ledger = members.get("ledger")
    result = {"version": 1, "state": "unavailable", "items": [], "nextOffset": None}
    if not ledger:
        return result
    try:
        resource, revision, content, _ = await read_current_member(host=facade._providers["host"], facade=facade,
            files=context, root=root, member=ledger, current=current, max_bytes=_MAX_LEDGER)
        decisions = records(content.decode("utf-8"))
    except Exception:
        return result

    items = []
    for event_id, event in reversed(list(decisions.items())):
        if (event.get("version") != 1 or not isinstance(event.get("kind"), str) or event.get("kind") not in _KINDS
                or not isinstance(event.get("taskRef"), dict) or event["taskRef"].get("sessionID") != engine_session
                or not _text(event.get("reason"), 1024) or not _text(event.get("change"), 1024)
                or event.get("mode") not in {"manual_report", "late_reconstruction"}):
            continue
        task_id = event.get("followUpTaskID")
        state = target_state(tasks, coverage, task_id) if isinstance(task_id, str) else "unlinked"
        target = tasks.get(task_id, {}) if isinstance(task_id, str) else {}
        ended = target.get("ended_at")
        completion = ({"kind": "native-task", "sessionID": engine_session, "taskID": task_id, "endedAt": ended}
                      if target.get("status") == "done" and type(ended) is int and ended > 0 else None)
        safe = {key: event.get(key) for key in ("kind", "criterion", "change", "reason", "mode", "recordedAt", "supersedes", "taskRef")}
        items.append({**safe, "id": event_id, "followUp": state, "followUpTaskID": task_id if state in {"open", "archived", "closed", "abandoned"} else None,
                      **({"completionRef": completion} if completion else {}),
                      "source": resource["ref"], "sourceRevision": revision, "status": "pending_scope_revision" if event["kind"] == "scope_request"
                      and event.get("planRevision") == plan.get("revision") else "recorded"})
    for task_id, task in tasks.items():
        if task.get("status") == "blocked":
            items.append({"kind": "blocked_task", "taskID": task_id})
    for row in (plan.get("workflow_assignments") or {}).values():
        ref = row.get("taskRef", {})
        if ref.get("sessionID") == engine_session and (
                row.get("planRevision") != plan.get("revision") or row.get("planDigest") != plan.get("digest")
                or current_task(tasks, row) is None):
            items.append({"kind": "stale_assignment", "taskID": ref.get("taskID") if ref.get("taskID") in tasks else None})
    try:
        entries = requirements(plan)
    except (ValueError, UnicodeError, RecursionError):
        items.append({"kind": "acceptance_unavailable"})
    else:
        if not entries:
            items.append({"kind": "acceptance_unavailable"})
    if plan.get("status") in {"draft", "revised"}:
        items.append({"kind": "pending_scope_revision"})
    for check in verification.get("items", []):
        if check["state"] != "satisfied":
            ref = check.get("taskRef") or {}
            kind = "reported_completion_with_unverified_output" if tasks.get(ref.get("taskID"), {}).get("status") == "done" else "unverified_output"
            items.append({"kind": kind, "checkID": check["checkID"], "taskRef": ref, "status": check["state"]})
    limit = 20
    return {"version": 1, "metaplanPath": members.get("metaplan", {}).get("relative_path"),
            "state": "partial" if coverage != "complete" or verification.get("truncated") else "current",
            "items": items[offset:offset + limit], "nextOffset": offset + limit if len(items) > offset + limit else None}
