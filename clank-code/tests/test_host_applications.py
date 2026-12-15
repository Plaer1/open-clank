import asyncio
from contextlib import nullcontext

from src.openclank import host_applications as apps


def test_game_and_authority_block_restart(monkeypatch):
    actions = []
    monkeypatch.setattr(apps, "_status", lambda: {"active_game_ids": ["377160"], "pid": 1})
    monkeypatch.setattr(apps, "_launch", lambda *args: actions.append(args))
    args = {"app": "steam", "action": "restart", "local_debugging": True}
    assert asyncio.run(apps.operate(args, lambda: True))["error"] == "game_running"
    assert asyncio.run(apps.operate(args, lambda: False))["error"] == "host_application_unavailable"
    assert not actions


def test_verified_restart_and_port_conflict(monkeypatch, tmp_path):
    actions = []
    pid = 42
    before = {"active_game_ids": [], "pid": pid, "debugging": "port_in_use"}
    monkeypatch.setattr(apps, "_status", lambda: before.copy())
    monkeypatch.setattr(apps, "_client", lambda: pid)
    monkeypatch.setattr(apps, "PROCS", tmp_path)
    monkeypatch.setattr(apps, "_launcher", lambda: "/usr/bin/steam")
    monkeypatch.setattr(apps, "_local_debug_supported", lambda: True)
    monkeypatch.setattr(apps, "_games", lambda: [])
    monkeypatch.setattr(apps, "_reserve_external_addresses", lambda stack: stack.enter_context(nullcontext()))
    monkeypatch.setattr(apps, "_debug_state", lambda: "steam_loopback")
    async def launch(*argv):
        nonlocal pid
        actions.append(argv)
        pid = None if argv[-1] == "-shutdown" else 43
        return True
    monkeypatch.setattr(apps, "_launch", launch)
    args = {"app": "steam", "action": "restart", "local_debugging": True}
    assert asyncio.run(apps.operate(args, lambda: True))["error"] == "debug_port_unavailable"
    assert not actions
    before["debugging"] = "off"
    assert asyncio.run(apps.operate(args, lambda: True))["pid"] == 43
    assert actions == [("/usr/bin/steam", "-shutdown"), ("/usr/bin/steam", "-cef-enable-debugging")]


def test_unverified_client_stays_running(monkeypatch):
    before = {"pid": 42, "active_game_ids": [], "debugging": "off"}
    monkeypatch.setattr(apps, "_status", lambda: before)
    monkeypatch.setattr(apps, "_launcher", lambda: "/usr/bin/steam")
    monkeypatch.setattr(apps, "_local_debug_supported", lambda: False)
    result = asyncio.run(apps.operate({"app": "steam", "action": "restart", "local_debugging": True}, lambda: True))
    assert result == {**before, "error": "unverified_loopback_client", "message": "This Steam build has not been verified for local debugging. Steam was left running."}
