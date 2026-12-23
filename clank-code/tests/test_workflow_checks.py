import asyncio
import json
from types import SimpleNamespace

import pytest

from src.openclank import workflow_checks, workflow_decisions, workflow_delegation, workflow_resume
from src.openclank import workflow_memory_links, workflow_result_resolver


PATH = ".clanker/futures/ship/prove.md"
TASK = {"kind": "native-task", "sessionID": "engine", "taskID": "T1", "assignmentEventID": 1}
RUN = {"sessionID": "engine", "actorID": "worker", "rootOperationID": "root", "executionRevision": 2}
REVISION = {"kind": "hostFingerprint", "value": "sha256:" + "1" * 64 + ":8"}
CONTEXT = SimpleNamespace(owner_subject_id="account", owner_username="owner", workspace_id="space")
TASK_ROWS = {"T1": {"session_id": "engine", "owner": "worker", "assignment_event_id": 1}}


@pytest.fixture
def plan():
    manifest = {"objective": "Ship the reviewed change.", "slices": {"prove": {"criteria": {"systems": "Check macOS and Linux."},
                "checks": [{"id": "report", "kind": "required_output", "member": "concern:verification", "criterion": "systems"}]}}}
    scope = {"account_id": "account", "workspace_id": "space", "artifact_set_id": "set", "plan_revision": 1, "plan_digest": "digest"}
    members = {"metaplan": {"relative_path": ".clanker/futures/ship.md"},
               "slice:prove": {"relative_path": PATH, "revision": REVISION},
               "concern:verification": {"relative_path": ".clanker/robonotes/ship/verification.md", "revision": REVISION}}
    plan = {"plan": "# Ship\n\n```openclank-workflow-v1\n" + json.dumps(manifest) + "\n```",
            "revision": 1, "digest": "digest", "status": "approved", "approved_revision": 1, "approved_digest": "digest",
            "artifact_association": {**scope, "members": members}}
    plan["workflow_assignments"] = {"prove": workflow_checks.assignment(plan, account="account", workspace="space",
        chat="chat", slice_path=PATH, source=RUN, task_ref=TASK)}
    return plan


def test_manifest_is_explicit_and_binds_exact_scope(plan):
    assert workflow_checks.requirements({"plan": "# Old plan"}) == {}
    assert workflow_checks.requirements({"plan": "````md\n" + plan["plan"] + "\n````"}) == {}
    with pytest.raises(ValueError, match="ambiguous"):
        workflow_checks.requirements({"plan": plan["plan"] + "\n" + plan["plan"]})
    assert workflow_checks.assignment({**plan, "status": "revised"}, account="account", workspace="space",
        chat="chat", slice_path=PATH, source=RUN, task_ref=TASK) is None
    assert workflow_checks.assignment(plan, account="other", workspace="space",
        chat="chat", slice_path=PATH, source=RUN, task_ref=TASK) is None
    assert workflow_checks.assignment(plan, account="account", workspace="space",
        chat="chat", slice_path=PATH, source={**RUN, "rootOperationID": "new-root"}, task_ref=TASK)["digest"] \
        != plan["workflow_assignments"]["prove"]["digest"]


def test_output_needs_matching_run_and_current_receipt(monkeypatch, plan):
    async def current():
        return True

    async def read(**kwargs):
        return {"ref": "files-ref"}, REVISION, b"text", "/workspace/file"

    async def resolved(**kwargs):
        return {"resourceRef": "files-ref", "revision": REVISION}

    async def stat(*args, **kwargs):
        return SimpleNamespace(revision=REVISION)

    monkeypatch.setattr(workflow_memory_links, "read_current_member", read)
    monkeypatch.setattr(workflow_result_resolver, "resolve", resolved)
    monkeypatch.setattr(workflow_checks, "get_mimo_state", lambda *args, **kwargs: {"plan_state": plan})

    def observe(tasks=TASK_ROWS):
        return asyncio.run(workflow_checks.observe(plan=plan, owner="owner", account="account", workspace="space",
            chat="chat", repository=None, facade=SimpleNamespace(_providers={"host": SimpleNamespace(stat=stat)}),
            context=CONTEXT, root="/workspace", current=current, auth=None, session=None, tasks=tasks))["items"][0]

    plan["progress_contributions"] = [{"state": "committed"}]
    assert observe()["state"] == "missing"
    output = {"account": "account", "planRevision": 1, "planDigest": "digest", "artifactSetID": "set",
              "sessionID": "engine", "rootOperationID": "unrelated-job", "name": "verification", "revision": REVISION}
    plan["workflow_outputs"] = {"concern:verification": output}
    assert observe()["state"] == "stale"
    output["rootOperationID"] = "root"
    assert observe()["state"] == "satisfied"
    assert observe({"T1": {**TASK_ROWS["T1"], "assignment_event_id": 2}})["state"] == "unknown"
    plan["artifact_association"]["members"]["concern:verification"]["revision"] = None
    assert observe()["state"] == "stale"


def test_shared_reservation_does_not_reset_for_siblings(monkeypatch, plan):
    binding = SimpleNamespace(owner="owner", account="account", workspace_id="space", chat="chat")
    durable = plan

    def mutate(chat, owner, apply, *, current_authority):
        nonlocal durable
        assert current_authority()
        durable = apply(durable)

    monkeypatch.setattr(workflow_delegation, "mutate_plan_state", mutate)
    monkeypatch.setattr(workflow_delegation.time, "time", lambda: 1)
    scope = workflow_checks.approved_scope(plan, "account", "space")
    configured = (1000, {"maxDescendants": 1, "maxElapsedSeconds": 15})
    off = (1000, {"maxDescendants": None, "maxElapsedSeconds": None})
    first = SimpleNamespace(receipt_id="first")
    assert workflow_delegation.reservation(binding, identity=RUN, receipt=first, approved=scope,
        start=off, current=lambda: True) is None
    assert workflow_delegation.reservation(binding, identity=RUN, receipt=first, approved=scope,
        start=configured, current=lambda: True) == ("first", 16000)
    with pytest.raises(workflow_delegation.AdmissionError, match="already reserved"):
        workflow_delegation.reservation(binding, identity=RUN, receipt=first, approved=scope,
            start=configured, current=lambda: True)
    with pytest.raises(workflow_delegation.AdmissionError, match="descendant limit"):
        workflow_delegation.reservation(binding, identity={**RUN, "actorID": "sibling"},
            receipt=SimpleNamespace(receipt_id="other"), approved=scope, start=configured, current=lambda: True)
    workflow_delegation.confirm(binding, identity=RUN, operation="first", approved=scope, current=lambda: True)
    assert durable["workflow_roots"]["root"]["operations"]["first"]["state"] == "started"


def test_deferral_retains_human_markdown_and_reconciles_retry(plan):
    existing = "# Team notes\n\nLinux verification passed.\n"
    operation = "workflowop_" + "a" * 64
    event = {"slice": "prove", "criterion": "systems", "kind": "deferral", "change": "Run macOS separately",
             "reason": "The Mac was offline", "followUpTaskID": "T2", "supersedes": None, "reconstructed": False}
    kwargs = dict(plan=plan, context=CONTEXT, chat="chat", identity={**RUN, "actorID": "main"}, operation=operation,
                  tasks={**TASK_ROWS, "T2": {"status": "open"}}, coverage="complete")
    changed = workflow_decisions.append(existing, payload=json.dumps(event), **kwargs)
    assert changed.startswith(existing)
    assert workflow_decisions.records(changed)[operation]["mode"] == "manual_report"
    assert workflow_decisions.append(changed, payload=json.dumps(event), **kwargs) == changed
    with pytest.raises(ValueError, match="operation changed"):
        workflow_decisions.append(changed, payload=json.dumps({**event, "reason": "Changed"}), **kwargs)
    with pytest.raises(ValueError, match="existing open task"):
        workflow_decisions.append(existing, payload=json.dumps({**event, "followUpTaskID": None}), **kwargs)


def test_native_task_history_uses_the_scoped_worker_roster():
    async def actor_input(chat, **options):
        assert chat == "chat" and options["owner"] == "owner"
        assert options["action"] == "LIST_WORKERS" and options["current"]()
        return {"tasks": [{"id": "T1", **TASK_ROWS["T1"]}], "tasksPartial": True}

    supervisor = SimpleNamespace(backend_name="rust", actor_input=actor_input)
    args = {"owner": "owner", "chat": "chat", "current": lambda: True}
    rows, coverage = asyncio.run(workflow_decisions.task_page(supervisor, engine_session="engine", **args))
    assert rows["T1"]["assignment_event_id"] == 1 and coverage == "partial"
    assert asyncio.run(workflow_decisions.task_page(supervisor, engine_session="other", **args)) == ({}, "unavailable")


def test_park_compares_assignment_and_plan_cas(monkeypatch, plan):
    authority = lambda: True
    expected = plan["workflow_assignments"]["prove"]["digest"]
    selected = {"assignmentDigest": expected, "checkpointRevision": 0}
    body = {"assignmentDigest": expected, "checkpointRevision": 0, "completed": "Linux",
            "unfinished": "macOS", "location": "proving slice", "nextAction": "Wait for Mac"}
    def mutate(chat, owner, apply, *, current_authority):
        assert current_authority is authority
        assert apply(plan)["workflow_park"]["assignmentDigest"] == expected
    monkeypatch.setattr(workflow_resume, "mutate_plan_state", mutate)
    args = dict(owner="owner", account="account", workspace="space", chat="chat", body=body, selected=selected, current=authority)
    assert workflow_resume.park(plan=plan, **args)["revision"] == 1
    with pytest.raises(ValueError, match="Plan changed"):
        workflow_resume.park(plan={**plan, "revision": 2}, **args)


def test_concurrent_siblings_cannot_both_take_the_last_durable_slot(tmp_path, monkeypatch, plan):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from core.database import Base, Session
    from src.openclank import transcript_projection

    engine = create_engine(f"sqlite:///{tmp_path / 'workflow-root.db'}")
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(transcript_projection, "SessionLocal", sessions)
    with sessions.begin() as db:
        db.add(Session(id="chat", name="Workflow", endpoint_url="http://example.test",
                       model="test", owner="owner", mimo_state={"plan_state": plan}))
    binding = SimpleNamespace(owner="owner", account="account", workspace_id="space", chat="chat")
    scope = workflow_checks.approved_scope(plan, "account", "space")
    configured = (1000, {"maxDescendants": 1, "maxElapsedSeconds": None})
    concurrent = Barrier(2)

    def reserve(actor):
        concurrent.wait(timeout=5)
        try:
            return workflow_delegation.reservation(binding, identity={**RUN, "actorID": actor},
                receipt=SimpleNamespace(receipt_id=actor), approved=scope, start=configured, current=lambda: True)
        except (workflow_delegation.AdmissionError, RuntimeError):
            return None

    with ThreadPoolExecutor(2) as threads:
        results = list(threads.map(reserve, ["left", "right"]))
    assert sum(result is not None for result in results) == 1
    persisted = transcript_projection.get_mimo_state("chat", owner="owner")["plan_state"]
    row = persisted["workflow_roots"]["root"]
    assert len(row["operations"]) == 1
    with pytest.raises(workflow_delegation.AdmissionError, match="descendant limit"):
        workflow_delegation.reservation(binding, identity=RUN, receipt=SimpleNamespace(receipt_id="recovered"),
            approved=scope, start=configured, current=lambda: True)
