"""Import a reviewed, text-only conversation into the current account."""
import hashlib
import json
from datetime import timedelta
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from sqlalchemy.dialects.sqlite import insert
from starlette.concurrency import run_in_threadpool

from core.database import ChatMessage, Session, SessionLocal, utcnow_naive


HARNESSES = {"GitHub Copilot", "OpenClaw", "Codex", "Claude Code", "Hermes",
             "Letta Code", "Empryo", "OpenCode", "MiMo Code", "Pi"}
MIB = 1024 * 1024


def _conversation(body):
    if not isinstance(body, dict) or body.keys() != {"harness", "title", "messages"}:
        raise ValueError
    harness, title, messages = body["harness"], body["title"], body["messages"]
    if not isinstance(harness, str) or harness not in HARNESSES:
        raise ValueError
    if not isinstance(title, str) or not title.strip() or len(title) > 200:
        raise ValueError
    if not all(c.isprintable() for c in title):
        raise ValueError
    if not isinstance(messages, list) or not 1 <= len(messages) <= 5000:
        raise ValueError
    total = 0
    for item in messages:
        if not isinstance(item, dict) or item.keys() != {"role", "content"}:
            raise ValueError
        content = item["content"]
        if item["role"] not in ("user", "assistant") or not isinstance(content, str) or not content.strip():
            raise ValueError
        size = len(content.encode("utf-8"))
        total += size
        if size > MIB or total > 8 * MIB or "\x00" in content:
            raise ValueError
    return harness, title.strip(), messages


def _save_chat(manager, owner, account, conversation, current):
    harness, title, messages = conversation
    payload = json.dumps([account, harness, title, [(m["role"], m["content"]) for m in messages]],
                         ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    sid = "imp_" + hashlib.sha256(payload).hexdigest()
    marker = {"account": account, "harness": harness, "version": 1}
    now = utcnow_naive()
    # Keep special system/Incognito titles from changing the lifecycle of an imported chat.
    with SessionLocal.begin() as db:
        current()
        result = db.execute(insert(Session).values(
            id=sid, owner=owner, name=f"{harness} · {title}", mode="chat", endpoint_url="", model="",
            headers={}, rag=False, message_count=len(messages), last_message_at=now,
            mimo_state={"harness_work_import": marker},
        ).on_conflict_do_nothing(index_elements=["id"]))
        row = db.get(Session, sid)
        if row is None or row.owner != owner or (row.mimo_state or {}).get("harness_work_import") != marker:
            raise HTTPException(409, "Import destination no longer matches")
        created = result.rowcount == 1
        if created:
            entries = []
            for i, item in enumerate(messages):
                content = item["content"]
                # The existing reader decodes stored JSON arrays as rich content.
                # Preserve literal examples of image/tool blocks as a text block.
                if content.startswith('[{') and '"type"' in content:
                    content = json.dumps([{"type": "text", "text": content}], ensure_ascii=False)
                entries.append({
                    "id": str(uuid4()), "session_id": sid, "role": item["role"], "content": content,
                    "timestamp": now - timedelta(microseconds=len(messages) - 1 - i),
                })
            db.execute(ChatMessage.__table__.insert(), entries)
        current()
        meta = None if row.archived else manager._db_to_session_meta(row)
    return sid, created, meta


def harness_work_router(manager, browser_identity, bounded_json):
    router = APIRouter()

    @router.post("/harness-work/chats")
    async def import_chat(request: Request):
        owner, account, state, auth, barrier, _, credential = browser_identity(request)
        if request.headers.get("origin") != str(request.base_url).rstrip("/"):
            raise HTTPException(403, "Same-origin browser request required")
        if request.headers.get("X-OpenClank-Account") != account:
            raise HTTPException(409, "The active account changed")
        if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
            raise HTTPException(415, "JSON required")
        try:
            conversation = _conversation(await bounded_json(request, 16 * MIB))
        except (ValueError, RecursionError):
            raise HTTPException(422, "Invalid or oversized conversation") from None

        def current():
            if (state.auth_manager is not auth or state.account_request_barrier is not barrier
                    or auth.account_id(owner) != account or auth.username_for_account_id(account) != owner
                    or credential() is not True):
                raise HTTPException(403, "The account session changed")

        async with barrier.admitted(owner):
            sid, created, meta = await run_in_threadpool(_save_chat, manager, owner, account, conversation, current)
            current()
            if meta is not None:
                manager.sessions.setdefault(sid, meta)
        return {"id": sid, "created": created}

    return router
