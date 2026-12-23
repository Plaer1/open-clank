"""Passive recovery for an exact detached native browser turn."""
from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Callable
from dataclasses import dataclass

_STATE_KEY = "native_browser_v1"
_TEXT_LIMIT = 2 * 1024 * 1024
_MAX_RECORDS = 10_000


def driver_message(event):
    """Use only public driver fields, including when replaying a terminal event."""
    message = event.get("safe_message")
    code = event.get("code")
    if not isinstance(message, str) or not message.strip() or message == "driver turn failed":
        if isinstance(code, str) and code.isascii() and 0 < len(code) <= 96 and code.replace("_", "").isalnum():
            return f"The agent stopped ({code}). The runtime supplied no further details."
        return "The runtime ended this turn without a reason. Check the saved chat before sending again."
    message = message.strip()[:2048]
    if message.startswith("Provider returned HTTP "):
        status = message.removeprefix("Provider returned HTTP ")
        advice = {
            "400": "The provider rejected the request. Check the selected model and its tool support.",
            "402": "Check the provider account’s credits and billing.",
            "403": "Check this provider account’s access to the selected model.",
            "404": "Check the provider address and model ID.",
            "413": "Reduce the attachments or compact this chat before retrying.",
            "429": "Check the provider’s rate limit and quota before retrying.",
        }.get(status)
        if status.isdigit() and len(status) == 3 and status.startswith("5"):
            advice = "The provider or gateway failed. Check its status before retrying."
        if advice:
            return f"{message}. {advice}"
    return {
        "Provider request failed": "The provider request failed without an HTTP status. Check the connection and endpoint.",
        "MiMo could not complete the turn": "The agent runtime stopped without a specific cause. Check the last tool result before retrying (turn_execution_failed).",
        "Provider authentication failed": "Provider authentication failed. Check the connection’s key or sign in again.",
        "Provider context limit exceeded": "This chat exceeded the model’s context limit. Compact the chat or start a new one.",
    }.get(message, message)


def _rows(db, session_id, owner, root):
    from core.database import BrowserTurnReceipt, ChatMessage, Session

    chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
    if chat is None or chat.archived or "directory_retired_by" in (chat.mimo_state or {}):
        return None, None, None
    receipt = db.query(BrowserTurnReceipt).filter_by(session_id=session_id, root_id=root).one_or_none()
    user = db.query(ChatMessage).filter_by(id=root, session_id=session_id, role="user").first()
    if receipt is None or user is None:
        return None, None, None
    try:
        metadata = json.loads(user.meta_data or "{}")
    except (TypeError, ValueError):
        return None, None, None
    if not isinstance(metadata, dict) or metadata.get("root_operation_id") != root or metadata.get("client_turn_id") != receipt.marker:
        return None, None, None
    digest = hashlib.sha256(user.content.encode("utf-8")).hexdigest()
    return chat, receipt, digest


def _update(session_id, owner, root, changes, *, claim=False):
    from core.database import SessionLocal

    with SessionLocal() as db:
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        chat, receipt, digest = _rows(db, session_id, owner, root)
        if chat is None:
            return False
        state = dict(chat.mimo_state or {})
        records = dict(state.get(_STATE_KEY) or {})
        current = records.get(root)
        if current is None and not claim:
            return False
        if claim and (current is not None or len(records) >= _MAX_RECORDS):
            return False
        if current is not None and (
            current.get("marker") != receipt.marker or current.get("root_digest") != digest
            or current.get("workspace") != str(chat.workspace_id or "")
        ):
            return False
        records[root] = {
            "marker": receipt.marker, "root_digest": digest, "workspace": str(chat.workspace_id or ""),
            **(current or {}), **changes,
        }
        state[_STATE_KEY] = records
        chat.mimo_state = state
        db.commit()
    return True


def claim(session_id, owner, root, *, account):
    return _update(session_id, owner, root, {"account": account}, claim=True)


def bind(session_id, owner, root, identity, session, epoch, after):
    if len(epoch) != 16 or session.session_id != session_id or identity["username"] != owner:
        return False
    record = get(session_id, owner, root)
    if record is None or record["account"] != identity["subject_id"]:
        return False
    return _update(session_id, owner, root, {
        "binding": session.SerializeToString().hex(),
        "epoch": epoch.hex(),
        "after": after,
        "auth_generation": identity["auth_generation"],
    })


def settle_browser_stop_before_dispatch(session_id, owner, root, *, marker, current):
    """Settle a cancelled host turn that never crossed native dispatch."""
    from core.database import SessionLocal

    with SessionLocal() as db:
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        chat, receipt, digest = _rows(db, session_id, owner, root)
        if chat is None or receipt.marker != marker or not current():
            return False
        state = dict(chat.mimo_state or {})
        turn = ((state.get("native_text_v1") or {}).get("turns") or {}).get(root)
        records = dict(state.get(_STATE_KEY) or {})
        record = records.get(root)
        if (turn not in (None, {"state": "claimed"}) or not isinstance(record, dict)
                or record.get("status") or record.get("binding") or record.get("checkpoint")
                or record.get("marker") != marker or record.get("root_digest") != digest
                or record.get("workspace") != str(chat.workspace_id or "")):
            return False
        records[root] = {**record, "status": "stopped", "assistant_id": None,
                         "stopped_before_dispatch": True}
        state[_STATE_KEY] = records
        chat.mimo_state = state
        db.commit()
    return True


def get(session_id, owner, root):
    from core.database import SessionLocal

    with SessionLocal() as db:
        chat, receipt, digest = _rows(db, session_id, owner, root)
        if chat is None:
            return None
        record = ((chat.mimo_state or {}).get(_STATE_KEY) or {}).get(root)
        if not isinstance(record, dict) or record.get("marker") != receipt.marker or record.get("root_digest") != digest:
            return None
        if record.get("workspace") != str(chat.workspace_id or ""):
            return None
        return record


def at_transcript_tail(session_id, owner, root):
    from core.database import ChatMessage, SessionLocal

    with SessionLocal() as db:
        chat, _, _ = _rows(db, session_id, owner, root)
        if chat is None:
            return False
        last = db.query(ChatMessage.id).filter_by(session_id=session_id, role="user").order_by(
            ChatMessage.timestamp.desc(), ChatMessage.id.desc(),
        ).first()
        return last is not None and last[0] == root


def latest_unsettled(session_id, owner):
    from core.database import ChatMessage, Session, SessionLocal

    with SessionLocal() as db:
        chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
        records = (chat.mimo_state or {}).get(_STATE_KEY) if chat is not None else None
        if not records:
            return None
        last = db.query(ChatMessage.id).filter_by(session_id=session_id, role="user").order_by(
            ChatMessage.timestamp.desc(), ChatMessage.id.desc(),
        ).first()
        record = records.get(last[0]) if last is not None else None
        return last[0] if record and not record.get("status") else None


def is_tracked(session_id, owner, root):
    from core.database import Session, SessionLocal

    with SessionLocal() as db:
        chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
        return chat is not None and root in ((chat.mimo_state or {}).get(_STATE_KEY) or {})


def checkpoint(session_id, owner, root, status, reply, error=None):
    terminal = {"status": status, "reply": reply}
    if status == "error" and error:
        terminal["error"] = error
    return _update(session_id, owner, root, {"checkpoint": terminal})


@dataclass(frozen=True)
class NativeBrowserReply:
    owner: str
    root: str
    status: str
    current: Callable[[], bool]
    recovered: bool = False

    def settle(self, db, chat, assistant_id):
        """Commit the exact assistant link in the same transaction as its text."""
        verified, receipt, digest = _rows(db, chat.id, self.owner, self.root)
        if verified is not chat or not self.current() or self.status not in {"done", "error", "stopped"}:
            raise ValueError("Native browser reply authority changed")
        state = dict(chat.mimo_state or {})
        records = dict(state.get(_STATE_KEY) or {})
        record = records.get(self.root)
        if (not record or record.get("status") or not record.get("binding")
                or record["marker"] != receipt.marker or record["root_digest"] != digest
                or record["workspace"] != str(chat.workspace_id or "")):
            raise ValueError("Native browser reply receipt is unavailable")
        if self.recovered:
            from core.database import ChatMessage
            last = db.query(ChatMessage.id).filter_by(session_id=chat.id, role="user").order_by(
                ChatMessage.timestamp.desc(), ChatMessage.id.desc(),
            ).first()
            if last is None or last[0] != self.root:
                raise ValueError("The native reply no longer belongs at the transcript tail")
        if self.status == "done":
            from src.openclank.native_turn_state import attach_native_host_text_receipt

            attach_native_host_text_receipt(db, chat, state=state, root=self.root, browser=record, assistant_id=assistant_id)
        records[self.root] = {
            "marker": record["marker"], "root_digest": digest,
            "workspace": record["workspace"], "account": record["account"],
            "status": self.status, "assistant_id": assistant_id,
        }
        state[_STATE_KEY] = records
        chat.mimo_state = state


def settle_without_reply(session_id, receipt):
    from core.database import Session, SessionLocal

    with SessionLocal() as db:
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        chat = db.query(Session).filter_by(id=session_id, owner=receipt.owner).first()
        if chat is None:
            return False
        try:
            receipt.settle(db, chat, None)
        except ValueError:
            return False
        db.commit()
    return True


class TerminalText:
    """Retain bounded exact text fragments until a native terminal arrives."""

    def __init__(self, turn_id):
        self.turn_id = turn_id
        self.fragments = []
        self.offsets = {}
        self.byte_count = 0
        self.valid = True

    def accept(self, item):
        if not self.valid:
            return None
        raw = item.get("payload_json")
        if not isinstance(raw, bytes) or hashlib.sha256(raw).digest() != item.get("payload_sha256"):
            self.valid = False
            return None
        op = item["op"]
        if op == "text_append" and item["entity_kind"] == "text":
            delta = json.loads(raw)["text"]
            size = len(delta.encode("utf-8"))
            key = item["entity_id"]
            if item.get("append_offset_utf8_bytes") != self.offsets.get(key, 0) or self.byte_count + size > _TEXT_LIMIT:
                self.valid = False
                self.fragments.clear()
                return None
            self.offsets[key] = self.offsets.get(key, 0) + size
            self.byte_count += size
            self.fragments.append(delta)
        elif op in {"run_completed", "run_cancelled", "error_upsert"}:
            if item.get("entity_kind") != "turn" or item.get("entity_id") != self.turn_id:
                self.valid = False
                return None
            status = {"run_completed": "done", "run_cancelled": "stopped", "error_upsert": "error"}[op]
            error = None
            if status == "error":
                # Only driver-approved display fields survive replay. Never persist raw diagnostics.
                event = json.loads(raw)
                if not isinstance(event, dict):
                    self.valid = False
                    return None
                detail = driver_message(event)
                code = event.get("code")
                error = {"phase": "driver", "retryable": event.get("retryable") is True}
                if isinstance(detail, str) and detail.strip() and detail != "driver turn failed":
                    error["error"] = detail.strip()[:2048]
                if isinstance(code, str) and code.isascii() and 0 < len(code) <= 96 and code.replace("_", "").isalnum():
                    error["code"] = code
            return status, "".join(self.fragments), error
        return None


async def passive_status(supervisor, session_id, owner, root, record, *, current: Callable[[], bool]):
    """Read the original daemon journal without opening an actor or sending input."""
    from contextlib import aclosing

    if not record.get("binding"):
        return "unknown", "", None
    identity_for = getattr(supervisor, "_identity", None)
    identity = identity_for(owner) if callable(identity_for) else None
    if not current() or identity != {
        "subject_id": record["account"], "username": owner, "auth_generation": record["auth_generation"],
    }:
        return "unknown", "", None
    try:
        from google.protobuf.message import DecodeError
        from grpc import RpcError
        from src.openclank.generated.openclank_agent_supervisor_v1_pb2 import SessionBinding
    except ImportError:
        return "unknown", "", None

    transcript = TerminalText(root)
    seen = False
    try:
        session = SessionBinding.FromString(bytes.fromhex(record["binding"]))
        epoch = bytes.fromhex(record["epoch"])
        if session.session_id != session_id or session.workspace_id != record["workspace"]:
            return "unknown", "", None
        cursor = record["after"]
        async with asyncio.timeout(3), aclosing(supervisor.client.attach_semantic(
            **identity, session=session, semantic_epoch=epoch, since_seq=cursor, grade="delta",
        )) as events:
            async for item in events:
                if (
                    not current() or item["type"] != "event" or item["seq"] != cursor + 1
                    or item["owner_subject_id"] != record["account"] or item["session_id"] != session_id
                    or item["runtime_id"] != session.runtime.runtime_id
                    or item["runtime_epoch"] != session.runtime.epoch.hex()
                    or item["runtime_generation"] != session.runtime.generation
                    or item["semantic_epoch"] != epoch
                ):
                    return "unknown", "", None
                cursor += 1
                belongs = item["turn_id"] == root
                if belongs != (item["run_id"] == root):
                    return "unknown", "", None
                if not belongs:
                    continue
                seen = True
                terminal = transcript.accept(item)
                if terminal:
                    from sqlalchemy.exc import SQLAlchemyError
                    from src.openclank.native_turn_state import observe_native_replayed_terminal

                    try:
                        await asyncio.to_thread(
                            observe_native_replayed_terminal, owner=owner, session_id=session_id,
                            turn_id=root, item=item, current=current,
                        )
                    except (KeyError, SQLAlchemyError, ValueError):
                        pass  # A failed evidence publication preserves the unknown receipt.
                    return terminal if current() else ("unknown", "", None)
                if not transcript.valid:
                    return "unknown", "", None
    except (AttributeError, DecodeError, KeyError, OSError, RpcError, RuntimeError, TypeError, ValueError):
        return "unknown", "", None
    return ("pending" if seen else "unknown"), "", None
