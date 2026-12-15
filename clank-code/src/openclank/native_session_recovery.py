"""Continue one host-mapped root session across isolated regular engine generations."""
from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import stat
import subprocess
import tempfile
import time
import uuid
from contextlib import closing
from pathlib import Path

_GENERATION = re.compile(r"[0-9]{1,20}-[0-9a-f]{12}")
_DATABASE = Path("openclank-engine/data/openclank.db")


def _database(generation):
    path = generation / _DATABASE
    if path.resolve() != path.absolute():
        raise ValueError("Engine generation path is redirected")
    return path


def _open(path):
    return sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2)


def _identity(path, session):
    with closing(_open(path)) as db:
        return db.execute(
            "SELECT directory,parent_id,context_from FROM session WHERE id=?", (session,)
        ).fetchone()


def _cli(binary, arguments, directory, home, database, stdout):
    # CLI export/import require no callback, provider, credentials or plugins.
    env = {key: os.environ[key] for key in ("PATH", "SystemRoot", "LANG") if key in os.environ}
    env.update(HOME=str(home), USERPROFILE=str(home), OPENCLANK_HOME=str(home / "engine"),
               XDG_DATA_HOME=str(home / "data"), XDG_CONFIG_HOME=str(home / "config"),
               XDG_CACHE_HOME=str(home / "cache"), XDG_STATE_HOME=str(home / "state"),
               OPENCLANK_DB=str(database), OPENCLANK_DISABLE_PROJECT_CONFIG="1",
               OPENCLANK_DISABLE_AUTOUPDATE="1", OPENCLANK_DISABLE_DEFAULT_PLUGINS="1",
               OPENCLANK_DISABLE_EXTERNAL_SKILLS="1", OPENCLANK_DISABLE_REMOTE_SKILLS="1")
    subprocess.run([str(binary), *arguments], cwd=directory, env=env, check=True,
                   stdin=subprocess.DEVNULL, stdout=stdout, stderr=subprocess.DEVNULL, timeout=30)


def _receipt(generation, epoch, session):
    return _owner_receipt(generation.parent.parent, epoch, session)


def _owner_receipt(owner_root, epoch, session):
    key = hashlib.sha256((str(epoch) + "\0" + session).encode()).hexdigest()
    return owner_root / (".session-generation-" + key)


def pending_restore(generation, epoch, session):
    path = _receipt(generation, epoch, session)
    if path.is_symlink():
        raise ValueError("Invalid session lineage")
    if not path.exists():
        return False
    record = json.loads(path.read_text())
    return "pending" in record or record.get("current") == generation.name and record.get("actorCounterVersion") != 2


class NativeActorUnavailable(RuntimeError):
    """An imported transcript lacks the current process's primary actor registration."""


class NativeExecutionUnsettled(ValueError):
    """The original native execution has unfinished work or an unconfirmed settlement."""


def fresh_actor_instance(generation, warmup_session):
    """Read the process identity only from this child's newly created, unprompted catalog session."""
    return fresh_actor_instance_at(_database(generation), warmup_session)


def fresh_actor_instance_at(database: Path, warmup_session: str) -> str:
    if database.resolve() != database.absolute():
        raise NativeActorUnavailable("Current engine actor storage is redirected")
    with closing(_open(database)) as db:
        row = db.execute(
            """SELECT instance_id FROM actor_registry
               WHERE session_id=? AND actor_id='main' AND mode='main' AND status='pending'
               AND parent_actor_id IS NULL AND execution_revision=0 AND turn_count=0 AND background=0
               AND provider_grant_id IS NULL AND host_account_id IS NULL AND model_request_options IS NULL""",
            (warmup_session,)).fetchone()
    if not row or str(uuid.UUID(row[0])) != row[0]:
        raise NativeActorUnavailable("Current engine actor registration unavailable")
    return row[0]


def _register_current_actor(dest, session, cwd, instance, current, floor, turns):
    # Session.createNext normally registers this neutral root actor. Native CLI
    # imports deliberately omit the registry. Execution, provider and tool grants
    # are negotiated by the active engine when the next prompt starts.
    if not instance or str(uuid.UUID(instance)) != instance:
        raise NativeActorUnavailable("Current engine actor registration unavailable")
    try:
        with closing(sqlite3.connect(dest.as_uri() + "?mode=rw", uri=True, timeout=2)) as db:
            with db:
                db.execute("BEGIN IMMEDIATE")
                row = db.execute("SELECT directory,parent_id,context_from FROM session WHERE id=?", (session,)).fetchone()
                if row != (cwd, None, None) or not current():
                    raise NativeActorUnavailable("Current engine actor session changed")
                columns = {c[1] for c in db.execute("PRAGMA table_info(session)")}
                if "openclank_directory_retired_by" in columns and db.execute(
                        "SELECT openclank_directory_retired_by FROM session WHERE id=?", (session,)).fetchone()[0] is not None:
                    raise NativeActorUnavailable("Current engine actor directory is retired")
                existing = db.execute("SELECT actor_id,status,execution_revision,turn_count FROM actor_registry WHERE session_id=?", (session,)).fetchall()
                if len(existing) == 1 and existing[0][0] == "main":
                    _inactive(db, session, seeded_pending=True)
                    # Repair the older importer's zero counters. Retain every
                    # later user/assistant row and every already-consumed revision.
                    db.execute("""UPDATE actor_registry SET execution_revision=max(execution_revision,?),
                                  turn_count=max(turn_count,?),
                                  status=CASE WHEN max(execution_revision,?)>0 THEN 'idle' ELSE status END
                                  WHERE session_id=? AND actor_id='main'""",
                               (floor, turns, floor, session))
                    return
                if existing:
                    raise NativeActorUnavailable("Imported session has unexpected actors")
                now = time.time_ns() // 1_000_000
                db.execute("""INSERT INTO actor_registry
                    (session_id,actor_id,mode,status,agent,description,context_mode,background,tools,
                     lifecycle,instance_id,execution_revision,last_turn_time,turn_count,time_created,time_updated)
                    VALUES (?,'main','main',?,'main','main agent','full',0,?,
                            'persistent',?,?,?,?,?,?)""",
                    (session, "idle" if floor else "pending", json.dumps("INHERIT"), instance, floor, now, turns, now, now))
    except sqlite3.Error as exc:
        raise NativeActorUnavailable("Current engine actor registration unavailable") from exc


def _signature(db, session):
    digest = hashlib.sha256()
    for table, columns in (("message", "id,agent_id,data"), ("part", "id,message_id,data")):
        for ident, parent, raw in db.execute(
                f"SELECT {columns} FROM {table} WHERE session_id=? ORDER BY id", (session,)):
            data = json.loads(raw)
            if table == "message" and data.get("role") == "assistant" and isinstance(data.get("metadata"), dict):
                for field in ("terminalDiagnostic", "managedExecution"):
                    data["metadata"].pop(field, None)
            if table == "part":
                data.pop("captureMembership", None)
                if data.get("type") == "tool" and data.get("execution") == "not-started":
                    data.pop("execution")
            digest.update(json.dumps([table, ident, parent, data], sort_keys=True, separators=(",", ":")).encode())
    for table, field, order in (("inbox","receiver_session_id","id"),
                                ("inbox_lane_state","session_id","agent_id"),
                                ("inbox_session_epoch","session_id","session_id")):
        for row in db.execute(f"SELECT * FROM {table} WHERE {field}=? ORDER BY {order}", (session,)):
            digest.update(json.dumps([table, list(row)], separators=(",", ":")).encode())
    return digest.hexdigest()


def _inactive(db, session, *, seeded_pending=False):
    # Only history can move. Native actors, child sessions and outstanding input
    # must remain with their original generation and its execution authority.
    checks = (
        ("SELECT 1 FROM actor_registry WHERE session_id=? AND (actor_id!='main' OR background!=0 OR COALESCE(last_error,'') LIKE 'managed execution pending:%' OR NOT (status='idle' OR (status='pending' AND last_error IS NULL AND (last_activity_time IS NULL OR (? AND execution_revision>0)))))", (session, seeded_pending)),
        ("SELECT 1 FROM session WHERE parent_id=? OR context_from=?", (session,session)),
        ("SELECT 1 FROM inbox WHERE receiver_session_id=? AND state NOT IN ('settled','cancelled','rejected')", (session,)),
        ("SELECT 1 FROM user_input_receipt WHERE session_id=? AND consumed_at IS NULL", (session,)),
        ("SELECT 1 FROM question_request WHERE session_id=? AND state NOT IN ('answered','dismissed','cancelled')", (session,)),
        ("SELECT 1 FROM part WHERE session_id=? AND json_extract(data,'$.type')='tool' AND json_extract(data,'$.state.status') IN ('pending','running')", (session,)),
    )
    if any(db.execute(query, args).fetchone() for query,args in checks):
        raise NativeExecutionUnsettled("Native session has dependent or unfinished work")


def _write_receipt(path, record):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as out:
        json.dump(record, out)
        out.flush()
        os.fsync(out.fileno())
    try:
        os.replace(out.name, path)
    finally:
        Path(out.name).unlink(missing_ok=True)


def _native_counters(db, session):
    row = db.execute("""SELECT execution_revision,turn_count FROM actor_registry
                        WHERE session_id=? AND actor_id='main'""", (session,)).fetchone() or (0, 0)
    if any(type(n) is not int or not 0 <= n < 2**53 - 1 for n in row):
        raise ValueError("Invalid retained native actor counter")
    return row


def _exact_transfer_signature(db, session):
    digest = hashlib.sha256(bytes.fromhex(_signature(db, session)))
    for row in db.execute("SELECT id,time_created FROM message WHERE session_id=? ORDER BY id", (session,)):
        digest.update(json.dumps(row, separators=(",", ":")).encode())
    return digest.hexdigest()


def _assert_no_import_collisions(db, exported):
    ids = {
        "message": [m["info"]["id"] for m in exported["messages"]],
        "part": [p["id"] for m in exported["messages"] for p in m["parts"]],
        "inbox": [r["id"] for r in exported["queue"]["receipts"]],
    }
    for table, values in ids.items():
        for start in range(0, len(values), 400):
            batch = values[start:start + 400]
            placeholders = ",".join("?" for _ in batch)
            if db.execute(f"SELECT 1 FROM {table} WHERE id IN ({placeholders}) LIMIT 1", batch).fetchone():
                raise ValueError("Destination already owns native history identifiers")


def transfer_exact_session(source: Path, destination: Path, receipt: Path, *, session: str,
                           cwd: str, binary: Path, actor_instance: str, current,
                           source_boundary: str, commit, host_floor: int = 0):
    """Import a settled exact engine session under a caller-held owner fence.

    The caller must serialize this chat on both engines and keep `current`
    tied to its original host account, active credential and mapping. `commit`
    atomically gives the destination ownership while the source write lock is
    held. The destination remains a prepared candidate until then.
    """
    if (not re.fullmatch(r"ses_[A-Za-z0-9]+", session) or not re.fullmatch(r"[a-f0-9]{64}", source_boundary)
            or type(host_floor) is not int or not 0 <= host_floor < 2**53 - 1
            or any(p.resolve() != p.absolute() for p in (source, destination, receipt))
            or not source.is_file() or not destination.is_file() or source.samefile(destination) or not current()):
        raise ValueError("History transfer scope changed")

    def witness(db):
        identity = db.execute("SELECT directory,parent_id,context_from FROM session WHERE id=?", (session,)).fetchone()
        if identity != (cwd, None, None):
            raise ValueError("History source is not the authorized root session")
        columns = {c[1] for c in db.execute("PRAGMA table_info(session)")}
        if "openclank_directory_retired_by" in columns and db.execute(
                "SELECT openclank_directory_retired_by FROM session WHERE id=?", (session,)).fetchone()[0] is not None:
            raise ValueError("History source directory is retired")
        if "revert" in columns and db.execute("SELECT revert FROM session WHERE id=?", (session,)).fetchone()[0] is not None:
            raise ValueError("Resolve reverted history before transferring the session")
        _inactive(db, session)
        execution_revision, turns = _native_counters(db, session)
        return {
            "version": 1, "sourceBoundary": source_boundary, "session": session,
            "signature": _exact_transfer_signature(db, session), "directory": cwd,
            "executionRevision": max(execution_revision, host_floor), "turnCount": turns,
        }

    with tempfile.TemporaryDirectory(prefix=".transfer-session-", dir=receipt.parent) as tmp:
        private = Path(tmp)
        snapshot = private / "source.db"
        with closing(_open(source)) as original, closing(sqlite3.connect(snapshot)) as copy:
            if original.execute("PRAGMA page_count").fetchone()[0] * original.execute("PRAGMA page_size").fetchone()[0] > 512 * 1024 * 1024:
                raise ValueError("Native history exceeds the transfer budget")
            original.backup(copy)
            expected = witness(copy)
        payload = private / "session.json"
        with payload.open("wb") as output:
            _cli(binary, ["export", session], cwd, private, snapshot, output)
        if payload.stat().st_size > 64 * 1024 * 1024:
            raise ValueError("Native history export exceeds the transfer budget")
        exported = json.loads(payload.read_bytes())
        if (exported["info"]["id"] != session or exported["info"]["directory"] != cwd
                or not isinstance(exported["messages"], list) or not current()):
            raise ValueError("Exported native session does not match its source")

        with closing(sqlite3.connect(source.as_uri() + "?mode=rw", uri=True, timeout=2)) as original:
            original.execute("BEGIN IMMEDIATE")
            if witness(original) != expected or not current():
                raise ValueError("History source changed before transfer")
            retained = json.loads(receipt.read_text()) if receipt.exists() else None
            if retained is not None and retained != expected:
                raise ValueError("A different history transfer owns this destination")
            present = _identity(destination, session)
            if present is None:
                with closing(_open(destination)) as db:
                    _assert_no_import_collisions(db, exported)
                _write_receipt(receipt, expected)
                _cli(binary, ["import", str(payload)], cwd, private, destination, subprocess.DEVNULL)
            elif retained is None:
                raise ValueError("Destination session has no exact transfer receipt")
            with closing(_open(destination)) as db:
                if (_identity(destination, session) != (cwd, None, None)
                        or _exact_transfer_signature(db, session) != expected["signature"]):
                    raise ValueError("Imported history did not verify")
            _register_current_actor(destination, session, cwd, actor_instance, current,
                                    expected["executionRevision"], expected["turnCount"])
            if not current():
                raise ValueError("History transfer scope changed before ownership commit")
            return commit(expected)


def migrate_settled_acp_session(source_generation: Path, native_profiles: Path, *, owner: str, account: str,
                                chat: str, binding: dict, transcript_revision: int, binary: Path,
                                lifecycle_epoch: str, actor_instance: str, current, host_floor: int = 0):
    """Transfer one fenced ACP root and commit its canonical owner together."""
    from src.openclank.native_turn_state import accept_native_history_transfer, native_history_source_boundary

    if (not owner or not account or binding.get("owner") != owner or binding.get("stableChatID") != chat
            or not _GENERATION.fullmatch(source_generation.name) or source_generation.parent.name != "generations"
            or source_generation.parent.parent.name != hashlib.sha256(owner.encode()).hexdigest() or not current()):
        raise ValueError("ACP source binding unavailable")
    stamp = source_generation / ".session-lifecycle-epoch"
    if stamp.is_symlink() or (stamp.read_text() if stamp.exists() else "0") != str(lifecycle_epoch):
        raise ValueError("ACP source owner lifetime changed")
    profile = native_profiles / hashlib.sha256(account.encode()).hexdigest()
    for directory in (native_profiles, profile):
        from src.openclank.native_agent_startup import private_native_directory
        if not private_native_directory(directory):
            raise ValueError("Native history profile is not owner-private")
    source = _database(source_generation)
    destination = profile / "data" / "openclank.db"
    receipt = profile / (".acp-transfer-" + hashlib.sha256(chat.encode()).hexdigest())
    scope = {"owner": owner, "account": account, "session_id": chat, "expected_binding": binding,
             "transcript_revision": transcript_revision}

    def commit(witness):
        accept_native_history_transfer(**scope, witness=witness, current=current)
        return witness

    return transfer_exact_session(
        source, destination, receipt, session=binding["engineSessionID"], cwd=binding["physicalCwd"], binary=binary,
        actor_instance=actor_instance, current=current, source_boundary=native_history_source_boundary(**scope),
        commit=commit, host_floor=host_floor,
    )


def settled_acp_history_generation(owner_root: Path, *, epoch: str, session: str, cwd: str) -> Path:
    """Resolve the exact retained donor while the owner is fenced and stopped."""
    if not re.fullmatch(r"ses_[A-Za-z0-9]+", session):
        raise ValueError("Invalid ACP source session")
    generations = owner_root / "generations"
    if generations.resolve(strict=True) != generations.absolute():
        raise ValueError("ACP generation inventory is redirected")
    receipt = _owner_receipt(owner_root, epoch, session)
    if receipt.is_symlink():
        raise ValueError("ACP source lineage is redirected")
    record = json.loads(receipt.read_text()) if receipt.exists() else None
    if record is not None and (not isinstance(record, dict) or "pending" in record
                               or not isinstance(record.get("current"), str) or not _GENERATION.fullmatch(record["current"])):
        raise ValueError("ACP source lineage must settle before transfer")
    candidates = (generations / record["current"],) if record else generations.iterdir()
    found = None
    for index, generation in enumerate(candidates):
        if index >= 1024:
            raise ValueError("ACP generation inventory is incomplete")
        if not _GENERATION.fullmatch(generation.name):
            continue
        db = _database(generation)
        if not db.is_file():
            continue
        identity = _identity(db, session)
        if identity is None:
            continue
        stamp = generation / ".session-lifecycle-epoch"
        if (found is not None or identity != (cwd, None, None) or stamp.is_symlink()
                or (stamp.read_text() if stamp.exists() else "0") != str(epoch)):
            raise ValueError("ACP source ownership or lineage is ambiguous")
        found = generation
    if found is None:
        raise ValueError("The original ACP engine history is unavailable")
    return found


def _counter_floor(generation, epoch, session, cwd, host_floor, record, source):
    floor, turns = host_floor, 0
    if record and record.get("actorCounterVersion") != 2:
        # Earlier receipts recorded the destination but not its counter. Inspect
        # only identity and integer counters in retained copies during conversion.
        for index, candidate in enumerate(generation.parent.iterdir()):
            if index >= 1024:
                raise ValueError("Native counter inventory is incomplete")
            if not _GENERATION.fullmatch(candidate.name):
                continue
            path = _database(candidate)
            if not path.exists() or _identity(path, session) != (cwd, None, None):
                continue
            stamp = candidate / ".session-lifecycle-epoch"
            if stamp.is_symlink() or (stamp.read_text() if stamp.exists() else "0") != str(epoch):
                raise ValueError("Native actor counter belongs to a different owner lifetime")
            with closing(_open(path)) as db:
                revision, count = _native_counters(db, session)
                floor, turns = max(floor, revision), max(turns, count)
    else:
        with closing(_open(source)) as db:
            revision, turns = _native_counters(db, session)
            floor = max(floor, revision)
    return floor, turns


def restore_mapped_session(generation: Path, owner: str, epoch: str, session: str, cwd: str,
                           binary: Path, current, *, actor_instance=None, host_floor=0) -> str:
    """Called under the stable chat admission lock. Return restored, present or missing."""
    owner_root = generation.parent.parent
    if (not owner or owner_root.name != hashlib.sha256(owner.encode()).hexdigest()
            or generation.parent.name != "generations" or not _GENERATION.fullmatch(generation.name)
            or not re.fullmatch(r"ses_[A-Za-z0-9]+", session)
            or not current()):
        raise ValueError("Engine recovery identity changed")
    dest = _database(generation)
    receipt = _receipt(generation, epoch, session)
    if receipt.is_symlink():
        raise ValueError("Invalid session lineage")
    record = json.loads(receipt.read_text()) if receipt.exists() else {}
    if "pending" in record and record["pending"] != generation.name:
        prior = record["pending"]
        if not _GENERATION.fullmatch(prior):
            raise ValueError("Invalid pending generation")
        previous_dest = _database(generation.parent / prior)
        previous_identity = _identity(previous_dest, session)
        if previous_identity is not None:
            with closing(_open(previous_dest)) as db:
                if previous_identity != (cwd, None, None) or _signature(db, session) != record["signature"]:
                    raise ValueError("An earlier generation has an incomplete history transfer")
            record = {"current": prior}
        else:
            record = {"current": record["current"]}
        _write_receipt(receipt, record)
    present = _identity(dest, session)
    if present is not None:
        if present != (cwd, None, None):
            raise ValueError("Current native session identity differs")
        if "pending" in record:
            with closing(_open(dest)) as db:
                if _signature(db, session) != record["signature"]:
                    raise ValueError("Incomplete native history transfer")
        if "pending" in record or record.get("current") == generation.name and record.get("actorCounterVersion") != 2:
            counters = _counter_floor(generation, epoch, session, cwd, host_floor, record, dest)
            _register_current_actor(dest, session, cwd, actor_instance, current, *counters)
            _write_receipt(receipt, {"current": generation.name, "actorReady": True, "actorCounterVersion": 2})
            return "restored"
        return "present"

    if record:
        name = record["current"]
        if not _GENERATION.fullmatch(name) or name == generation.name:
            raise ValueError("Invalid session lineage")
        candidates = [generation.parent / name]
    else:
        # Legacy generation directories predate this receipt. An incomplete
        # inventory cannot prove absence, so stop rather than silently remap.
        candidates = []
        for item in generation.parent.iterdir():
            if item != generation and _GENERATION.fullmatch(item.name):
                candidates.append(item)
                if len(candidates) > 1024:
                    raise ValueError("Too many generations to establish session lineage")

    donors = []
    for candidate in candidates:
        donor = _database(candidate)
        if not donor.exists():
            continue  # a private worker has no on-disk session database
        identity = _identity(donor, session)
        if identity is not None:
            stamp = candidate / ".session-lifecycle-epoch"
            if stamp.is_symlink() or (stamp.read_text() if stamp.exists() else "0") != str(epoch):
                raise ValueError("Native session belongs to a different owner lifetime")
            if identity != (cwd, None, None) or donors:
                raise ValueError("Native session ownership or lineage is ambiguous")
            donors.append(donor)
    if not donors:
        if receipt.exists():
            raise ValueError("Recorded native session lineage is unavailable")
        return "missing"

    with tempfile.TemporaryDirectory(prefix=".recover-session-", dir=generation) as tmp:
        private = Path(tmp)
        snapshot = private / "source.db"
        with closing(_open(donors[0])) as source, closing(sqlite3.connect(snapshot)) as copy:
            _inactive(source, session, seeded_pending=record.get("actorCounterVersion") == 1)
            if source.execute("PRAGMA page_count").fetchone()[0] * source.execute("PRAGMA page_size").fetchone()[0] > 512 * 1024 * 1024:
                raise ValueError("Native history exceeds the automatic recovery budget")
            source.backup(copy)
            _inactive(copy, session, seeded_pending=record.get("actorCounterVersion") == 1)
            signature = _signature(copy, session)

        payload = private / "session.json"
        with payload.open("wb") as output:
            _cli(binary, ["export", session], cwd, private, snapshot, output)
        exported = json.loads(payload.read_bytes())
        if (exported["info"]["id"] != session or exported["info"]["directory"] != cwd
                or not isinstance(exported["messages"], list) or not current()):
            raise ValueError("Exported native session does not match the mapped session")
        with closing(_open(dest)) as db:
            _assert_no_import_collisions(db, exported)
        with closing(_open(donors[0])) as source:
            _inactive(source, session, seeded_pending=record.get("actorCounterVersion") == 1)
            if _signature(source, session) != signature or not current():
                raise ValueError("Native session changed during preparation")
        _write_receipt(receipt, {"current": donors[0].parents[2].name, "pending": generation.name,
                                 "signature": signature})
        _cli(binary, ["import", str(payload)], cwd, private, dest, subprocess.DEVNULL)
        with closing(_open(dest)) as db:
            if _signature(db, session) != signature or _identity(dest, session) != (cwd, None, None):
                raise ValueError("Imported native session did not verify")
        counters = _counter_floor(generation, epoch, session, cwd, host_floor, record, donors[0])
        _register_current_actor(dest, session, cwd, actor_instance, current, *counters)
        _write_receipt(receipt, {"current": generation.name, "actorReady": True, "actorCounterVersion": 2})
    return "restored"
