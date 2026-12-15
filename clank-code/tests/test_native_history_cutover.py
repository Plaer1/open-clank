import asyncio
from contextlib import asynccontextmanager
import threading
from types import SimpleNamespace

import pytest

from src.openclank import chat_routing, native_history_cutover as cutover, native_managed_provider
from src.openclank import session_file_history, workspace_policy_service
from src.openclank.agent_supervisor import AgentSupervisorAdmissionError


def test_browser_scope_preserves_only_exact_transferred_binding(monkeypatch, tmp_path):
    from core import database
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from src.openclank.native_turn_state import _STATE_KEY, transferred_native_browser_binding

    engine = create_engine(f"sqlite:///{tmp_path / 'browser-binding.sqlite'}")
    database.Session.__table__.create(engine)
    sessions = sessionmaker(engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    owner, account, chat = "alice", "acct-a", "chat-a"
    with sessions() as db:
        original = {"owner": owner, "stableChatID": chat, "authorityWorkspaceID": "ws", "physicalCwd": str(tmp_path),
                    "workspaceRevision": 7, "engineSessionID": "ses_original"}
        active = {"workspace_id": "ws", "workspace_directory": str(tmp_path), "engine_session_id": "ses_original"}
        transfer = {"account": account, "originalBinding": original}
        state = {_STATE_KEY: {"binding": active, "transfer": transfer}}
        db.add(database.Session(id=chat, owner=owner, workspace_id="ws", name="Browser", endpoint_url="", model="fixture",
                                mimo_state=state))
        db.commit()
    assert transferred_native_browser_binding(owner=owner, account=account, session_id=chat) == original
    assert not transferred_native_browser_binding(owner=owner, account="foreign", session_id=chat)
    with sessions() as db:
        row = db.get(database.Session, chat)
        row.workspace_id = "changed"
        db.commit()
    assert not transferred_native_browser_binding(owner=owner, account=account, session_id=chat)


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["busy", "stop-unknown", "cancelled", "moves", "legacy-moves"])
async def test_cutover_holds_authority_until_donor_stops_and_import_completes(tmp_path, monkeypatch, case):
    owner, chat, account = "alice", "chat", "account"
    binding = {"authorityWorkspaceID": "workspace", "physicalCwd": str(tmp_path), "engineSessionID": "ses_original", "mappingRevision": 2}
    events = []
    fence = set()
    importing = threading.Event()
    permit = threading.Event()

    @asynccontextmanager
    async def hold_chat(session, *, blocking):
        assert session == chat and blocking is False
        events.append("chat locked")
        yield "guard"
        events.append("chat unlocked")

    async def stop(key):
        assert key == owner and fence == {owner}
        events.append("stop")
        if case == "stop-unknown":
            return [(object(), object())]
        process.returncode = 0
        return [(worker, process)]

    def transfer(*args, **kwargs):
        assert fence == {owner} and kwargs["current"]()
        assert kwargs["chat"] == chat and kwargs["actor_instance"] == "current actor"
        events.append("import")
        if case == "cancelled":
            importing.set()
            assert permit.wait(5)
        events.append("commit")

    async def actor(*args):
        return "current actor"

    session = SimpleNamespace(endpoint_id="endpoint", model="model", provider_model_route_id="route")
    runtime = SimpleNamespace(identity={"subject_id": account}, is_alive=lambda _: True, sessions={}, session_lock=lambda _: asyncio.Lock())
    mapping = SimpleNamespace(async_chat_admission_lock=hold_chat, validate_chat_guard=lambda *_: None,
                              lookup=lambda _: {"current":"ses_original", "revision":2})
    bridge = SimpleNamespace(_durable_session_map=mapping, _turns={}, mapped_sessions=lambda **_: {chat:"ses_original"},
                             mapped_session_workspace=lambda _: str(tmp_path))
    process = SimpleNamespace(returncode=None)
    worker = SimpleNamespace(_bridge=bridge, _runtime_home=tmp_path/"generation", _lifecycle_epoch="4",
                             _proc=process, is_alive=lambda: process.returncode is None)
    worker_state = SimpleNamespace(active=worker, unleased_access=False, in_flight={object():1 if case == "busy" else 0})
    pool = SimpleNamespace(_owner_lock=lambda _: asyncio.Lock(), worker_for_owner=lambda _: worker,
                           _states={owner:worker_state}, _owner_lifecycle_blocked=fence, _host_directory_closes=[],
                           _owner_lifecycle_epoch=lambda _: 4, _quiesce_owner_locked=stop, _unblock_owner_lifecycle=fence.remove,
                           _runtime_home=lambda _:tmp_path)
    native = SimpleNamespace(for_owner=lambda _: asyncio.sleep(0, result=runtime))
    lane = SimpleNamespace(native=native, _assert_current=lambda: None)
    state = SimpleNamespace(mimo_supervisor=SimpleNamespace(backend_name="acp", guarded_native_foreground=lane,
                            owner_lifecycle_pool=lambda:pool),
                            native_guarded_agent_process=SimpleNamespace(supervisor=native, profile=tmp_path),
                            session_manager=SimpleNamespace(sessions={chat:session}), auth_manager=object(),
                            files_policy_repository=SimpleNamespace(generation=lambda:3),
                            engine_verification=SimpleNamespace(binary=tmp_path/"engine"))
    monkeypatch.setenv("OPEN_CLANK_ENABLE_ACP_HISTORY_CUTOVER", "1")
    monkeypatch.setattr(cutover, "_current_native_actor", actor)
    monkeypatch.setattr(cutover, "_normal_chat_current", lambda *_: True)
    monkeypatch.setattr(cutover, "native_history_owned", lambda **_: False)
    monkeypatch.setattr(cutover, "get_managed_binding", lambda *_, **__: binding)
    monkeypatch.setattr(cutover, "canonical_snapshot", lambda *_: SimpleNamespace(revision=2))
    monkeypatch.setattr(cutover, "managed_main_execution_floor", lambda *_: 1)
    monkeypatch.setattr(cutover, "migrate_settled_acp_session", transfer)
    monkeypatch.setattr(cutover, "settled_acp_history_generation", lambda *_, **__: tmp_path/"generation")
    monkeypatch.setattr(session_file_history, "canonical_session_current", lambda *_, **__: True)
    monkeypatch.setattr(workspace_policy_service, "resolve_owned_workspace", lambda *_, **__: SimpleNamespace(path=str(tmp_path)))
    monkeypatch.setattr(chat_routing, "resolve_chat_route", lambda **_: SimpleNamespace(provider_grant_id=None, model_route_id="route"))
    monkeypatch.setattr(native_managed_provider, "supports_foreground_route", lambda *_, **__: True)
    if case == "legacy-moves":
        native._legacy_foreground = True
        native.is_alive = lambda: True
        state.native_foreground_process = state.native_guarded_agent_process
        state.native_guarded_agent_process = None
        state.mimo_supervisor.guarded_native_foreground = None

    task = asyncio.create_task(cutover.cutover_idle_acp_chat(
        state=state, owner=owner, account=account, chat=chat, is_current=lambda: True,
        automatic=case == "legacy-moves",
    ))
    if case in {"busy", "stop-unknown"}:
        with pytest.raises(AgentSupervisorAdmissionError):
            await task
        assert "import" not in events
        assert bool(fence) == (case == "stop-unknown")
        return
    if case == "cancelled":
        assert await asyncio.to_thread(importing.wait, 5)
        task.cancel()
        await asyncio.sleep(0)
        assert fence == {owner} and not task.done()
        permit.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    else:
        await task
    assert events == ["chat locked", "stop", "import", "commit", "chat unlocked"]
    assert not fence


@pytest.mark.asyncio
async def test_history_cutover_route_passes_only_current_human_admission(monkeypatch):
    from fastapi import HTTPException
    from routes import session_routes

    held = set()

    @asynccontextmanager
    async def admitted(owner):
        held.add(owner)
        try:
            yield
        finally:
            held.remove(owner)

    async def move(**args):
        assert (args["owner"], args["account"], args["chat"]) == ("alice", "account", "chat")
        assert args["is_current"]() and held == {"alice"}

    monkeypatch.setattr(cutover, "cutover_idle_acp_chat", move)
    monkeypatch.setattr(session_routes, "effective_user", lambda _: "alice")
    monkeypatch.setattr(session_routes, "_verify_session_owner", lambda *_: "alice")
    router = session_routes.setup_session_routes(SimpleNamespace(), {})
    endpoint = next(route.endpoint for route in router.routes if
                    getattr(route, "path", "") == "/api/session/{sid}/native-history/cutover")
    principal = SimpleNamespace(authenticated=True, api_token=False)
    state = SimpleNamespace(auth_manager=SimpleNamespace(account_id=lambda _: "account", username_for_account_id=lambda _: "alice"),
                            account_request_barrier=SimpleNamespace(admitted=admitted),
                            capture_original_credential=lambda *_: lambda: True)
    request = SimpleNamespace(app=SimpleNamespace(state=state), state=principal)
    assert await endpoint(request, "chat") == {"status": "native"}
    assert not held
    for name in ("api_token", "internal_tool_authenticated"):
        setattr(principal, name, True)
        with pytest.raises(HTTPException) as failed:
            await endpoint(request, "chat")
        assert failed.value.status_code == 403
        setattr(principal, name, False)


def test_unset_last_mode_only_admits_an_unused_binding_on_ordinary_chat_send(tmp_path, monkeypatch):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from core import database

    engine = create_engine(f"sqlite:///{tmp_path / 'history.sqlite'}")
    for model in (database.Session, database.ChatMessage):
        model.__table__.create(engine)
    db_factory = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", db_factory)
    with db_factory.begin() as db:
        db.add(database.Session(id="chat", owner="alice", name="Chat", model="model", endpoint_url="",
                                provider_model_route_id="route"))
    check = cutover._normal_chat_current
    assert check("chat", "alice", "route", "first")
    assert not check("chat", "alice", "route")
    assert not check("chat", "bob", "route", "first")
    with db_factory.begin() as db:
        db.add(database.ChatMessage(id="first", role="user", content="First turn", session_id="chat"))
    assert check("chat", "alice", "route", "first")
    assert not check("chat", "alice", "route", "different")
    for mode in ("agent", "plan", "research", "chat"):
        with db_factory.begin() as db:
            db.get(database.Session, "chat").mode = mode
        assert check("chat", "alice", "route", "first") == (mode == "chat")


@pytest.mark.asyncio
async def test_opening_chat_state_reads_only_and_does_not_negotiate_a_worker(tmp_path, monkeypatch):
    from fastapi import APIRouter, HTTPException
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from core import database
    from routes import session_routes
    from src.openclank.acp_supervisor_adapter import AcpSupervisorAdapter

    engine = create_engine(f"sqlite:///{tmp_path / 'state.sqlite'}")
    database.Session.__table__.create(engine)
    factory = sessionmaker(bind=engine)
    with factory.begin() as db:
        db.add(database.Session(id="fresh", owner="alice", model="model", name="", endpoint_url="", provider_model_route_id="route"))
        db.add(database.Session(id="old", owner="alice", model="model", name="", endpoint_url="", provider_model_route_id="route",
                                mode="plan", mimo_state={"pending_question": {"request_id": "stale"}, "plan_state": {"revision": 2}}))
    monkeypatch.setattr(session_routes, "SessionLocal", factory)
    monkeypatch.setattr(session_routes, "router", APIRouter(prefix="/api"))
    monkeypatch.setattr(session_routes, "effective_user", lambda req: req.state.current_user)
    manager = SimpleNamespace(sessions={})
    route = next(r.endpoint for r in session_routes.setup_session_routes(manager, {}).routes if getattr(r, "path", "").endswith("/{sid}/mimo-state"))
    supervisor = AcpSupervisorAdapter(SimpleNamespace(worker_for_owner=lambda _: None))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(mimo_supervisor=supervisor)),
                              state=SimpleNamespace(current_user="alice", authenticated=True))
    assert (await route(request, "fresh", refresh=True))["reason"] == "SESSION_NOT_READY"
    old = await route(request, "old", refresh=True)
    assert old["plan_state"] == {"revision": 2} and "pending_question" not in old
    request.state.current_user = "bob"
    with pytest.raises(HTTPException) as denied:
        await route(request, "old", refresh=True)
    assert denied.value.status_code == 404
    with factory() as db:
        row = db.get(database.Session, "fresh")
        assert row.mimo_session_id is None and not row.mimo_state and row.mode is None


def test_fresh_workspace_browser_scope_does_not_reuse_target_after_rebind(monkeypatch, tmp_path):
    from core import database, session_manager
    from routes.browser_control_routes import resolve_browser_chat_binding
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from src.openclank import file_policy, transcript_projection

    engine = create_engine(f"sqlite:///{tmp_path / 'fresh.sqlite'}")
    database.Session.__table__.create(engine)
    sessions = sessionmaker(engine)
    for module in (database, transcript_projection, session_manager):
        monkeypatch.setattr(module, "SessionLocal", sessions)
    monkeypatch.setattr(file_policy, "FilePolicyRepository", lambda: object())
    monkeypatch.setattr(workspace_policy_service, "resolve_owned_workspace",
                        lambda repo, **kwargs: SimpleNamespace(path=str(tmp_path / kwargs["workspace_id"])))
    with sessions() as db:
        db.add(database.Session(id="chat", owner="alice", workspace_id="first", model="fixture",
                                name="fixture", endpoint_url="", mimo_state={"existing": True}))
        db.commit()
    auth = SimpleNamespace(account_id=lambda owner: "account")
    def binding(account="account"):
        return resolve_browser_chat_binding("chat", owner="alice", account=account, auth_manager=auth)

    original = binding()
    assert original["authorityWorkspaceID"] == "first" and original["physicalCwd"] == str(tmp_path / "first")
    assert not binding("foreign")
    manager = SimpleNamespace(sessions={})
    setter = session_manager.SessionManager.update_session_workspace
    assert setter(manager, "chat", "first") and original == binding()
    assert setter(manager, "chat", "second") and binding()["authorityWorkspaceID"] == "second"
    assert setter(manager, "chat", "first") and original["workspaceRevision"] != binding()["workspaceRevision"]
    with sessions() as db:
        assert db.get(database.Session, "chat").mimo_state["existing"] is True
