"""One private desktop tool process per admitted native actor and turn."""

import asyncio
import json
import os
from pathlib import Path
import sys

CONFIRMED = {"control_desktop", "inspect_desktop", "capture_desktop"}
TOOLS = CONFIRMED | {"control_desktop_status"}
LIMIT = 256 * 1024


def _line(message):
    data = json.dumps(message, ensure_ascii=False, allow_nan=False).encode()
    if len(data) > LIMIT:
        raise ValueError("Desktop message exceeds limit")
    return data + b"\n"


def authorized_owner(owner, tool):
    from src.tool_security import owner_is_admin_or_single_user, owner_regular_agent_enabled

    return owner_is_admin_or_single_user(owner) or (tool in {"inspect_desktop", "capture_desktop"} and owner_regular_agent_enabled(owner))


def settings(owner):
    from src.settings import get_user_setting

    return {name: get_user_setting(key, owner, False) is True for name, key in (
        ("control", "desktop_control_enabled"), ("accessibility", "desktop_accessibility_enabled"),
        ("capture", "desktop_capture_enabled"),
        ("action_log", "desktop_action_log_enabled"), ("multi_agent", "desktop_multi_agent_same_app_enabled"),
    )}


def required_settings(tool, call):
    from src.openclank.computer_control import protocol
    if tool == "capture_desktop":
        return () if call.get("action") in ("readiness", "correct") else ("capture",)
    if tool == "inspect_desktop":
        return () if call["action"] == "handshake" else ("accessibility",)
    if (call["action"] in protocol.ELEMENT_ACTIONS + protocol.SEQUENCE_ACTIONS
            or (call["action"] == "hand_over_file" and call.get("direction") == "upload"
                and "expected_revision" in call)):
        return ("control", "accessibility")
    return ("control",)


def device_identity():
    import platform
    # Keep local filesystem identities out of card labels. A copied profile must
    # not authorize an unrelated machine with the same friendly hostname.
    try:
        home = Path.home().stat()
    except (RuntimeError, OSError):
        return ()
    return (sys.platform, platform.node(), os.getuid() if hasattr(os, "getuid") else os.getenv("USERNAME"),
            os.getenv("WAYLAND_DISPLAY"), os.getenv("DISPLAY"), home.st_dev, home.st_ino)


def approval_scope(tool, call):
    """A reusable decision authorizes a target and effect. Each dispatch still needs its exact receipt."""
    from src.openclank.computer_control import protocol
    from src.openclank.operation_approvals import exact_approval_digest
    from src.permission_mode import DESKTOP_REVIEW_CATEGORIES

    action = call.get("action", "capture")
    target = dict(call)
    label = action.replace("_", " ")
    if tool == "inspect_desktop":
        if action == "handshake" or "pid" in call.get("app", {}):
            return {}
        if "app" in call:
            label += " · " + call["app"]["name"]
    elif tool == "capture_desktop":
        if action != "capture" or "window_id" in call or call.get("target") == "window":
            return {}
        label = capture_summary(call)
    elif action in protocol.ELEMENT_ACTIONS:
        element = call["target"]
        if not all(element.values()):
            return {}
        target.pop("snapshot_id")
        target.pop("element")
        label += " · " + element["app"] + " · " + element["role"]
    elif action != "begin" or call.get("clipboard"):
        # Coordinates, file transfers, clipboard writes and sequence steps have no stable reusable target.
        return {}
    device = device_identity()
    if not device or not device[1]:
        return {}
    machine = device[1]
    category = DESKTOP_REVIEW_CATEGORIES[tool]
    digest = exact_approval_digest(category, {"tool": tool, "device": device, "target": target})
    return {"action": category, "digest": digest, "label": f"{machine} · {label}"}


def capture_summary(call):
    if call.get("action") == "readiness":
        return "Check desktop capture readiness"
    if call.get("action") == "correct":
        return "Correct OCR on an existing capture"
    target = call.get("target", "portal" if sys.platform.startswith("linux") else "display")
    detail = call.get("window_id") or call.get("display") or call.get("region") or call.get("crop")
    return (f"Capture {target}" + (f" {detail}" if detail else "") +
            (" with OCR" if call.get("ocr") else "") + " and save in Files")


def with_guidance(result):
    """Give the agent a concrete recovery step without mistaking OS denial for a missing Clank grant."""
    reason = result.get("reason") or result.get("outcome")
    if reason in {"desktop_accessibility_disabled", "desktop_control_disabled"}:
        hint = "Check Open Clank Settings → Permissions → Desktop permissions."
    elif reason in {"no_interactive_session", "no_wayland_session"}:
        hint = "Run Open Clank in the signed-in desktop session on the host."
    elif reason in {"accessibility_disabled", "bus_unavailable", "denied", "permission_required"}:
        if sys.platform == "darwin":
            hint = "Check System Settings → Privacy & Security → Accessibility for Open Clank."
        elif sys.platform == "win32":
            hint = "Check that the target window is in the same Windows session and is not elevated."
        elif reason in {"accessibility_disabled", "bus_unavailable"}:
            hint = "Check the host desktop's Accessibility settings and AT-SPI service."
        else:
            hint = "Desktop sharing was not granted in the system chooser. Wait for the user before trying again."
    else:
        return result
    return {**result, "hint": hint}


def standing_consent(owner, tool, needs):
    """A general Agent entitlement is not a standing grant to read windows."""
    from src.permission_mode import DESKTOP_REVIEW_CATEGORIES, _load_review
    if not needs:
        return True
    review, _ = _load_review(owner)
    categories = {DESKTOP_REVIEW_CATEGORIES[tool]}
    if "accessibility" in needs:
        categories.add("desktop_observe")
    if review["profile"] == "strict" or any(review["overrides"].get(c) in ("ask", "deny", "scoped") for c in categories):
        return False
    enabled = settings(owner)
    if not all(enabled.get(key) is True for key in needs):
        return False
    if "accessibility" in needs and owner:
        from routes.prefs_routes import _load_for_user
        try:
            return _load_for_user(owner).get("desktop_accessibility_enabled") is True
        except (OSError, ValueError):
            return False
    return True


class NativeDesktopWorker:
    def __init__(self, owner, account, identity, current):
        self.owner, self.account = owner, account
        self.identity, self.current = dict(identity), current
        self.proc = self.reader = self.active = None
        self.lock = asyncio.Lock()
        self.closed = False

    def is_alive(self):
        return not self.closed and self.proc is not None and self.proc.returncode is None

    async def _send(self, message):
        self.proc.stdin.write(_line(message))
        await self.proc.stdin.drain()

    async def _read(self):
        from src.openclank.computer_control import hoststate

        try:
            while raw := await self.proc.stdout.readline():
                event = json.loads(raw)
                active = self.active
                if "result" in event:
                    if active and not active["future"].done():
                        active["future"].set_result(event["result"])
                    continue
                reply = None
                if event.get("op") == "control_lease" and self.current() and self.is_alive():
                    request = event["extra"]["request"]
                    # Only revocation is allowed outside an active request.
                    if request["op"] == "helper_takeover" or active and await active["current"]():
                        if request["op"] in {"complete_windows_launch", "complete_macos_launch"}:
                            turn = (self.account, self.identity["rootOperationID"], self.identity["executionRevision"], self.identity["innerTurnID"])
                            scope = (self.owner, self.identity["sessionID"], self.identity["actorID"], request["reservation"])
                            record = hoststate.STATE.prepare_launch(*scope, turn)
                            try:
                                if (not await asyncio.to_thread(hoststate.STATE.wait_launch_ready, record) or not self.is_alive()
                                        or not self.current() or not await active["current"]()):
                                    raise ValueError("Desktop launch authority expired")
                                hoststate.STATE.commit_launch(*scope, record, turn)
                                reply = {"ok": True}
                            finally:
                                hoststate.STATE.cancel_windows_launch(*scope, turn)
                        else:
                            # One invocation checks the same target before approval, before input and after input.
                            scoped = ()
                            if (request["op"] == "precheck" and active
                                    and active["checkbox_once"] and active["args"] == request.get("call")):
                                scoped = active["checkbox_once"]
                            reply = hoststate.handle_broker(hoststate.STATE, self.owner, self.identity, request,
                                checkbox_once=scoped,
                                account=self.account, holder=self, holder_current=self.current)
                elif event.get("op") == "approve" and active and self.current() and await active["current"]():
                    reply = active["consume"](event["extra"]["digest"])
                    active["approved"] = reply is True
                elif event.get("op") == "control_open_resource" and active and active["approved"]:
                    args = active["args"]
                    request = event["extra"].get("request")
                    if (args.get("action") == "open_resource" and request == {"resource_ref": args["resource_ref"], "app_id": args["app_id"]}
                            and callable(active["opener"]) and self.current() and await active["current"]()):
                        active["approved"] = False
                        reply = {"result": await active["opener"](self.owner, args["resource_ref"], args["app_id"])}
                await self._send({"id": event["id"], "reply": reply})
        except (ValueError, RuntimeError, OSError, KeyError):
            pass
        finally:
            if self.active and not self.active["future"].done():
                self.active["future"].set_exception(RuntimeError("Desktop worker disconnected"))
            self.close()

    async def invoke(self, name, arguments, current, consume, opener, *, once=(), approval_source=None):
        async with self.lock:
            if self.closed or not self.current() or not await current():
                return None
            if self.proc is None:
                self.proc = await asyncio.create_subprocess_exec(sys.executable, "-m", "src.openclank.native_desktop_worker",
                    cwd=Path(__file__).resolve().parents[2], stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                    limit=LIMIT + 1)
                if self.closed or not self.current() or not await current():
                    self.proc.stdin.close()
                    await self._reap()
                    return None
                self.reader = asyncio.create_task(self._read())
            future = asyncio.get_running_loop().create_future()
            self.active = {"future": future, "current": current, "consume": consume, "opener": opener,
                           "approved": False, "args": arguments,
                       "checkbox_once": tuple(once) if (name == "control_desktop" and arguments.get("action") == "set_checkbox"
                                                       and approval_source in ("once", "grant")) else ()}
            try:
                allowed = settings(self.owner)
                # One call only. Never write account preferences or change capture/logging.
                allowed.update(dict.fromkeys(once, True))
                allowed["standing_consent"] = approval_source == "setting"
                await self._send({"tool": name, "args": arguments, "settings": allowed})
                return await asyncio.wait_for(future, timeout=150)
            except (OSError, ValueError, RuntimeError, TimeoutError, asyncio.CancelledError):
                self.close()
                raise
            finally:
                self.active = None

    def close(self):
        if self.closed:
            return
        self.closed = True
        if self.proc is not None:
            from src.openclank.computer_control.hoststate import STATE

            STATE.retire_native_scope((self.owner, self.identity["sessionID"], self.identity["actorID"], self.account,
                self.identity["rootOperationID"], self.identity["executionRevision"], self.identity["innerTurnID"]))
            self.proc.stdin.close()
            asyncio.create_task(self._reap())

    async def _reap(self):
        try:
            await asyncio.wait_for(self.proc.wait(), 3)
        except TimeoutError:
            self.proc.kill()
            await self.proc.wait()


async def _serve():
    from src.openclank import lifetools_server as lifetools
    from src.openclank.computer_control import linux, a11y_client

    # Reserve stdout for private pipe messages, including when imported helpers print diagnostics.
    wire = os.fdopen(os.dup(sys.stdout.fileno()), "wb", buffering=0)
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    pending = {}
    sequence = 0
    shutting_down = False

    async def broker(op, identity, extra):
        nonlocal sequence
        if shutting_down:
            return None
        sequence += 1
        key = sequence
        future = asyncio.get_running_loop().create_future()
        pending[key] = future
        try:
            wire.write(_line({"id": key, "op": op, "extra": extra}))
            return await future
        finally:
            pending.pop(key, None)

    lifetools._broker_control = broker
    handle = lifetools._RemoteHandle(None)

    async def dispatch(message):
        async def approve(digest):
            return await broker("approve", None, {"digest": digest}) is True

        name, args = message["tool"], message["args"]
        try:
            if name == "control_desktop_status":
                result = await linux.control_status(args)
            elif name == "inspect_desktop":
                result = await a11y_client.inspect_action(args, approve, message["settings"], handle)
            elif name == "control_desktop":
                result = await linux.control_action(args, approve, message["settings"], handle)
            else:
                raise ValueError("Unknown desktop tool")
            wire.write(_line({"result": with_guidance(result)}))
        except (OSError, RuntimeError, ValueError):
            wire.write(_line({"result": {"outcome": "unavailable", "exit_code": 1}}))

    task = None
    try:
        while raw := await asyncio.to_thread(sys.stdin.buffer.readline, LIMIT + 2):
            if len(raw) > LIMIT + 1:
                break
            message = json.loads(raw)
            if "reply" in message:
                future = pending.get(message["id"])
                if future and not future.done():
                    future.set_result(message["reply"])
            elif task is None or task.done():
                task = asyncio.create_task(dispatch(message))
            else:
                break
    finally:
        shutting_down = True
        if task and not task.done():
            task.cancel()
        for future in list(pending.values()):
            future.cancel()
        await linux.control_status({"action": "stop"})


if __name__ == "__main__":
    asyncio.run(_serve())
