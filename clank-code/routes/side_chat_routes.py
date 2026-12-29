"""Owner-scoped, tool-free side explanations for saved chat passages."""
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from src.openclank.agent_session_gateway import learning_worker_context
from routes.session_routes import _verify_session_owner
from src.openclank.learning_runtime import WorkerConflict, worker_runtime
from src.openclank.side_chat import (
    anchor_current, anchor_for, produce_reply, scope_for, side_steps,
)


class SideInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    account_id: str = Field(min_length=1, max_length=256)
    run_id: str = Field(pattern=r"^side:[A-Za-z0-9_-]{1,128}$")
    request_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,128}$")
    message_id: str | None = Field(default=None, max_length=256)
    question_id: str | None = Field(default=None, max_length=256)
    excerpt: str | None = Field(default=None, max_length=4096)
    text: str = Field(min_length=1, max_length=4000)
    correction: str | None = Field(default=None, max_length=128)
    previous_delivery_id: str | None = Field(default=None, max_length=128)


def _view(row):
    data = row["payload"]
    return dict(run_id=row["run_id"], request_id=row["request_id"], delivery_id=row["delivery_id"],
                status=row["status"], anchor=data["anchor"], text=data["text"],
                correction=data.get("correction"), result=row.get("result"))


def side_authority(request, session, account_id):
    bound, recheck = learning_worker_context(request, session.id, write=request.method != "GET")
    if bound.account_id != account_id:
        raise PermissionError("Account changed")
    owner = session.owner

    def current():
        return (not session.incognito and not session.archived and session.owner == owner
                and (session.workspace_id or "") == bound.workspace_id and recheck())

    return current


def create_side_chat_router(session_manager):
    router = APIRouter(prefix="/api/session/{sid}/side-chat")

    def bind(request, sid, account_id):
        owner = _verify_session_owner(request, sid, session_manager)
        session = session_manager.get_session(sid)
        if not session or session.incognito or session.owner != owner or not account_id:
            raise HTTPException(404, "A saved chat is required")
        scope = scope_for(session, account_id)
        try:
            authorized = side_authority(request, session, account_id)
        except PermissionError:
            raise HTTPException(403, "Sign in to use saved side conversations") from None

        def current():
            return session_manager.sessions.get(sid) is session and authorized()

        if not current():
            raise HTTPException(409, "The saved chat changed")
        return session, scope, current

    @router.get("")
    async def history(request: Request, response: Response, sid: str, account_id: str):
        response.headers["Cache-Control"] = "private, no-store"
        session, _, current = bind(request, sid, account_id)
        return {"steps": [_view(row) for row in side_steps(session, account_id=account_id, current=current)]}

    @router.post("/stop")
    async def stop(request: Request, sid: str, account_id: str, run_id: str, request_id: str):
        _, scope, current = bind(request, sid, account_id)
        runtime = worker_runtime()
        try:
            row = runtime.read(scope, run_id, current=current, request_id=request_id)
            if not row or row["role"] != "side_chat" or row["status"] != "running":
                return {"stopped": False}
            return {"stopped": runtime.cancel(scope, run_id, current=current, request_id=request_id)}
        except (WorkerConflict, PermissionError):
            raise HTTPException(409, "The side conversation changed") from None

    @router.post("")
    async def ask(request: Request, sid: str, body: SideInput):
        from routes.prefs_routes import _load_for_user
        from src.openclank.learning_roles import complete_role
        session, scope, current = bind(request, sid, body.account_id)
        runtime = worker_runtime()
        try:
            prior = runtime.history(scope, body.run_id, current=current)
            if prior:
                if prior[0]["role"] != "side_chat":
                    raise WorkerConflict("Wrong role")
                anchor = prior[0]["payload"]["anchor"]
            else:
                message_id = body.message_id
                if body.question_id:
                    from src.openclank.foreground_admission import native_foreground_supervisor
                    supervisors = (native_foreground_supervisor(request.app.state),
                                   getattr(request.app.state, "mimo_supervisor", None))
                    pending = next((q for sup in supervisors if callable(getattr(sup, "inspect_session_state", None)) and
                                    (q := sup.inspect_session_state(sid, owner=session.owner).get("pending_question"))
                                    and q.get("request_id") == body.question_id), None)
                    if not pending or not any(body.excerpt == q.get("question") for q in pending["questions"]):
                        raise WorkerConflict("Question changed")
                    message_id = next((m.persistence_id or (m.metadata or {}).get("_db_id")
                                       for m in reversed(session.history) if m.role == "user"), None)
                anchor = anchor_for(session, message_id, body.excerpt or "", question_id=body.question_id)
            if body.correction and not any(body.correction == step["delivery_id"] + ":user" for step in prior):
                raise WorkerConflict("Unknown correction")
            payload = dict(anchor=anchor, text=body.text, correction=body.correction)

            def valid():
                return current() and anchor_current(session, anchor)

            async def complete(messages, retry):
                if not valid():
                    raise PermissionError
                return await complete_role("side_chat", owner=session.owner, prefs=_load_for_user(session.owner),
                                           messages=messages, account_id=body.account_id, current=valid, tools=(),
                                           max_output_tokens=2048,
                                           idempotency_key=f"{body.run_id}:{body.request_id}:{retry}")

            async for event in runtime.stream(
                scope, run_id=body.run_id, request_id=body.request_id, role="side_chat",
                payload=payload, current=valid, interactive=True, previous_delivery_id=body.previous_delivery_id,
                produce=lambda data: produce_reply(data, prior, complete),
                validate=lambda text: isinstance(text, str) and 0 < len(text) <= 12000,
            ):
                if "delta" not in event:
                    return _view(dict(event, payload=payload))
        except (ValueError, PermissionError):
            raise HTTPException(409, "Chat, selected passage or reply changed. Reopen the passage and try again.") from None

    return router
