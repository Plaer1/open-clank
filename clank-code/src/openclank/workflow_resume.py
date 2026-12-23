"""Current workflow assignment and owner-written park checkpoint."""
from __future__ import annotations

from datetime import datetime, timezone

from src.openclank.workflow_checks import _text, approved_scope, assignment, current_task
from src.openclank.transcript_projection import mutate_plan_state


def park(*, plan, owner, account, workspace, chat, body, selected, current):
    fields = {"completed", "unfinished", "location", "nextAction"}
    if (not isinstance(body, dict) or set(body) != fields | {"assignmentDigest", "checkpointRevision"}
            or body["assignmentDigest"] != selected["assignmentDigest"]
            or type(body["checkpointRevision"]) is not int or body["checkpointRevision"] != selected["checkpointRevision"]
            or any(not _text(body[key], 2048) or len(body[key]) > 512 for key in fields)):
        raise ValueError("Checkpoint or assignment changed")
    record = {key: body[key] for key in fields}
    record.update(assignmentDigest=selected["assignmentDigest"], revision=body["checkpointRevision"] + 1,
                  recordedAt=datetime.now(timezone.utc).isoformat(timespec="seconds"))

    def apply(latest):
        if latest != plan or approved_scope(latest, account, workspace) is None:
            raise ValueError("Plan changed before parking")
        return {**latest, "workflow_park": record}

    mutate_plan_state(chat, owner, apply, current_authority=current)
    return record


async def observe(*, plan, owner, account, workspace, chat, engine_session, facade, context, root,
                  current, tasks, coverage, progress, verification):
    """Find recorded work without choosing between competing active assignments."""
    from src.openclank.workflow_memory_links import read_current_member

    scope = approved_scope(plan, account, workspace)
    if not scope:
        return {"state": "partial" if plan.get("plan") else "no_plan"}
    assoc = plan["artifact_association"]
    members = assoc.get("members", {})
    rows = plan.get("workflow_assignments") or {}
    metaplan = members.get("metaplan")
    if not isinstance(metaplan, dict):
        return {"state": "partial"}
    try:
        host = facade._providers["host"]
        await read_current_member(host=host, facade=facade, files=context, root=root, member=metaplan,
                                  current=current, max_bytes=24 * 1024)
    except Exception:
        return {"state": "partial"}
    base = {"metaplanPath": metaplan["relative_path"]}
    qualified = []
    incomplete = False
    for name, row in rows.items():
        if row.get("taskRef", {}).get("sessionID") != engine_session:
            incomplete = True
            continue
        member = members.get("slice:" + name, {})
        try:
            record = assignment(plan, account=account, workspace=workspace, chat=chat,
                                slice_path=member.get("relative_path"), source=row["run"], task_ref=row["taskRef"])
        except (KeyError, ValueError, RecursionError):
            record = None
        if record != row:
            incomplete = True
            continue
        qualified.append((row, member, current_task(tasks, row)))
    if not qualified:
        return {**base, "state": "partial" if incomplete else "no_assignment"}
    checkpoint = plan.get("workflow_park") or {}
    active = [(row, member, task) for row, member, task in qualified
              if task is None or task.get("status") not in {"done", "abandoned"}]
    parked = [(row, member, task) for row, member, task in active if row["digest"] == checkpoint.get("assignmentDigest")]
    if not active:
        verified = {check["slice"]: [] for check in verification.get("items", [])}
        for check in verification.get("items", []):
            verified[check["slice"]].append(check)
        covered = all(task.get("status") == "done" and (
            not row["checks"] or len(verified.get(row["slice"], [])) == len(row["checks"])
            and all(check["state"] == "satisfied" for check in verified[row["slice"]]))
            for row, _, task in qualified)
        return {**base, "state": "complete" if covered and not incomplete else "partial"}
    if len(active) > 1 and not parked:
        return {**base, "state": "multiple_assignments"}
    row, member, task = (parked or active)[0]
    if task is None:
        return {**base, "state": "partial"}
    try:
        resource, _, _, _ = await read_current_member(host=host, facade=facade, files=context, root=root, member=member,
            current=current, max_bytes=24 * 1024)
    except Exception:
        return {**base, "state": "partial"}
    report = next((item for item in progress if item.get("sourceAvailable") and item.get("taskRef") ==
                   {key: value for key, value in row["taskRef"].items() if key != "kind"}
                   and item.get("rootOperationID") == row["run"]["rootOperationID"]
                   and item.get("actorID") == row["run"]["actorID"]
                   and item.get("executionRevision") == row["run"]["executionRevision"]), None)
    saved = checkpoint if parked else None
    return {**base, "state": "paused" if parked else "blocked" if task.get("status") == "blocked" else "current",
            "taskRef": row["taskRef"], "taskStatus": task.get("status"), "assignee": row["run"]["actorID"],
            "assignmentDigest": row["digest"], "slice": row["slice"], "sliceRef": resource["ref"],
            "objective": row["objective"], "criteria": row["criteria"],
            "checkpoint": saved, "checkpointRevision": saved["revision"] if saved else 0,
            "latestProgress": {"observedAt": report["observedAt"], "source": report.get("source")} if report else None,
            "verification": [item for item in verification.get("items", []) if item.get("taskRef") == row["taskRef"]],
            "partial": incomplete or coverage != "complete" or verification.get("truncated") is True}
