"""Approved requirements and advisory checks for a scoped workflow assignment."""
from __future__ import annotations

import asyncio
import json
import re

from src.openclank.transcript_projection import get_mimo_state, mutate_plan_state
from src.openclank.workflow_contributions import _digest, _task
from src.plan_approval import workflow_member_path

_MAX_SLICES = 24
_MAX_ITEMS = 12
_ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
PRIVATE_PLAN_FIELDS = frozenset({"workflow_assignments", "workflow_outputs", "workflow_roots", "workflow_park"})


def public_plan(plan):
    """The scoped workflow observer owns disclosure of its private fields."""
    return {key: value for key, value in plan.items() if key not in PRIVATE_PLAN_FIELDS}


def _id(value):
    return isinstance(value, str) and len(value) <= 60 and _ID.fullmatch(value)


def _text(value, limit):
    return isinstance(value, str) and 0 < len(value.encode("utf-8")) <= limit and bool(value.strip()) and "\0" not in value


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate workflow requirement property")
    return result


def requirements(plan):
    """Return requirements from an explicitly approved Markdown block."""
    text = plan.get("plan")
    if not isinstance(text, str) or len(text) > 8192:
        return {}
    from src.plan_files import _FENCE

    fence = ""
    selected = None
    blocks = []
    for line in text.splitlines():
        marker = _FENCE.match(line)
        if fence:
            if marker and marker[1][0] == fence[0] and len(marker[1]) >= len(fence) and not marker[2].strip():
                if selected is not None:
                    blocks.append("\n".join(selected))
                selected = None
                fence = ""
            elif selected is not None:
                selected.append(line)
        elif marker:
            fence = marker[1]
            if marker[2].strip() == "openclank-workflow-v1":
                selected = []
    if not blocks and selected is None:
        return {}
    if selected is not None or len(blocks) != 1:
        raise ValueError("ambiguous workflow requirements")
    spec = json.loads(blocks[0], object_pairs_hook=_unique)
    if not isinstance(spec, dict) or set(spec) != {"objective", "slices"} or not _text(spec["objective"], 2048):
        raise ValueError("invalid workflow objective")
    slices = spec["slices"]
    if not isinstance(slices, dict) or not 0 < len(slices) <= _MAX_SLICES:
        raise ValueError("invalid workflow slices")
    output_members = set()
    result = {}
    for name, entry in slices.items():
        if not _id(name) or not isinstance(entry, dict) or set(entry) != {"criteria", "checks"}:
            raise ValueError("invalid workflow slice")
        criteria, checks = entry["criteria"], entry["checks"]
        if (not isinstance(criteria, dict) or not 0 < len(criteria) <= _MAX_ITEMS
                or any(not _id(key) or not _text(value, 1024) for key, value in criteria.items())
                or not isinstance(checks, list) or len(checks) > _MAX_ITEMS):
            raise ValueError("invalid workflow criteria")
        ids = set()
        for check in checks:
            if (not isinstance(check, dict) or set(check) != {"id", "kind", "criterion", "member"}
                    or not _id(check["id"]) or check["id"] in ids or check["kind"] != "required_output"
                    or not _id(check["criterion"]) or check["criterion"] not in criteria
                    or not isinstance(check["member"], str) or not check["member"].startswith("concern:")
                    or not _id(check["member"][len("concern:"):]) or check["member"] in output_members):
                raise ValueError("invalid or duplicate workflow output check")
            ids.add(check["id"])
            output_members.add(check["member"])
        result[name] = {"objective": spec["objective"], "criteria": criteria, "checks": checks}
    return result


def approved_scope(plan, account, workspace):
    association = plan.get("artifact_association") or {}
    revision, digest = plan.get("revision"), plan.get("digest")
    if (plan.get("status") != "approved" or plan.get("plan_files_pending")
            or plan.get("slice_coverage") == "unavailable" or type(revision) is not int
            or not digest or plan.get("approved_revision") != revision or plan.get("approved_digest") != digest
            or not isinstance(association, dict) or association.get("account_id") != account
            or association.get("workspace_id") != workspace or association.get("plan_revision") != revision
            or association.get("plan_digest") != digest or not association.get("artifact_set_id")):
        return None
    return {"version": 1, "account": account, "workspace": workspace, "planRevision": revision,
            "planDigest": digest, "artifactSetID": association["artifact_set_id"]}


def current_task(tasks, record):
    ref = record["taskRef"]
    task = tasks.get(ref["taskID"])
    if (task and task.get("session_id") == ref["sessionID"] and task.get("owner") == record["run"]["actorID"]
            and task.get("assignment_event_id") == ref["assignmentEventID"]):
        return task
    return None


def assignment(plan, *, account, workspace, chat, slice_path, source, task_ref):
    """Bind approved instructions to the current artifact set and actual task event."""
    scope = approved_scope(plan, account, workspace)
    if scope is None:
        return None
    entries = requirements(plan)
    if not entries:
        return None
    name = slice_path.rsplit("/", 1)[-1].removesuffix(".md") if isinstance(slice_path, str) else ""
    entry = entries.get(name)
    members = plan["artifact_association"]["members"]
    meta_path = members["metaplan"]["relative_path"]
    member = members.get("slice:" + name)
    if (entry is None or not isinstance(member, dict) or member.get("relative_path") != slice_path
            or slice_path != workflow_member_path(meta_path, "slice", name)
            or member.get("pending_write") is not None):
        raise ValueError("approved workflow slice unavailable")
    record = {**scope, "hostChatID": chat, "slice": name, "sliceRevision": member["revision"],
              "run": {key: source[key] for key in ("sessionID", "rootOperationID", "actorID", "executionRevision")},
              "taskRef": _task(task_ref, source), **entry}
    return {**record, "digest": _digest(record)}


def remember_assignment(*, owner, record, current):
    """Store the current assignment for its slice under the original Host fence."""
    def apply(plan):
        entry = assignment(plan, account=record["account"], workspace=record["workspace"],
                           chat=record["hostChatID"], slice_path=plan["artifact_association"]["members"]["slice:" + record["slice"]]["relative_path"],
                           source=record["run"], task_ref=record["taskRef"])
        if entry != record:
            raise ValueError("approved workflow assignment changed")
        old = dict(plan.get("workflow_assignments", {}))
        if old.get(record["slice"]) == record:
            return plan
        prior = old.get(record["slice"])
        if prior and prior.get("planRevision") == record["planRevision"]:
            previous_event = prior["taskRef"]["assignmentEventID"]
            event = record["taskRef"]["assignmentEventID"]
            same_assignment_resumed = (prior["taskRef"] == record["taskRef"]
                and prior["run"]["actorID"] == record["run"]["actorID"]
                and prior["run"]["executionRevision"] < record["run"]["executionRevision"])
            if previous_event > event or previous_event == event and not same_assignment_resumed:
                raise ValueError("workflow assignment was replaced")
        old[record["slice"]] = record
        if len(old) > _MAX_SLICES:
            raise ValueError("workflow assignment limit reached")
        return {**plan, "workflow_assignments": old}

    mutate_plan_state(record["hostChatID"], owner, apply, current_authority=current)


def remember_output(*, owner, workspace, selector, current):
    """Remember a completed native artifact write so the observer can re-prove it."""
    key = f'{selector["role"]}:{selector["name"]}'

    def apply(plan):
        scope = approved_scope(plan, selector["account"], workspace)
        if (scope is None or any(scope[field] != selector[field] for field in ("planRevision", "planDigest", "artifactSetID"))
                or not any(check["member"] == key for value in requirements(plan).values() for check in value["checks"])):
            return plan
        member = plan["artifact_association"]["members"].get(key, {})
        if member.get("revision") != selector["revision"] or member.get("pending_write") is not None:
            return plan
        outputs = dict(plan.get("workflow_outputs", {}))
        if outputs.get(key) == selector:
            return plan
        outputs[key] = selector
        return {**plan, "workflow_outputs": outputs}

    mutate_plan_state(selector["chat"], owner, apply, current_authority=current)


async def observe(*, plan, owner, account, workspace, chat, repository, context, facade, root, current, auth, session, tasks):
    """Revalidate bounded output identity. Ordinary task completion stays independent."""
    from src.openclank.workflow_memory_links import read_current_member
    from src.openclank.workflow_result_resolver import resolve
    from src.openclank.files_host_provider import _origin
    from pathlib import Path

    answer = {"version": 1, "enforcement": "advisory", "status": "unconfigured", "items": []}
    try:
        entries = requirements(plan)
    except (ValueError, UnicodeError, RecursionError):
        return {**answer, "status": "unavailable"}
    if not entries:
        return answer
    scope = approved_scope(plan, account, workspace)
    if scope is None:
        return {**answer, "status": "unavailable"}
    members = plan["artifact_association"]["members"]
    host = facade._providers.get("host")
    if host is None:
        return {**answer, "status": "unavailable"}
    try:
        await read_current_member(host=host, facade=facade, files=context, root=root, member=members["metaplan"],
                                  current=current, max_bytes=24 * 1024)
    except Exception:
        return {**answer, "status": "unavailable"}
    answer["status"] = "current"
    assignments = plan.get("workflow_assignments") or {}
    outputs = plan.get("workflow_outputs") or {}
    count = 0
    for name, entry in entries.items():
        current_assignment = assignments.get(name)
        assigned = isinstance(current_assignment, dict) and all(current_assignment.get(key) == value for key, value in scope.items())
        valid_slice = False
        if assigned and entry["checks"] and count < 20:
            try:
                verified = assignment(plan, account=account, workspace=workspace, chat=chat,
                                      slice_path=members["slice:" + name]["relative_path"], source=current_assignment["run"],
                                      task_ref=current_assignment["taskRef"])
                if verified != current_assignment:
                    raise ValueError("assignment changed")
                await read_current_member(host=host, facade=facade, files=context, root=root, member=members["slice:" + name],
                                          current=current, max_bytes=16 * 1024)
                valid_slice = True
            except Exception:
                pass
        for check in entry["checks"]:
            count += 1
            if count > 20:
                answer["truncated"] = True
                break
            item = {"slice": name, "checkID": check["id"], "kind": check["kind"],
                    "criterionID": check["criterion"], "state": "unknown", "reason": "assignment_unavailable"}
            answer["items"].append(item)
            if not assigned:
                continue
            item["taskRef"] = current_assignment["taskRef"]
            if current_task(tasks, current_assignment) is None:
                item.update(state="unknown", reason="task_assignment_unavailable")
                continue
            if not valid_slice:
                item.update(state="stale", reason="assignment_changed")
                continue
            member = members.get(check["member"])
            output = outputs.get(check["member"])
            if not isinstance(member, dict) or not isinstance(output, dict):
                item.update(state="missing", reason="output_not_recorded")
                continue
            if any(output.get(key) != value for key, value in scope.items() if key not in {"workspace", "version"}) or any(
                    output.get(key) != current_assignment["run"][key] for key in ("sessionID", "rootOperationID")):
                item.update(state="stale", reason="output_scope_changed")
                continue
            if member.get("revision") != output.get("revision"):
                item.update(state="stale", reason="output_changed")
                continue
            expected_path = workflow_member_path(members["metaplan"]["relative_path"], "concern", output["name"])
            if member.get("relative_path") != expected_path:
                item.update(state="failed", reason="output_member_mismatch")
                continue
            try:
                live = await host.stat(context, origin_id=_origin(str(Path(root) / expected_path)))
            except Exception:
                item.update(state="unknown", reason="output_unavailable")
                continue
            if live.revision != output["revision"]:
                item.update(state="stale", reason="output_changed")
                continue
            proved = await resolve(selector=output, account=account, owner=owner, repository=repository, facade=facade,
                                   auth=auth, session=session, current=current)
            if proved is None:
                item.update(state="unknown", reason="output_unavailable")
                continue
            item.update(state="satisfied", reason="matching_output", evidence=proved)
    latest = (await asyncio.to_thread(get_mimo_state, chat, owner=owner)).get("plan_state")
    if not await current() or latest != plan:
        return {**answer, "status": "unavailable", "items": []}
    return answer
