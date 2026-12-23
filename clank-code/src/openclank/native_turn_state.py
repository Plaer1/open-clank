"""Durable, owner-qualified submission fences for the experimental native lane."""

from __future__ import annotations

import hashlib
import json
import re
from typing import NamedTuple

from src.openclank.agent_supervisor import AgentSupervisorAdmissionError

_STATE_KEY = "native_text_v1"
_MAX_TURNS = 10_000


def _history_owned(record) -> bool:
    turns = record.get("turns") if isinstance(record, dict) else None
    return isinstance(turns, dict) and (isinstance(record.get("transfer"), dict) or any(
        isinstance(turn, dict) and turn.get("state") in {"submitted", "terminal_observed"}
        for turn in turns.values()
    ))


def _has_unbound_history(db, chat, state, current_turn_id: str | None) -> bool:
    from core.database import ChatMessage

    if state.get("managed_binding") is not None or chat.mimo_session_id:
        return True
    if _history_owned(state.get(_STATE_KEY)):
        return False
    prior = db.query(ChatMessage.id).filter(ChatMessage.session_id == chat.id)
    stopped_roots = [
        root for root, record in (state.get("native_browser_v1") or {}).items()
        if isinstance(record, dict) and record.get("status") == "stopped"
        and record.get("stopped_before_dispatch") is True
    ]
    if stopped_roots:
        prior = prior.filter((~ChatMessage.id.in_(stopped_roots)) | (ChatMessage.role != "user"))
    if current_turn_id:
        # Ingress has already persisted the current user row. Ignore only its
        # exact ID and role, never an arbitrary last message or caller history.
        prior = prior.filter((ChatMessage.id != current_turn_id) | (ChatMessage.role != "user"))
    return prior.first() is not None


def native_history_eligible(*, owner: str, session_id: str, current_turn_id: str) -> bool:
    """Choose an automatic lane without moving history or claiming the turn."""
    from core.database import Session, SessionLocal

    with SessionLocal() as db:
        chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
        return chat is not None and not _has_unbound_history(db, chat, chat.mimo_state or {}, current_turn_id)


def native_history_owned(*, owner: str, session_id: str) -> bool:
    """Return whether native submission may have changed this chat's history."""
    from core.database import Session, SessionLocal

    with SessionLocal() as db:
        chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
        return chat is not None and _history_owned((chat.mimo_state or {}).get(_STATE_KEY))


def native_bound_completion_source(*, owner, account, chat, workspace_id, workspace, root, terminal=True):
    """Return the exact saved native root binding if it still owns this chat."""
    from core.database import Session, SessionLocal

    with SessionLocal() as db:
        session = db.query(Session).filter_by(id=chat, owner=owner, archived=False).first()
        return bound_source_engine(session, account=account, workspace_id=workspace_id,
                                   workspace=workspace, root=root, terminal=terminal)


def bound_source_engine(session, *, account, workspace_id, workspace, root, terminal=True):
    """Validate the source against a session already held in a host transaction."""
    if session is None or session.workspace_id != workspace_id:
        return None
    state = session.mimo_state or {}
    if state.get('directory_retired_by') or state.get('managed_binding') or session.mimo_session_id:
        return None
    native = state.get(_STATE_KEY) or {}
    binding = native.get('binding') or {}
    source = (native.get('turns') or {}).get(root) or {}
    engine_id = binding.get('engine_session_id')
    if (type(engine_id) is not str or not engine_id or binding.get('workspace_id') != workspace_id
            or binding.get('workspace_directory') != workspace or source.get('account_id') != account
            or source.get('engine_session_id') != engine_id or source.get('workspace_id') != workspace_id):
        return None
    if terminal:
        if source.get('state') != 'terminal_observed' or (source.get('terminal') or {}).get('status') != 'completed':
            return None
    elif source.get('state') != 'submitted':
        return None
    return engine_id


def native_history_source_boundary(*, owner: str, account: str, session_id: str, expected_binding: dict,
                                   transcript_revision: int) -> str:
    identity = [owner, account, session_id, expected_binding, transcript_revision]
    return hashlib.sha256(json.dumps(identity, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def accept_native_history_transfer(*, owner: str, account: str, session_id: str, expected_binding: dict,
                                   transcript_revision: int, witness: dict, current) -> None:
    """CAS the native owner after verified import while the source engine is fenced."""
    from core.database import Session, SessionLocal

    workspace = expected_binding.get("authorityWorkspaceID") or ""
    if (not owner or not account or expected_binding.get("owner") != owner
            or expected_binding.get("stableChatID") != session_id or witness.get("version") != 1
            or witness.get("session") != expected_binding.get("engineSessionID")
            or witness.get("directory") != expected_binding.get("physicalCwd")
            or not re.fullmatch(r"[a-f0-9]{64}", str(witness.get("signature")))
            or witness.get("sourceBoundary") != native_history_source_boundary(
                owner=owner, account=account, session_id=session_id, expected_binding=expected_binding,
                transcript_revision=transcript_revision,
            )
            or type(witness.get("executionRevision")) is not int or not 0 < witness["executionRevision"] < 2**53 - 1
            or not current()):
        raise ValueError("History transfer authority changed")
    with SessionLocal() as db:
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
        state = dict(chat.mimo_state or {}) if chat is not None else {}
        if (chat is None or int(chat.transcript_revision or 0) != transcript_revision
                or str(chat.workspace_id or "") != workspace or state.get("managed_binding") != expected_binding
                or "directory_retired_by" in state or state.get(_STATE_KEY) is not None or not current()):
            raise ValueError("Host history binding changed before transfer")
        state.pop("managed_binding")
        state[_STATE_KEY] = {
            "binding": {"workspace_id": workspace, "workspace_directory": witness["directory"],
                        "engine_session_id": witness["session"]},
            "turns": {}, "transfer": {"account": account, "originalBinding": expected_binding, "witness": witness},
        }
        chat.mimo_session_id = None
        chat.mimo_state = state
        db.commit()


def native_history_transferred(state: dict | None) -> bool:
    record = state.get(_STATE_KEY) if isinstance(state, dict) else None
    return isinstance(record, dict) and "transfer" in record


def transferred_native_browser_binding(*, owner: str, account: str, session_id: str) -> dict:
    """Retain the exact Browser scope across verified Engine history adoption."""
    from core.database import Session, SessionLocal

    with SessionLocal() as db:
        chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
        state = chat.mimo_state if chat is not None else None
        if not account or not native_history_transferred(state) or state.get("directory_retired_by"):
            return {}
        record = state[_STATE_KEY]
        transfer, active = record.get("transfer"), record.get("binding")
        original = transfer.get("originalBinding") if isinstance(transfer, dict) else None
        if (not isinstance(active, dict) or not isinstance(original, dict) or transfer.get("account") != account
                or original.get("owner") != owner or original.get("stableChatID") != session_id
                or not chat.workspace_id or original.get("authorityWorkspaceID") != chat.workspace_id
                or active.get("workspace_id") != chat.workspace_id
                or active.get("workspace_directory") != original.get("physicalCwd")
                or not active.get("engine_session_id") or active.get("engine_session_id") != original.get("engineSessionID")
                or type(original.get("workspaceRevision")) is not int or original["workspaceRevision"] < 0
                or original.get("transition") is not None):
            return {}
        return dict(original)


def transferred_native_session(*, owner: str, account: str, session_id: str) -> str | None:
    from core.database import Session, SessionLocal

    with SessionLocal() as db:
        chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
        state = chat.mimo_state if chat is not None else None
        if not native_history_transferred(state):
            return None
        record = state[_STATE_KEY]
        if record["transfer"].get("account") != account:
            raise AgentSupervisorAdmissionError("NATIVE_SESSION_UNAVAILABLE", "The conversation authority changed",
                                               phase="admission", retryable=False, status=409)
        return record["binding"]["engine_session_id"]


def existing_native_engine_session(*, owner, session_id, workspace_directory):
    """Read a pinned Engine session for capability inspection without adopting the chat."""
    from core.database import Session, SessionLocal

    with SessionLocal() as db:
        chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
        native = (chat.mimo_state or {}).get(_STATE_KEY) if chat is not None else None
        if not isinstance(native, dict):
            return ""
        binding = native.get("binding")
        if (not isinstance(binding, dict) or binding.get("workspace_directory") != workspace_directory
                or binding.get("workspace_id") != (chat.workspace_id or "")):
            raise ValueError("Native tool roster workspace binding changed")
        session = binding.get("engine_session_id")
        if not isinstance(session, str) or not session.startswith("ses_"):
            raise ValueError("Native tool roster engine identity unavailable")
        return session if _history_owned(native) else ""


def native_actor_input_binding(*, owner: str, account: str, session_id: str) -> dict | None:
    """Recover only an existing native session of the same durable account."""
    from core.database import Session, SessionLocal

    with SessionLocal() as db:
        chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
        state = chat.mimo_state if chat else None
        if not isinstance(state, dict) or state.get("directory_retired_by"):
            return None
        record = state.get(_STATE_KEY)
        if not _history_owned(record):
            return None
        binding = record.get("binding")
        if not isinstance(binding, dict) or binding.get("workspace_id") != (chat.workspace_id or ""):
            return None
        turns = record["turns"].values()
        if not any(isinstance(turn, dict) and turn.get("account_id") == account
                   and turn.get("state") in {"submitted", "terminal_observed"}
                   and turn.get("engine_session_id") == binding.get("engine_session_id") for turn in turns):
            return None
        return dict(binding)


def native_turn_state(
    *,
    owner: str,
    session_id: str,
    binding: dict[str, str],
    turn_id: str | None = None,
    current_turn_id: str | None = None,
) -> int:
    """Pin a chat binding and optionally claim a turn before any driver submit."""
    from core.database import Session, SessionLocal

    with SessionLocal() as db:
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
        if chat is None:
            raise AgentSupervisorAdmissionError(
                "NATIVE_SESSION_UNAVAILABLE", "The conversation is unavailable",
                phase="admission", retryable=False, status=404,
            )
        state = dict(chat.mimo_state or {})
        previous = state.get(_STATE_KEY)
        if _has_unbound_history(db, chat, state, current_turn_id or turn_id):
            raise AgentSupervisorAdmissionError(
                "NATIVE_HISTORY_UNAVAILABLE", "This conversation has history outside the native runtime. Continue in its original runtime.",
                phase="admission", retryable=False, status=409,
            )
        if (
            "directory_retired_by" in state
            or str(chat.workspace_id or "") != binding["workspace_id"]
            or (previous is not None and (
                not isinstance(previous, dict) or previous.get("binding") != binding
                or not isinstance(previous.get("turns"), dict)
            ))
        ):
            raise AgentSupervisorAdmissionError(
                "NATIVE_SESSION_BINDING_CHANGED", "The conversation workspace binding changed",
                phase="admission", retryable=False, status=409,
            )
        turns = dict(previous["turns"]) if previous is not None else {}
        transfer = previous.get("transfer") if previous is not None else None
        floor = transfer["witness"]["executionRevision"] if transfer is not None else 0
        if turn_id is not None:
            if turn_id in turns:
                raise AgentSupervisorAdmissionError(
                    "NATIVE_TURN_ALREADY_ADMITTED", "The turn was already admitted. Reopen the conversation to check its outcome",
                    phase="admission", retryable=False, status=409,
                )
            if len(turns) >= _MAX_TURNS or floor + len(turns) >= 2**53 - 2:
                raise AgentSupervisorAdmissionError(
                    "NATIVE_SESSION_TURN_LIMIT", "The conversation reached its native turn limit",
                    phase="admission", retryable=False, status=409,
                )
            turns[turn_id] = {"state": "claimed"}
        if previous is None or turn_id is not None:
            state[_STATE_KEY] = {**(previous or {}), "binding": binding, "turns": turns}
            chat.mimo_state = state
            db.commit()
        return floor + len(turns)


def mark_native_dispatch(*, owner, session_id, binding, turn_id, identity, session, semantic_epoch) -> dict:
    """Persist the exact request scope before handing it to the separate daemon."""
    runtime = session.runtime
    if (
        identity["username"] != owner or session.session_id != session_id
        or session.workspace_id != binding["workspace_id"] or runtime.owner.subject_id != identity["subject_id"]
        or runtime.owner.username != owner or runtime.owner.auth_generation != identity["auth_generation"]
        or len(runtime.epoch) != 16 or len(semantic_epoch) != 16 or not runtime.runtime_id
    ):
        raise ValueError("Native lifecycle dispatch identity changed")
    scope = {
        "account_id": identity["subject_id"], "auth_generation": identity["auth_generation"],
        "workspace_id": session.workspace_id, "engine_session_id": binding["engine_session_id"],
        "runtime_id": runtime.runtime_id, "runtime_epoch": runtime.epoch.hex(),
        "runtime_generation": runtime.generation, "semantic_epoch": semantic_epoch.hex(),
    }
    _update_receipt(owner, session_id, binding, turn_id, {"state": "claimed"}, {"state": "submitted", **scope})
    return scope


def _main_context_snapshot(payload):
    budget, usage = payload.get("context"), payload.get("usage")
    if not isinstance(budget, dict) or not isinstance(usage, dict):
        return None
    def token_count(value):
        return type(value) is int and 0 <= value < 2**53
    if (not token_count(budget.get("hard")) or not token_count(budget.get("threshold"))
            or not 0 < budget["threshold"] <= budget["hard"] or type(budget.get("automatic")) is not bool
            or not isinstance(budget.get("model"), str) or not 0 < len(budget["model"]) <= 256):
        return None
    used = usage.get("total")
    if not token_count(used) or not used:
        components = [usage.get(key) for key in ("input", "output", "cache_read", "cache_write")]
        if not all(map(token_count, components)):
            return None
        used = sum(components)
    if not token_count(used) or not used:
        return None
    return {key: budget[key] for key in ("hard", "threshold", "automatic", "model")} | {"used": used}


def observe_native_terminal(*, owner, session_id, binding, turn_id, scope, item, current=None) -> bool:
    """Record direct semantic evidence, never promote transport loss to a terminal."""
    status = {
        "run_completed": "completed", "run_cancelled": "cancelled", "error_upsert": "failed",
    }.get(item.get("op"))
    raw = item.get("payload_json")
    digest = item.get("payload_sha256")
    epoch = item.get("semantic_epoch")
    if (
        not status or item.get("type") != "event" or item.get("entity_kind") != "turn"
        or item.get("entity_id") != turn_id or item.get("turn_id") != turn_id or item.get("run_id") != turn_id
        or item.get("owner_subject_id") != scope["account_id"] or item.get("session_id") != session_id
        or item.get("runtime_id") != scope["runtime_id"] or item.get("runtime_epoch") != scope["runtime_epoch"]
        or item.get("runtime_generation") != scope["runtime_generation"]
        or not isinstance(epoch, bytes) or epoch.hex() != scope["semantic_epoch"]
        or type(item.get("seq")) is not int or item["seq"] < 1
        or not isinstance(raw, bytes) or not isinstance(digest, bytes) or hashlib.sha256(raw).digest() != digest
    ):
        return False
    try:
        payload = json.loads(raw)
    except (ValueError, UnicodeError):
        return False
    if not isinstance(payload, dict):
        return False
    terminal = {"status": status, "sequence": item["seq"], "payload_sha256": digest.hex()}
    if status == "completed" and (snapshot := _main_context_snapshot(payload)) is not None:
        terminal["context"] = snapshot
    previous = {"state": "submitted", **scope}
    return _update_receipt(owner, session_id, binding, turn_id, previous, {
        **previous, "state": "terminal_observed", "terminal": terminal,
    }, current=current)


def _update_receipt(owner, session_id, binding, turn_id, previous, receipt, *, current=None):
    from core.database import Session, SessionLocal

    with SessionLocal() as db:
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
        state = dict(chat.mimo_state or {}) if chat is not None else {}
        native = state.get(_STATE_KEY)
        if (
            chat is None or str(chat.workspace_id or "") != binding["workspace_id"]
            or "directory_retired_by" in state or not isinstance(native, dict)
            or native.get("binding") != binding or not isinstance(native.get("turns"), dict)
        ):
            raise ValueError("Native lifecycle receipt changed")
        stored = native["turns"].get(turn_id)
        if stored == receipt:
            return current is None or current()
        if stored != previous:
            raise ValueError("Native lifecycle receipt changed")
        state[_STATE_KEY] = {**native, "turns": {**native["turns"], turn_id: receipt}}
        chat.mimo_state = state
        if current is not None and not current():
            return False
        db.commit()
        return True


def observe_native_replayed_terminal(*, owner, session_id, turn_id, item, current) -> bool:
    from core.database import Session, SessionLocal

    if not current():
        return False
    with SessionLocal() as db:
        chat = db.query(Session).filter_by(id=session_id, owner=owner).first()
        native = (chat.mimo_state or {}).get(_STATE_KEY) if chat is not None else None
        turns = native.get("turns") if isinstance(native, dict) else None
        receipt = turns.get(turn_id) if isinstance(turns, dict) else None
        if not isinstance(receipt, dict) or receipt.get("state") != "submitted":
            return False
        binding = native.get("binding")
        if not isinstance(binding, dict):
            return False
        scope = {key: value for key, value in receipt.items() if key != "state"}
    if not current():
        return False
    return observe_native_terminal(
        owner=owner, session_id=session_id, binding=binding, turn_id=turn_id, scope=scope, item=item, current=current,
    )


def attach_native_host_text_receipt(db, chat, *, state, root, browser, assistant_id):
    """Join a witnessed terminal to the exact persisted host message pair."""
    from core.database import ChatMessage

    native = state.get(_STATE_KEY)
    turns = native.get("turns") if isinstance(native, dict) else None
    receipt = turns.get(root) if isinstance(turns, dict) else None
    if not isinstance(receipt, dict) or receipt.get("state") != "terminal_observed":
        return
    terminal = receipt.get("terminal")
    checkpoint = browser.get("checkpoint")
    if (
        not assistant_id or not isinstance(terminal, dict) or terminal.get("status") != "completed"
        or not isinstance(checkpoint, dict) or checkpoint.get("status") != "done"
        or not isinstance(checkpoint.get("reply"), str)
        or receipt.get("account_id") != browser.get("account")
        or receipt.get("workspace_id") != browser.get("workspace")
        or receipt.get("auth_generation") != browser.get("auth_generation")
        or receipt.get("semantic_epoch") != browser.get("epoch")
    ):
        return
    from google.protobuf.message import DecodeError
    from src.openclank.generated.openclank_agent_supervisor_v1_pb2 import SessionBinding

    try:
        session = SessionBinding.FromString(bytes.fromhex(browser["binding"]))
    except (KeyError, TypeError, ValueError, DecodeError):
        return
    runtime = session.runtime
    if (
        session.session_id != chat.id or session.workspace_id != receipt.get("workspace_id")
        or runtime.owner.subject_id != receipt.get("account_id") or runtime.owner.username != chat.owner
        or runtime.runtime_id != receipt.get("runtime_id") or runtime.epoch.hex() != receipt.get("runtime_epoch")
        or runtime.generation != receipt.get("runtime_generation")
    ):
        return
    user = db.query(ChatMessage).filter_by(id=root, session_id=chat.id, role="user").one_or_none()
    assistant = db.query(ChatMessage).filter_by(id=assistant_id, session_id=chat.id, role="assistant").one_or_none()
    if user is None or assistant is None or assistant.content != checkpoint["reply"]:
        return
    source = {
        "version": 1,
        "user_id": user.id, "user_sha256": hashlib.sha256(user.content.encode()).hexdigest(),
        "assistant_id": assistant.id,
        "assistant_sha256": hashlib.sha256(assistant.content.encode()).hexdigest(),
        "transcript_revision": int(chat.transcript_revision or 0),
    }
    state[_STATE_KEY] = {**native, "turns": {**turns, root: {**receipt, "host_text": source}}}


class NativeStartupReceipts(NamedTuple):
    """Startup classification for every durable native turn receipt."""

    malformed: bool
    unresolved: bool

    @property
    def clear(self) -> bool:
        return not self.malformed and not self.unresolved

    @property
    def allows_startup(self) -> bool:
        """Unresolved submissions may start in foreground-only mode; malformed ones may not."""
        return not self.malformed


def _identity_receipt_ok(receipt: dict, binding: dict) -> bool:
    return (
        all(
            isinstance(receipt.get(key), str) and receipt[key]
            for key in ("account_id", "runtime_id", "engine_session_id")
        )
        and isinstance(receipt.get("workspace_id"), str)
        and receipt["workspace_id"] == binding.get("workspace_id")
        and receipt["engine_session_id"] == binding.get("engine_session_id")
        and all(type(receipt.get(key)) is int and receipt[key] >= 0
                for key in ("auth_generation", "runtime_generation"))
        and all(
            isinstance(receipt.get(key), str) and re.fullmatch(r"[0-9a-f]{32}", receipt[key])
            for key in ("runtime_epoch", "semantic_epoch")
        )
    )


def _classify_native_startup_receipt(turn_id, receipt, binding) -> str:
    """Return clear, unresolved, or malformed for one receipt without mutating it."""
    if not isinstance(turn_id, str) or not turn_id or not isinstance(receipt, dict):
        return "malformed"
    # Driver submission requires a committed claimed -> submitted CAS.
    # Before requests are admitted, an exact bare claim proves this turn
    # never reached that boundary. Keep it in the deduplication ledger.
    if receipt == {"state": "claimed"}:
        return "clear"
    if not _identity_receipt_ok(receipt, binding):
        return "malformed"
    fence = receipt.get("offline_runtime_fence")
    if receipt.get("state") == "submitted" and isinstance(fence, dict):
        # The interrupted outcome remains unknown. Keep the original claim in
        # the ledger so it cannot be submitted again or lose its revision.
        if (fence.get("runtime_id") != receipt.get("runtime_id")
                or fence.get("root") != turn_id
                or fence.get("outcome") != "unknown"
                or not re.fullmatch(r"[0-9a-f]{32}", str(fence.get("stopped_invocation")))
                or not re.fullmatch(r"[0-9a-f]{64}", str(fence.get("receipt_sha256")))
                or fence["receipt_sha256"] != hashlib.sha256(json.dumps(
                    {k: v for k, v in receipt.items() if k != "offline_runtime_fence"},
                    sort_keys=True, separators=(",", ":")).encode()).hexdigest()):
            return "malformed"
        return "clear"
    if receipt.get("state") == "submitted":
        # A well-formed submission without a terminal or offline fence is
        # unresolved. Leave tool side effects unplayed and keep the receipt.
        return "unresolved"
    terminal = receipt.get("terminal")
    if (receipt.get("state") != "terminal_observed" or not isinstance(terminal, dict)
            or terminal.get("status") not in {"completed", "cancelled", "failed"}
            or type(terminal.get("sequence")) is not int or terminal["sequence"] < 1
            or not isinstance(terminal.get("payload_sha256"), str)
            or re.fullmatch(r"[0-9a-f]{64}", terminal["payload_sha256"]) is None):
        return "malformed"
    return "clear"


def inspect_native_startup_receipts() -> NativeStartupReceipts:
    """Classify every native turn receipt: malformed blocks startup, unresolved does not."""
    from core.database import Session, SessionLocal

    malformed = False
    unresolved = False
    with SessionLocal() as db:
        rows = db.query(Session.mimo_state).filter(Session.mimo_state.is_not(None)).yield_per(128)
        for (state,) in rows:
            if not isinstance(state, dict):
                malformed = True
                continue
            if _STATE_KEY not in state:
                continue
            native = state[_STATE_KEY]
            if (
                not isinstance(native, dict) or not isinstance(native.get("turns"), dict)
                or not isinstance(native.get("binding"), dict)
            ):
                malformed = True
                continue
            binding = native["binding"]
            for turn_id, receipt in native["turns"].items():
                status = _classify_native_startup_receipt(turn_id, receipt, binding)
                if status == "malformed":
                    malformed = True
                elif status == "unresolved":
                    unresolved = True
    return NativeStartupReceipts(malformed=malformed, unresolved=unresolved)
