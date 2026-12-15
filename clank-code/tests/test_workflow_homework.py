"""Public homework API, optimistic answer revisions, and stopped-copy preparation."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, closing
from pathlib import Path
import sqlite3
from types import SimpleNamespace
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from routes import homework_routes
from scripts.prepare_workflow_homework import prepare


def test_workflow_homework(tmp_path: Path, monkeypatch):
    original, prepared = (tmp_path / name for name in ("original.db", "prepared.db"))
    with closing(sqlite3.connect(original)) as db:
        db.execute("CREATE TABLE sessions(id TEXT PRIMARY KEY, owner TEXT, transcript_revision INTEGER, provider_model_route_id TEXT)")
        with db:
            db.executemany("INSERT INTO sessions(id,owner) VALUES(?,?)", [("chat", "alice"), ("other", "alice"), ("foreign", "bob")])
    prepare(original, prepared)
    with closing(sqlite3.connect(original)) as db:
        assert db.execute("SELECT 1 FROM sqlite_schema WHERE name='workflow_homework'").fetchone() is None
    engine = create_engine(f"sqlite:///{prepared}")
    monkeypatch.setattr(homework_routes, "SessionLocal", sessionmaker(engine))
    app = FastAPI()

    @asynccontextmanager
    async def admitted(owner):
        yield

    accounts = {"alice": "subject-a", "bob": "subject-b"}
    app.state.auth_manager = SimpleNamespace(users={"alice": {}, "bob": {}}, account_id=accounts.get,
        username_for_account_id=lambda a: next((name for name, ident in accounts.items() if ident == a), None))
    app.state.account_request_barrier = SimpleNamespace(admitted=admitted)
    app.state.capture_original_credential = lambda request, owner, account: lambda: "revoked" not in request.headers

    @app.middleware("http")
    async def fixture_identity(request: Request, call_next):
        request.state.current_user = request.headers.get("user", "alice")
        request.state.authenticated = "anonymous" not in request.headers
        request.state.internal_tool_authenticated = "internal" in request.headers
        return await call_next(request)

    app.include_router(homework_routes.router, prefix="/api")
    client = TestClient(app)
    url = "/api/session/chat/homework"
    key = str(uuid4())
    create = {"id": key, "title": "Ship?"}
    assert client.post(url, json=create).json()["question"]["revision"] == 1
    edit = f"{url}/{key}"
    answer = {"yes": True, "no": True, "maybe": True, "text": "Yes for Linux.\nMaybe for macOS."}
    first = client.patch(edit, json={"revision": 1, **answer})
    assert first.status_code == 200, first.text
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda title: client.patch(edit, json={"revision": 2, "title": title}), ["Ship now?", "Ship later?"]))
    assert sorted(r.status_code for r in results) == [200, 409]
    expected = next(r.json()["question"] for r in results if r.status_code == 200)
    assert {k: expected[k] for k in answer} == answer
    assert expected["revision"] == 3
    assert client.post(url, json=create).json()["question"] == expected
    assert client.post(url, json={**create, "title": "Unrelated"}).status_code == 409
    assert client.patch(edit, json={"revision": 3, "owner": "bob"}).status_code == 422
    assert client.patch(edit, json={"revision": 3, "no": 1}).status_code == 422
    assert client.get(url).json() == {"questions": [expected]}
    assert client.get(url.replace("/chat/", "/other/")).json() == {"questions": []}
    assert client.get(url.replace("/chat/", "/foreign/")).status_code == 404
    assert client.get(url, headers={"user": "bob"}).status_code == 404
    assert client.get(url, headers={"revoked": "1"}).status_code == 403
    assert client.get(url, headers={"internal": "1"}).status_code == 403
    assert client.get(url, headers={"anonymous": "1"}).status_code == 401
    accounts["alice"] = "replacement-account"
    assert client.get(url).json() == {"questions": []}
    assert client.patch(edit, json={"revision": 3, "yes": False}).status_code == 404
    with closing(sqlite3.connect(prepared)) as db:
        db.execute("PRAGMA foreign_keys=ON")
        with db:
            db.execute("DELETE FROM sessions WHERE id='chat'")
        assert db.execute("SELECT count(*) FROM workflow_homework").fetchone() == (0,)
    engine.dispose()


def test_native_root_homework_write_is_question_only(tmp_path, monkeypatch):
    import asyncio
    import json
    from core import database
    from src.openclank import transcript_projection, workspace_policy_service
    from src.openclank.native_chat_tools import NativeHostToolBinding
    from src.openclank.native_plan_draft import NativeWorkspacePlanWriter
    from src.openclank.workflow_homework import CREATE_TABLE, access

    engine = create_engine(f"sqlite:///{tmp_path / 'native.db'}")
    with engine.begin() as conn:
        conn.exec_driver_sql("CREATE TABLE sessions(id TEXT PRIMARY KEY,owner TEXT,workspace_id TEXT)")
        conn.exec_driver_sql("INSERT INTO sessions VALUES('chat','alice','workspace')")
        conn.exec_driver_sql(CREATE_TABLE)
    sessions = sessionmaker(engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    monkeypatch.setattr(transcript_projection, "get_mimo_state", lambda chat, owner: {})
    workspace = SimpleNamespace(path=str(tmp_path))
    monkeypatch.setattr(workspace_policy_service, "resolve_owned_workspace", lambda *args, **kw: workspace)
    state = SimpleNamespace(auth_manager=object(), files_policy_repository=SimpleNamespace(generation=lambda: 7),
                            history_supervisor=object(), files_facade_factory=lambda *_: None)
    writer = NativeWorkspacePlanWriter(state=state, owner="alice", account="subject", chat="chat",
                                       workspace=str(tmp_path), workspace_id="workspace")
    binding = NativeHostToolBinding("workflow_artifact", "alice", "subject", "chat", "root", str(tmp_path),
                                    "workspace", frozenset(), lambda: True, workflow=writer, permission_name="plan_workflow_artifact")
    args = {"operation": "write", "role": "homework", "name": None, "text": "Release on Friday?", "expectedRevision": None}
    ident = {"actorID": "main", "sessionID": "engine-chat", "innerTurnID": "root", "rootOperationID": "root",
             "executionRevision": 1, "toolCallID": "tool-1"}
    current = lambda: True

    async def invoke(identity, payload=args, **kwargs):
        result = await binding.invoke(payload, identity=identity, turn_current=current, **kwargs)
        return json.loads(result[0]) if result else None

    result = asyncio.run(invoke(ident))
    assert result["state"] == "complete" and set(result) == {"state", "questionID"}
    with sessions() as db:
        access(db, chat="chat", owner="alice", account="subject", current=current, method="PATCH",
               question_id=result["questionID"], body={"revision": 1, "text": "Private answer", "title": "Owner title", "yes": True})
    assert asyncio.run(invoke({**ident, "toolCallID": "tool-2"})) == result
    with sessions() as db:
        rows = access(db, chat="chat", owner="alice", account="subject", current=current, method="GET")["questions"]
    assert len(rows) == 1 and rows[0]["text"] == "Private answer" and rows[0]["title"] == "Owner title"
    assert asyncio.run(invoke(ident, {**args, "operation": "read"})) is None
    assert asyncio.run(invoke({**ident, "actorID": "other"})) is None
    assert asyncio.run(invoke(ident, workflow_source={"sessionID":"s", "taskID":"t", "assignmentEventID":1})) is None
    with engine.begin() as conn:
        conn.exec_driver_sql("UPDATE sessions SET workspace_id='other'")
    assert asyncio.run(invoke(ident, {**args, "text": "Moved chat?"})) == {"state": "unavailable"}
    engine.dispose()
