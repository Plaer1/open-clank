"""Pre-prompt ACP admission and same-owner native history recovery boundaries."""
import asyncio
import hashlib
import json
from pathlib import Path
import sqlite3
from types import SimpleNamespace

import pytest

from src.openclank.acp_bridge import ACPBridge
from src.openclank.acp_client import RPCError
from src.openclank.agent_supervisor import AgentSupervisorAdmissionError
from src.openclank.native_session_recovery import _DATABASE, _inactive, restore_mapped_session
from src.openclank.session_map import OwnerSessionMap


@pytest.mark.parametrize("disposition,success", [("restored", True), ("present", False), ("missing", False)])
def test_generic_resume_requires_verified_transfer(tmp_path, monkeypatch, disposition, success):
    mapping = OwnerSessionMap(tmp_path / "session-map.json", "alice")
    mapping.bind("chat", "ses_123", expected_current=None, expected_mapping_revision=0)
    entry = mapping.lookup("chat")
    binding = {"owner":"alice", "stableChatID":"chat", "engineSessionID":"ses_123",
               "physicalCwd":str(tmp_path), "mappingRevision":entry["revision"]}
    monkeypatch.setattr("src.openclank.transcript_projection.get_managed_binding", lambda *args, **kwargs: binding)
    calls = []

    async def resume(session, workspace, *, mcp_servers):
        calls.append((session, workspace))
        if len(calls) == 1:
            raise RPCError(-32603, "Internal error", {"message":"NotFoundError"})
        return {"models":{}}

    def recover(session, workspace, current, chat):
        assert current()
        return disposition

    bridge = SimpleNamespace(_client=SimpleNamespace(resume_session=resume), _durable_session_map=mapping,
                             _owner="alice", _recover_native_session=recover)
    attempt = ACPBridge._resume_mapped_session(bridge, "chat", "ses_123", str(tmp_path), [], binding, entry)
    if success:
        assert asyncio.run(attempt) == {"models":{}}
    else:
        with pytest.raises(AgentSupervisorAdmissionError) as error:
            asyncio.run(attempt)
        assert error.value.phase == "resume"
    assert calls == [("ses_123", str(tmp_path))] * (2 if success else 1)


def _generation(root, name, contains=False, directory="/workspace"):
    folder = root / name
    dbfile = folder / _DATABASE
    dbfile.parent.mkdir(parents=True)
    with sqlite3.connect(dbfile) as db:
        db.execute("CREATE TABLE session (id TEXT, directory TEXT, parent_id TEXT, context_from TEXT)")
        if contains:
            db.execute("INSERT INTO session VALUES ('ses_123', ?, NULL, NULL)", (directory,))
    return folder


def test_donor_inventory_fails_closed_on_ambiguity_or_wrong_owner(tmp_path):
    root = tmp_path / hashlib.sha256(b"alice").hexdigest() / "generations"
    dest = _generation(root, "2-aaaaaaaaaaaa")
    _generation(root, "1-bbbbbbbbbbbb", True)
    _generation(root, "1-cccccccccccc", True)
    for owner in ["alice","bob"]:
        with pytest.raises(ValueError):
            restore_mapped_session(dest, owner, "0", "ses_123", "/workspace", Path("unused"), lambda: True)


def test_idle_cutover_resolves_only_a_current_unambiguous_donor(tmp_path):
    from src.openclank.native_session_recovery import _receipt, settled_acp_history_generation

    root = tmp_path / hashlib.sha256(b"alice").hexdigest() / "generations"
    donor = _generation(root, "1-bbbbbbbbbbbb", True)
    find = lambda: settled_acp_history_generation(root.parent, epoch="0", session="ses_123", cwd="/workspace")
    assert find() == donor
    newer = _generation(root, "2-aaaaaaaaaaaa", True)
    with pytest.raises(ValueError, match="ambiguous"):
        find()
    receipt = _receipt(newer, "0", "ses_123")
    receipt.write_text(json.dumps({"current": donor.name, "pending": newer.name}))
    with pytest.raises(ValueError, match="must settle"):
        find()
    receipt.write_text(json.dumps({"current": newer.name}))
    assert find() == newer


def test_pending_transfer_rejects_mismatched_current_session_before_retry(tmp_path):
    root = tmp_path / hashlib.sha256(b"alice").hexdigest() / "generations"
    dest = _generation(root, "2-aaaaaaaaaaaa", True, directory="/other")
    key = hashlib.sha256(b"0\x00ses_123").hexdigest()
    (root.parent / (".session-generation-" + key)).write_text(json.dumps({
        "current":"1-bbbbbbbbbbbb", "pending":dest.name, "signature":"wrong"}))
    with pytest.raises(ValueError, match="identity differs"):
        restore_mapped_session(dest, "alice", "0", "ses_123", "/workspace", Path("unused"), lambda: True)


def test_native_queue_must_be_terminal_before_import():
    with sqlite3.connect(":memory:") as db:
        db.executescript("""
            CREATE TABLE actor_registry (session_id,actor_id,status,background,execution_revision,turn_count,last_activity_time,last_error);
            CREATE TABLE session (parent_id,context_from);
            CREATE TABLE inbox (receiver_session_id,state);
            INSERT INTO inbox VALUES ('ses_123','claimed');
        """)
        with pytest.raises(ValueError, match="unfinished"):
            _inactive(db, "ses_123")


def test_cross_profile_transfer_reuses_prepared_copy_without_losing_order(monkeypatch, tmp_path):
    import uuid
    from src.openclank import native_session_recovery as migration

    source = tmp_path / "acp.db"
    destination = tmp_path / "native.db"
    receipt = tmp_path / "transfer.json"
    cwd = str(tmp_path)
    for path in (source, destination):
        with sqlite3.connect(path) as db:
            db.executescript("""
                CREATE TABLE session (id, directory, parent_id, context_from);
                CREATE TABLE message (id, agent_id, data, time_created, session_id);
                CREATE TABLE part (id, message_id, data, session_id);
                CREATE TABLE inbox (id, receiver_session_id, state);
                CREATE TABLE inbox_lane_state (session_id, agent_id);
                CREATE TABLE inbox_session_epoch (session_id);
                CREATE TABLE user_input_receipt (session_id, consumed_at);
                CREATE TABLE question_request (session_id, state);
                CREATE TABLE actor_registry (session_id,actor_id,mode,status,agent,description,context_mode,
                    background,tools,lifecycle,instance_id,execution_revision,last_turn_time,turn_count,
                    time_created,time_updated,host_account_id,provider_grant_id,last_error,last_activity_time);
            """)
    with sqlite3.connect(source) as db:
        db.execute("INSERT INTO session VALUES ('ses_123', ?, NULL, NULL)", (cwd,))
        db.executemany("INSERT INTO message VALUES (?, 'main', ?, ?, 'ses_123')", [
            ("msg_user", '{"role":"user"}', 1), ("msg_answer", '{"role":"assistant"}', 2),
        ])
        db.execute("INSERT INTO part VALUES ('part_text', 'msg_answer', '{\"type\":\"text\",\"text\":\"kept\"}', 'ses_123')")
        db.execute("INSERT INTO actor_registry (session_id,actor_id,status,background,execution_revision,turn_count) VALUES ('ses_123','main','idle',0,5,2)")

    with sqlite3.connect(source) as db:
        for state in ("pending", "answer-queued", "stale"):
            db.execute("INSERT INTO question_request VALUES ('ses_123', ?)", (state,))
            with pytest.raises(migration.NativeExecutionUnsettled):
                migration._inactive(db, "ses_123")
            db.execute("DELETE FROM question_request")

    imports = []
    def cli(_binary, args, _cwd, _home, database, output):
        if args[0] == "export":
            assert database != source
            output.write(json.dumps({"info": {"id": "ses_123", "directory": cwd}, "messages": [
                {"info": {"id": "msg_answer"}, "parts": [{"id": "part_text"}]},
            ], "queue": {"receipts": []}}).encode())
            return
        assert receipt.exists() and database == destination
        imports.append(database)
        with sqlite3.connect(destination) as db:
            db.execute("ATTACH DATABASE ? AS donor", (str(source),))
            for table in ("session", "message", "part"):
                db.execute(f"INSERT INTO {table} SELECT * FROM donor.{table}")

    monkeypatch.setattr(migration, "_cli", cli)
    instance = str(uuid.uuid4())
    kwargs = dict(session="ses_123", cwd=cwd, binary=Path("fixture"), actor_instance=instance,
                  current=lambda: True, source_boundary="f" * 64, host_floor=6)

    def interrupted(_):
        raise RuntimeError("host commit interrupted")

    with pytest.raises(RuntimeError, match="interrupted"):
        migration.transfer_exact_session(source, destination, receipt, **kwargs, commit=interrupted)
    result = migration.transfer_exact_session(source, destination, receipt, **kwargs, commit=lambda witness: witness)
    assert imports == [destination]
    assert result == json.loads(receipt.read_text())
    with sqlite3.connect(destination) as db:
        assert db.execute("SELECT instance_id,execution_revision,turn_count,provider_grant_id FROM actor_registry").fetchall() == [(instance,6,2,None)]
        db.execute("UPDATE message SET time_created=99 WHERE id='msg_user'")
    with pytest.raises(ValueError, match="did not verify"):
        migration.transfer_exact_session(source, destination, receipt, **kwargs, commit=interrupted)


def test_prior_import_registers_main_without_touching_later_messages(tmp_path):
    import uuid
    from src.openclank.native_session_recovery import NativeActorUnavailable, pending_restore
    root = tmp_path / hashlib.sha256(b"alice").hexdigest() / "generations"
    active = _generation(root, "2-aaaaaaaaaaaa", True)
    key = hashlib.sha256(b"0\x00ses_123").hexdigest()
    receipt = root.parent / (".session-generation-" + key)
    receipt.write_text(json.dumps({"current": active.name}))
    with sqlite3.connect(active / _DATABASE) as db:
        db.executescript("""
            CREATE TABLE message (id, session_id, data);
            INSERT INTO message VALUES ('msg_after_failure', 'ses_123', 'later retry');
            CREATE TABLE actor_registry (session_id,actor_id,mode,status,agent,description,context_mode,
                background,tools,lifecycle,instance_id,execution_revision,last_turn_time,turn_count,
                time_created,time_updated,host_account_id,provider_grant_id,last_error,last_activity_time);
        """)
    args = (active, "alice", "0", "ses_123", "/workspace", Path("unused"), lambda: True)
    assert pending_restore(active, "0", "ses_123")
    with pytest.raises(NativeActorUnavailable):
        restore_mapped_session(*args)
    current_instance = str(uuid.uuid4())
    assert restore_mapped_session(*args, actor_instance=current_instance,host_floor=10) == "restored"
    assert not pending_restore(active, "0", "ses_123")
    assert restore_mapped_session(*args, actor_instance=current_instance) == "present"
    with sqlite3.connect(active / _DATABASE) as db:
        # Identical admission gate to ActorRegistry.prepareMainPreflightModel.
        assert db.execute("""select actor_id from actor_registry where session_id=? and
              (status='idle' or (status='pending' and execution_revision=0)) and execution_revision=10""",
              ("ses_123",)).fetchall() == [("main",)]
        assert db.execute("select * from message").fetchall() == [("msg_after_failure","ses_123","later retry")]
        assert db.execute("""select session_id,actor_id,instance_id,execution_revision,turn_count,
                             host_account_id,provider_grant_id from actor_registry""").fetchall() == [
            ("ses_123","main",current_instance,10,0,None,None)]


def test_execution_floor_requires_original_authenticated_receipt(monkeypatch):
    from src.openclank import transcript_projection as projection
    identity = {"owner":"alice","chatID":"chat","rootSessionID":"ses_123",
                "sessionID":"ses_123","actorID":"main","executionRevision":10}
    envelope = {"payload":identity,"mac":"authenticated"}
    state = {"managed_binding":{"owner":"alice","stableChatID":"chat","engineSessionID":"ses_123"},
             "managed_turn_receipts":{"version":1,"items":{projection._managed_receipt_key(identity):envelope}}}
    monkeypatch.setattr(projection,"get_mimo_state",lambda *args, **kwargs:state)
    monkeypatch.setattr(projection,"_managed_receipt_mac",lambda receipt:"authenticated")
    assert projection.managed_main_execution_floor("chat","alice","ses_123") == 10
    envelope["mac"] = "untrusted"
    with pytest.raises(ValueError,match="authentication unavailable"):
        projection.managed_main_execution_floor("chat","alice","ses_123")


def test_historical_native_counter_can_exceed_latest_signed_receipt(tmp_path):
    from src.openclank.native_session_recovery import _counter_floor
    root = tmp_path / hashlib.sha256(b"alice").hexdigest() / "generations"
    dest = _generation(root, "2-aaaaaaaaaaaa", True)
    old = _generation(root, "1-bbbbbbbbbbbb", True)
    for folder, revision, turns in [(dest,0,0),(old,12,11)]:
        with sqlite3.connect(folder / _DATABASE) as db:
            db.execute("CREATE TABLE actor_registry (session_id,actor_id,execution_revision,turn_count)")
            db.execute("INSERT INTO actor_registry VALUES ('ses_123','main',?,?)", (revision,turns))
    record = {"current":dest.name,"actorReady":True}
    assert _counter_floor(dest,"0","ses_123","/workspace",10,record,dest/_DATABASE) == (12,11)
