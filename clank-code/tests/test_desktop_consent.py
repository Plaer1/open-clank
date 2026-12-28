"""Receipt and dispatch checks. No real screen or keyboard is accessed."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from src.openclank import native_desktop_worker as desktop
from src.openclank.computer_control import protocol


def test_desktop_scope_binds_target_effect_and_device(monkeypatch):
    from tests.test_computer_control_a11y import CLICK_EL

    def approval(**changes):
        return desktop.approval_scope("control_desktop", {**CLICK_EL, **changes})

    expected = approval()
    assert expected["action"] == "desktop_input"
    assert expected == approval(snapshot_id="c" * 16, element="2")
    assert expected != approval(target={**CLICK_EL["target"], "window": "Other"})
    assert expected != approval(target={**CLICK_EL["target"], "name": "Other"})
    assert not approval(target={**CLICK_EL["target"], "name": ""})
    assert not desktop.approval_scope("control_desktop", {"action": "click"})
    assert not desktop.approval_scope("inspect_desktop", {"action": "app_state", "app": {"pid": 10}})
    assert not desktop.approval_scope("capture_desktop", {"target": "window", "window_id": 10})
    assert approval(action="type_element", text="secret") != approval(action="type_element", text="other")
    assert "secret" not in str(approval(action="type_element", text="secret"))
    monkeypatch.setenv("DISPLAY", ":502")
    assert expected != approval()


def test_managed_preflight_cannot_replace_final_approval():
    registry = protocol.ApprovalRegistry()
    scope = ("owner", "session", "a" * 64)
    options = {"enabled": False, "capability": "accessibility"}
    registry.grant(*scope, once=("accessibility",))
    assert registry.temporary_settings(*scope) == ("accessibility",)
    assert not registry.temporary_settings("other", *scope[1:])
    assert not registry.temporary_settings(*scope[:2], "b" * 64)
    assert not registry.consume(*scope, enabled=False, capability="control")
    assert registry.consume(*scope, **options)
    assert not registry.consume(*scope, **options)
    assert not registry.temporary_settings(*scope)
    registry.grant(*scope, once=("accessibility",), current=lambda: False)
    assert not registry.consume(*scope, **options)
    registry.grant(*scope, once=("accessibility",))
    registry.revoke("owner")
    assert not registry.consume(*scope, **options)


@pytest.mark.asyncio
async def test_one_capture_checks_exact_call_even_when_setting_is_on(monkeypatch):
    from src import desktop_capture as capture, permission_mode

    monkeypatch.setattr(permission_mode, "evaluate_review", lambda *a, **kw: SimpleNamespace(action="allow"))
    enabled = False
    monkeypatch.setattr(capture, "capture_enabled", lambda _: enabled)
    backend = AsyncMock(return_value={"state": "captured"})
    monkeypatch.setattr(capture, "capture_desktop", backend)
    registry = protocol.ApprovalRegistry()
    args = {"target": "region", "region": [15, 40, 60, 90]}
    registry.grant("owner", "session", protocol.args_digest(args))

    async def approve(owner, digest):
        return registry.consume(owner, "session", digest)

    async def request(arguments):
        return await capture.capture_tool(json.dumps(arguments), {"owner": "owner", "files_importer": object()})

    token = capture.CAPTURE_APPROVAL.set(approve)
    try:
        with pytest.raises(capture.DesktopCaptureError, match="revoked"):
            await request({"target": "display"})
        assert await request(args) == {"state": "captured"}
        enabled = True
        with pytest.raises(capture.DesktopCaptureError, match="revoked"):
            await request(args)
        backend.assert_awaited_once()
        assert backend.await_args.kwargs["_approved"] is True
    finally:
        capture.CAPTURE_APPROVAL.reset(token)


def test_checkbox_rechecks_each_uncovered_setting(monkeypatch):
    from src.openclank.computer_control import hoststate
    monkeypatch.setattr("src.settings.get_user_setting", lambda *args: False)
    state = SimpleNamespace(precheck=lambda *a, **kw: "checked_target")
    request = {"op": "precheck", "call": {"action": "set_checkbox"},
               "settings": {"accessibility": True, "control": True}, "checkbox_once": ["control", "accessibility"]}
    for scope in ((), ("control",), ("accessibility",)):
        assert hoststate.handle_broker(state, "owner", {}, request, checkbox_once=scope)["code"] == "setting_off"
    assert hoststate.handle_broker(state, "owner", {}, request,
                                   checkbox_once=("control", "accessibility"))["code"] == "checked_target"


def test_managed_checkbox_scope_survives_verification_only(monkeypatch):
    from src.openclank.computer_control import hoststate
    from tests.test_desktop_checkbox import checkbox
    registry = protocol.ApprovalRegistry()
    monkeypatch.setattr(protocol, "REGISTRY", registry)
    monkeypatch.setattr("src.settings.get_user_setting", lambda *args: False)
    state = SimpleNamespace(precheck=lambda *a, **kw: "checked_target")
    raw = {"action": "set_checkbox", **checkbox()}
    scope = ("owner", "session", protocol.args_digest(raw))

    def check(call=raw):
        request = {"op": "precheck", "call": protocol.parse_call(call)}
        return hoststate.handle_broker(state, "owner", {"sessionID": "session"}, request)["code"]

    for valid in (False, True):
        registry.grant(*scope, once=("control", "accessibility"), current=lambda: valid)
        assert check() == "checked_target"
        assert registry.consume(*scope, enabled=False, capability="control") is valid
        assert check() == check() == ("checked_target" if valid else "setting_off")
        assert check(dict(raw, checked=False)) == "setting_off"
        assert not registry.temporary_settings(*scope)
        assert not registry.consume(*scope)
        registry.revoke("owner", "session")
        assert check() == "setting_off"


@pytest.mark.asyncio
async def test_managed_settings_and_consume_use_matching_host_contract(monkeypatch, tmp_path):
    monkeypatch.setenv("OPENCLANK_CONVERSATION_ARCHIVE_DB", str(tmp_path / "archive.sqlite3"))
    import app
    from core.middleware import INTERNAL_TOOL_HEADER, INTERNAL_TOOL_OWNER_HEADER, INTERNAL_TOOL_WORKSPACE_HEADER
    from src.openclank import lifetools_server as lt
    from src.openclank.acp_bridge import memery_broker_token
    from starlette.requests import Request

    identity = dict(sessionID="s", rootOperationID="root", actorID="agent", executionRevision=1, innerTurnID="t")
    bridge = SimpleNamespace(resolve_managed_control_turn=AsyncMock(return_value={"owner": "alice", "ownerAccountID": "acct"}))
    worker = SimpleNamespace(bridge=bridge, is_alive=lambda: True)
    supervisor = SimpleNamespace(worker_for_owner=lambda owner: worker)
    headers = {INTERNAL_TOOL_HEADER: memery_broker_token(app.INTERNAL_TOOL_TOKEN, "alice", "ws"),
               INTERNAL_TOOL_OWNER_HEADER: "alice", INTERNAL_TOOL_WORKSPACE_HEADER: "ws"}
    request = Request({"type": "http", "client": ("127.0.0.1", 10000),
                       "app": SimpleNamespace(state=SimpleNamespace(mimo_supervisor=supervisor)),
                       "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()]})
    monkeypatch.setattr(app, "auth_manager", SimpleNamespace(users={"alice": {}}, account_id=lambda owner: "acct",
                        username_for_account_id=lambda account: "alice", is_account_lifecycle_fenced=lambda owner: False))
    monkeypatch.setattr("src.settings.get_user_setting", lambda *args: False)
    monkeypatch.setattr(protocol, "REGISTRY", protocol.ApprovalRegistry())

    async def transport(op, ident, extra):
        return await app.internal_memery_tool(request, {"name": op, "arguments": {"identity": ident, **extra}})

    monkeypatch.setattr(lt, "_broker_control", transport)
    args = {"action": "list_apps"}
    digest = protocol.args_digest(args)
    protocol.REGISTRY.grant("alice", "s", digest, once=("accessibility",))
    allow = await lt._control_settings(identity, "inspect_desktop", args)
    assert allow["accessibility"] and not allow["control"]
    assert await lt._consume_control_approval(identity, digest, "inspect_desktop")
    assert not await lt._consume_control_approval(identity, digest, "inspect_desktop")
