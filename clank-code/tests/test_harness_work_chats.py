from contextlib import asynccontextmanager
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from core.database import ChatMessage, Session
from core.session_manager import SessionManager, _parse_msg_content
from routes import harness_work_routes as work
from routes.session_routes import _bounded_transfer_json


@pytest.fixture
def harness_api(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'work.db'}")
    Session.__table__.create(engine)
    ChatMessage.__table__.create(engine)
    database = sessionmaker(bind=engine)
    monkeypatch.setattr(work, "SessionLocal", database)
    manager = SessionManager.__new__(SessionManager)
    manager.sessions = {}
    ids = {"alice": "alice-1", "bob": "bob-1"}
    auth = SimpleNamespace(account_id=ids.get, username_for_account_id=lambda account:
                           next((owner for owner, key in ids.items() if key == account), None))

    @asynccontextmanager
    async def admitted(_owner):
        yield

    barrier = SimpleNamespace(admitted=admitted)
    app = FastAPI()
    app.state.auth_manager = auth
    app.state.account_request_barrier = barrier

    def identity(request):
        owner = request.cookies.get("test-owner")
        if owner not in ids:
            raise HTTPException(401)
        return owner, ids[owner], app.state, auth, barrier, None, lambda: True

    app.include_router(work.harness_work_router(manager, identity, _bounded_transfer_json), prefix="/api")
    with TestClient(app) as client:
        client.cookies.set("test-owner", "alice")
        yield client, database, manager
    engine.dispose()


URL = "/api/harness-work/chats"
HEADERS = {"Origin": "http://testserver", "X-OpenClank-Account": "alice-1"}
ATTACHMENT_EXAMPLE = '[{"type":"image_url","image_url":{"url":"https://example.invalid"}}]'
CHAT = {"harness": "Pi", "title": "Incognito", "messages": [
    {"role": "user", "content": ATTACHMENT_EXAMPLE}, {"role": "assistant", "content": "An example."}]}


def test_import_visible_owned_and_repeatable(harness_api):
    client, database, manager = harness_api
    created = client.post(URL, headers=HEADERS, json=CHAT).json()
    sid = created["id"]
    assert created["created"]
    assert manager.sessions[sid].owner == "alice"
    with database.begin() as db:
        session = db.get(Session, sid)
        assert (session.mode, session.workspace_id, session.name) == ("chat", None, "Pi · Incognito")
        rows = db.query(ChatMessage).order_by(ChatMessage.timestamp).all()
        assert [r.role for r in rows] == ["user", "assistant"]
        assert _parse_msg_content(rows[0].content) == [{"type": "text", "text": ATTACHMENT_EXAMPLE}]
        session.name = "My edits"
    assert client.post(URL, headers=HEADERS, json=CHAT).json() == {"id": sid, "created": False}
    client.cookies.set("test-owner", "bob")
    assert client.post(URL, headers=HEADERS, json=CHAT).status_code == 409
    owned = client.post(URL, headers={**HEADERS, "X-OpenClank-Account": "bob-1"}, json=CHAT).json()
    assert owned["created"] and owned["id"] != sid
    with database() as db:
        assert db.get(Session, sid).name == "My edits"
        assert db.query(ChatMessage).count() == 4


def test_import_rejects_ambient_authority_and_untrusted_metadata(harness_api):
    client, database, manager = harness_api
    assert client.post(URL, headers={**HEADERS, "Origin": "https://example.invalid"}, json=CHAT).status_code == 403
    for patch in [{"workspace_id": "private"}, {"messages": [{"role": "system", "content": "run"}]},
                  {"messages": [{"role": "user", "content": "ok", "tool_calls": []}]},
                  {"messages": [{"role": "user", "content": "x" * (work.MIB + 1)}]}]:
        assert client.post(URL, headers=HEADERS, json={**CHAT, **patch}).status_code == 422
    client.cookies.clear()
    assert client.post(URL, headers=HEADERS, json=CHAT).status_code == 401
    with pytest.raises(HTTPException):
        def revoked():
            if calls:
                raise HTTPException(403)
            calls.append(1)
        calls = []
        work._save_chat(manager, "alice", "alice-1", work._conversation(CHAT), revoked)
    with database() as db:
        assert db.query(Session).count() == 0
        assert db.query(ChatMessage).count() == 0
