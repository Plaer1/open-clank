"""Read-only evidence across revisions, independent sources, lesson events and Graph."""
import json
import sqlite3
import subprocess
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI, APIRouter

from src.openclank.learning_evidence import observation, graph, query, audit_identity


def item(text, source="chat", **changes):
    return observation(**{**dict(source=source, revision="r1", timestamp=123, speaker="source",
                               target="node", attempt="one", text=text), **changes})


def test_provenance_conflict_reopen_retry_and_deletion(tmp_path):
    first = item("If light and water then plants grow. Water is necessary.")
    other = item("Water is necessary. Water is not necessary.", "note:other")
    image = item("", "file:page", image_only=True)
    ledger = tmp_path / "coverage.sqlite"
    inputs = [first, other, first, image]
    calls = iter([True, False])
    with pytest.raises(PermissionError):
        graph(inputs, ledger=ledger, current=lambda: next(calls))
    with sqlite3.connect(ledger) as db:
        assert db.execute("SELECT COUNT(*) FROM spans").fetchone()[0] == 1
    result = graph(inputs, ledger=ledger)
    assert result == graph(inputs, ledger=ledger)
    assert len(result["coverage"]) == 3
    assert result["coverage"][-1]["status"] == "image_only"
    assert len(result["chains"][0]["premises"]) == 2
    assert len(result["conflicts"]) == 1
    shared = next(x for x in result["nodes"] if x["text"] == "Water is necessary")
    assert shared["sources"] == ["chat", "note:other"]
    remaining = graph([other], ledger=ledger)
    assert all(node["sources"] == ["note:other"] for node in remaining["nodes"])
    assert not remaining["chains"]
    assert b"plants grow" not in ledger.read_bytes()
    assert audit_identity("different", [(shared["id"], shared["text"])]) is None


def test_exposure_is_not_performance_and_only_learner_reasoning_survives():
    rows = [item("Choose the answer. Incorrect choices.", speaker="assistant", kind="exposure", reasoning="private"),
            item("mistake", speaker="user", kind="attempt", correct=False, reasoning="mixed units"),
            item("corrected", speaker="user", kind="attempt", correct=True, assistance="R4",
                 confidence="low", correction="one", attempt="two")]
    assert "reasoning" not in rows[0]
    assert not graph(rows)["nodes"]
    assert graph(rows)["performance"]["node"] == dict(independent=0, assisted=1, incorrect=1, ungraded=0, exposure=1)
    assert query(rows, kind="attempt", q="units") == [rows[1]]
    with pytest.raises(ValueError):
        item("<tool_call>private</tool_call>")
    with pytest.raises(ValueError):
        item("answer", kind="attempt")


def test_reasoning_path_simplification_and_trace_both_ways():
    result = graph([item("A and B => C. A and B and D => C. C => E.")])
    assert len(result["chains"]) == 2 and len(result["redundant"]) == 1
    script = """
        import {learningTrace} from './static/js/util/memoryGraph.js';
        const graph = %s;
        const trace = learningTrace(graph, graph.nodes.find(n => n.text === "C").id);
        console.log(JSON.stringify([trace.incoming[0].map(n=>n.text).sort(), trace.outgoing.map(n=>n.text)]));
    """ % json.dumps(result)
    assert json.loads(subprocess.check_output(["node", "--input-type=module", "-e", script])) == [["A","B"],["E"]]


@pytest.mark.asyncio
async def test_host_rechecks_policy_private_and_source_access(tmp_path, monkeypatch):
    from routes import learning_evidence_routes as routes
    from src.openclank import agent_session_gateway as gateway, learning_runtime, vibe_check
    from src.openclank.memory_policy import STORE
    from src import constants
    monkeypatch.setattr(constants, "DATA_DIR", str(tmp_path))
    identity = SimpleNamespace(account_id="account", owner="owner", credential_kind="cookie", scopes=set())
    session = SimpleNamespace(owner="owner", incognito=False, workspace_id="", id="s", history=[])
    scope = learning_runtime.WorkerScope("account", "", "s", 1)
    live = True
    enabled = True
    monkeypatch.setattr(gateway, "capture_identity", lambda *a: identity)
    monkeypatch.setattr(gateway, "saved_learning_scope", lambda *a: (scope, lambda: live))
    monkeypatch.setattr(routes, "_chat_rows", lambda scope: [])
    monkeypatch.setattr(learning_runtime, "_runtime", learning_runtime.LearningRuntime(tmp_path / "jobs.db"))
    monkeypatch.setattr(STORE, "read_eligibility", lambda *a, **kw: {"read_allowed": enabled})
    monkeypatch.setattr(vibe_check, "learning_state", lambda **kw: {"history":[dict(
        kind="attempt", text="hydrogen", at=123, id="1", node="H", help="R3", correct=True)]})
    router = APIRouter()
    routes.install_learning_evidence(router)
    app = FastAPI()
    app.include_router(router)
    app.state.auth_manager = SimpleNamespace(account_id=lambda user: "account",
        get_privileges=lambda user: {"can_manage_memory": True})
    app.state.session_manager = SimpleNamespace(get_session=lambda sid: session)
    path = "/sessions/s/learning-evidence?view=graph"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        result = await client.post(path, json=[])
        assert result.status_code == 200, result.text
        assert result.json()["graph"]["performance"]["H"]["assisted"] == 1
        session.incognito = True
        assert (await client.get(path)).status_code == 403
        session.incognito = False
        enabled = False
        assert (await client.get(path)).status_code == 403
        enabled = True
        identity.credential_kind = "api"
        assert (await client.get(path)).status_code == 403
        identity.scopes = {"memory:read", "sessions:read"}
        assert (await client.get(path)).status_code == 200
        identity.credential_kind = "cookie"

        async def fake_selected(*args):
            async def verify():
                nonlocal live
                live = False
            return item("private file"), verify

        monkeypatch.setattr(routes, "_selected", fake_selected)
        response = await client.post(path, json=[{"ref":"opaque","revision":{"kind":"id","value":"r"}}])
        assert response.status_code == 409 and "private file" not in response.text


def test_real_archive_exposure_reopens_and_disappears_after_deletion(tmp_path, monkeypatch):
    from sqlalchemy import create_engine, text
    from sqlalchemy.orm import sessionmaker
    from core import database
    from routes.learning_evidence_routes import _chat_rows
    from src.openclank import chat_source_bridge as bridge, conversation_archive, host_source_schema
    from src.openclank.learning_runtime import WorkerScope
    path = tmp_path / "host.db"
    with sqlite3.connect(path) as db:
        db.executescript("""
           CREATE TABLE sessions(id TEXT PRIMARY KEY,owner TEXT,workspace_id TEXT);
           CREATE TABLE chat_messages(id TEXT PRIMARY KEY,session_id TEXT,content TEXT,role TEXT,timestamp TEXT);
           INSERT INTO sessions VALUES ('c','alice','w');
           INSERT INTO chat_messages VALUES ('root','c','Why?','user','2026-01-01 00:00:00'),
             ('answer','c','If A and B then C.','assistant','2026-01-01 00:00:01');
        """)
    host_source_schema.convert(str(path))
    host_source_schema.upgrade_origin_producer(str(path))
    archive = conversation_archive.ConversationArchive(str(tmp_path / "archive.db"),
        enable_origin_policy_for_disposable_test=True)
    sessions = sessionmaker(bind=create_engine(f"sqlite:///{path}"))
    monkeypatch.setattr(database, "get_db_session", sessions)
    monkeypatch.setattr(conversation_archive, "get_conversation_archive", lambda: archive)
    scope = WorkerScope("alice", "w", "c", 1)
    origin = bridge.HostOriginAdmission("alice", "c", "root",
        json.dumps(dict(incognito=False, noMemory=False, compareMode=False)), "a"*64, True)
    with sessions() as db:
        bridge.enqueue_new(db, archive=archive, owner="alice", chat_id="c", message_id="root", body="Why?", origin=origin)
        db.commit()
        bridge.deliver(db, archive, owner="alice", chat_id="c", message_id="root", revision=1)
        assert not _chat_rows(scope)
        bridge.complete_user_origin(db, archive, owner="alice", chat_id="c", root_operation_id="root",
                                    assistant_message_id="answer")
        bridge.deliver(db, archive, owner="alice", chat_id="c", message_id="root", revision=1)
        result = graph(_chat_rows(scope))
        assert len(result["chains"]) == 1 and result == graph(_chat_rows(scope))
        assert not _chat_rows(WorkerScope("alice", "other", "c", 1))
        db.execute(text("DELETE FROM chat_messages WHERE id='answer'"))
        db.commit()
        assert not _chat_rows(scope)


@pytest.mark.asyncio
@pytest.mark.parametrize("app", ["editor", "copal_notes"])
async def test_file_and_note_access_rechecked_on_delivery(monkeypatch, app):
    from routes.learning_evidence_routes import Selection, _selected
    from src.openclank import files_principal, resource_refs
    from src.openclank.learning_runtime import WorkerScope
    from unittest.mock import AsyncMock
    monkeypatch.setattr(files_principal, "files_principal", lambda *a, **kw: ("me", "alice", False))
    monkeypatch.setattr(resource_refs, "resolve_resource_ref", lambda *a, **kw:
                        SimpleNamespace(workspace_id="w", stable_id="stable"))
    chosen = Selection(ref="opaque", revision={"kind":"v", "value":"1"})
    facade = SimpleNamespace(stat=AsyncMock(return_value={"id":"stable","revision":chosen.revision}),
        open_payload=AsyncMock(return_value={"target":{"app":app},"payload":{"text":"A => B"}}))
    repo = SimpleNamespace(generation=lambda: 1)
    state = SimpleNamespace(files_policy_repository=repo, files_facade_factory=lambda *a: facade)
    request = SimpleNamespace(app=SimpleNamespace(state=state))
    row, verify = await _selected(request, chosen, WorkerScope("me", "w", "c", 1))
    assert row["source"] == ("file:stable" if app == "editor" else "note:stable")
    await verify()
    repo.generation = lambda: 2
    with pytest.raises(PermissionError):
        await verify()
