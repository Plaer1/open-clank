"""Observed uses stay revision-exact and pause only owner selection."""

import pytest

from services.memory import skill_observations as observations
from services.memory.skills import SkillsManager
from src.openclank.native_installed_skills import NativeInstalledSkills


def _publish(manager, skill_id, owner):
    manager.set_necessity(skill_id, True, owner=owner)
    manager.set_audit(skill_id, "pass", worker_model="fixture", owner=owner,
                      results={"verdict": "pass", "confidence": 0.96, "issues": []})
    ready = manager.publish_readiness(skill_id, owner)
    assert manager.publish_skill(skill_id, owner, expected_revision=ready["revision"],
                                 expected_hash=ready["content_hash"], publisher=f"user:{owner}")
    return ready


def _installed(root, owner):
    return NativeInstalledSkills(str(root), owner, "", observation_scope={
        "account_id": f"account-{owner}", "chat_id": f"chat-{owner}", "root_id": "root", "engine_id": "engine",
    })


def _load(installed, call):
    [item] = installed.execute("list", {}, call_id=call, current=lambda: True)["items"]
    args = {key: item[key] for key in ("name", "skillID", "revision", "contentHash")}
    return installed.execute("load", {**args, "explicit": False}, call_id=call, current=lambda: True)["skillUse"]["observationRef"]


def _rate(manager, skill_id, ref, call, grade, expected=0):
    return observations.observed_rating(manager, "alice", "account-alice", skill_id,
                                        "chat-alice", call, ref, grade, expected)


def test_observation_rated_against_historical_body(tmp_path, monkeypatch):
    manager = SkillsManager(str(tmp_path))
    monkeypatch.setattr(observations, "visible_invocation", lambda owner, account, source: True)
    skill_id = manager.add_skill(name="example", description="Example", procedure=["Before"], owner="alice")["skill_id"]
    first = _publish(manager, skill_id, "alice")
    ref = _load(_installed(tmp_path, "alice"), "call-one")
    assert manager.update_skill(skill_id, {"name": "renamed-example", "procedure": ["After"]}, owner="alice")
    replacement = _publish(manager, skill_id, "alice")
    assert first["revision"] != replacement["revision"]
    result = _rate(manager, skill_id, ref, "call-one", "success")
    assert result == {"revision": first["revision"], "signal": "success", "rating_revision": 1}
    assert _rate(manager, skill_id, ref, "call-one", "success") == result
    with pytest.raises(ValueError):
        _rate(manager, skill_id, ref, "call-one", "failure")
    with pytest.raises(LookupError):
        _rate(manager, skill_id, ref, "another-call", "failure", 1)
    with pytest.raises(LookupError):
        observations.observed_rating(manager, "alice", "wrong-account", skill_id, "chat-alice", "call-one", ref)
    manager.record_failure(skill_id, "alice")
    summary = observations.comparison(manager, "alice", "account-alice", skill_id)
    rated = {item["revision"]: item["counts"] for item in summary["revisions"]}
    assert rated[first["revision"]]["success"] == 1
    assert rated[replacement["revision"]]["success"] == rated[replacement["revision"]]["failure"] == 0
    assert summary["unattributed"] == {"failure": 1}
    assert manager.delete_skill(skill_id, owner="alice")
    with pytest.raises(LookupError):
        _rate(manager, skill_id, ref, "call-one", "failure", 1)


def test_pause_owner_and_revision_only_and_restore_resets_window(tmp_path, monkeypatch):
    manager = SkillsManager(str(tmp_path))
    monkeypatch.setattr(observations, "visible_invocation", lambda owner, account, source: True)
    skill_id = manager.add_skill(name="example", description="Example", procedure=["Alice"], owner="alice")["skill_id"]
    bob_id = manager.add_skill(name="example", description="Example", procedure=["Bob"], owner="bob")["skill_id"]
    _publish(manager, bob_id, "bob")
    revision = _publish(manager, skill_id, "alice")
    args = (manager, "alice", "account-alice", skill_id, revision["revision"], revision["content_hash"])
    assert observations.set_policy(*args, "enroll")["enabled"]
    installed = _installed(tmp_path, "alice")
    for i in range(10):
        call = f"call-{i}"
        ref = _load(installed, call)
        grade = "failure" if i < 8 else "success"
        result = _rate(manager, skill_id, ref, call, grade)
        assert bool(result.get("paused")) is (i == 9)
        assert "paused" not in _rate(manager, skill_id, ref, call, grade)
    assert not manager.index_for(owner="alice")
    assert manager.index_for(owner="bob")[0]["skill_id"] == bob_id
    assert manager.read_published_skill_md(skill_id, "alice") is None
    assert installed.sources_current()
    reloaded = SkillsManager(str(tmp_path))
    assert not reloaded.index_for(owner="alice")
    assert observations.comparison(reloaded, "alice", "account-alice", skill_id)["policy"]["paused"]["failures"] == 8
    _rate(manager, skill_id, ref, call, "correction", 1)
    assert not reloaded.index_for(owner="alice")
    observations.set_policy(*args, "restore")
    assert reloaded.index_for(owner="alice")[0]["skill_id"] == skill_id
    next_ref = _load(installed, "new-call")
    _rate(manager, skill_id, next_ref, "new-call", "failure")
    assert reloaded.index_for(owner="alice")


@pytest.mark.asyncio
async def test_o08_presents_one_skill_observation_only_for_the_exact_output():
    import hashlib
    import json

    from src.openclank.native_o08_turn import NativeO08Turn

    policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": None, "disabledTools": [], "hiddenTools": []}

    async def fresh(_):
        return policy

    turn = NativeO08Turn(session_id="s", root="r", revision=1, current=lambda: True, initial_policy=policy,
                         resolve_policy=fresh, tool_limit=4, known_tools={"skill"}, registry_revision="a" * 64)
    for call, exact in (("one", False), ("two", True)):
        identity = {**turn.identity, "toolName": "skill", "toolCallID": call}
        admitted = await turn.handle("admit", json.dumps({
            **identity, "kind": "tool", "argumentsSHA256": hashlib.sha256(b"{}").hexdigest(),
        }))
        digest = hashlib.sha256(call.encode()).hexdigest()
        observation = {"bodySHA256": digest, "observationRef": "a" * 48, "callID": call}
        turn.capture_installed_skill_observation(call, admitted["receiptID"], observation)
        payload = {**identity, "receiptID": admitted["receiptID"], "status": "completed",
                   "outputSHA256": digest if exact else "0" * 64}
        assert (await turn.handle("settle", json.dumps(payload)))["accepted"]
    assert len(turn.workflow_results) == 1
    assert turn.workflow_changed.is_set()
    result = turn.workflow_results[0]
    assert result["id"] == "two"
    assert result["data"]["rawOutput"]["metadata"]["skillUse"] == observation


def test_visible_receipt_requires_original_completed_assistant_call(tmp_path, monkeypatch):
    import hashlib
    import json

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from core import database

    engine = create_engine(f"sqlite:///{tmp_path / 'chat.db'}")
    database.Session.__table__.create(engine)
    database.ChatMessage.__table__.create(engine)
    factory = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", factory)
    ref = "a" * 48
    source = {"call_id": "call", "observation_ref": ref, "chat_id": "chat", "engine_id": "engine", "root_id": "root",
              "skill_id": "skill", "revision": 1}
    use = {"version": 1, "origin": "installed", "observationRef": ref, "callID": "call", "chatID": "chat",
           "skillID": "skill", "revision": 1}
    assistant = "assistant answer"
    prompt = "Task example"
    state = {
        "native_text_v1": {"binding": {"engine_session_id": "engine"}, "turns": {"root": {
            "state": "terminal_observed", "terminal": {"status": "completed"}, "account_id": "account",
            "workspace_id": "", "engine_session_id": "engine",
            "host_text": {"user_id": "root", "assistant_id": "reply",
                          "user_sha256": hashlib.sha256(prompt.encode()).hexdigest(),
                          "assistant_sha256": hashlib.sha256(assistant.encode()).hexdigest()},
        }}},
        "native_browser_v1": {"root": {"account": "account", "assistant_id": "reply", "status": "done"}},
    }
    with factory() as db:
        db.add(database.Session(id="chat", name="Trial chat", endpoint_url="openclank://engine", model="fixture",
                                owner="alice", archived=False, mimo_state=state))
        db.add(database.ChatMessage(id="root", session_id="chat", role="user", content=prompt))
        db.add(database.ChatMessage(id="reply", session_id="chat", role="assistant", content=assistant,
                                    meta_data=json.dumps({"tool_events": [{"id": "call", "tool": "skill", "exit_code": 0,
                                        "structured": {"rawOutput": {"metadata": {"skillUse": use}}}}]})))
        db.commit()
    assert observations.visible_invocation("alice", "account", source)
    assert not observations.visible_invocation("bob", "account", source)
    assert not observations.visible_invocation("alice", "wrong", source)
    assert not observations.visible_invocation("alice", "account", {**source, "observation_ref": "b" * 48})
    with factory() as db:
        chat = db.query(database.Session).filter_by(id="chat").one()
        chat.mimo_state = {**state, "history_operation": {"hidden_message_ids": ["reply"]}}
        db.commit()
    assert not observations.visible_invocation("alice", "account", source)
