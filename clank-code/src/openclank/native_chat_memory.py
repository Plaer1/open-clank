"""Personal context for an authenticated, tool-free native foreground chat."""
from dataclasses import dataclass
from typing import Awaitable, Callable

from src.openclank.foreground_admission import NativeForegroundProof, native_turn_mode


def native_recall_chat(envelope, *, model_supports_tools=None, allow_shared=False):
    grant = envelope.get("provider_grant_id")
    return (
        (grant is None or (allow_shared and type(grant) is str and 0 < len(grant) <= 128 and grant == grant.strip()))
        and envelope.get("_native_recall_requested") is True
        and envelope.get("_private_personal_context_allowed") is True
        and native_turn_mode(envelope) is not None
        and envelope.get("no_memory") is False
        and envelope.get("memory_read_allowed") is True
        and (envelope.get("allowed_tools") == [] or
             (model_supports_tools is False and envelope.get("allowed_tools") is None))
        and not any(envelope.get(key) for key in (
            "incognito", "compare_mode", "forced_tools", "model_request_options",
            "native_manual_question", "native_files_read", "_private_connector_guard", "_private_channel_guard",
        ))
        and not {"recall_memory", "*"}.intersection(envelope.get("disabled_tools") or ())
    )


def native_recall_store(state):
    from src.memery_provider import MemeryProvider
    from src.memory_provider import NativeMemoryProvider

    if state is None or getattr(state, "s05_profile", None) is not None:
        return None
    provider = getattr(state, "memory_provider", None)
    if type(provider) is NativeMemoryProvider or (type(provider) is MemeryProvider and not provider._guarded_v17):
        return provider
    return None


@dataclass(frozen=True)
class NativeRecall:
    text: str
    current: Callable[[], bool]
    confirm: Callable[[], Awaitable[bool]] | None = None
    publish: Callable[[dict], Awaitable[bool]] | None = None


async def guarded_recall_for_turn(*, attempt, invocation, workspace):
    """Read exact S07 revisions for the current native actor under its held Host chat guard."""
    import asyncio

    from sqlalchemy import text
    from core.database import SessionLocal
    from src.memery_external_sources import CurrentHostUserSource, SourceRef
    from src.memory_provider import RecallInvocation
    from src.openclank.chat_source_bridge import digest
    from src.openclank.conversation_archive import ArchiveUnavailableError, get_conversation_archive
    from src.openclank.memery_preferences import owner_preferences
    from src.openclank.memory_context_admission import (
        Candidate, S07ContextEvidence, pop_fts_ordinal, publish_s07_context, s07_features, select_candidates,
    )
    from src.openclank.memory_job_admission import _completed_turn_thread, _conn
    from src.openclank.memory_policy import STORE
    from src.prompt_security import untrusted_context_message

    owner, chat, root = attempt.owner, attempt.chat, attempt.root
    state, provider = attempt.lane.state, attempt.lane.provider
    fence, proof = attempt.fence, attempt.proof
    auth, target = proof._auth, fence.binding
    if (
        not attempt.current() or state.auth_manager is not auth or type(invocation) is not RecallInvocation
        or invocation.actor_id != "main" or invocation.root_operation_id != root
        or invocation.inner_turn_id != root or target.source_account_id != proof.account_id
        or target.memory_owner != provider._scope(owner).owner
        or target.memory_workspace != provider._workspace_id
    ):
        raise ValueError("Guarded native recall authority unavailable")
    try:
        archive = get_conversation_archive()
    except ArchiveUnavailableError as exc:
        raise ValueError("Guarded native recall source unavailable") from exc
    verifier = CurrentHostUserSource(
        owner=owner, auth_manager=auth, session_factory=SessionLocal, archive=archive,
        workspace_repository=getattr(state, "files_policy_repository", None), policy_store=STORE,
        guarded_preparation=provider._guarded_preparation,
    )

    def source_snapshot():
        with SessionLocal() as db:
            row = db.execute(text(
                "SELECT m.content, m.source_body_revision, m.source_body_hash, s.workspace_id "
                "FROM chat_messages m JOIN sessions s ON s.id=m.session_id "
                "WHERE m.id=:root AND m.session_id=:chat AND m.role='user' AND s.owner=:owner"
            ), {"root": root, "chat": chat, "owner": owner}).first()
        if row is None:
            return None
        body, revision, body_hash, workspace_id = row
        if revision != 1 or type(body) is not str or digest(body) != body_hash or (workspace_id or "") != workspace:
            return None
        source = SourceRef(
            2 if workspace_id is None else 1, "host_user_body", proof.account_id, chat,
            "main", root, "body", revision, body_hash, workspace_id, None,
        )
        return (source, body) if verifier.verify_feedback_origin(source).get("state") == "available" else None

    async def read_source():
        # Join the worker before cancellation can release the chat guard.
        result, cancelled = await _completed_turn_thread(source_snapshot)
        if cancelled:
            raise asyncio.CancelledError
        return result

    settings = owner_preferences(owner)
    source = await read_source()
    if source is None or not attempt.current():
        raise ValueError("Guarded native recall source unavailable")
    _, query = source

    def current():
        return (
            attempt.current() and state.auth_manager is auth
            and auth.get_privileges(owner).get("can_manage_memory") is True
            and owner_preferences(owner) == settings
        )

    loop = asyncio.get_running_loop()
    deadline = loop.time() + 0.2
    target_args = dict(owner=target.memory_owner, workspace_id=target.memory_workspace, invocation=invocation)
    if not current():
        raise ValueError("Guarded native recall policy changed")
    if not settings["memery_prompt_recall_enabled"] or not query.strip() or len(query) > 4096 or len(query.encode()) > 8192:
        return NativeRecall("", current)
    found = await provider._s07_bounded_candidates(**target_args, query=query, deadline=deadline)
    if not current() or await read_source() != source:
        raise ValueError("Guarded native recall source changed")
    if found is None:
        return NativeRecall("", current)
    result, refs = found
    candidates, record_ids, ordinals = [], {}, {}
    for hit, ref in zip(result["results"], refs, strict=True):
        ordinal = pop_fts_ordinal(hit)
        record = hit.get("record") if type(hit) is dict else None
        if (type(record) is not dict or type(record.get("id")) is not str
            or type(record.get("content")) is not str or len(record["content"]) > 4096):
            continue
        key = (ref.block_id, ref.revision, ref.value_sha256)
        if key in record_ids:
            raise ValueError("Guarded native recall candidate duplicated")
        record_ids[key] = record["id"]
        ordinals[record["id"]] = ordinal
        candidates.append(Candidate(ref, record["content"]))
    selection = select_candidates(
        owner=target.memory_owner, workspace_id=target.memory_workspace, project_id=None,
        privacy="normal", query=query, context=(), candidates=tuple(candidates),
        limit=settings["memery_prompt_recall_limit"], char_budget=settings["memery_prompt_recall_chars"],
    )
    if not selection.candidates:
        return NativeRecall("", current)
    selection = await provider._rank_s07_selected(
        selection, record_ids, owner=target.memory_owner, workspace=target.memory_workspace, deadline=deadline,
    )
    selected = tuple(
        (record_ids[(candidate.revision.block_id, candidate.revision.revision, candidate.revision.value_sha256)],
         candidate.revision) for candidate in selection.candidates
    )

    async def confirm_at(cutoff):
        return (
            current() and await read_source() == source
            and await provider._s07_revalidate_candidates(**target_args, selected=selected, deadline=cutoff)
            and await read_source() == source and current() and loop.time() < cutoff
        )

    async def confirm():
        return await confirm_at(loop.time() + 0.2)

    if not await confirm_at(deadline):
        # Recall is optional. A slow or superseded candidate never enters the wire.
        if not current() or await read_source() != source:
            raise ValueError("Guarded native recall source changed")
        return NativeRecall("", current)

    async def publish(receipt):
        ready = attempt.lane.s06_ready

        def storage_ready():
            if ready is None or not ready(state, attempt.lane.primary) or not provider._host_bounded_write_available():
                return False
            with _conn(provider._local_db_path()) as db:
                return provider._s06_context_admitted_capability(db)

        async def current_publication():
            if not current() or await read_source() != source:
                return False
            available, cancelled = await _completed_turn_thread(storage_ready)
            if cancelled:
                raise asyncio.CancelledError
            return available and current()

        if not await current_publication():
            return False
        evidence = S07ContextEvidence(
            owner, proof.account_id, source[0], target, invocation, selected, s07_features(ordinals, selected),
            selection.counts,
        )
        return await publish_s07_context(
            provider=provider, authority=fence.authority, evidence=evidence, receipt=receipt, current=current_publication,
        )

    body = "\n".join(f"- [Memery {record_id}] {candidate.text}" for (record_id, _), candidate in zip(selected, selection.candidates))
    return NativeRecall(untrusted_context_message("saved memory: relevant context", body)["content"], current, confirm, publish)


async def recall_for_turn(*, proof, owner, chat, root, query, workspace):
    from core.models import get_session_manager_instance
    from src.openclank.memery_preferences import owner_preferences
    from src.openclank.memory_policy import STORE
    from src.prompt_security import untrusted_context_message

    if type(proof) is not NativeForegroundProof or not proof.current(owner, chat, root):
        raise ValueError("Native recall requires a current foreground account")
    manager = get_session_manager_instance()
    state = getattr(manager, "lifecycle_context", None)
    provider = native_recall_store(state)
    if provider is None or state.auth_manager is not proof._auth:
        raise ValueError("Native memory provider is unavailable")
    prefs = owner_preferences(owner)

    def current():
        if (not proof.current(owner, chat, root) or get_session_manager_instance() is not manager
                or manager.lifecycle_context is not state or native_recall_store(state) is not provider
                or state.auth_manager is not proof._auth):
            return False
        sess = manager.get_session(chat)
        if (sess is None or sess.owner != owner or getattr(sess, "incognito", False)
                or getattr(sess, "archived", False) or (sess.workspace_id or "") != workspace
                or state.auth_manager.get_privileges(owner).get("can_manage_memory") is not True):
            return False
        decision = STORE.read_eligibility(owner, read_privilege=True, write_privilege=True,
                                          incognito=False, no_memory=False, compare_mode=False)
        return decision.get("read_allowed") is True and owner_preferences(owner) == prefs

    if not current():
        raise ValueError("Native memory authority changed")
    if not prefs["memery_prompt_recall_enabled"] or not query.strip() or len(query.encode()) > 8192:
        return NativeRecall("", current)
    limit = prefs["memery_prompt_recall_limit"]
    remaining = prefs["memery_prompt_recall_chars"]
    rows = []
    for hit in (await provider.recall(query, owner=owner, top_k=limit))[:limit]:
        record = hit.memory
        if record.owner != owner or not isinstance(record.text, str) or not record.text.strip():
            continue
        excerpt = record.text[:min(remaining, 1024)]
        rows.append(excerpt)
        remaining -= len(excerpt)
        if not remaining:
            break
    if not current():
        raise ValueError("Native memory authority changed")
    card = untrusted_context_message("saved memory: relevant context", "\n".join(rows))["content"] if rows else ""
    return NativeRecall(card, current)


def _read_context_selection(path, owner, source):
    """Resolve one complete delivery receipt from the source-scoped v2 index."""
    import hashlib
    import json
    import sqlite3
    from contextlib import closing
    from dataclasses import asdict
    from pathlib import Path

    from src.memory_provider import MemoryRevisionRef, RecallInvocation
    source_identity = [source.version, source.account_id, source.chat_id, source.actor_id,
                       source.message_id, source.part_id]
    encoded = json.dumps(source_identity, ensure_ascii=False, separators=(",", ":")).encode()
    source_id = "hostpart_" + hashlib.sha256(encoded).hexdigest()
    groups = {}
    uri = Path(path).resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=0.1)) as db:
        db.set_progress_handler(lambda: 1, 20_000)
        rows = db.execute(
            """
            SELECT admitted.operation_metadata_json, admitted.content_hash,
                   found.operation_metadata_json, found.content_hash
            FROM fm_v2_change_sets AS admitted
            JOIN fm_v2_change_sets AS found
              ON found.owner_id = admitted.owner_id
             AND found.source_event_id = admitted.source_event_id
             AND found.change_set_id = json_extract(admitted.operation_metadata_json, '$.request.found_event_id')
             AND found.reason = 's06.found.v1'
            WHERE admitted.owner_id = ? AND admitted.source_event_id = ?
              AND admitted.reason IN ('s06.observation-origin.v1','s06.found.v1','s06.observation-rebind.v2','s06.admitted.v1')
              AND admitted.reason = 's06.admitted.v1'
              AND json_extract(admitted.operation_metadata_json, '$.version') = 's06.context-admitted.v1'
              AND length(admitted.operation_metadata_json) <= 16000
              AND length(found.operation_metadata_json) <= 16000
            LIMIT 21
            """,
            (owner, source_id),
        ).fetchall()
    if len(rows) > 20:
        return None
    workspace = None
    for raw, checksum, found_raw, found_checksum in rows:
        if any(hashlib.sha256(value.encode()).hexdigest() != expected
               for value, expected in ((raw, checksum), (found_raw, found_checksum))):
            return None
        admitted = json.loads(raw)["request"]
        found = json.loads(found_raw)["observation"]
        invocation = found["invocation"]
        if (found["source"] != asdict(source) or invocation["actor_id"] != "main"
                or invocation["root_operation_id"] != source.message_id or invocation["inner_turn_id"] != source.message_id):
            continue
        workspace = admitted["workspace_id"]
        key = tuple(admitted[k] for k in ("dispatch_id", "attestation_id", "body_sha256", "context_part_id"))
        groups.setdefault(key, []).append((admitted, found))
    if len(groups) != 1:
        return None
    entries = next(iter(groups.values()))
    if not 1 <= len(entries) <= 3 or any("selection" not in item for item, _ in entries):
        return None
    ordered = sorted(entries, key=lambda entry: entry[0]["selection"]["index"])
    summary = ordered[-1][0]["selection"]
    invocation = RecallInvocation(**ordered[0][1]["invocation"])
    selected = tuple((item["selection"]["curated_id"], MemoryRevisionRef(**found["memory"]))
                     for item, found in ordered)
    if not (
        all(item["selection"]["version"] == 1 and item["selection"]["index"] == index
            and item["selection"]["count"] == len(entries) and asdict(invocation) == found["invocation"]
            for index, (item, found) in enumerate(ordered))
        and all(type(summary[k]) is int and 0 <= summary[k] <= 20 for k in ("duplicate", "budget"))
        and sum(summary[k] for k in ("duplicate", "budget")) + len(selected) <= 20
        and all(ref.owner == owner and ref.workspace_id == workspace for _, ref in selected)
    ):
        return None
    return invocation, selected, {"match": "direct", "selected": len(selected),
                                  "duplicate": summary["duplicate"], "budget": summary["budget"]}


async def inspect_recall_selection(request, owner, chat):
    """Safe reasons only, after checking the historical delivery and current exact revisions."""
    import asyncio

    from sqlalchemy import text
    from core.database import SessionLocal
    from src.memery_external_sources import CurrentHostUserSource, SourceRef
    from src.openclank.chat_source_bridge import canonical_source_provider
    from src.openclank.conversation_archive import get_conversation_archive
    from src.openclank.memory_job_admission import SingleHostProfile
    from src.openclank.memory_policy import STORE

    unknown = {"match": "unknown"}
    try:
        state = request.app.state
        auth = state.auth_manager
        account = auth.account_id(owner)
        provider = canonical_source_provider(state)
        profile = state.s05_profile
        if not account or type(profile) is not SingleHostProfile or profile.provider is not provider:
            return unknown
        prepared = provider._guarded_preparation
        memory_owner = provider._scope(owner).owner
        verifier = CurrentHostUserSource(
            owner=owner, auth_manager=auth, session_factory=SessionLocal,
            archive=get_conversation_archive(), workspace_repository=getattr(state, "files_policy_repository", None),
            policy_store=STORE, guarded_preparation=prepared,
        )

        def current_source():
            if (state.auth_manager is not auth or auth.account_id(owner) != account
                    or auth.username_for_account_id(account) != owner or state.s05_profile is not profile
                    or canonical_source_provider(state) is not provider
                    or auth.get_privileges(owner).get("can_manage_memory") is not True):
                return None
            profile.assert_current()
            with SessionLocal() as db:
                row = db.execute(text(
                    "SELECT m.id,m.source_body_revision,m.source_body_hash,s.workspace_id "
                    "FROM chat_messages m JOIN sessions s ON s.id=m.session_id "
                    "WHERE m.session_id=:chat AND m.role='user' AND s.owner=:owner "
                    "ORDER BY m.timestamp DESC,m.id DESC LIMIT 1"
                ), {"chat": chat, "owner": owner}).first()
            if row is None or row[1] != 1:
                return None
            root, revision, checksum, workspace = row
            source = SourceRef(2 if workspace is None else 1, "host_user_body", account, chat, "main",
                               root, "body", revision, checksum, workspace, None)
            return source if verifier.verify_feedback_origin(source).get("state") == "available" else None

        source = await asyncio.to_thread(current_source)
        if source is None:
            return None
        receipt = await asyncio.to_thread(
            _read_context_selection, provider._local_db_path(), memory_owner, source,
        )
        if receipt is None:
            return unknown
        invocation, selected, reasons = receipt
        if (not await provider._s07_revalidate_candidates(
                owner=memory_owner, workspace_id=provider._workspace_id, invocation=invocation,
                selected=selected, deadline=asyncio.get_running_loop().time() + 0.2,
        ) or await asyncio.to_thread(current_source) != source):
            return unknown
        return reasons
    except Exception:
        return unknown
