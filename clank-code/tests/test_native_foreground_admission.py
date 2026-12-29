import sys
from types import SimpleNamespace

import pytest

from src.openclank.account_request_barrier import AccountRequestBarrier
from src.openclank.agent_supervisor import AgentSupervisorAdmissionError
from src.openclank.foreground_admission import _issue_native_foreground_proof, native_plain_chat


@pytest.mark.parametrize(("platform", "machine", "supported"), [
    ("linux", "x86_64", True), ("darwin", "arm64", True), ("darwin", "x86_64", False),
    ("win32", "AMD64", True), ("win32", "ARM64", False),
])
def test_native_foreground_startup_supported_platforms(monkeypatch, platform, machine, supported):
    from src.openclank import native_agent_startup

    monkeypatch.setattr(native_agent_startup.sys, "platform", platform)
    monkeypatch.setattr(native_agent_startup.platform, "machine", lambda: machine)
    monkeypatch.setattr(native_agent_startup.os, "uname", lambda: SimpleNamespace(machine=machine), raising=False)
    assert native_agent_startup.native_foreground_supported() is supported


@pytest.mark.asyncio
async def test_native_foreground_proof_is_current_only_for_its_live_original_input(monkeypatch):
    from src.openclank import transcript_projection

    monkeypatch.setattr(
        transcript_projection,
        "verify_current_input_owner_receipt",
        lambda receipt, **binding: "account-a" if receipt == binding else None,
    )
    owner = "alice"
    chat = "chat-a"
    root = "turn-a"
    account = "account-a"
    credential = {"current": True}
    auth = SimpleNamespace(
        account_id=lambda username: account if username == owner else None,
        username_for_account_id=lambda subject: owner if subject == account else None,
    )
    barrier = AccountRequestBarrier(lambda _: False)
    admission = await barrier.acquire(owner)
    context = (account, auth, barrier, admission)
    envelope = {
        "root_operation_id": root,
        "_host_current_input_owner": {"owner": owner, "chat_id": chat, "root_operation_id": root},
        "_private_original_credential_current": lambda: credential["current"],
    }
    proof = await _issue_native_foreground_proof(owner=owner, chat_id=chat, envelope=envelope, context=context)
    assert proof.account_id == account
    assert proof.current(owner, chat, root)
    assert not proof.current("bob", chat, root)
    assert not proof.current(owner, "chat-b", root)
    assert not proof.current(owner, chat, "turn-b")

    credential["current"] = False
    assert not proof.current(owner, chat, root)
    credential["current"] = True
    await barrier.release(admission)
    assert not proof.current(owner, chat, root)
    with pytest.raises(AgentSupervisorAdmissionError, match="Foreground account admission unavailable"):
        await _issue_native_foreground_proof(owner=owner, chat_id=chat, envelope=envelope, context=context)


def test_native_plain_chat_preserves_explicit_policy_boundaries():
    plain = {"mode": "chat", "no_memory": True, "memory_read_allowed": False, "allowed_tools": []}
    assert native_plain_chat(plain)
    assert not native_plain_chat({**plain, "memory_read_allowed": True})
    greeting = {**plain, "no_memory": False, "memory_read_allowed": True,
                "_private_personal_context_allowed": False}
    assert native_plain_chat(greeting, guarded=True)
    assert native_plain_chat(greeting, legacy_foreground=True)
    assert not native_plain_chat(greeting)
    assert not native_plain_chat({**greeting, "_native_recall_requested": True}, guarded=True)
    assert not native_plain_chat({**greeting, "_native_recall_requested": True}, legacy_foreground=True)
    assert not native_plain_chat({**greeting, "_private_personal_context_allowed": True}, guarded=True)
    assert not native_plain_chat({**plain, "provider_grant_id": "shared"})
    assert not native_plain_chat({**plain, "allowed_tools": ["read_file"]}, model_supports_tools=False)
    assert not native_plain_chat({**plain, "forced_tools": ["question"]})
    assert not native_plain_chat({**plain, "allowed_tools": None})
    assert native_plain_chat({**plain, "allowed_tools": None}, model_supports_tools=False)
    question = {**plain, "allowed_tools": ["question"], "native_manual_question": True}
    assert not native_plain_chat(question)
    assert native_plain_chat(question, allow_manual_question=True)


def test_native_managed_chat_tools_require_exact_supported_policy():
    from src.openclank.foreground_admission import native_managed_chat_tools

    request = {"_native_chat_tools": True, "mode": "chat", "no_memory": True,
               "memory_read_allowed": False, "allowed_tools": ["question", "read_file"],
               "brokered_file_tools": ["read_file"], "authority_workspace_id": "current-workspace"}
    assert native_managed_chat_tools(request)
    recall = {**request, "no_memory": False, "memory_read_allowed": True,
              "_native_recall_requested": True, "_private_personal_context_allowed": True}
    assert not native_managed_chat_tools(recall)
    assert native_managed_chat_tools(recall, guarded_recall=True)
    assert native_managed_chat_tools({**request, "authority_workspace_id": None})
    assert not native_managed_chat_tools({**recall, "authority_workspace_id": None}, guarded_recall=True)
    assert not native_managed_chat_tools({**recall, "allowed_tools": ["get_workspace"]}, guarded_recall=True)
    assert not native_managed_chat_tools({**recall, "disabled_tools": ["recall_memory"]}, guarded_recall=True)
    for rejected in ({"disabled_tools": ["question"]}, {"disabled_tools": ["*"]}, {"hidden_tools": ["ask_user"]},
                     {"allowed_tools": ["question", "read_file", "shell"]},
                     {"provider_grant_id": "shared"},
                     {"brokered_file_tools": []}, {"_native_chat_tools": False}):
        assert not native_managed_chat_tools({**request, **rejected})



@pytest.mark.asyncio
async def test_native_foreground_dispatch_carries_only_current_input_proof(monkeypatch):
    from src import model_dispatch
    from src.endpoint_resolver import ResolvedModelTarget
    from src.openclank import transcript_projection
    from src.openclank.foreground_admission import NativeForegroundProof

    monkeypatch.setattr(transcript_projection, "assert_directory_execution_active", lambda *_: None)
    monkeypatch.setattr(transcript_projection, "verify_current_input_owner_receipt", lambda *_args, **_kw: "account-a")
    auth = SimpleNamespace(account_id=lambda _: "account-a", username_for_account_id=lambda _: "alice")
    barrier = AccountRequestBarrier(lambda _: False)
    admission = await barrier.acquire("alice")
    admitted = []

    class Worker:
        async def run_turn(self, session_id, messages, *, model, cwd, owner, turn_envelope):
            proof = turn_envelope["_native_foreground_proof"]
            assert type(proof) is NativeForegroundProof
            assert proof.current(owner, session_id, "turn-a")
            yield "data: [DONE]\n\n"

    class Lease:
        worker = Worker()
        generation = 1
        fingerprint = "fixture"
        projection_pending = False
        async def release(self, *, successful_terminal):
            assert successful_terminal

    class Supervisor:
        backend_name = "rust"
        async def admit_agent(self, owner, provider_id, model_id):
            admitted.append((owner, provider_id, model_id))
            return Lease()

    request = model_dispatch.AgentRunRequest(
        target=ResolvedModelTarget(
            transport="acp", endpoint_url="openclank://engine", model_id="conn/model",
            endpoint_id="conn", provider_id="conn", headers={}, capabilities={"tools": False},
            lifecycle="persistent",
        ),
        messages=[{"role": "user", "content": "hello"}], session_id="chat-a", owner="alice",
        supervisor=Supervisor(), foreground_account_context=("account-a", auth, barrier, admission),
        turn_envelope={
            "mode": "chat", "no_memory": True, "memory_read_allowed": False,
            "root_operation_id": "turn-a", "_host_current_input_owner": {},
            "_private_original_credential_current": lambda: True,
            "_native_foreground_proof": object(),
        },
    )
    frames = [frame async for frame in model_dispatch.run_agent(request)]
    assert frames[-1] == "data: [DONE]\n\n"
    assert admitted == [("alice", "conn", "model")]
    await barrier.release(admission)
    frames = [frame async for frame in model_dispatch.run_agent(request)]
    assert any("OCCUPANCY_UNAVAILABLE" in frame for frame in frames)
    assert admitted == [("alice", "conn", "model")]



@pytest.mark.asyncio
@pytest.mark.parametrize("recover", ["clear", "foreground", "retired-shell"])
async def test_guarded_native_foreground_holds_real_occupancy_until_known_terminal(tmp_path, monkeypatch, recover):
    import sqlite3
    from pathlib import Path

    from src import model_dispatch
    from src.memery_provider import MemeryProvider
    from src.openclank import transcript_projection
    from src.openclank.acp_supervisor_adapter import AcpSupervisorAdapter
    from src.openclank.foreground_admission import GuardedNativeForeground
    from src.openclank.memory_job_admission import create_single_host_profile, qualify_single_host
    from src.openclank.mimo_supervisor import MimoSupervisorPool
    from src.openclank.rust_supervisor_adapter import RustSupervisorAdapter
    from src.openclank.server_manager import acquire_database_lifetime_guard, acquire_server_lifetime_guard

    database = tmp_path / "guarded.sqlite"
    store = Path(__file__).resolve().parents[1] / "native/memery/crates/memery-core/src/store"
    with sqlite3.connect(database) as db:
        for name in ("current-schema.sql", "schema-v17-s05-additions.sql", "schema-v17-s05-account-v4.sql"):
            db.executescript((store / name).read_text())

        if recover == "foreground":
            db.execute("INSERT INTO fm_v2_s05_foreground VALUES ('lost','alice','connection','old',1,'unknown','account-a')")

    if recover == "retired-shell":
        import json
        from src import bg_jobs
        jobs_path = tmp_path / "bg_jobs.json"
        monkeypatch.setattr(bg_jobs, "_STORE", jobs_path)
        closed = {"kind": "shell", "id": "old-shell", "owner": "alice", "status": "done",
                  "exit_code": 0, "ended_at": 1234, "followed_up": True,
                  "followup_state": "failed", "followup_claim": None, "followup_claimed_at": None}
        for changed in ({"status": "running"}, {"followup_claim": "active"}, {"followed_up": False}):
            jobs_path.write_text(json.dumps({"old-shell": {**closed, **changed}}))
            with pytest.raises(bg_jobs.JobStoreError):
                bg_jobs.assert_media_foreground_startup_clear(allow_retired_shells=True)
        jobs_path.write_text(json.dumps({"old-shell": closed}))
        with pytest.raises(bg_jobs.JobStoreError):
            bg_jobs.assert_media_foreground_startup_clear()
    has_lost_row = recover == "foreground"
    fresh_only = recover != "clear"
    provider = object.__new__(MemeryProvider)
    provider._guarded_v17 = True
    provider._broker_url = None
    provider._local_db_path = lambda: str(database)
    barrier = AccountRequestBarrier(lambda _: False)
    auth = SimpleNamespace(
        account_id=lambda username: "account-a" if username == "alice" else None,
        username_for_account_id=lambda account: "alice" if account == "account-a" else None,
    )
    monkeypatch.setattr(transcript_projection, "verify_current_input_owner_receipt", lambda *args, **kwargs: "account-a")
    native = RustSupervisorAdapter(str(tmp_path / "supervisor.sock"), "fixture", native_managed_provider=True)
    native._health.update(transport=True, protocol=True)
    primary = AcpSupervisorAdapter(MimoSupervisorPool(
        memory_provider=provider, canonical_source_provider=provider, data_dir=tmp_path, grant_store=object(),
    ))
    monkeypatch.setattr(model_dispatch, "_agent_supervisor", primary)
    if not sys.platform.startswith("linux"):
        # Exclusive S05 admission requires Linux mount and flock verification.
        from src.openclank.server_manager import ServerManagerError
        with pytest.raises(ServerManagerError, match="supported local OS lock"):
            acquire_server_lifetime_guard(str(tmp_path), exclusive=True)
        with pytest.raises(ServerManagerError, match="supported local OS lock"):
            acquire_database_lifetime_guard(str(database), exclusive=True)

        # Exercise the same SQLite enrollment/retirement transitions on other
        # platforms with only the Linux lock boundary replaced in this test.
        from src.openclank import server_manager

        class TestGuard:
            def __init__(self, path, *, exclusive):
                self.path = path
                self.exclusive = exclusive
                self.closed = False

            def assert_held(self):
                assert not self.closed

            def close(self):
                self.closed = True

        def local_only(path):
            assert Path(path).resolve().is_relative_to(tmp_path.resolve())

        monkeypatch.setattr(server_manager, "require_local_profile_path", local_only)
        monkeypatch.setattr(server_manager, "ServerLifetimeGuard", TestGuard)
        monkeypatch.setattr(server_manager, "_acquire_lifetime_guard", TestGuard)
    guard = acquire_server_lifetime_guard(str(tmp_path), exclusive=True)
    database_guard = acquire_database_lifetime_guard(str(database), exclusive=True)
    admission = await barrier.acquire("alice")
    try:
        profile = create_single_host_profile(guard, provider, database_guard)
        primary._s05_profile = profile
        runtime = qualify_single_host(profile, primary, allow_fresh_browser=True)
        assert runtime.foreground_only == fresh_only
        state = SimpleNamespace(s05_profile=profile, mimo_supervisor=primary, auth_manager=auth)
        lane = GuardedNativeForeground(state, native)
        primary.guarded_native_foreground = lane
        native._guarded_foreground = lane
        assert not lane.recall_source_supported("alice", "unregistered-workspace")
        assert not lane.recall_source_supported("alice", "")

        async def proof_for(root, fresh=True):
            return await _issue_native_foreground_proof(
                owner="alice", chat_id="chat", context=("account-a", auth, barrier, admission),
                envelope={
                    "root_operation_id": root, "_private_fresh_browser_runtime": runtime if fresh else None,
                    "_host_current_input_owner": {},
                    "_private_original_credential_current": lambda: True,
                },
            )

        def states():
            with sqlite3.connect(database) as db:
                return sorted(row[0] for row in db.execute("SELECT state FROM fm_v2_s05_foreground"))

        for root, issued, terminal in (("unsent", False, False), ("done", True, True), ("unknown", True, False)):
            async with lane.admit(
                proof=await proof_for(root), owner="alice", chat="chat", root=root, connection="fixture-connection",
            ) as attempt:
                assert attempt.current()
                assert "active" in states()
                if fresh_only and root == "done":
                    child = runtime.enter_child(owner="alice", account_id="account-a", connection_id="utility",
                                                root=root, operation_id="utility:current")
                    runtime.leave(child)
                attempt.issued = issued
                attempt.terminal = terminal
        assert states() == ["active", "settled", "settled"] + (["settled"] if fresh_only else []) + (["unknown"] if has_lost_row else [])
        if fresh_only:
            with sqlite3.connect(database) as db:
                assert db.execute('SELECT verified FROM fm_v2_s05_occupancy').fetchone() == (0,)
                if has_lost_row:
                    assert db.execute("SELECT coverage_generation,state FROM fm_v2_s05_foreground WHERE operation_id='lost'").fetchone() == ('old','unknown')
            with pytest.raises(ValueError, match="fresh authenticated browser"):
                async with lane.admit(proof=await proof_for("old", False), owner="alice",
                                      chat="chat", root="old", connection="fixture-connection"):
                    pytest.fail("old root admitted")
            with pytest.raises(ValueError, match="conflicting foreground identity"):
                async with lane.admit(proof=await proof_for("unknown"), owner="alice",
                                      chat="chat", root="unknown", connection="fixture-connection"):
                    pytest.fail("same uncertain operation admitted twice")
            with pytest.raises(ValueError, match="no longer active"):
                runtime.enter_child(owner="alice", account_id="account-a", connection_id="utility",
                                    root="done", operation_id="utility:new")
            with pytest.raises(ValueError, match="newly admitted browser"):
                runtime.enter(owner="alice", account_id="account-a", connection_id="utility")
        state.mimo_supervisor = None
        with pytest.raises(AgentSupervisorAdmissionError, match="Foreground account admission unavailable"):
            async with lane.admit(
                proof=await proof_for("stale"), owner="alice", chat="chat", root="stale",
                connection="fixture-connection",
            ):
                pytest.fail("a replaced supervisor admitted foreground")
    finally:
        await barrier.release(admission)
        database_guard.close()
        guard.close()
