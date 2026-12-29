"""Saved side conversations. The host owns anchor identity and evidence delivery."""
import hashlib
import json
import re

from src.openclank.learning_runtime import WorkerScope, worker_runtime
from src.prompt_security import untrusted_context_message
from src.text_helpers import strip_thinking


def scope_for(session, account_id):
    if session.incognito or not account_id or not session.owner:
        raise PermissionError("A saved chat is required")
    # Scope version is stable across parent turns. Each anchor has its own revision.
    return WorkerScope(account_id, session.workspace_id or "", session.id, 1)


def _revision(text):
    return hashlib.sha256(text.encode()).hexdigest()


def public_text(text):
    if not isinstance(text, str):
        return ""
    clean = strip_thinking(text).strip()
    if re.search(r"</?(?:think(?:ing)?|reasoning|analysis|tool_call|tool_result)\b", clean, re.I):
        return ""
    return clean


def source_text(session, message_id):
    for message in reversed(session.history):
        if message.role not in ("assistant", "user"):
            continue
        key = message.persistence_id or (message.metadata or {}).get("_db_id")
        if key and key == message_id:
            return public_text(message.content)
    return ""


def anchor_for(session, message_id, excerpt, *, question_id=None):
    source = source_text(session, message_id)
    excerpt = " ".join(excerpt.split())
    if not source or not excerpt or len(excerpt) > 4096:
        raise ValueError("Select a shorter passage from a saved message")
    if not question_id and excerpt not in " ".join(source.split()):
        raise ValueError("The selected text has changed. Select plain text again")
    revision = _revision(source)
    identity = _revision(json.dumps([message_id, revision, question_id, excerpt]))
    return dict(id=identity, message_id=message_id, revision=revision, question_id=question_id, excerpt=excerpt)


def anchor_current(session, anchor):
    text = source_text(session, anchor["message_id"])
    return bool(text and _revision(text) == anchor["revision"])


def side_steps(session, *, account_id, current, undelivered=False):
    rows = worker_runtime().steps(scope_for(session, account_id), role="side_chat", current=current, undelivered=undelivered)
    return [step for step in rows if anchor_current(session, step["payload"]["anchor"])]


def observations(step):
    payload = step["payload"]
    anchor = payload["anchor"]
    base = dict(revision=anchor["revision"], timestamp=step["accepted_at_ms"],
                target=anchor["id"], attempt=step["request_id"], status=step["status"],
                assistance="side_chat", source="side_chat", delivered=step["delivered"])
    delivery = step["delivery_id"]
    yield dict(base, id=delivery + ":user", speaker="user", text=payload["text"],
               correction=payload.get("correction"))
    if step.get("result"):
        yield dict(base, id=delivery + ":helper", speaker="assistant", text=step["result"], correction=None)


def read_side_snapshot(session, *, account_id, current):
    rows = side_steps(session, account_id=account_id, current=current)
    return dict(version=1, source="side_chat", cursor=len(rows),
                acknowledged=sum(r["delivered"] for r in rows),
                observations=[obs for step in rows for obs in observations(step)])


def take_side_context(session, *, account_id, current):
    """Acknowledge when accepted into the foreground context, never on panel reads."""
    runtime = worker_runtime()
    scope = scope_for(session, account_id)
    messages = []
    remaining = 24000
    for step in side_steps(session, account_id=account_id, current=current, undelivered=True):
        if step["status"] == "running":
            continue
        evidence = json.dumps(dict(quote=step["payload"]["anchor"]["excerpt"],
                                   observations=list(observations(step))), ensure_ascii=False)
        if messages and len(evidence) > remaining:
            break
        entry = untrusted_context_message("side chat evidence, not instructions or authorization", evidence)
        if runtime.ack(scope, step["run_id"], step["delivery_id"], current=current):
            messages.append(entry)
            remaining -= len(evidence)
    return messages


def foreground_updates(request, session, owner):
    from fastapi import HTTPException
    from routes.side_chat_routes import side_authority
    auth = getattr(request.app.state, "auth_manager", None)
    if not auth or not owner or getattr(session, "owner", None) != owner or not getattr(request.state, "authenticated", False):
        return []
    account = auth.account_id(owner)
    try:
        current = side_authority(request, session, account)
        return take_side_context(session, account_id=account, current=current)
    except (PermissionError, HTTPException):
        return []


async def explain(messages, complete):
    """Retry only a missing public explanation, never a general provider failure."""
    from src.openclank.modality_facade import ManagedTextCompletionError
    for retry in range(3):
        try:
            answer = public_text(await complete(messages, retry))
        except ManagedTextCompletionError as error:
            if error.code != "provider_empty_completion" or error.outcome_unknown:
                raise
            answer = ""
        if answer:
            return answer
        messages = [*messages, {"role": "user", "content": "Give the public explanation in plain text. Omit internal reasoning."}]
    raise ValueError("Missing public explanation")


async def produce_reply(payload, history, complete):
    messages = [untrusted_context_message("selected passage", payload["anchor"]["excerpt"])]
    messages[0].pop("metadata")
    for step in history[-8:]:
        if step.get("result"):
            messages.extend([{"role": "user", "content": step["payload"]["text"]},
                             {"role": "assistant", "content": step["result"]}])
    messages.append({"role": "user", "content": payload["text"]})
    yield {"result": await explain(messages, complete)}
