"""Explicit trial identity, terminal evidence and cancellation."""
import asyncio
import uuid
from types import SimpleNamespace

import pytest

from services.memory import skill_trials as trials
from services.memory.skill_lifecycle import save_state
from services.memory.skill_observations import exact_skill
from services.memory.skills import SkillsManager


@pytest.fixture
def subject(tmp_path):
    manager = SkillsManager(str(tmp_path))
    owner, account = "alice", "account-a"
    entry = manager.add_skill(name="test-example", description="Trial example", owner=owner,
                              procedure=["Return the field name"])
    route = SimpleNamespace(model_route_id="route", connection_id="connection", provider_model_id="model",
                            provider_grant_id=None, catalog_revision=3, option_route_id="route-options", family_id="anthropic", billing_lane="metered_api")
    request = SimpleNamespace(
        revision=entry["revision"], content_hash=entry["content_hash"], example="Use the fixture",
        checklist=["Return the field name"], fixture="name: example", fixture_name="example.txt", request_id=uuid.uuid4(),
    )
    return manager, owner, account, entry["skill_id"], request, route


def test_frozen_trial_does_not_reuse_changed_fixture(subject):
    manager, owner, account, skill_id, request, route = subject
    row, messages = trials.prepare(*subject)
    assert row["state"] == "prepared" and row["inputs"]["tools"] == []
    assert row["inputs"]["fixture_manifest"][0]["name"] == request.fixture_name
    assert request.fixture in messages[1]["content"]
    retry, payload = trials.prepare(*subject)
    assert retry["run_id"] == row["run_id"] and payload is None
    with pytest.raises(LookupError):
        trials.status(manager, owner, "wrong-account", skill_id, row["run_id"])
    request.fixture = "name: changed"
    with pytest.raises(ValueError, match="identity changed"):
        trials.prepare(*subject)
    request.request_id = uuid.uuid4()
    changed, _ = trials.prepare(*subject)
    assert changed["run_id"] != row["run_id"]
    assert changed["inputs"]["fixture_manifest"] != row["inputs"]["fixture_manifest"]


def test_restart_after_dispatch_blocks_repeat_and_corrupt_terminal(subject, monkeypatch):
    manager, owner, account, skill_id, request, _ = subject
    row, _ = trials.prepare(*subject)
    ref = row["run_id"]
    trial_args = manager, owner, account, skill_id, ref
    trials._transition(*trial_args, {"prepared"}, "admitted")
    trials._transition(*trial_args, {"admitted"}, "running")
    assert trials.status(*trial_args)["state"] == "unknown"
    monkeypatch.setattr(trials, "_operation", lambda *args: (
        SimpleNamespace(recover_prepared=lambda *args, **kwargs: {"state": "unknown"}), None,
    ))
    retried, messages = trials.prepare(*subject)
    assert retried["state"] == "unknown" and messages is None
    request.request_id = uuid.uuid4()
    with pytest.raises(ValueError, match="unknown outcome"):
        trials.prepare(*subject)
    with exact_skill(manager, owner, skill_id) as (path, _, lifecycle):
        lifecycle["explicit_trials"][ref]["state"] = "completed"
        save_state(path, lifecycle)
    with pytest.raises(LookupError, match="evidence unavailable"):
        trials.status(*trial_args)


def test_failed_completion_cannot_promote_output(subject):
    row, _ = trials.prepare(*subject)
    result = SimpleNamespace(root_operation_id=row["run_id"], state="failed", commit_reason=None,
                             model_route_id="route", connection_id="connection", usage={},
                             output={"text": "output from failed operation"})
    state, _, evidence = trials._result(row, result)
    assert state == "failed" and "output" not in evidence


@pytest.mark.asyncio
async def test_stop_fences_the_original_call(subject, monkeypatch):
    manager, owner, account, skill_id, _, _ = subject
    row, messages = trials.prepare(*subject)
    entered = asyncio.Event()
    cancelled = asyncio.Event()

    async def execute(_):
        entered.set()
        try:
            await asyncio.Future()
        finally:
            cancelled.set()

    async def live(*_):
        return True

    async def run(context, action):
        await action(context)

    monkeypatch.setattr(trials, "_operation", lambda *args: (SimpleNamespace(execute_prepared=execute), None))
    auth = SimpleNamespace(account_id=lambda who: account, username_for_account_id=lambda who: owner)
    trials.start(manager, owner, (account, auth, SimpleNamespace(is_live=live), None), skill_id,
                 row["run_id"], messages, run_in_admission=run)
    await asyncio.wait_for(entered.wait(), timeout=2)
    stopped = await trials.stop(manager, owner, account, skill_id, row["run_id"])
    assert cancelled.is_set()
    assert stopped["state"] == "unknown" and "unresolved" in stopped["reason"]


def test_reconcile_recovers_the_exact_original_without_dispatch(subject, monkeypatch):
    manager, owner, account, skill_id, _, _ = subject
    row, messages = trials.prepare(*subject)
    identity = manager, owner, account, skill_id, row["run_id"]
    trials._transition(*identity, {"prepared"}, "admitted")
    trials._transition(*identity, {"admitted"}, "running")
    result = SimpleNamespace(root_operation_id=row["run_id"], state="complete", commit_reason=None,
                             model_route_id="route", connection_id="connection", usage={"outputTokens": 12},
                             output={"text": "field name"})
    recovered_calls = []
    prepared_marker = object()

    def recover(prepared, *, authenticated_owner):
        assert prepared is prepared_marker and authenticated_owner == owner
        recovered_calls.append(prepared)
        return {"state": "terminal", "result": result}

    def operation(actual_owner, record, supplied):
        assert actual_owner == owner and record["attempt_id"] == row["attempt_id"] and supplied == messages
        return SimpleNamespace(recover_prepared=recover), prepared_marker

    monkeypatch.setattr(trials, "_operation", operation)
    recovered, outgoing = trials.prepare(*subject, reconcile_ref=row["run_id"])
    assert len(recovered_calls) == 1 and outgoing is None
    assert recovered["state"] == "completed" and recovered["output"] == "field name"
    assert recovered["attempt_id"] == row["attempt_id"]
    assert trials.status(*identity)["verification"]["state"] == "satisfied"
    reused, outgoing = trials.prepare(*subject)
    assert reused == recovered and outgoing is None and len(recovered_calls) == 1
