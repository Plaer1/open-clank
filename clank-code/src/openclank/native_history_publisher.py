"""Publish persisted assistant parts from a live, actor-bound native ingress."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import re
from dataclasses import dataclass, field

from .conversation_archive import SourcePart


_MESSAGE = re.compile(r"msg_[A-Za-z0-9]{26}")
_PART = re.compile(r"prt_[A-Za-z0-9]{26}")
_DIGEST = re.compile(r"[0-9a-f]{64}")
_CHUNK_BYTES = 8192
_PART_BYTES = 256 * 1024
_SOURCE_WITNESS = object()


@dataclass
class _Source:
    key: tuple
    data: bytearray = field(default_factory=bytearray)


@dataclass(frozen=True)
class NativeToolOutputSource:
    account: str
    chat: str
    evidence: dict
    witness: object = field(repr=False)

    def projection(self):
        if self.witness is not _SOURCE_WITNESS:
            raise ValueError("Native History evidence unavailable")
        return {"version": 3, "account": self.account, "chat": self.chat, "evidence": self.evidence}


class NativeHistoryPublisher:
    def __init__(self, archive, *, owner, account, chat, generation, identity):
        self.archive = archive
        self.owner = owner
        self.account = account
        self.chat = chat
        self.generation = generation
        self.identity = identity
        self._source: _Source | None = None
        self._sequence = 0
        self._user_message = None
        self._lock = asyncio.Lock()

    async def gcf_source(self, source, *, current):
        if (type(source) is not dict or set(source) != {"messageID", "partID"}
                or not isinstance(source["messageID"], str) or not _MESSAGE.fullmatch(source["messageID"])
                or not isinstance(source["partID"], str) or not _PART.fullmatch(source["partID"])):
            return None
        actor, session = self.identity["actor_id"], self.identity["engine_session_id"]

        def read():
            if self.archive.resolve_owner(self.owner) != self.account:
                return None
            scope = dict(chat_id=self.chat, actor_id=actor, message_id=source["messageID"], part_id=source["partID"])
            head = self.archive.get_part(owner=self.owner, **scope, length=1)
            if head.get("ok") is not True:
                return None
            item = head["part"]
            return self.archive.get_qualified_tool_output(account_id=self.account, **scope, revision=item["revision"],
                content_hash=item["content_hash"], offset=0, limit=4, require_gcf=True)

        if not current():
            return None
        proof = await asyncio.to_thread(read)
        if proof is None or not current():
            return None
        return {"version": 1, "accountID": self.account, "chatID": self.chat, "actorID": actor, "sessionID": session,
                **source, **{key: proof[key] for key in ("revision", "contentHash", "outputSHA256", "outputBytes")}}

    async def query(self, operation, arguments, *, inner_turn, current):
        from .managed_history import ManagedHistoryCallbacks, QUERY
        from .managed_protocol import validate_managed_method_request

        if (type(arguments) is not dict or operation not in {"search", "around", "get", "media", "exact_output"}
                or arguments.keys() & {"operation", "sessionID", "rootOperationID", "actorID", "executionRevision", "innerTurnID"}
                or not current() or self.archive.resolve_owner(self.owner) != self.account):
            return None
        session = self.identity["engine_session_id"]
        params = {**arguments, "operation": operation, "sessionID": session}
        callback = ManagedHistoryCallbacks(self.archive, lambda _: (self.owner, self.chat))
        if operation == "exact_output":
            request = validate_managed_method_request(QUERY, {**params, "rootOperationID": self.identity["root_operation_id"],
                "actorID": self.identity["actor_id"], "executionRevision": self.identity["execution_revision"],
                "innerTurnID": inner_turn})
            page = callback.exact_output(request, account=self.account, chat=self.chat, actor=self.identity["actor_id"])
            result = {"state": "ready" if page else "unavailable", "page": page}
        else:
            result = (await callback.dispatch(QUERY, params))["result"]
        return result if current() and self.archive.resolve_owner(self.owner) == self.account else None

    async def publish(self, raw, *, current, tool_receipt=None):
        async with self._lock:
            if not current():
                return False
            try:
                item = json.loads(raw)
                fields = {"message_id", "user_message_id", "part_id", "part_sha256", "time_created", "offset", "total", "bytes"}
                if (type(item) is not dict or item.keys() != (fields | self.identity.keys())
                        or any(item[key] != value or type(item[key]) is not type(value) for key, value in self.identity.items())
                        or any(type(item[key]) is not str or not _MESSAGE.fullmatch(item[key]) for key in ("message_id", "user_message_id"))
                        or item["message_id"] == item["user_message_id"]
                        or type(item["part_id"]) is not str or not _PART.fullmatch(item["part_id"])
                        or type(item["part_sha256"]) is not str or not _DIGEST.fullmatch(item["part_sha256"])
                        or any(type(item[key]) is not int for key in ("time_created", "offset", "total"))
                        or not 0 <= item["time_created"] <= (1 << 53) - 1
                        or not 0 <= item["offset"] < item["total"] <= _PART_BYTES
                        or item["offset"] % _CHUNK_BYTES or self._user_message not in (None, item["user_message_id"])):
                    return False
                chunk = item["bytes"]
                if type(chunk) is not str or not re.fullmatch(r"[A-Za-z0-9_-]{1,10923}", chunk):
                    return False
                data = base64.b64decode(chunk + "=" * (-len(chunk) % 4), altchars=b"-_", validate=True)
                if len(data) != min(_CHUNK_BYTES, item["total"] - item["offset"]):
                    return False
                key = tuple(item[field] for field in ("message_id", "user_message_id", "part_id", "part_sha256", "time_created", "total"))
                if item["offset"] == 0:
                    self._source = _Source(key)
                source = self._source
                if not source or source.key != key or len(source.data) != item["offset"]:
                    return False
                source.data.extend(data)
                if len(source.data) < item["total"]:
                    return True
                self._source = None
                if hashlib.sha256(source.data).hexdigest() != item["part_sha256"]:
                    return False
                content = source.data.decode("utf-8")
                part = json.loads(content)
                if (type(part) is not dict or part.get("sessionID") != self.identity["engine_session_id"]
                        or part.get("messageID") != item["message_id"] or part.get("id") != item["part_id"]
                        or part.get("type") not in {"text", "reasoning", "tool"}):
                    return False
                witness = None
                if part["type"] == "tool":
                    state = part.get("state")
                    if (type(state) is not dict or state.get("status") not in {"completed", "error"}
                            or (state["status"] == "completed" and type(state.get("output")) is not str)):
                        return False
                    if state["status"] == "completed" and tool_receipt is not None:
                        receipt = tool_receipt(part, state)
                        if receipt is None:
                            return False
                        metadata = state.get("metadata")
                        if (type(metadata) is dict and metadata.get("truncated") is False and metadata.get("outputPath") is None
                                and not state.get("attachments") and state.get("providerOutput") is None):
                            witness = NativeToolOutputSource(self.account, self.chat, {
                                "actorID": self.identity["actor_id"], "sessionID": self.identity["engine_session_id"],
                                "rootOperationID": self.identity["root_operation_id"], "executionRevision": self.identity["execution_revision"],
                                "messageID": item["message_id"], "partID": item["part_id"], "callID": part["callID"],
                                "contentSHA256": item["part_sha256"], **receipt,
                            }, _SOURCE_WITNESS)
                elif type(part.get("text")) is not str or part.get("synthetic") or part.get("ignored"):
                    return False
            except (UnicodeError, ValueError, TypeError):
                self._source = None
                return False
            self._sequence += 1
            archived = SourcePart(
                owner=self.owner, chat_id=self.chat, actor_id=self.identity["actor_id"],
                message_id=item["message_id"], part_id=item["part_id"], role="assistant", part_type=part["type"],
                runtime_generation=self.generation, event_sequence=self._sequence, content=content,
                time_created=item["time_created"],
            )
            self.archive.append_managed_parts([archived], consumer_hint="native-mimo-history", _qualified_tool=witness,
                current=lambda: current() and self.archive.resolve_owner(self.owner) == self.account)
            self._user_message = item["user_message_id"]
            return current()
