import pytest
import json
from types import SimpleNamespace
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import src.plan_approval as plan_approval
import src.openclank.transcript_projection as projection
import core.database as database
from core.database import Base, Session


@pytest.mark.asyncio
async def test_native_plan_draft_reuses_the_browser_revision_and_approval(tmp_path, monkeypatch):
    from src.openclank.native_plan_draft import NativePlanDraft

    engine = create_engine(f"sqlite:///{tmp_path / 'native-plan.db'}")
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    monkeypatch.setattr(projection, "SessionLocal", sessions)
    with sessions.begin() as db:
        db.add(Session(id="chat", name="Plan", endpoint_url="http://example.test", model="model", owner="alice"))
    current = lambda: True
    draft = NativePlanDraft(owner="alice", chat="chat", root="root", current=current, previous={})
    identity = {"actorID": "main", "rootOperationID": "root", "innerTurnID": "root"}
    assert await draft.invoke({"plan": "- [ ] Check the result"}, {**identity, "actorID": "child"}, current) is None
    assert await draft.invoke({"plan": "- [ ] Check the result"}, identity, current) is not None
    assert draft.changed.is_set()
    assert draft.latest["approved_revision"] is None
    revision, digest = draft.latest["revision"], draft.latest["digest"]
    assert plan_approval.approved_plan_state("chat", "alice") == {}
    plan_approval.approve_plan("chat", "alice", revision=revision, digest=digest, current_authority=current)
    assert plan_approval.approved_plan_state("chat", "alice")["digest"] == digest
    with pytest.raises(ValueError, match="draft changed"):
        await draft.invoke({"plan": "- [ ] Check the result"}, identity, current)
    assert plan_approval.approved_plan_state("chat", "alice")["digest"] == digest
    plan_approval.save_plan_draft("chat", "alice", "A revised user draft", current_authority=current)
    with pytest.raises(ValueError, match="draft changed"):
        await draft.invoke({"plan": "A stale tool draft"}, identity, current)
    assert plan_approval.approved_plan_state("chat", "alice") == {}


@pytest.mark.asyncio
async def test_native_workspace_plan_never_falls_back_to_standalone_draft(monkeypatch):
    from src.openclank.native_plan_draft import NativePlanDraft

    async def unavailable(*_args, **_kwargs):
        return None

    def unexpected(*_args, **_kwargs):
        raise AssertionError("workspace plan must not bypass its canonical writer")

    monkeypatch.setattr(plan_approval, "save_plan_draft", unexpected)
    current = lambda: True
    draft = NativePlanDraft(owner="alice", chat="chat", root="root", current=current,
        previous={}, workspace_writer=SimpleNamespace(save=unavailable))
    result, receipt_current = await draft.invoke({"plan": "Draft"}, {
        "actorID": "main", "rootOperationID": "root", "innerTurnID": "root",
    }, current)
    assert json.loads(result)["status"] == "unavailable"
    assert receipt_current() and not draft.changed.is_set()


@pytest.mark.asyncio
async def test_native_workflow_root_roles_bind_validated_calls(monkeypatch):
    from src.openclank.native_plan_draft import NativeWorkspacePlanWriter

    writer = NativeWorkspacePlanWriter(state=None, owner="alice", account="account", chat="chat",
                                       workspace="/fixture", workspace_id="workspace")
    identity = {"actorID": "main", "rootOperationID": "root", "innerTurnID": "root"}
    calls = []

    async def apply(text, exact, current, **options):
        calls.append((text, exact, options))
        assert current()
        return {"state": "complete"}

    monkeypatch.setattr(writer, "_apply", apply)
    current = lambda: True
    for role, name in (("metaplan", None), ("ledger", None), ("concern", "scope"), ("slice", "phase")):
        result, live = await writer.invoke({"operation": "write", "role": role, "name": name,
                                            "text": "Draft", "expectedRevision": None}, identity, current)
        assert json.loads(result) == {"state": "complete"} and live()
        assert calls[-1][2]["role"] == role and calls[-1][2]["name"] == name

    for role, name in (("progress", None), ("checkpoint", None), ("slice", "../foreign"),
                       ("ledger", "foreign"), ("concern", "checkpoint"), ("concern", "00-index")):
        assert await writer.invoke({"operation": "read", "role": role, "name": name}, identity, current) is None
    assert await writer.invoke({"operation": "read", "role": "metaplan", "name": None},
                               {**identity, "actorID": "child"}, current) is None
    assert len(calls) == 4


def test_draft_is_not_executable(monkeypatch):
    monkeypatch.setattr(plan_approval, "get_mimo_state", lambda *_args, **_kw: {
        "plan_state": {"plan": "draft", "revision": 3, "digest": "a" * 64,
                        "approved_revision": None, "approved_digest": None}
    })
    assert plan_approval.approved_plan_state("s", "alice") == {}


@pytest.fixture
def plan_session(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'plan.db'}")
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    monkeypatch.setattr(projection, "SessionLocal", sessions)

    def make(plan):
        with sessions.begin() as db:
            db.add(Session(id="s", name="Plan", endpoint_url="http://example.test",
                           model="model", owner="alice", mimo_state={"plan_state": plan}))
        return lambda: True

    return make


def test_approval_is_revision_and_digest_bound(plan_session):
    current = plan_session({"plan": "draft", "revision": 3, "digest": "a" * 64})
    with pytest.raises(ValueError):
        plan_approval.approve_plan("s", "alice", revision=2, digest="a" * 64, current_authority=current)
    approved = plan_approval.approve_plan("s", "alice", revision=3, digest="a" * 64, current_authority=current)
    assert approved["approved_revision"] == 3
    assert approved["approved_digest"] == "a" * 64
    assert approved["status"] == "approved"


def test_approved_plan_requires_digest_match(monkeypatch):
    monkeypatch.setattr(plan_approval, "get_mimo_state", lambda *_args, **_kw: {
        "plan_state": {"plan": "draft", "revision": 3, "digest": "a" * 64,
                        "approved_revision": 3, "approved_digest": "b" * 64}
    })
    assert plan_approval.approved_plan_state("s", "alice") == {}


def test_new_draft_revokes_previous_approval(plan_session):
    current = plan_session({
        "plan": "old", "revision": 2, "digest": "b" * 64,
        "approved_revision": 2, "approved_digest": "b" * 64,
    })
    draft = plan_approval.save_plan_draft("s", "alice", "new", current_authority=current)
    assert draft["status"] == "draft"
    assert draft["approved_revision"] is None
    assert plan_approval.approved_plan_state("s", "alice") == {}


def test_artifact_path_binds_once(plan_session):
    current = plan_session({"plan": "x", "revision": 1, "digest": "a" * 64,
                            "approved_revision": 1, "approved_digest": "a" * 64})
    assert plan_approval.bind_artifact_path(
        "s", "alice", ".futures/one.md", current_authority=current) == ".clanker/futures/one.md"
    assert plan_approval.bind_artifact_path(
        "s", "alice", ".futures/two.md", current_authority=current) == ".clanker/futures/one.md"
    assert projection.get_mimo_state("s", owner="alice")["plan_state"]["artifact_path_events"][0]["kind"] == "legacy_path_migration"


def test_artifact_path_rejects_typo_and_traversal(plan_session):
    current = plan_session({"plan": "x", "revision": 1, "digest": "a" * 64})
    with pytest.raises(ValueError):
        plan_approval.bind_artifact_path("s", "alice", ".clankers/futures/one.md", current_authority=current)
    with pytest.raises(ValueError):
        plan_approval.bind_artifact_path("s", "alice", ".futures/../one.md", current_authority=current)


def test_real_plan_save_preserves_newer_managed_binding(tmp_path, monkeypatch):
    """A stale plan snapshot cannot erase a binding committed by the host."""
    engine = create_engine(f"sqlite:///{tmp_path / 'plan-binding.db'}")
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    monkeypatch.setattr(projection, "SessionLocal", sessions)
    db = sessions()
    db.add(Session(
        id="chat-plan",
        name="chat",
        endpoint_url="http://example.test",
        model="model",
        owner="alice",
        mimo_state={
            "plan_state": {
                "plan": "draft",
                "revision": 1,
                "digest": "a" * 64,
                "approved_revision": None,
                "approved_digest": None,
                "status": "draft",
            }
        },
    ))
    db.commit()
    db.close()

    binding = {
        "owner": "alice",
        "stableChatID": "chat-plan",
        "engineSessionID": "engine-new",
        "engineAliases": [],
        "memoryWorkspaceID": "memory:chat-plan",
        "authorityWorkspaceID": "workspace:chat-plan",
        "copalWorkspace": "default",
        "physicalCwd": str(tmp_path.resolve()),
        "workspaceRevision": 0,
        "mapRevision": 1,
        "mappingRevision": 1,
        "memoryEnabled": True,
        "transition": None,
    }
    projection.save_managed_binding(
        "chat-plan",
        binding,
        owner="alice",
        expected_workspace_revision=0,
        expected_engine_session_id=None,
        expected_map_revision=0,
        expected_mapping_revision=0,
    )
    original_mutate = plan_approval.mutate_plan_state
    raced = False

    def mutate_with_binding_race(session_id, owner, mutate, **kwargs):
        nonlocal raced
        if not raced:
            raced = True
            projection.save_managed_binding(
                "chat-plan",
                {**binding, "engineSessionID": "engine-newer", "mapRevision": 2, "mappingRevision": 2},
                owner="alice",
                expected_workspace_revision=0,
                expected_engine_session_id="engine-new",
                expected_map_revision=1,
                expected_mapping_revision=1,
            )
        return original_mutate(session_id, owner, mutate, **kwargs)

    monkeypatch.setattr(plan_approval, "mutate_plan_state", mutate_with_binding_race)
    saved = plan_approval.save_plan_draft("chat-plan", "alice", "new draft", current_authority=lambda: True)
    assert saved["status"] == "draft"
    assert projection.get_managed_binding("chat-plan", owner="alice")["engineSessionID"] == "engine-newer"


def test_bound_plan_slice_update_invalidates_approval_without_replacing_root():
    import asyncio
    from types import SimpleNamespace
    from src.openclank.acp_bridge import ACPBridge
    bridge = ACPBridge.__new__(ACPBridge)
    bridge._session_state = {'s': {'plan_state': {'artifact_relpath': '.clanker/futures/topic.md', 'artifact_path_revision': 2}}}
    bridge._persist_session_state = lambda *_: None

    def mutate_plan(mimo_session_id, mutate):
        state = bridge._session_state[mimo_session_id]
        state['plan_state'] = mutate(dict(state['plan_state']))
        return state['plan_state']

    bridge._mutate_canonical_plan = mutate_plan
    root = bridge._persist_plan_diff('s', '.clanker/futures/topic.md', 'root text')
    first = bridge._persist_plan_diff('s', '.clanker/futures/topic/a.md', 'slice one')
    assert first['plan'] == 'root text' and first['path'] == '.clanker/futures/topic.md'
    first['approved_revision'] = first['revision']; first['approved_digest'] = first['digest']; first['status'] = 'approved'
    replay = bridge._persist_plan_diff('s', '.clanker/futures/topic/a.md', 'slice one')
    assert replay['revision'] == first['revision'] and replay['approved_digest'] == first['digest']
    assert bridge._persist_plan_diff('s', '.clanker/futures/other/x.md', 'unrelated') == replay
    changed = bridge._persist_plan_diff('s', '.clanker/futures/topic/a.md', 'slice two')
    assert changed['revision'] > replay['revision'] and changed['approved_digest'] is None
    bridge._turns = {'s': SimpleNamespace(owner_account_id='account')}
    request = SimpleNamespace(mimo_session_id='s', request_id='q',
        questions=[{'key': 'plan_exit', 'options': [{'label': 'yes'}]}],
        plan_revision=replay['revision'], plan_digest=replay['digest'], plan_account='account',
        result=lambda: {'answers': [['yes']]})
    bridge._session_state['s']['pending_question'] = {'request_id':'q'}
    asyncio.run(bridge._clear_question(request))
    assert bridge._session_state['s']['plan_state']['approved_digest'] is None
    reverted = bridge._persist_plan_diff('s', '.clanker/futures/topic/a.md', 'slice one')
    assert reverted['approved_digest'] is None
