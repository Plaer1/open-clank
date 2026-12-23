"""Queued browser input is consumed by the Host even with zero HTTP clients."""
import asyncio
import hashlib
import json
import socket
from contextlib import asynccontextmanager
from types import SimpleNamespace
import uuid

import httpx
import pytest
import pytest_asyncio
import uvicorn
from fastapi import APIRouter, FastAPI, HTTPException
from starlette.responses import StreamingResponse
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker


@pytest_asyncio.fixture
async def serve():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        running = []
        async def start(app):
            server = uvicorn.Server(uvicorn.Config(app, log_level="error", lifespan="off"))
            task = asyncio.create_task(server.serve(sockets=[listener]))
            running.append((server, task))
            while not server.started:
                if task.done():
                    await task
                await asyncio.sleep(0.01)
            return f"http://127.0.0.1:{listener.getsockname()[1]}"
        try:
            yield start
        finally:
            for server, task in running:
                server.should_exit = True
                await asyncio.wait_for(task, 5)


@pytest.mark.asyncio
async def test_disconnected_fifo(tmp_path, monkeypatch, serve):
    from core import database
    from routes import orchestration_routes
    from src import agent_runs
    from src.openclank import browser_followups as queue
    from src.openclank import native_turn_state
    engine = create_engine("sqlite:///" + str(tmp_path / "profile.db"))
    database.Session.__table__.create(engine)
    database.BrowserTurnReceipt.__table__.create(engine)
    database.ChatMessage.__table__.create(engine)
    sessions = sessionmaker(engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    with engine.begin() as conn:
        conn.exec_driver_sql(queue.CREATE_TABLE)
    with sessions.begin() as db:
        db.add(database.Session(id="chat", owner="alice", name="Test", endpoint_url="", model="test",
                                provider_model_route_id="route"))
    monkeypatch.setattr(orchestration_routes, "effective_receipt_policy_ceiling", lambda *a, **kw:
        {"allowedTools": [], "disabledTools": [], "hiddenTools": [], "blockAllToolCalls": True})
    monkeypatch.setattr(native_turn_state,"native_history_owned",lambda **kw: False)
    monkeypatch.setattr(agent_runs, "_RUNS", {})
    app = FastAPI()
    identities = {"alice":"account1", "bob":"account2"}
    app.state.auth_manager = SimpleNamespace(account_id=identities.get)
    app.state.capture_original_credential = lambda request, user, acct: lambda: (
        identities.get(user) == acct and user == request.cookies.get("test-session"))
    @asynccontextmanager
    async def admitted(user):
        yield
    app.state.account_request_barrier = SimpleNamespace(admitted=admitted)
    @app.middleware("http")
    async def identify(request, call_next):
        request.state.current_user = request.cookies.get("test-session")
        request.state.authenticated = bool(request.state.current_user)
        return await call_next(request)
    def verify(request, chat):
        if request.state.current_user != "alice" or chat != "chat":
            raise HTTPException(404)
        return "alice"

    first_released = asyncio.Event()
    second_started = asyncio.Event()
    second_released = asyncio.Event()
    failed = asyncio.Event()
    starts = []
    first, second, third, revoked = (str(uuid.uuid4()) for _ in range(4))
    async def provider_turn(request):
        payload = await request.json()
        assert payload["session"] == "chat"
        assert payload["workspace_id"] == ""
        assert payload["mode"] == "agent"
        assert payload["allow_bash"] is False
        assert request.state.queued_followup and request.cookies["test-session"] == "alice"
        marker = request.headers["x-client-turn-id"]
        async def stream():
            assert not agent_runs.get_run("chat").subscribers
            starts.append((marker,payload["message"],payload["attachments"]))
            if marker == first:
                second_started.set()
                await second_released.wait()
            if marker == revoked:
                from src.openclank import native_browser_recovery as recovery
                root = agent_runs.get_run("chat").run_id
                with sessions.begin() as db:
                    db.add(database.BrowserTurnReceipt(session_id="chat", marker=marker, request_hash="a"*64, root_id=root))
                    db.add(database.ChatMessage(id=root, session_id="chat", role="user", content="fail",
                        meta_data=json.dumps({"root_operation_id":root,"client_turn_id":marker})))
                    db.add(database.ChatMessage(id="reply", session_id="chat", role="assistant", content="private",
                        meta_data=json.dumps({"error":{"error":"The skill reference is missing.", "raw":"private"}})))
                assert recovery.claim("chat", "alice", root, account="account1")
                assert recovery.bind("chat", "alice", root, {"username": "alice", "subject_id": "account1", "auth_generation": 1},
                                     SimpleNamespace(session_id="chat", SerializeToString=lambda: b"binding"), b"x"*16, 0)
                with sessions.begin() as db:
                    recovery.NativeBrowserReply("alice", root, "error", lambda: True).settle(db, db.get(database.Session, "chat"), "reply")
                failed.set()
                yield "event: error\ndata: {}\n\n"
            yield "data: [DONE]\n\n"
        run = agent_runs.start("chat", stream(), owner="alice", client_turn_id=marker,replace_existing=False)
        return StreamingResponse(agent_runs.subscribe("chat",expected_run=run),headers={"X-Agent-Run-ID":run.run_id})

    service = queue.BrowserFollowups(provider_turn, verify, None)
    router = APIRouter()
    service.install(router)
    app.include_router(router)
    async def active():
        await first_released.wait()
        yield "data: [DONE]\n\n"
    predecessor = agent_runs.start("chat", active(), owner="alice")
    policy = {"version":1, "mode":"agent", "allowBash":False, "allowWebSearch":False, "useWeb":False,
              "useResearch":False,"compareMode":False,"incognito":False,"noMemory":True}
    url = "/api/session/chat/follow-ups"
    base = await serve(app)
    def client(user="alice"):
        return httpx.AsyncClient(base_url=base, cookies={"test-session":user},trust_env=False)
    def ask(marker, text, files=None):
        return {"requestID":marker,"text":text,"turnPolicy":policy,"uploadIDs":files or []}
    async with client() as sender:
        for marker, text in ((first, "first"),(second, "second"),(third,"cancel")):
            response = await sender.post(url,json=ask(marker,text,["file"] if marker==second else []))
            assert response.status_code == 200,response.text
            assert response.json()["receipt"]["state"] == "queued"
        assert (await sender.post(url,json=ask(first,"changed"))).status_code == 409
        assert (await sender.post(url,json=ask(first,"first"))).json()["receipt"]["requestID"] == first
        assert (await sender.delete(url+"/"+third)).json()["receipt"]["state"] == "cancelled"
    assert not starts
    with service.stop_barrier("chat"):
        first_released.set()
        assert await asyncio.wait_for(asyncio.shield(predecessor.settled), 3)
        with pytest.raises(HTTPException) as blocked:
            service.foreground_start("chat")
        assert blocked.value.detail["code"] == "chat_stopping"
        # Worker cancellation can outlive the main run's settled future.
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(second_started.wait(), 0.05)
        assert not starts
    await asyncio.wait_for(second_started.wait(),3)
    assert predecessor.status == "done"
    second_released.set()
    await asyncio.wait_for(service.jobs["chat"],3)
    assert starts == [(first,"first",[]),(second,"second",["file"])]
    async with client() as restored:
        view = {row["requestID"]:row for row in (await restored.get(url)).json()["receipts"]}
        assert view[first]["state"] == view[second]["state"] == "completed"
        assert view[third]["state"] == "cancelled"
        assert view[first]["runID"] and view[first]["runID"] != view[second]["runID"]
        # A transport replay after completion cannot consume another provider turn.
        assert (await restored.post(url,json={"requestID":first})).json()["receipt"]["state"] == "completed"
        assert len(starts) == 2
        assert (await restored.post(url,json=ask(revoked,"fail"))).status_code == 200
        await asyncio.wait_for(failed.wait(),3)
        if service.jobs.get("chat"):
            await service.jobs["chat"]
        failure = next(r for r in (await restored.get(url)).json()["receipts"] if r["requestID"] == revoked)
        assert failure["failureReason"] == "The skill reference is missing.", failure
        for chat, owner, account, run in [
            ("other", "alice", "account1", None), ("chat", "bob", "account1", None),
            ("chat", "alice", "account2", None), ("chat", "alice", "account1", "another-run")
        ]:
            assert queue._saved_turn(chat, owner, account, revoked, run) is None
        with engine.begin() as conn:
            conn.exec_driver_sql("UPDATE browser_followups SET state='running', epoch='old' WHERE marker=?", (revoked,))
        replayed = next(r for r in (await restored.get(url)).json()["receipts"] if r["requestID"] == revoked)
        assert replayed == failure
        old = str(uuid.uuid4())
        with engine.begin() as conn:
            payload = dict(ask(old,"restart"),modelOptions=None,workspaceId="",routeId="route")
            encoded = json.dumps(payload, sort_keys=True, separators=(",",":"))
            conn.exec_driver_sql("INSERT INTO browser_followups(chat,account,marker,digest,payload,epoch,state,created) "
                "VALUES('chat','account1',?,?,?,'old','queued',1)",(old,hashlib.sha256(encoded.encode()).hexdigest(),encoded))
        old_view = next(r for r in (await restored.get(url)).json()["receipts"] if r["requestID"]==old)
        assert old_view["retryable"] and old_view["state"]=="failed"
        assert (await restored.post(url,json={"requestID":old})).status_code==200
        if service.jobs.get("chat"):
            await service.jobs["chat"]
        assert starts[-1] == (old,"restart",[])
    # A new turn that was still preparing when the queue arrived settles
    # before dispatch. Revoking the original browser identity forbids the send.
    opening = service.foreground_start("chat")
    marker = str(uuid.uuid4())
    async with client() as sender:
        assert (await sender.post(url,json=ask(marker,"revoked"))).status_code == 200
    identities["alice"] = "replacement"
    service.foreground_ready(opening)
    await asyncio.wait_for(service.jobs["chat"],3)
    identities["alice"] = "account1"
    async with client() as restored:
        denied = next(r for r in (await restored.get(url)).json()["receipts"] if r["requestID"]==marker)
        assert denied["state"] == "failed" and "credential" in denied["failureReason"]
    assert all(start[0] != marker for start in starts)
    async with client("bob") as other:
        assert (await other.get(url)).status_code == 404
    agent_runs.get_run("chat").evict_task.cancel()
    engine.dispose()
