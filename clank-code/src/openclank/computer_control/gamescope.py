"""An owned disposable Gamescope/Xwayland session with no host display route."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import sys
import tempfile
from typing import Awaitable, Callable

Binding = tuple[str, str, str]  # owner, account ID, native session ID
Current = Callable[[Binding], Awaitable[bool]]
Approve = Callable[[str], Awaitable[bool]]
WORKER = Path(__file__).with_name("gamescope_x11.py")


class GamescopeUnavailable(RuntimeError):
    pass


class GamescopeSession:
    """A trusted Host caller must supply its live scope/permission and approval checks."""

    def __init__(self, binding: Binding, process, runtime, current: Current):
        self.binding = binding
        self._process = process
        self._runtime = runtime
        self._current = current
        self._lock = asyncio.Lock()
        self._closed = False
        self.generation = secrets.token_urlsafe(24)
        self._frame = None
        self._watch = asyncio.create_task(self._watch_process())

    @property
    def active(self):
        return not self._closed and self._process.returncode is None

    def action_digest(self, frame: str, action: dict) -> str:
        if not _valid_action(action):
            raise GamescopeUnavailable("invalid_action")
        if not self._frame or frame != self._frame:
            raise GamescopeUnavailable("capture_required")
        return hashlib.sha256(json.dumps(
            {"generation": self.generation, "frame": frame, "action": action},
            sort_keys=True, separators=(",", ":"),
        ).encode()).hexdigest()

    @classmethod
    async def launch(cls, binding: Binding, argv: list[str], current: Current):
        if not sys.platform.startswith("linux") or getattr(sys, "frozen", False):
            raise GamescopeUnavailable("backend_unavailable")
        if not all(binding) or not await current(binding):
            raise GamescopeUnavailable("scope_unavailable")
        gamescope = shutil.which("gamescope")
        if gamescope is None or shutil.which("Xwayland", path=os.defpath) is None:
            raise GamescopeUnavailable("driver_missing")
        if not argv or not Path(argv[0]).is_absolute() or not os.access(argv[0], os.X_OK):
            raise GamescopeUnavailable("app_unavailable")
        runtime = tempfile.TemporaryDirectory(prefix="openclank-gamescope-")
        # Headless mode needs neither display environment nor the host D-Bus
        # session. Disposable profiles keep single-instance apps from reusing
        # normal desktop state. Gamescope provides DISPLAY only to its child.
        env = {"PATH": os.defpath, "HOME": runtime.name, "XDG_RUNTIME_DIR": runtime.name,
               "LANG": "C.UTF-8"}
        spawn = asyncio.create_task(
            asyncio.create_subprocess_exec(
                gamescope, "--backend", "headless", "-w", "1280", "-h", "720",
                "--", sys.executable, "-I", str(WORKER), *argv, env=env, cwd=runtime.name,
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL, start_new_session=True, limit=4 * 1024 * 1024,
            )
        )
        try:
            process = await asyncio.shield(spawn)
        except asyncio.CancelledError:
            try:
                process = await spawn
            except OSError:
                runtime.cleanup()
            else:
                await cls(binding, process, runtime, current).close()
            raise
        except BaseException:
            runtime.cleanup()
            raise
        session = cls(binding, process, runtime, current)
        try:
            await session._read(12)
            await session._check(binding)
        except BaseException:
            await session.close()
            raise
        return session

    async def _watch_process(self):
        await self._process.wait()
        self._closed = True
        self._frame = None
        self._runtime.cleanup()

    async def _check(self, binding: Binding):
        if binding != self.binding:
            raise GamescopeUnavailable("foreign_session")
        if self._closed or self._process.returncode is not None:
            raise GamescopeUnavailable("session_closed")
        if not await self._current(binding):
            await self.close()
            raise GamescopeUnavailable("scope_unavailable")
        if self._closed:
            raise GamescopeUnavailable("session_closed")

    async def _read(self, seconds: float):
        try:
            reply = json.loads(await asyncio.wait_for(self._process.stdout.readline(), seconds))
            if isinstance(reply, dict) and reply.get("ok") is True:
                return reply
            if isinstance(reply, dict) and isinstance(reply.get("reason"), str):
                raise GamescopeUnavailable(reply["reason"])
        except (TimeoutError, OSError, ValueError):
            pass
        raise GamescopeUnavailable("helper_disconnected")

    async def _exchange(self, request: dict):
        try:
            self._process.stdin.write(json.dumps(request, separators=(",", ":")).encode() + b"\n")
            await self._process.stdin.drain()
            return await self._read(5)
        except BaseException:
            await self.close()
            raise

    async def capture(self, binding: Binding):
        async with self._lock:
            await self._check(binding)
            self._frame = None
            result = await self._exchange({"kind": "capture"})
            await self._check(binding)
            self._frame = secrets.token_urlsafe(24)
            return {**result, "frame": self._frame}

    async def act(self, binding: Binding, frame: str, action: dict, approve: Approve):
        if not _valid_action(action):
            raise GamescopeUnavailable("invalid_action")
        action = dict(action)
        async with self._lock:
            await self._check(binding)
            digest = self.action_digest(frame, action)
            if not await asyncio.wait_for(approve(digest), 30):
                raise GamescopeUnavailable("approval_required")
            await self._check(binding)
            self._frame = None
            return await self._exchange(action)

    async def close(self):
        # Do not wait on an action/approval lock to take over.
        self._closed = True
        self._frame = None
        self._process.stdin.close()
        try:
            await asyncio.wait_for(asyncio.shield(self._watch), 1)
            return
        except TimeoutError:
            pass
        if self._process.returncode is None:
            try:
                self._process.terminate()
            except ProcessLookupError:
                pass
        try:
            await asyncio.wait_for(asyncio.shield(self._watch), 1)
        except TimeoutError:
            if self._process.returncode is None:
                try:
                    os.killpg(self._process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            await asyncio.shield(self._watch)


def _valid_action(action: dict) -> bool:
    if type(action) is not dict:
        return False
    kind = action.get("kind")
    if kind == "click":
        return set(action) == {"kind", "x", "y"} and all(
            type(action[axis]) is int and 0 <= action[axis] < bound
            for axis, bound in (("x", 1280), ("y", 720))
        )
    if kind == "key":
        value = action.get("key")
        return set(action) == {"kind", "key"} and isinstance(value, str) and bool(
            re.fullmatch(r"[a-z0-9]|Return|space|Tab|Escape|BackSpace", value))
    if kind == "type":
        value = action.get("text")
        return set(action) == {"kind", "text"} and isinstance(value, str) and bool(re.fullmatch(r"[a-z0-9 ]{1,128}", value))
    return False
