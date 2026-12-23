"""Reservations for a planned native delegation tree."""
from __future__ import annotations

import time

from src.openclank.transcript_projection import mutate_plan_state
from src.openclank.workflow_checks import approved_scope, current_task

_LIMITS = {"maxDescendants": (1, 63), "maxElapsedSeconds": (15, 86400)}


class AdmissionError(ValueError):
    """A safe reason returned by the managed actor admission."""
    pass


def limits(value):
    if not isinstance(value, dict) or set(value) != _LIMITS.keys():
        raise ValueError("Expected maxDescendants and maxElapsedSeconds")
    for key, (minimum, maximum) in _LIMITS.items():
        setting = value[key]
        if setting is not None and (type(setting) is not int or not minimum <= setting <= maximum):
            raise ValueError(f"{key} must be between {minimum} and {maximum}")
    return dict(value)


def preferences(owner, account):
    from routes.prefs_routes import _load_for_user
    saved = _load_for_user(owner).get("planned_workflow_limits")
    if isinstance(saved, dict) and saved.get("account") == account:
        return limits(saved.get("limits"))
    return dict.fromkeys(_LIMITS)


def snapshot(binding):
    """Capture account preferences and time when the root turn starts."""
    if binding is None:
        return None
    try:
        return int(time.time() * 1000), preferences(binding.owner, binding.account)
    except (OSError, RuntimeError, ValueError):
        # The missing preference snapshot is recoverable only in a new root turn.
        return None


def _root_scope(plan, binding, approved):
    if approved_scope(plan, binding.account, binding.workspace_id) != approved:
        raise AdmissionError("Approved plan changed")


def reservation(binding, *, identity, receipt, approved, start, current):
    """Reserve exactly once before dispatch when a limit is enabled."""
    if start is None:
        raise AdmissionError("Planned workflow limits unavailable")
    started, settings = start
    count, elapsed = (settings[name] for name in _LIMITS)
    if count is None and elapsed is None:
        return None
    root = identity["rootOperationID"]
    deadline = started + elapsed * 1000 if elapsed else None
    operation = receipt.receipt_id
    now = int(time.time() * 1000)

    def apply(plan):
        _root_scope(plan, binding, approved)
        roots = dict(plan.get("workflow_roots") or {})
        row = roots.get(root)
        if row is None:
            row = {"startedAt": started, "deadline": deadline, "limit": count,
                   "scope": approved, "sessionID": identity["sessionID"], "operations": {}}
        if (row["scope"] != approved or row["sessionID"] != identity["sessionID"]
                or row["startedAt"] != started or row["limit"] != count or row["deadline"] != deadline):
            raise AdmissionError("Planned root generation changed")
        if deadline is not None and now >= deadline:
            raise AdmissionError("Planned workflow time limit reached")
        operations = dict(row["operations"])
        if operation in operations:
            raise AdmissionError("Planned dispatch was already reserved")
        if count is not None and len(operations) >= count:
            raise AdmissionError("Planned workflow descendant limit reached")
        operations[operation] = {"state": "reserved", "actorID": identity["actorID"],
                                 "executionRevision": identity["executionRevision"]}
        roots[root] = {**row, "operations": operations}
        return {**plan, "workflow_roots": roots}

    mutate_plan_state(binding.chat, binding.owner, apply, current_authority=current)
    return operation, deadline


def confirm(binding, *, identity, operation, approved, current):
    """Confirm only the currently admitted generation once the worker starts."""
    root = identity["rootOperationID"]

    def apply(plan):
        _root_scope(plan, binding, approved)
        roots = dict(plan.get("workflow_roots") or {})
        row = roots[root]
        operations = dict(row["operations"])
        prior = operations[operation]
        if prior["actorID"] != identity["actorID"] or prior["executionRevision"] != identity["executionRevision"]:
            raise AdmissionError("Planned dispatch changed")
        if prior["state"] == "started":
            return plan
        operations[operation] = {**prior, "state": "started"}
        roots[root] = {**row, "operations": operations}
        return {**plan, "workflow_roots": roots}

    mutate_plan_state(binding.chat, binding.owner, apply, current_authority=current)


def previous_assignment(binding, actor, session):
    """A reused actor cannot silently drop or rebind its earlier assignment."""
    from src.openclank.transcript_projection import get_mimo_state

    plan = get_mimo_state(binding.chat, owner=binding.owner).get("plan_state") or {}
    for row in (plan.get("workflow_assignments") or {}).values():
        run = row.get("run", {})
        if run.get("actorID") == actor and run.get("sessionID") == session:
            return row
    return None


def current_scope(binding, scope, record):
    """Fence later callbacks after approval or the inherited assignment changes."""
    from src.openclank.transcript_projection import get_mimo_state

    try:
        plan = get_mimo_state(binding.chat, owner=binding.owner).get("plan_state") or {}
        return (approved_scope(plan, binding.account, binding.workspace_id) == scope
                and (record is None or (plan.get("workflow_assignments") or {}).get(record["slice"]) == record))
    except (KeyError, RuntimeError, ValueError):
        return False


def status(plan, account, workspace, engine_session, tasks):
    """Expose only owner-qualified counters for current assignment generations."""
    scope = approved_scope(plan, account, workspace)
    if scope is None:
        return {"version": 1, "items": []}
    roots = plan.get("workflow_roots") or {}
    items = []
    for name, record in (plan.get("workflow_assignments") or {}).items():
        run = record.get("run", {})
        if (run.get("sessionID") != engine_session or any(record.get(key) != value for key, value in scope.items())
                or current_task(tasks, record) is None):
            continue
        root = roots.get(run.get("rootOperationID"))
        row = {"slice": name, "taskRef": record["taskRef"], "assignee": run["actorID"]}
        if root and root.get("scope") == scope:
            operations = root["operations"]
            row["limits"] = {"maxDescendants": root["limit"], "deadline": root["deadline"],
                             "reserved": len(operations), "started": sum(op["state"] == "started" for op in operations.values())}
        items.append(row)
    return {"version": 1, "items": items}
