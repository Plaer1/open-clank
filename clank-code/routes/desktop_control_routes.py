"""Human Stop for desktop control (pointer/keyboard and accessibility sessions).

A signed-in human only: no API token, no internal-tool identity, no model, no approval. Stop is idempotent and always ends
everything that is running; the status route tells the UI whether a session exists so it can show its "Stop control" button.
"""
from __future__ import annotations

import asyncio
import os
import secrets
import shutil
import time
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from src.auth_helpers import is_internal_tool_identity, require_user


class _GamescopeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: str = Field(min_length=1, max_length=256)
    op: Literal["launch", "capture", "prepare", "approve", "reject", "close"]
    app: str = Field(default="", max_length=64)
    frame: str = Field(default="", max_length=128)
    action: dict | None = None
    approval: str = Field(default="", max_length=128)


_GAMESCOPE_CHOICES = {
    "xmessage": ("X11 test message", ("-buttons", "Close:0", "Open Clank isolated session")),
    "kwrite": ("KWrite", ()),
}


def _human_admin(request: Request) -> str:
    user = require_user(request)                      # 401 unauthenticated, 403 for API tokens
    if is_internal_tool_identity(user):
        raise HTTPException(403, "Desktop control can only be stopped by a signed-in person")
    manager = getattr(request.app.state, "auth_manager", None)
    if manager is None or not manager.is_admin(user):
        raise HTTPException(403, "Desktop control is only available to administrators")
    return user


def _log_on(user: str) -> bool:
    from src.settings import get_user_setting
    return bool(get_user_setting("desktop_action_log_enabled", user, False))


def setup_desktop_control_routes() -> APIRouter:
    router = APIRouter(prefix="/api/desktop-control", tags=["desktop-control"])
    nested = None
    nested_chat = ""
    nested_pending = None
    nested_launch = None
    nested_launch_scope = None
    nested_epoch = 0

    @router.get("/status")
    async def status(request: Request, session_id: str = "", include_recording: bool = True):
        user = _human_admin(request)
        from routes.session_routes import _verify_session_owner
        from src.openclank.computer_control.hoststate import STATE
        from src.settings import get_user_setting
        result = {"session_active": False, "accessibility_active": False, "busy": False,
                  "activity": [], "takeoverScope": "host", "recording_target_available": False}
        if not session_id or len(session_id) > 256:
            return result
        _verify_session_owner(request, session_id)
        auth = request.app.state.auth_manager
        account = auth.account_id(user)
        native_session = STATE.native_session_for_chat(user, session_id)
        if not account or auth.username_for_account_id(account) != user or not native_session:
            return result
        result.update(STATE.scoped_helper_status(user, account, native_session))
        if nested is not None and nested.active and nested.binding == (user, account, native_session) and nested_chat == session_id:
            result["session_active"] = True
            result["activity"].append({"kind": "gamescope", "platform": "linux"})
        if nested_launch_scope == (session_id, (user, account, native_session)):
            result["busy"] = True
        if (include_recording and get_user_setting('desktop_control_recording_enabled',user,False) is True
                and get_user_setting('desktop_capture_enabled',user,False) is True):
            result['recording_target_available'] = STATE.recording_stream_binding(user,account,session_id) is not None
            if result['recording_target_available']:
                import os, signal
                result['recording_target_available'] = all(hasattr(module, name) for module, name in ((os,'pidfd_open'),(os,'P_PIDFD'),(signal,'pidfd_send_signal')))
                if result['recording_target_available']:
                    try:
                        probe=os.pidfd_open(os.getpid(),0); os.close(probe)
                    except OSError: result['recording_target_available'] = False
            if result['recording_target_available']:
                import os
                from src.openclank.recording_child import control_recording_readiness
                helper = await control_recording_readiness()
                if helper is not None: os.close(helper['fd'])
                result['recording_target_available'] = bool(helper is not None and STATE.recording_stream_binding(user,account,session_id) is not None
                    and get_user_setting('desktop_control_recording_enabled',user,False) is True and get_user_setting('desktop_capture_enabled',user,False) is True)
        if (auth.account_id(user) != account or auth.is_account_lifecycle_fenced(user)
                or STATE.native_session_for_chat(user, session_id) != native_session):
            raise HTTPException(409, "Desktop control scope changed")
        return result

    @router.get("/android-sdk")
    async def android_sdk(request: Request):
        import asyncio
        from fastapi.responses import JSONResponse
        from src.openclank.android_sdk import android_sdk_status

        owner = _human_admin(request)
        auth = request.app.state.auth_manager
        account = auth.account_id(owner)
        if not account or auth.is_account_lifecycle_fenced(owner):
            raise HTTPException(409, "Android SDK status unavailable")
        try:
            status = await asyncio.wait_for(asyncio.to_thread(android_sdk_status), timeout=2)
        except TimeoutError as exc:
            raise HTTPException(503, "Android SDK status unavailable") from exc
        if (_human_admin(request) != owner or auth.account_id(owner) != account
                or auth.username_for_account_id(account) != owner or auth.is_account_lifecycle_fenced(owner)):
            raise HTTPException(409, "Android SDK account changed")
        return JSONResponse(status, headers={"Cache-Control": "private, no-store"})

    @router.get("/display-isolation")
    async def display_isolation(request: Request):
        import asyncio
        from fastapi.responses import JSONResponse
        from src.openclank.computer_control.display_isolation import display_isolation_readiness

        owner = _human_admin(request)
        auth = request.app.state.auth_manager
        account = auth.account_id(owner)
        if not account or auth.is_account_lifecycle_fenced(owner):
            raise HTTPException(409, "Display isolation status unavailable")
        try:
            capabilities = await asyncio.wait_for(asyncio.to_thread(display_isolation_readiness), timeout=2)
        except TimeoutError as exc:
            raise HTTPException(503, "Display isolation status unavailable") from exc
        if (_human_admin(request) != owner or auth.account_id(owner) != account
                or auth.username_for_account_id(account) != owner or auth.is_account_lifecycle_fenced(owner)):
            raise HTTPException(409, "Display isolation account changed")
        return JSONResponse(capabilities, headers={"Cache-Control": "private, no-store"})

    def nested_scope(request, chat, *, require_grants=True):
        from routes.session_routes import _verify_session_owner
        from src.openclank.computer_control.hoststate import STATE
        from src.settings import get_user_setting

        owner = _human_admin(request)
        auth = request.app.state.auth_manager
        if _verify_session_owner(request, chat) != owner:
            raise HTTPException(404, "Chat unavailable")
        account = auth.account_id(owner)
        session = STATE.native_session_for_chat(owner, chat)
        if not account or not session or auth.username_for_account_id(account) != owner:
            raise HTTPException(409, "Native chat scope unavailable")
        if auth.is_account_lifecycle_fenced(owner):
            raise HTTPException(409, "Desktop control scope changed")
        capture_credential = getattr(request.app.state, "capture_original_credential", None)
        try:
            credential_current = capture_credential(request, owner, account) if capture_credential else None
        except ValueError:
            credential_current = None
        if credential_current is None:
            raise HTTPException(403, "User credential unavailable")

        def granted():
            return (get_user_setting("desktop_capture_enabled", owner, False) is True
                    and get_user_setting("desktop_control_enabled", owner, False) is True)

        if require_grants and not granted():
            raise HTTPException(403, "Enable desktop capture and control to launch an isolated app")
        binding = owner, account, session

        async def current(pinned):
            return (binding == pinned and credential_current() and auth.is_admin(owner) and granted()
                    and STATE.native_session_for_chat(owner, chat) == session)

        return binding, current

    async def close_nested():
        nonlocal nested, nested_pending, nested_epoch
        nested_epoch += 1
        nested_pending = None
        session, nested = nested, None
        launch = nested_launch
        if launch is not None:
            if not launch.cancelling():
                launch.cancel()
            await asyncio.gather(launch, return_exceptions=True)
        if session is not None:
            await session.close()

    @router.get("/gamescope")
    async def gamescope_options(request: Request, session_id: str = ""):
        from src.openclank.computer_control.display_isolation import display_isolation_readiness

        if not 0 < len(session_id) <= 256:
            raise HTTPException(400, "Select a chat")
        binding, _ = nested_scope(request, session_id)
        readiness = display_isolation_readiness()["gamescope"]
        apps = []
        if readiness["state"] == "unverified":
            apps = [{"id": app, "name": spec[0]} for app, spec in _GAMESCOPE_CHOICES.items()
                    if shutil.which(app, path=os.defpath)]
        return JSONResponse({
            "apps": apps, "readiness": readiness,
            "active": nested is not None and nested.active and nested.binding == binding and nested_chat == session_id,
        }, headers={"Cache-Control": "private, no-store"})

    @router.post("/gamescope")
    async def gamescope_operation(request: Request, body: _GamescopeRequest):
        from src.openclank.computer_control.gamescope import GamescopeSession, GamescopeUnavailable

        nonlocal nested, nested_chat, nested_pending, nested_launch, nested_launch_scope
        if request.headers.get("content-type", "").split(";", 1)[0].strip() != "application/json":
            raise HTTPException(415, "JSON request required")
        binding, current = nested_scope(request, body.session_id, require_grants=body.op != "close")
        if body.op != "close" and not await current(binding):
            raise HTTPException(409, "Desktop control scope changed")
        try:
            if body.op == "launch":
                if nested_launch is not None or nested is not None and nested.active:
                    raise HTTPException(409, "An isolated app session is already active")
                spec = _GAMESCOPE_CHOICES.get(body.app)
                app = shutil.which(body.app, path=os.defpath) if spec else None
                if not app:
                    raise HTTPException(400, "Select an available isolated app")
                epoch = nested_epoch

                async def launch_current(pinned):
                    return epoch == nested_epoch and await current(pinned)

                nested_launch_scope = body.session_id, binding
                nested_launch = asyncio.create_task(GamescopeSession.launch(binding, [app, *spec[1]], launch_current))
                try:
                    session = await nested_launch
                    if epoch != nested_epoch:
                        await session.close()
                        raise HTTPException(409, "Isolated app launch stopped")
                    nested, nested_chat, nested_pending = session, body.session_id, None
                except asyncio.CancelledError:
                    if epoch != nested_epoch:
                        raise HTTPException(409, "Isolated app launch stopped") from None
                    raise
                finally:
                    nested_launch = nested_launch_scope = None

                async def watch_scope():
                    while session.active:
                        await asyncio.sleep(1)
                        try:
                            scoped = await launch_current(binding)
                        except Exception:
                            scoped = False
                        if not scoped:
                            await session.close()
                            return

                asyncio.create_task(watch_scope())
                result = {"active": True}
            elif body.op == "close":
                if nested_launch_scope != (body.session_id, binding) and (
                    nested is None or nested.binding != binding or nested_chat != body.session_id
                ):
                    raise HTTPException(404, "Isolated app session unavailable")
                await close_nested()
                result = {"active": False}
            elif nested is None or nested.binding != binding or nested_chat != body.session_id:
                raise HTTPException(404, "Isolated app session unavailable")
            elif body.op == "capture":
                nested_pending = None
                result = await nested.capture(binding)
            elif body.op == "prepare":
                digest = nested.action_digest(body.frame, body.action)
                approval = secrets.token_urlsafe(24)
                nested_pending = (approval, time.monotonic() + 30, digest, body.frame, body.action)
                result = {"approval": approval, "action": body.action}
            else:  # Approve or reject one specific pending action.
                pending = nested_pending
                if not pending or body.approval != pending[0] or time.monotonic() >= pending[1]:
                    raise HTTPException(409, "Action approval expired")
                nested_pending = None
                if body.op == "reject":
                    result = {"outcome": "rejected"}
                else:
                    _, deadline, expected, frame, action = pending

                    async def approve(digest):
                        return time.monotonic() < deadline and digest == expected and await current(binding)

                    result = await nested.act(binding, frame, action, approve)
                    from src.openclank.computer_control import action_log
                    action_log.record({"receipt": {"action": f"gamescope_{action['kind']}",
                                                  "outcome": result["outcome"], "human_approved": True}},
                                      {"action_log": _log_on(binding[0])})
        except GamescopeUnavailable as exc:
            raise HTTPException(409, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(503, "Isolated app helper unavailable") from exc
        return JSONResponse(result, headers={"Cache-Control": "private, no-store"})

    @router.post("/stop")
    async def stop(request: Request):
        user = _human_admin(request)
        from src.openclank.computer_control.linux import take_over
        from src.openclank.computer_control import action_log
        out, _ = await asyncio.gather(take_over(owner=user), close_nested())
        action_log.record_event("human_stop", _log_on(user))
        return {**out, "takeoverScope": "host"}

    @router.get("/actions")
    async def actions(request: Request, limit: int = 200):
        user = _human_admin(request)
        from src.openclank.computer_control import action_log
        return {"enabled": _log_on(user), "lines": action_log.read(limit)}

    @router.delete("/actions")
    async def clear_actions(request: Request):
        _human_admin(request)
        from src.openclank.computer_control import action_log
        action_log.clear()
        return {"cleared": True}

    return router
