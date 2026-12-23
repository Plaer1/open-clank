"""Checkbox proof and sequence interruption without a live user desktop."""
import asyncio
import io
import json
import os
import secrets
import time
from types import SimpleNamespace

import pytest

from desktop_focus_fixture import measure_dispatch
from src.openclank.computer_control import a11y_client, protocol
from src.openclank.computer_control.checkbox_sequence import CheckboxSequence
from src.openclank.computer_control import macos_helper


def checkbox(element="1", checked=True):
    return {"snapshot_id": "0" * 16, "element": element, "checked": checked,
            "target": {"app": "Fixture", "window": "Preferences", "role": "check box", "name": "Notify"}}


def test_checkbox_wire_rejects_ambiguous_success():
    raw = {"action": "set_checkbox", **checkbox()}
    call = protocol.parse_call(raw)
    assert json.loads(protocol.a11y_request_line(call))["checked"] is True
    assert "checked" in protocol.approval_summary(call)
    with pytest.raises(protocol.ProtocolError):
        protocol.parse_call({**raw, "checked": 1})
    for dispatch, verified in [("none", False), ("once", 1), ("once", [])]:
        data = {"ok": True, "outcome": "checkbox_state", "dispatch": dispatch, "verified": verified}
        assert protocol.parse_a11y_reply(json.dumps(data).encode() + b"\n", "checkbox")["code"] == "invalid_reply"


@pytest.mark.parametrize("case", ["already_correct", "toggle", "mixed", "changed_window", "same_label_replaced"])
def test_mac_checkbox_uses_live_object_identity(monkeypatch, case):
    app = {"pid": 123, "name": "Fixture", "exe": "/test/fixture", "start": 99, "uid": os.getuid()}
    windows = ["window"]
    children = ["checkbox", "decoy"]
    checked = {"checkbox": None if case == "mixed" else case == "already_correct", "decoy": False}
    reads = []
    clicks = []
    replies = []
    snapshot_id = "0" * 16

    def emit(result):
        replies.append(result)
        if "snapshot_id" in result and case == "same_label_replaced":
            children.reverse()

    def perform(element, action):
        clicks.append((element, action))
        checked[element] = not checked[element]
        if case == "changed_window":
            windows[:] = ["dialog"]
        return True

    def read_state(element):
        reads.append(element)
        return checked[element]

    def text(element, attribute):
        if attribute == "AXRole":
            return "AXCheckBox" if element in checked else "AXWindow"
        if attribute == "AXTitle":
            return "Notify" if element in checked else "Preferences"
        return ""

    def array(element, attribute, limit):
        if attribute == "AXWindows":
            return windows[:]
        return children[:] if element == "window" else []

    mac = macos_helper.macos
    monkeypatch.setattr(mac, "permission_status", lambda: {"accessibility": True})
    monkeypatch.setattr(mac, "processes", lambda: [app])
    monkeypatch.setattr(mac, "process_info", lambda pid: app)
    monkeypatch.setattr(mac, "ax_application", lambda pid: "app")
    monkeypatch.setattr(mac, "ax_retain", lambda obj: obj)
    monkeypatch.setattr(mac, "ax_release", lambda obj: None)
    monkeypatch.setattr(mac, "ax_equal", lambda left, right: left == right)
    monkeypatch.setattr(mac, "ax_text", text)
    monkeypatch.setattr(mac, "ax_array", array)
    monkeypatch.setattr(mac, "ax_action_names", lambda element: ["AXPress"])
    monkeypatch.setattr(mac, "ax_perform", perform)
    monkeypatch.setattr(mac, "ax_checkbox_value", read_state)
    monkeypatch.setattr(macos_helper, "out", emit)
    monkeypatch.setattr(secrets, "token_hex", lambda size: snapshot_id)
    requests = [{"v": 1, "op": "app_state", "app": {"pid": 123}},
                {"v": 1, "op": "act", "snapshot_id": snapshot_id, "element": "0", "action": "set_checkbox", "checked": True}]
    monkeypatch.setattr(macos_helper.sys, "stdin", io.StringIO("".join(json.dumps(row) + "\n" for row in requests)))
    macos_helper.run_a11y()

    result = replies[-1]
    if case in ("mixed", "same_label_replaced"):
        assert result["code"] == ("checkbox_state_unreadable" if case == "mixed" else "stale_element")
    elif case == "changed_window":
        assert result["verified"] == "unknown"
    else:
        assert result["verified"] is True
    assert clicks == ([("checkbox", "AXPress")] if case in ("toggle", "changed_window") else [])
    assert "decoy" not in reads


@pytest.mark.parametrize("interruption", ["denied", "replaced", "no_reply", "stop", None])
def test_sequence_requires_exact_proof_and_spends_prefix(interruption):
    async def run():
        runner = CheckboxSequence()
        sent = []
        grants = []
        current_epoch = 0

        async def apply_step(step, args, approve, allow, state):
            if not await approve(protocol.args_digest(args)):
                return {"outcome": "approval_required"}
            if step["element"] == "1":
                return {"outcome": "checkbox_verified", "verified": True, "dispatch": "none"}
            if interruption == "replaced":
                return {"outcome": "stale_element"}
            sent.append(step["element"])
            if interruption == "no_reply":
                return {"outcome": "outcome_unknown"}
            return {"outcome": "checkbox_verified", "verified": True, "dispatch": "once"}

        async def approve(digest):
            grants.append(digest)
            return interruption != "denied" or len(grants) == 1

        async def invoke(raw):
            return await runner.run(protocol.parse_call(raw), raw, approve, {}, state, apply_step)

        async def epoch():
            return current_epoch

        state = SimpleNamespace(epoch=epoch)
        first = {"action": "begin_checkbox_sequence", "steps": [checkbox(), checkbox("2")]}
        progress = await invoke(first)
        assert progress["completed_steps"] == 1
        assert "Approve step 1 only" in protocol.approval_summary(protocol.parse_call(first))
        assert sent == []
        next_step = {"action": "advance_checkbox_sequence", "sequence_id": progress["sequence_id"],
                     "step_number": 2, "steps": [checkbox("2")]}
        ledger = protocol.ApprovalRegistry()
        parsed = protocol.parse_call(next_step)
        assert ledger.claim_sequence_step("user", "session", parsed)
        assert not ledger.claim_sequence_step("user", "session", parsed)
        if interruption == "stop":
            current_epoch += 1
        result = await invoke(next_step)
        assert result["completed_steps"] == (2 if interruption is None else 1)
        assert (result.get("uncertain_step") == 2) is (interruption == "no_reply")
        assert (await invoke(next_step))["outcome"] == "sequence_expired"
        assert sent == (["2"] if interruption in (None, "no_reply") else [])
        assert grants[0] == protocol.args_digest(first)
        if interruption != "stop":
            assert grants[1] == protocol.args_digest(next_step)

    asyncio.run(run())


@pytest.mark.parametrize("case", ["verified", "lost_reply", "lease_revoked"])
def test_exact_checkbox_proof_requires_current_lease(monkeypatch, case):
    async def run():
        raw = {"action": "set_checkbox", **checkbox()}
        call = protocol.parse_call(raw)
        epoch = 1
        sends = []

        async def host_epoch():
            return epoch

        async def precheck(*args):
            return None

        async def approve(digest):
            return digest == protocol.args_digest(raw)

        async def exchange(line, expected, timeout):
            nonlocal epoch
            assert expected == "checkbox"
            sends.append(line)
            if case == "lost_reply":
                return None
            if case == "lease_revoked":
                epoch += 1
            return {"ok": True, "outcome": "checkbox_state", "verified": True, "dispatch": "once"}

        async def close():
            pass

        snapshot = {"nodes": {"1": ("check box", "Notify")}, "app": "Fixture",
                    "window": "Preferences", "made": time.monotonic()}
        helper = SimpleNamespace(active=lambda: True, epoch=1, lock=asyncio.Lock(),
                                 snaps={call["snapshot_id"]: snapshot}, exchange=exchange, close=close)
        monkeypatch.setattr(a11y_client, "A", helper)
        monkeypatch.setattr(a11y_client, "_platform_ok", lambda: True)
        monkeypatch.setattr(a11y_client, "_helper_argv", lambda: ["test"])
        state = SimpleNamespace(epoch=host_epoch, precheck=precheck)
        result = await a11y_client.element_action(call, raw, approve, {"accessibility": True, "control": True}, state)
        assert len(sends) == 1
        assert result["outcome"] == ("checkbox_verified" if case == "verified" else "outcome_unknown")
        assert (result.get("verified") is True) is (case == "verified")
        assert "Notify" not in json.dumps(result)

    asyncio.run(run())


@pytest.mark.parametrize("scenario", ["preserved", "interference", "takeover", "inconclusive"])
def test_fixture_distinguishes_focus_pointer_and_missing_samples(scenario):
    async def run():
        foreground = "decoy"
        pointer = (30, 40)
        taken = False
        stop = asyncio.Event()

        async def dispatch():
            nonlocal foreground, pointer, taken
            await asyncio.sleep(0.015)
            if scenario == "interference":
                foreground, pointer = "fixture", (2, 5)
            elif scenario == "takeover":
                taken = True
            await asyncio.sleep(0.02)
            return "stopped" if stop.is_set() else "performed"

        async def probe():
            if scenario == "inconclusive":
                raise OSError("sample unavailable")
            return foreground, pointer

        result = await measure_dispatch(dispatch, probe, lambda: stop_and_return(stop),
                                        "decoy", lambda: taken, interval=0.005)
        assert result["observation"] == scenario
        assert (result["focus_changes"] > 0) is (scenario == "interference")
        assert (result["pointer_changes"] > 0) is (scenario == "interference")

    async def stop_and_return(stop):
        stop.set()

    asyncio.run(run())
