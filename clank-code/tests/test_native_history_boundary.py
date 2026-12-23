import json
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from core import database
from src.openclank.agent_supervisor import AgentSupervisorAdmissionError
from src.openclank.native_turn_state import (
    accept_native_history_transfer, native_history_eligible, native_history_owned, native_history_source_boundary,
    native_turn_state, transferred_native_session,
)
from src.openclank.rust_supervisor_adapter import _NativeRuntime


@pytest.mark.parametrize("history", ["managed", "legacy", "orphan", "wrong-role", None])
def test_native_first_open_requires_no_unbound_history(tmp_path, monkeypatch, history):
    engine = create_engine(f"sqlite:///{tmp_path / 'history.db'}")
    database.Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    with sessions() as db:
        chat = database.Session(id="chat", owner="alice", name="Chat", endpoint_url="", model="fixture")
        if history == "managed":
            chat.mimo_state = {"managed_binding": {"engineSessionID": "ses_original"}}
        if history == "legacy":
            chat.mimo_session_id = "ses_original"
        db.add(chat)
        db.flush()
        db.add(database.ChatMessage(id="root_current", session_id="chat", role="assistant" if history == "wrong-role" else "user", content="current"))
        if history == "orphan":
            db.add(database.ChatMessage(id="root_prior", session_id="chat", role="user", content="previous"))
        db.commit()

    active = {"owner": "alice", "session_id": "chat", "current_turn_id": "root_current"}
    binding = {"workspace_id": "", "workspace_directory": str(tmp_path), "engine_session_id": "ses_native"}
    assert not native_history_eligible(**{**active, "owner": "other"})
    assert native_history_eligible(**active) is (history is None)
    if history is not None:
        with pytest.raises(AgentSupervisorAdmissionError) as error:
            native_turn_state(**active, binding=binding)
        assert error.value.code == "NATIVE_HISTORY_UNAVAILABLE"
        with sessions() as db:
            assert "native_text_v1" not in (db.get(database.Session, "chat").mimo_state or {})
        return

    assert native_turn_state(**active, binding=binding) == 0
    assert native_turn_state(**active, binding=binding, turn_id="root_current") == 1
    assert not native_history_owned(owner="alice", session_id="chat")
    with sessions() as db:
        db.add(database.ChatMessage(id="answer", session_id="chat", role="assistant", content="answer"))
        db.get(database.Session, "chat").mimo_state = {
            "native_text_v1": {"binding": binding, "turns": {"root_current": {"state": "submitted"}}},
        }
        db.commit()
    assert native_history_owned(owner="alice", session_id="chat")
    assert not native_history_owned(owner="other", session_id="chat")
    assert native_history_eligible(**{**active, "current_turn_id": "root_next"})
    assert native_turn_state(**active, binding=binding, turn_id="root_next") == 2


def test_stop_before_native_dispatch_preserves_user_and_allows_successor(tmp_path, monkeypatch):
    from src.openclank import native_browser_recovery as recovery

    engine = create_engine(f"sqlite:///{tmp_path / 'history.db'}")
    database.Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    root, marker = "root_previous", "original-marker"
    with sessions() as db:
        db.add(database.Session(id="chat", owner="alice", name="Chat", endpoint_url="", model="fixture"))
        db.flush()
        db.add(database.ChatMessage(id=root, session_id="chat", role="user", content="stopped",
                                    meta_data=json.dumps({"root_operation_id": root, "client_turn_id": marker})))
        db.add(database.BrowserTurnReceipt(session_id="chat", marker=marker, root_id=root, request_hash="fixture"))
        db.commit()
    assert recovery.claim("chat", "alice", root, account="alice-account")
    binding = {"workspace_id": "", "workspace_directory": str(tmp_path), "engine_session_id": "ses_native"}
    assert native_turn_state(owner="alice", session_id="chat", binding=binding, turn_id=root) == 1
    next_turn = dict(owner="alice", session_id="chat", current_turn_id="root_next")
    assert not native_history_eligible(**next_turn)
    assert not recovery.settle_browser_stop_before_dispatch("chat", "alice", root, marker="wrong", current=lambda: True)
    assert not recovery.settle_browser_stop_before_dispatch("chat", "alice", root, marker=marker, current=lambda: False)
    assert recovery.settle_browser_stop_before_dispatch("chat", "alice", root, marker=marker, current=lambda: True)
    assert recovery.get("chat", "alice", root)["status"] == "stopped"
    assert native_history_eligible(**next_turn)
    assert native_turn_state(**next_turn, binding=binding, turn_id="root_next") == 2
    with sessions() as db:
        assert db.get(database.ChatMessage, root).content == "stopped"


@pytest.mark.asyncio
async def test_native_reopen_requests_restore_only_after_prior_turn(monkeypatch):
    from src.openclank import rust_supervisor_adapter
    from src.openclank.generated.openclank_agent_supervisor_v1_pb2 import RuntimeBinding

    def prior_turns(*, session_id, **_):
        return {"fresh": 0, "existing": 1}[session_id]

    async def open_session(*, session_id, config_json, **_):
        assert json.loads(config_json)["restore"] is (session_id == "existing")
        if session_id == "existing":
            return {"error": {"code": "session_unavailable", "safe_message": "Session unavailable", "phase": "session", "retryable": False}}
        return {"session": {"session_id": session_id}}

    monkeypatch.setattr(rust_supervisor_adapter, "native_turn_state", prior_turns)
    runtime = _NativeRuntime(SimpleNamespace(client=SimpleNamespace(open_session=open_session)), "alice", {}, RuntimeBinding(), None)
    binding = {"workspace_id": "", "workspace_directory": "/fixture", "engine_session_id": "ses_native"}
    assert (await runtime._open_session("fresh", binding, "root_new")).session_id == "fresh"
    with pytest.raises(AgentSupervisorAdmissionError) as error:
        await runtime._open_session("existing", binding, "root_next")
    assert error.value.code == "session_unavailable"
    assert "existing" not in runtime.sessions


def test_migration_commit_preserves_origin_and_native_revision_floor(tmp_path, monkeypatch):
    from src.openclank.acp_bridge import ACPBridge
    from src.openclank import transcript_projection

    engine = create_engine(f"sqlite:///{tmp_path / 'canonical.db'}")
    database.Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    monkeypatch.setattr(transcript_projection, "SessionLocal", sessions)
    original = {"owner":"alice", "stableChatID":"chat", "engineSessionID":"ses_original",
                "physicalCwd":str(tmp_path), "authorityWorkspaceID":"workspace"}
    with sessions() as db:
        db.add(database.Session(id="chat", owner="alice", name="Chat", endpoint_url="", model="fixture",
                                workspace_id="workspace", transcript_revision=4,
                                mimo_state={"managed_binding": original}, mimo_session_id="ses_original"))
        db.commit()
    scope = dict(owner="alice", account="subject-alice", session_id="chat", expected_binding=original)
    witness = {"version":1, "sourceBoundary":native_history_source_boundary(**scope, transcript_revision=4),
               "signature":"a" * 64, "session":"ses_original",
               "directory":str(tmp_path), "executionRevision":7, "turnCount":4}
    with pytest.raises(ValueError, match="authority changed"):
        accept_native_history_transfer(**scope, witness=witness, transcript_revision=3, current=lambda: True)
    stale = {**witness, "sourceBoundary":native_history_source_boundary(**scope, transcript_revision=3)}
    with pytest.raises(ValueError, match="binding changed"):
        accept_native_history_transfer(**scope, witness=stale, transcript_revision=3, current=lambda: True)
    with pytest.raises(ValueError, match="authority changed"):
        accept_native_history_transfer(**scope, witness=witness, transcript_revision=4, current=lambda: False)
    accept_native_history_transfer(**scope, witness=witness, transcript_revision=4, current=lambda: True)
    assert transferred_native_session(owner="alice", account="subject-alice", session_id="chat") == "ses_original"
    with pytest.raises(AgentSupervisorAdmissionError, match="authority changed"):
        transferred_native_session(owner="alice", account="subject-other", session_id="chat")
    with pytest.raises(AgentSupervisorAdmissionError, match="native runtime"):
        ACPBridge._assert_host_directory_execution_active(None, "chat", "alice")
    assert native_history_owned(owner="alice", session_id="chat")
    binding = {"workspace_id":"workspace", "workspace_directory":str(tmp_path), "engine_session_id":"ses_original"}
    assert native_turn_state(owner="alice", session_id="chat", binding=binding) == 7
    assert native_turn_state(owner="alice", session_id="chat", binding=binding, turn_id="root_new") == 8
    transcript_projection.save_mimo_state("chat", {"managed_binding": original}, owner="alice")
    with sessions() as db:
        state = db.get(database.Session, "chat").mimo_state
        assert state["native_text_v1"]["transfer"]["originalBinding"] == original
        assert "managed_binding" not in state
