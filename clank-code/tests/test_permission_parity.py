"""Native permission envelopes, including cancellation and scope isolation."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
import json

import pytest

from src import permission_mode
from src.openclank import operation_approvals
from src.openclank.native_permission_handler import ApprovalSaveError, NativePermissionHandler
from src.openclank.permission_grants import GrantStore


@pytest.fixture
def runtime(tmp_path, monkeypatch):
    auth = tmp_path / "auth.json"
    auth.write_text(json.dumps({"users": {"alice": {"account_id": "alice-id", "is_admin": True}}}))
    db = tmp_path / "app.db"
    monkeypatch.setenv("OPEN_CLANK_AUTHORITY_AUTH_PATH", str(auth))
    monkeypatch.setenv("OPEN_CLANK_AUTHORITY_DB_PATH", str(db))
    review = {"profile": "routine", "overrides": {}}
    monkeypatch.setattr(permission_mode, "_load_review", lambda owner: (review, "manual"))
    client = SimpleNamespace(resolve_native_permission=AsyncMock(return_value=True))
    return SimpleNamespace(owner="alice", identity={"subject_id": "alice-id"}, is_alive=lambda user: user == "alice",
                           supervisor=SimpleNamespace(client=client), review=review, store=GrantStore(str(db)))


def turn(name="chat"):
    return SimpleNamespace(session=SimpleNamespace(session_id=name, workspace_id=""))


async def ask(handler, t, **detail):
    ready = asyncio.Queue()
    pending = asyncio.create_task(handler.ask_host(
        t, "network_read", dict({"tool": "web_search", "actor": "main", "binding": "a"*64}, **detail),
        AsyncMock(return_value=True), ready.put_nowait))
    return pending, await asyncio.wait_for(ready.get(), 1)


def answer(handler, card, option):
    return handler.resolve(card["request_id"], option, owner="alice", session_id=card["session_id"], current=lambda: True)


@pytest.mark.asyncio
async def test_workspace_reset_leaves_other_workspace_pending(runtime):
    handler = NativePermissionHandler(runtime)
    first, second = turn("first"), turn("second")
    first.session.workspace_id = "ws-a"
    second.session.workspace_id = "ws-b"
    pending, card = await ask(handler, first)
    other, other_card = await ask(handler, second)
    try:
        assert await handler.reject_pending(owner="alice", workspace_id="ws-a") == 1
        assert not await pending
        assert not await answer(handler, card, "once")
        assert not other.done()
        assert await answer(handler, other_card, "once") and await other
    finally:
        handler.forget_turn(first)
        handler.forget_turn(second)


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", ["chat", "always"])
async def test_reopen_revoke_and_stop(runtime, scope):
    t = turn()
    handler = NativePermissionHandler(runtime)
    pending, card = await ask(handler, t)
    assert card["options"] == ["once", "chat", "always", "reject"]
    assert card["detail"]["review_categories"] == ["network_read"]
    card["options"].append("workspace")
    assert not await answer(handler, card, "workspace")
    assert await answer(handler, card, scope)
    assert await pending
    assert not await answer(handler, card, scope)
    handler = NativePermissionHandler(runtime)
    assert await asyncio.wait_for(handler.ask_host(t, "network_read",
        {"tool": "web_search", "actor": "main", "binding": "a"*64}, AsyncMock(return_value=True),
        lambda _: pytest.fail("unexpected repeat")), 1)
    if scope == "chat":
        other, other_card = await ask(handler, turn("fork"))
        assert await handler.reject_pending(owner="alice", session_id="fork") == 1
        assert not await other
    pending, card = await ask(handler, t, binding="b"*64)
    handler.forget_turn(t)
    assert not await pending and not await answer(handler, card, "always")
    saved, = runtime.store.list_records(owner="alice")
    assert runtime.store.revoke(saved["id"], owner="alice")
    pending, card = await ask(handler, t)
    assert await answer(handler, card, "reject")
    assert not await pending


@pytest.mark.asyncio
async def test_private_child_and_settings_changes(runtime, monkeypatch):
    handler = NativePermissionHandler(runtime)
    private = turn("private")
    handler.bind_turn(private, incognito=True)
    for t, detail in [(private, {}), (turn(), {"_child": True})]:
        pending, card = await ask(handler, t, **detail)
        assert card["once_or_reject"] and not await answer(handler, card, "always")
        assert await answer(handler, card, "once") and await pending
    pending, card = await ask(handler, turn())
    runtime.review["overrides"]["network_read"] = "ask"
    assert not await answer(handler, card, "always")
    runtime.review["overrides"]["network_read"] = "deny"
    assert not await answer(handler, card, "once")
    assert await answer(handler, card, "reject") and not await pending
    runtime.review["overrides"].clear()
    monkeypatch.setattr(operation_approvals, "record_exact_approval", lambda **kwargs: False)
    pending, card = await ask(handler, turn())
    with pytest.raises(ApprovalSaveError):
        await answer(handler, card, "chat")
    assert handler.pending_for("chat") and not pending.done()
    assert await answer(handler, card, "reject") and not await pending


@pytest.mark.asyncio
async def test_engine_rejection_rolls_back_new_grant(runtime):
    handler = NativePermissionHandler(runtime)
    t = turn()
    runtime.supervisor.client.resolve_native_permission.return_value = False
    authority = SimpleNamespace(permission_current=AsyncMock(return_value=True),
                                permission_context=lambda e: (False, False, False))
    card = await handler.present(t, dict(tool_name="webfetch", permission="webfetch", permission_id="p",
        receipt_id="r", patterns=["https://example.org/?secret=hidden"], arguments_sha256="b"*64), authority)
    assert "hidden" not in str(card) and "always" in card["options"]
    assert not await answer(handler, card, "always")
    assert not runtime.store.list_records(owner="alice")


@pytest.mark.parametrize("permission", ["native-file-mutation", "native-shell-destructive"])
def test_confirmation_does_not_invalidate_its_own_workspace(runtime, tmp_path, monkeypatch, permission):
    from tests.permission_authority import bind_test_workspace
    from src.openclank.file_policy import FilePolicyRepository
    bind_test_workspace(monkeypatch, tmp_path, tmp_path)
    repo = FilePolicyRepository(tmp_path / "authority.db")
    repo.sync_subjects({"alice": {"account_id": "alice-id", "is_admin": True}})
    # Native Files and shell pin this version before requesting confirmation.
    generation = repo.generation()
    assert operation_approvals.record_operation_approval(
        owner="alice", permission_type=permission, pattern="*", resource="b"*64,
        target_path=str(tmp_path), workspace_id="workspace-a", lifetime="workspace")
    assert generation == repo.generation()
    binding, = repo.list_bindings(subject_id="alice-id", binding_class="operation")
    assert repo.revoke_binding(binding.id, actor_subject_id="alice-id")
    assert generation != repo.generation()


@pytest.mark.parametrize("mode", ["auto", "yolo"])
def test_missing_desktop_consent_still_offers_scope(runtime, monkeypatch, mode):
    monkeypatch.setattr(permission_mode, "_load_review", lambda owner: ({"profile": "legacy", "overrides": {}}, mode))
    receipt = SimpleNamespace(desktop_needs=("accessibility",), desktop_scope={
        "action": "desktop_input", "digest": "b" * 64, "label": "exact action"})
    review = NativePermissionHandler(runtime)._review(
        turn(), "desktop", None, {"tool": "control_desktop"}, desktop=receipt)
    assert review.payload["options"] == ["once", "chat", "always", "reject"]
    assert review.policy().action == "scoped"
    assert not review.remembered()


@pytest.mark.parametrize("tool", ["bash", "write_file", "edit_file"])
def test_engine_only_defers_local_review_to_bound_host(tool):
    from src.openclank.native_o08_turn import NativeO08Turn
    receipt = SimpleNamespace(tool=tool, receipt_id="receipt", engine_review=False)
    binding = SimpleNamespace(intercepts=None)
    authority = SimpleNamespace(_calls={"call": receipt}, _host_tools={tool: binding},
                                _review_owner="alice", _review_interactive=True,
                                _parent=None, _detached=False)
    event = {"tool_call_id": "call", "receipt_id": "receipt"}
    assert NativeO08Turn.permission_context(authority, event) == (False, False, False)
    binding.intercepts = object()
    assert NativeO08Turn.permission_context(authority, event) == (True, False, False)


@pytest.mark.asyncio
@pytest.mark.parametrize("stop", ["cancel", "stale", "forget", "reset", "disconnect"])
async def test_host_delivery_interrupted_does_not_save(runtime, stop):
    handler = NativePermissionHandler(runtime)
    t = turn()
    ready = asyncio.Queue()
    checking = asyncio.Event()
    resume = asyncio.Event()
    calls = 0

    async def current():
        nonlocal calls
        calls += 1
        if calls == 3:
            checking.set()
            await resume.wait()
            return stop != "stale"
        return True

    pending = asyncio.create_task(handler.ask_host(
        t, "network_read", {"tool": "web_search", "actor": "main", "binding": "a"*64},
        current, ready.put_nowait))
    card = await asyncio.wait_for(ready.get(), 1)
    saving = asyncio.create_task(answer(handler, card, "always"))
    await asyncio.wait_for(checking.wait(), 1)
    if stop == "cancel":
        pending.cancel()
    elif stop == "forget":
        handler.forget_turn(t)
    elif stop == "reset":
        assert await handler.reject_pending(owner="alice", session_id="chat") == 1
    elif stop == "disconnect":
        saving.cancel()
    resume.set()
    outcome, = await asyncio.gather(pending, return_exceptions=True)
    assert not runtime.store.list_records(owner="alice")
    if stop == "disconnect":
        with pytest.raises(asyncio.CancelledError):
            await saving
    else:
        assert not await asyncio.wait_for(saving, 1)
    assert outcome is False or isinstance(outcome, asyncio.CancelledError)
