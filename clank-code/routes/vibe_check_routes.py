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

    @router.api_route("/api/session/{chat}/lesson", methods=["GET", "PATCH"])
    async def lesson_dock(chat: str, request: Request):
        from fastapi.responses import JSONResponse
        from src.openclank.agent_session_gateway import learning_worker_context
        from src.openclank import lesson
        owner = verify_owner(request, chat, session_manager)
        write = request.method == "PATCH"
        scope, current = learning_worker_context(request, chat, write=write)
        if request.headers.get("X-Copal-Account") != scope.account_id:
            raise HTTPException(409, "Lesson account changed.")
        try:
            s = vibe_check.learning_state(chat=chat, owner=owner, account=scope.account_id, workspace=scope.workspace_id)
            if write:
                data = bytearray()
                async for chunk in request.stream():
                    if len(data) + len(chunk) > 1_600_000:
                        raise HTTPException(413, "Lesson action too large.")
                    data.extend(chunk)
                body = json.loads(data)
                if not isinstance(body, dict) or type(body.get("revision")) is not int or body["revision"] != s["revision"]:
                    raise HTTPException(409, "Lesson changed. Reload to see the latest step.")
                prefs = _load_for_user(owner)
                def live():
                    return current() and _load_for_user(owner).get("learning_roles") == prefs.get("learning_roles")
                deliveries = []
                ask = _lesson_worker(scope, owner, prefs, live, s["revision"], deliveries)
                await lesson.apply(s, body, ask)
                vibe_check.save_learning(s, chat=chat, owner=owner, current=live)
                if deliveries:
                    from src.openclank.learning_runtime import worker_runtime
                    worker_runtime().ack_many(scope, deliveries, current=live)
            if not current():
                raise PermissionError
            return JSONResponse(lesson.visible(s), headers={"Cache-Control":"private, no-store"})
        except PermissionError as exc:
            raise HTTPException(403, "Learning access changed.") from exc
        except (ValueError, RecursionError) as exc:
            raise HTTPException(409, str(exc) if type(exc) is ValueError else "Lesson changed. Reload and try again.") from exc


def _lesson_worker(scope, owner, prefs, current, revision, deliveries):
    from hashlib import sha256
    from src.openclank.learning_runtime import worker_runtime
    from src.openclank.learning_roles import complete_role, effective_route
    from src.openclank.lesson import require
    async def ask(role, step, **data):
        runtime = worker_runtime()
        payload = {"step":step, **data}
        raw = json.dumps(payload, ensure_ascii=False)
        if effective_route(role, prefs)["transport"] != "session":
            require(len(raw) <= 6000, "Shorten the material or response for this CLI model.")
        identity = [scope.account_id, scope.workspace_id, scope.session_id, scope.revision, revision,
                    prefs.get("learning_roles", {}).get("revision"), role, payload]
        run = "lesson-" + sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
        async def produce(request):
            result = await complete_role(role, owner=owner, prefs=prefs, account_id=scope.account_id,
                messages=[dict(role="user", content=json.dumps(request, ensure_ascii=False))],
                current=current, idempotency_key=run, root_operation_id=run, owns_logging_root=True)
            if isinstance(result, str) and len(result) <= 24000:
                yield {"result": json.loads(result.strip().removeprefix("```json").removesuffix("```"))}
        async for event in runtime.stream(scope, run_id=run, request_id=run, role=role, payload=payload,
                current=current, produce=produce, validate=lambda value:isinstance(value, dict)):
            if event["status"] == "completed":
                deliveries.append(event["delivery_id"])
                return event["result"]
        raise ValueError("No valid response. Check the teaching model settings and retry with revised input.")

    return ask
