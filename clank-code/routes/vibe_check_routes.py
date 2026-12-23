"""Authenticated controls for a single chat's guided review."""
import json

from fastapi import HTTPException, Request

from routes.prefs_routes import _load_for_user
from src.openclank import vibe_check


def install(router, verify_owner, session_manager):
    @router.api_route("/api/session/{chat}/guided-review", methods=["GET", "PATCH"])
    async def guided_review(chat: str, request: Request):
        owner = verify_owner(request, chat, session_manager)
        candidate = getattr(session_manager, "sessions", {}).get(chat)
        temporary = candidate if getattr(candidate, "incognito", False) else None
        state = request.state
        if getattr(state, "api_token", False) or getattr(state, "internal_tool_authenticated", False):
            raise HTTPException(403, "Review requires a signed-in browser.")
        app = request.app.state
        auth = getattr(app, "auth_manager", None)
        capture = getattr(app, "capture_original_credential", None)
        account = auth.account_id(owner) if auth else None
        current = capture(request, owner, account) if callable(capture) and account else None
        if not callable(current) or not current():
            raise HTTPException(403, "Review account unavailable.")
        body = {}
        if request.method == "PATCH":
            data = bytearray()
            async for chunk in request.stream():
                if len(data) + len(chunk) > 1024:
                    raise HTTPException(413, "Review action is too large.")
                data.extend(chunk)
            try:
                body = json.loads(data)
            except ValueError as exc:
                raise HTTPException(400, "Invalid review action.") from exc
            if (not isinstance(body, dict) or set(body) != {"action", "revision"}
                    or not isinstance(body.get("action"), str)
                    or body.get("action") not in {"pause", "resume", "cancel", "return", "dismiss", "homework"}):
                raise HTTPException(400, "Invalid review action.")
        try:
            return vibe_check.controls(chat=chat, owner=owner, account=account,
                                       prefs=_load_for_user(owner), current=current, temporary=temporary, **body)
        except vibe_check.ReviewConflict as exc:
            raise HTTPException(409, str(exc)) from exc
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc
