"""Round trip host cards through the chat endpoints without executing tools."""

import asyncio
from types import SimpleNamespace

import pytest
from fastapi import APIRouter, HTTPException


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["file", "shell"])
@pytest.mark.parametrize("saved", [True, False])
async def test_host_card_restores_and_only_confirms_persisted_grant(monkeypatch, tmp_path, kind, saved):
    from core import database
    from routes import chat_routes, session_routes
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from src import permission_mode, shell_policy
    from src.agent_tools.filesystem_tools import _require_file_approval
    from src.openclank import operation_approvals

    engine = create_engine(f"sqlite:///{tmp_path / 'state.sqlite'}")
    database.Session.__table__.create(engine)
    factory = sessionmaker(bind=engine)
    with factory.begin() as db:
        db.add(database.Session(id="a", owner="alice", model="model", name="", endpoint_url="",
                                provider_model_route_id="route", mimo_state={"pending_permission": {"request_id": "stale"}}))
    monkeypatch.setattr(session_routes, "SessionLocal", factory)
    monkeypatch.setattr(session_routes, "router", APIRouter(prefix="/api"))
    for module in (session_routes, chat_routes):
        monkeypatch.setattr(module, "effective_user", lambda req: req.state.current_user)
    monkeypatch.setattr(chat_routes, "_verify_session_owner", session_routes._verify_session_owner)
    manager = SimpleNamespace(sessions={})
    get = next(r.endpoint for r in session_routes.setup_session_routes(manager, {}).routes
               if getattr(r, "path", "").endswith("/{sid}/mimo-state"))
    post = next(r.endpoint for r in chat_routes.setup_chat_routes(manager, None, None, None, None, None).routes
                if getattr(r, "path", "").endswith("/{session_id}/permission"))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()),
                              state=SimpleNamespace(current_user="alice", authenticated=True))
    decision = permission_mode.ReviewDecision("scoped", "review")
    monkeypatch.setattr(permission_mode, "evaluate_review", lambda *args, **kwargs: decision)
    monkeypatch.setattr(shell_policy, "shell_execution_review", lambda *args, **kwargs: decision)
    monkeypatch.setattr(shell_policy, "append_shell_audit", lambda **kwargs: None)
    monkeypatch.setattr(operation_approvals, "canonical_workspace_id", lambda *args: "")
    monkeypatch.setattr(operation_approvals, "match_operation_approval", lambda **kwargs: False)
    monkeypatch.setattr(operation_approvals, "record_operation_approval", lambda **kwargs: saved)
    queue = asyncio.Queue()
    ctx = dict(owner="alice", session_id="a", workspace=str(tmp_path), progress_cb=queue.put)
    if kind == "file":
        operation = _require_file_approval("delete", ctx=ctx, owner="alice", workspace=str(tmp_path),
                                           source=str(tmp_path / "note"))
    else:
        operation = shell_policy._require_shell_approval_grant("echo hello", ctx=ctx, cwd=str(tmp_path),
                                                              containment="host")
    task = asyncio.create_task(operation)
    try:
        card = (await asyncio.wait_for(queue.get(), 2))["data"]
        assert any(choice["id"] == "chat" and choice["scope"] for choice in card["choices"])
        assert (await get(request, "a", refresh=True))["pending_permission"] == card
        request.state.api_token = True
        assert (await get(request, "a", refresh=True))["pending_permission"] is None
        request.state.api_token = False
        if saved:
            assert (await post(request, "a", card["request_id"], "chat"))["remembered_scope"] == "chat"
            assert await task
        else:
            with pytest.raises(HTTPException) as exc:
                await post(request, "a", card["request_id"], "chat")
            assert exc.value.status_code == 409
            with pytest.raises((PermissionError, shell_policy.ShellApprovalError), match="persist"):
                await task
        assert (await get(request, "a", refresh=True))["pending_permission"] is None
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_acp_recovery_needs_current_turn_in_the_correct_worker(monkeypatch):
    from src.openclank import transcript_projection
    from src.openclank.acp_supervisor_adapter import AcpSupervisorAdapter

    request = SimpleNamespace(owner="alice", odysseus_session_id="chat", session_id="engine",
                              turn_id="turn", revision=4, _future=asyncio.get_running_loop().create_future(),
                              payload=lambda: {"request_id": "live"})
    projection = {"mimo_session_id": "engine", "active_turn_id": "turn", "transcript_revision": 3}
    monkeypatch.setattr(transcript_projection, "get_projection", lambda sid, owner: projection)
    worker = SimpleNamespace(_owner="alice", is_alive=lambda: True,
                             permission_handler=SimpleNamespace(pending_requests={"live": request}))
    pool = SimpleNamespace(_key=lambda name: name, _workers={"other": SimpleNamespace(_owner="bob"), "active": worker})
    supervisor = AcpSupervisorAdapter(pool)
    assert supervisor.pending_permission_for("chat", owner="alice") is None
    projection["transcript_revision"] = 4
    assert supervisor.pending_permission_for("other", owner="alice") is None
    assert supervisor.pending_permission_for("chat", owner="alice") == {"request_id": "live"}
    request._future.set_result("once")
    assert supervisor.pending_permission_for("chat", owner="alice") is None


@pytest.mark.asyncio
async def test_native_route_forwards_lifetime_and_checks_receipt(monkeypatch):
    from routes import chat_routes
    from unittest.mock import AsyncMock

    resolver = AsyncMock(side_effect=[True, True, True, False])
    native = SimpleNamespace(native_permission_handler_for=lambda owner: SimpleNamespace(resolve=resolver))
    current = lambda: True
    monkeypatch.setattr("src.openclank.native_browser_interaction.browser_native_interaction", lambda request, owner: (native, current))
    monkeypatch.setattr(chat_routes, "effective_user", lambda request: "alice")
    monkeypatch.setattr(chat_routes, "_verify_session_owner", lambda request, sid: "alice")
    post = next(r.endpoint for r in chat_routes.setup_chat_routes(None, None, None, None, None, None).routes
                if getattr(r, "path", "").endswith("/{session_id}/permission"))
    request = SimpleNamespace(state=SimpleNamespace(authenticated=True))
    for option in ("chat", "workspace", "once"):
        result = await post(request, "a", "native_perm_1", option)
        resolver.assert_awaited_with("native_perm_1", option, owner="alice", session_id="a", current=current)
        assert result.get("remembered_scope") == (option if option != "once" else None)
    with pytest.raises(HTTPException) as exc:
        await post(request, "a", "native_perm_1", "always")
    assert exc.value.status_code == 409
