"""Durable FIFO for normal browser turns. Only the in-process worker holds browser authority."""
import asyncio
import contextvars
import hashlib
import json
import logging
import time
import uuid
from collections import defaultdict
from contextlib import contextmanager

from fastapi import HTTPException, Request
from sqlalchemy.exc import OperationalError

CREATE_TABLE = """CREATE TABLE browser_followups (
    sequence INTEGER PRIMARY KEY,
    chat TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    account TEXT NOT NULL, marker TEXT NOT NULL, digest TEXT NOT NULL, payload TEXT NOT NULL,
    epoch TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, run TEXT, created INTEGER NOT NULL,
    UNIQUE(chat, account, marker))"""

_log = logging.getLogger(__name__)
_EPOCH = uuid.uuid4().hex
_LEGACY = {"code": "LEGACY_ACTOR_INPUT", "message": "This chat uses the mapped actor inbox."}


def _saved_turn(chat, owner, account, marker, run):
    """Recover only the error attached to this exact browser turn and account."""
    from core.database import BrowserTurnReceipt, ChatMessage, SessionLocal
    from src.openclank import native_browser_recovery

    with SessionLocal() as db:
        receipt = db.get(BrowserTurnReceipt, (chat, marker))
        if not receipt or (run and run != receipt.root_id):
            return None
        root = receipt.root_id
        saved = native_browser_recovery.get(chat, owner, root)
        if not saved or saved.get("account") != account or saved.get("marker") != marker:
            return None
        status = saved.get("status")
        if status == "done":
            return root, "completed", None
        if status == "stopped":
            return root, "failed", "The queued turn was stopped."
        if status != "error":
            return None
        row = db.query(ChatMessage.meta_data).filter_by(
            id=saved.get("assistant_id"), session_id=chat, role="assistant",
        ).first()
        try:
            metadata = json.loads(row[0]) if row else None
        except (TypeError, ValueError):
            metadata = None
        failure = metadata.get("error") if isinstance(metadata, dict) else None
        detail = failure.get("error") if isinstance(failure, dict) else None
        if not isinstance(detail, str) or not detail.strip():
            detail = "The agent stopped without saving an error description for this queued turn."
        return root, "failed", detail[:500]


def _public(row, owner=None):
    data = json.loads(row["payload"])
    state, reason = row["state"], row["reason"]
    retryable = row["epoch"] != _EPOCH and state == "queued"
    if retryable:
        state, reason = "failed", "Server restarted before dispatch. Retry to authorize this saved message."
    elif row["epoch"] != _EPOCH and state == "running":
        state, reason = "failed", "Server restarted during dispatch. Check the saved turn before sending again."
        if owner and (saved := _saved_turn(row["chat"], owner, row["account"], row["marker"], row["run"])):
            root, state, reason = saved
            row = dict(row, run=root)
    return {"requestID": row["marker"], "mode": "after-turn", "state": state, "createdAt": row["created"],
            "text": data["text"], "attachmentUploadIDs": data["uploadIDs"], "turnPolicy": data["turnPolicy"],
            "workspaceId": data["workspaceId"], "routeId": data["routeId"], "modelOptions": data.get("modelOptions"),
            **({"reviewRevision": data["reviewRevision"]} if data.get("reviewRevision") is not None else {}),
            "runID": row["run"], "failureReason": reason, "retryable": retryable}


def _canonical(body):
    from src.tool_policy import normalize_turn_policy_snapshot
    allowed = {"requestID", "text", "uploadIDs", "turnPolicy", "modelOptions", "workspaceId", "routeId", "reviewRevision"}
    if type(body) is not dict or set(body) - allowed:
        raise ValueError("Unknown queue fields")
    marker = str(uuid.UUID(body["requestID"], version=4))
    if marker != body["requestID"]:
        raise ValueError("Invalid request ID")
    if set(body) == {"requestID"}:
        return marker, None
    text = body["text"]
    attachments = body.get("uploadIDs", [])
    if (type(text) is not str or len(text.encode()) > 262144 or type(attachments) is not list or len(attachments) > 32
            or any(type(a) is not str or not 1 <= len(a) <= 256 for a in attachments)
            or (not text.strip() and not attachments)):
        raise ValueError("Invalid message or upload references")
    p = normalize_turn_policy_snapshot(body["turnPolicy"])
    if p["incognito"] or p["compareMode"]:
        raise ValueError("A saved chat is required")
    revision = body.get("reviewRevision")
    if revision is not None and (type(revision) is not int or not 0 <= revision < 10**15):
        raise ValueError("Invalid review revision")
    options = body.get("modelOptions")
    if options is not None and (type(options) is not dict or len(json.dumps(options)) > 32768):
        raise ValueError("Invalid model options")
    return marker, {**body, "turnPolicy": p, "uploadIDs": attachments, "modelOptions": options}


class BrowserFollowups:
    def __init__(self, chat_stream, verify_owner, session_manager):
        self.chat_stream = chat_stream
        self.verify_owner = verify_owner
        self.session_manager = session_manager
        self.preparing = defaultdict(set)
        self.stopping = defaultdict(set)
        self.jobs = {}
        self.grants = defaultdict(dict)

    def bound_dispatch_blocker(self, chat):
        """Yield automatic completions to foreground admission, Stop and queued messages."""
        return (next(iter(self.stopping.get(chat, ())), None)
                or next(iter(self.preparing.get(chat, ())), None)
                or self.jobs.get(chat))

    def foreground_start(self, chat):
        if self.stopping.get(chat):
            raise HTTPException(409, {"code":"chat_stopping", "message":
                "This chat is stopping. Wait for Stop to finish, or queue the message.",
                "turn_admission":"rejected_before_save"})
        if self.grants.get(chat):
            raise HTTPException(409, {"code":"chat_queue_active", "message":
                "This chat has queued messages. Send this message as a follow-up.",
                "turn_admission":"rejected_before_save"})
        ready = asyncio.get_running_loop().create_future()
        self.preparing[chat].add(ready)
        return chat, ready

    def foreground_ready(self, ticket):
        chat, ready = ticket
        self.preparing[chat].remove(ready)
        if not self.preparing[chat]:
            del self.preparing[chat]
        ready.set_result(None)

    @contextmanager
    def stop_barrier(self, chat):
        settled = asyncio.get_running_loop().create_future()
        self.stopping[chat].add(settled)
        try:
            yield
        finally:
            self.stopping[chat].remove(settled)
            if not self.stopping[chat]:
                del self.stopping[chat]
            settled.set_result(None)


    def install(self, router):
        @router.get("/api/session/{chat}/follow-ups")
        @router.post("/api/session/{chat}/follow-ups")
        @router.delete("/api/session/{chat}/follow-ups/{marker}")
        async def followups(chat: str, request: Request, marker: str = ""):
            return await self.access(chat, request, marker)

    async def access(self, chat, request, marker):
        from core.database import SessionLocal, Session
        from src.openclank.native_turn_state import native_history_owned
        from routes.orchestration_routes import effective_receipt_policy_ceiling

        owner = self.verify_owner(request, chat)
        if (getattr(request.state, "api_token", False) or getattr(request.state, "internal_tool_authenticated", False)
                or not getattr(request.state, "authenticated", False)):
            raise HTTPException(403, "Follow-ups require an authenticated browser")
        state = request.app.state
        auth = state.auth_manager
        account = auth.account_id(owner)
        try:
            guard = state.capture_original_credential(request, owner, account) if account else None
        except (ValueError, RuntimeError):
            guard = None
        if not guard or not guard():
            raise HTTPException(403, "Browser account unavailable")
        body = None
        if request.method == "POST":
            raw = bytearray()
            async for chunk in request.stream():
                if len(raw) + len(chunk) > 340000:
                    raise HTTPException(413, "Queued message is too large")
                raw.extend(chunk)
            try:
                marker, body = _canonical(json.loads(raw))
            except (TypeError, ValueError, KeyError, AttributeError) as exc:
                raise HTTPException(422, "Invalid follow-up: " + str(exc)) from exc
        if not guard():
            raise HTTPException(403, "Browser account changed")
        # History ownership flips after the first native dispatch. Its absence is
        # not evidence of a mapped actor, especially during first-turn startup.
        with SessionLocal() as db:
            try:
                conn = db.connection()
                if request.method != "GET":
                    conn.exec_driver_sql("BEGIN IMMEDIATE")
                session = db.query(Session).filter_by(id=chat, owner=owner, archived=False).first()
                if not session or not session.provider_model_route_id:
                    raise HTTPException(404, "Chat unavailable")
                binding = (session.mimo_state or {}).get("managed_binding") or {}
                if (binding.get("stableChatID") == chat and binding.get("owner") == owner
                        and binding.get("engineSessionID") and not native_history_owned(owner=owner, session_id=chat)):
                    raise HTTPException(409, _LEGACY)
                scope = (chat, account)
                select_rows = "SELECT * FROM browser_followups WHERE chat=? AND account=?"
                if request.method == "GET":
                    # The backlog limit guarantees every pending entry fits on this page.
                    rows = conn.exec_driver_sql(select_rows +
                        " ORDER BY (state IN ('queued','running') AND epoch=?) DESC, sequence DESC LIMIT 128",
                        (*scope, _EPOCH)).mappings()
                    return {"receipts": [_public(row, owner) for row in rows]}
                row = conn.exec_driver_sql(select_rows + " AND marker=?", (*scope, marker)).mappings().first()
                if request.method == "DELETE":
                    if not row or row["state"] != "queued":
                        raise HTTPException(409, "This follow-up is no longer queued")
                    conn.exec_driver_sql("UPDATE browser_followups SET state='cancelled' WHERE sequence=?", (row["sequence"],))
                    db.commit()
                    return {"receipt": _public(dict(row, state="cancelled"))}
                if body is None:
                    if not row:
                        raise HTTPException(404, "Queued message unavailable")
                    body = json.loads(row["payload"])
                stored = json.loads(row["payload"]) if row else None
                destination = {"workspaceId":session.workspace_id or "", "routeId":session.provider_model_route_id}
                for key in destination:
                    body.setdefault(key, (stored or destination)[key])
                encoded = json.dumps(body, sort_keys=True, separators=(",", ":"))
                digest = hashlib.sha256(encoded.encode()).hexdigest()
                if row and row["digest"] != digest:
                    raise HTTPException(409, "Request ID was already used for a different follow-up")
                if row:
                    existing = _public(row, owner)
                    if not existing["retryable"]:
                        return {"receipt": existing}
                if any(body[key] != value for key,value in destination.items()):
                    raise HTTPException(409, "Chat workspace or selected route changed")
                if conn.exec_driver_sql("SELECT count(*) FROM browser_followups WHERE chat=? AND account=? "
                        "AND epoch=? AND state IN ('queued','running')", (*scope, _EPOCH)).scalar() >= 64:
                    raise HTTPException(429, "This chat already has 64 pending follow-ups")
                ceiling = effective_receipt_policy_ceiling(request, owner, chat, body, self.session_manager,
                    verified_native_workspace=body["workspaceId"])
                if row:
                    conn.exec_driver_sql("UPDATE browser_followups SET epoch=?,state='queued',reason=NULL WHERE sequence=?",
                                         (_EPOCH, row["sequence"]))
                else:
                    conn.exec_driver_sql("INSERT INTO browser_followups(chat,account,marker,digest,payload,epoch,state,created) "
                        "VALUES(?,?,?,?,?,?,'queued',?)", (*scope, marker, digest, encoded, _EPOCH, time.time_ns()//1000000))
                row = conn.exec_driver_sql(select_rows + " AND marker=?", (*scope, marker)).mappings().one()
                if not guard():
                    raise HTTPException(403, "Browser account changed")
                db.commit()
            except OperationalError as exc:
                if "no such table: browser_followups" in str(exc.orig):
                    raise HTTPException(503, "Prepare the browser follow-up database before using the queue") from exc
                raise
        # No suspension between committing the receipt and assigning its consumer.
        # Keep only the credential headers/state needed by the canonical handler.
        scope_copy = dict(request.scope, state=dict(request.scope.get("state", {})),
                          headers=[(k,v) for k,v in request.scope["headers"] if k.lower() == b"cookie"])
        self.grants[chat][marker] = (scope_copy, owner, account, guard, ceiling)
        if chat not in self.jobs:
            self.jobs[chat] = asyncio.create_task(self.drain(chat), context=contextvars.Context())
        return {"receipt": _public(row)}

    @staticmethod
    def update(chat, marker, account, **changes):
        from core.database import SessionLocal
        with SessionLocal.begin() as db:
            db.connection().exec_driver_sql("UPDATE browser_followups SET " + ",".join(k+"=?" for k in changes)
                + " WHERE chat=? AND marker=? AND account=? AND epoch=?", (*changes.values(), chat, marker, account, _EPOCH))

    async def drain(self, chat):
        from core.database import SessionLocal
        from src import agent_runs
        grants = self.grants[chat]
        try:
            while grants:
                marker = next(iter(grants))
                scope, owner, account, current, ceiling = grants[marker]
                try:
                    if preparations := self.preparing.get(chat):
                        _log.info("Follow-up %s waiting for foreground admission", marker)
                        await asyncio.gather(*(asyncio.shield(ready) for ready in tuple(preparations)))
                    previous = agent_runs.get_run(chat)
                    if previous and not previous.settled.done():
                        _log.info("Follow-up %s waiting for previous run %s", marker, previous.run_id)
                    if previous and not await asyncio.shield(previous.settled):
                        raise HTTPException(503, "Previous turn cleanup could not be confirmed")
                    while stops := self.stopping.get(chat):
                        await asyncio.gather(*(asyncio.shield(settled) for settled in tuple(stops)))
                    with SessionLocal.begin() as db:
                        conn = db.connection()
                        claimed = conn.exec_driver_sql("UPDATE browser_followups SET state='running' WHERE chat=? AND account=? "
                            "AND marker=? AND epoch=? AND state='queued' RETURNING payload", (chat, account, marker, _EPOCH)).first()
                    if not claimed:
                        del grants[marker]
                        continue
                    run = await self.dispatch(scope, owner, account, current, ceiling, chat, marker, json.loads(claimed[0]))
                    self.update(chat, marker, account, run=run.run_id)
                    settled = await asyncio.shield(run.settled)
                    if not settled:
                        raise HTTPException(503, "The queued turn ended but its cleanup could not be confirmed.")
                    if run.status == "stopped":
                        raise HTTPException(409, "The queued turn was stopped.")
                    if run.status != "done":
                        saved = _saved_turn(chat, owner, account, marker, run.run_id)
                        if not saved:
                            raise HTTPException(503, "The queued turn ended without a confirmed reply. Check chat history before resending.")
                        _, state, reason = saved
                        self.update(chat, marker, account, state=state, reason=reason)
                    else:
                        self.update(chat, marker, account, state="completed")
                except Exception as exc:
                    _log.warning("Follow-up %s failed: %s", marker, type(exc).__name__)
                    reason = exc.detail if isinstance(exc, HTTPException) else None
                    if isinstance(reason, dict):
                        reason = reason.get("message") or reason.get("error") or reason.get("code")
                    self.update(chat, marker, account, state="failed", reason=(reason if isinstance(reason, str) and reason else "The queued message could not be confirmed. Check chat history before resending.")[:500])
                del grants[marker]
        except Exception:
            _log.exception("Follow-up worker failed for chat %s", chat)
            raise
        finally:
            self.grants.pop(chat, None)
            self.jobs.pop(chat, None)

    async def dispatch(self, scope, owner, account, current, ceiling, chat, marker, body):
        from core.database import Session, SessionLocal
        from routes.tui_routes import _json_request_for_chat
        from routes.orchestration_routes import effective_receipt_policy_ceiling
        from src import agent_runs

        state = scope["app"].state
        async with state.account_request_barrier.admitted(owner):
            if not current() or state.auth_manager.account_id(owner) != account:
                raise HTTPException(403, "Queuing browser credential expired or account changed")
            with SessionLocal() as db:
                session = db.query(Session).filter_by(id=chat, owner=owner, archived=False).first()
                if not session or (session.workspace_id or "") != body["workspaceId"] or session.provider_model_route_id != body["routeId"]:
                    raise HTTPException(409, "Queued workspace or model route changed")
            headers = scope["headers"] + [(b"x-client-turn-id", marker.encode())]
            if body.get("reviewRevision") is not None:
                headers.append((b"x-openclank-review-revision", str(body["reviewRevision"]).encode()))
            request = Request(dict(scope, headers=headers,
                state=dict(scope["state"], queued_followup=True)))
            now = effective_receipt_policy_ceiling(request, owner, chat, body, self.session_manager,
                verified_native_workspace=body["workspaceId"])
            if (ceiling["blockAllToolCalls"] and not now["blockAllToolCalls"]
                    or set(ceiling["disabledTools"]+ceiling["hiddenTools"]) - set(now["disabledTools"]+now["hiddenTools"])
                    or (ceiling["allowedTools"] is not None and
                        (now["allowedTools"] is None or set(now["allowedTools"]) - set(ceiling["allowedTools"])))):
                raise HTTPException(409, "Tool permissions expanded after this follow-up was queued")
            policy = body["turnPolicy"]
            payload = {"session":chat, "message":body["text"], "workspace_id":body["workspaceId"], "mode":policy["mode"],
                "allow_bash":policy["allowBash"], "allow_web_search":policy["allowWebSearch"], "use_web":policy["useWeb"],
                "use_research":policy["useResearch"], "no_memory":policy["noMemory"],
                "attachments":body["uploadIDs"], "model_options":body["modelOptions"]}
            # Run construction detaches the producer. The queue needs its settlement,
            # not an SSE subscription (which could otherwise keep old output buffers alive).
            response = await self.chat_stream(await _json_request_for_chat(request,payload))
            run = agent_runs.get_run(chat)
            if not run or run.client_turn_id != marker or response.headers.get("x-agent-run-id") != run.run_id:
                raise HTTPException(503, "Queued turn acceptance could not be confirmed")
            return run
