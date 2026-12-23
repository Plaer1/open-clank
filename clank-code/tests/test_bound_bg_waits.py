import asyncio
import hashlib
import json
import subprocess
import sys
import time
from types import SimpleNamespace

import pytest

from src import bg_jobs, bg_monitor


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bg_jobs, '_JOBS_DIR', tmp_path)
    monkeypatch.setattr(bg_jobs, '_STORE', tmp_path / 'jobs.json')
    return tmp_path


def reserve(n, *, mode='continue', privacy='normal', native=False):
    identity = dict(account_id='account', owner='alice', session_id=f'chat-{n}', engine_session_id='engine',
                    workspace='/workspace', workspace_id='work', root_operation_id=f'root-{n}',
                    actor_id='main', execution_revision=1, turn_id='turn', message_id='message',
                    tool_call_id='call', holder='holder', generation=1, privacy=privacy)
    watch_scope = dict(engine_session_id='engine', route_id='route', grant_id=None,
                       connection_id='connection', model_id='model')
    if native:
        watch_scope['runtime'] = 'native'
    return bg_jobs.reserve_bound_shell(identity, command_sha256=hashlib.sha256(b'command').hexdigest(),
                                      runtime_s=10, watch_mode=mode, watch_scope=watch_scope)


def settle(store, row, *, waited=True, code=0):
    job_id = row['id']
    nonce = row['spawn_nonce']
    log = store / f'{job_id}.log'
    log.write_text('shell output')
    with bg_jobs._store_lock():
        rows = bg_jobs._load()
        rows[job_id].update(status='spawning', log_path=str(log))
        bg_jobs._save(rows)
    bg_jobs.claim_bound_shell(job_id, nonce, b'command', 10)
    bg_jobs.settle_bound_shell(job_id, nonce, b'command', child_waited=waited,
                               child_exit_code=code if waited else None, worker_exit_code=code)
    return job_id


def test_wait_hints_use_settlement_and_repair_wraps(store):
    ids = [settle(store, reserve(n)) for n in range(32)]
    failed = settle(store, reserve(32), code=1)
    unset = settle(store, reserve(33), waited=False)
    status = settle(store, reserve(34, mode='status_only'))
    private = settle(store, reserve(35, privacy='private'))
    first = bg_jobs.bound_followup_candidates()
    page = bg_jobs.bound_followup_candidates(after=first[-1]['job_id'])
    assert len(first) == 32
    assert {row['job_id'] for row in first + page} == {*ids, failed}
    assert [row['job_id'] for row in bg_jobs.bound_followup_candidates(job_ids=[unset, status, private, failed])] == [failed]


def test_wait_stop_invalidates_preissue_claim_only(store):
    job = settle(store, reserve(1))
    other = settle(store, reserve(2))
    claim = bg_jobs.claim_bound_followup(job, owner='alice', account_id='account')['followup']
    assert bg_jobs.invalidate_bound_watches(account_id='account', owner='alice', session_id='chat-1',
                                           root_operation_ids={'root-1'}) == 1
    with pytest.raises(bg_jobs.JobStoreError):
        bg_jobs.issue_bound_followup(job, claim['attempt_id'], claim['claim_id'], {})
    assert [row['job_id'] for row in bg_jobs.bound_followup_candidates()] == [other]


def test_wait_recovers_preissue_claim_after_proved_owner_loss(store, monkeypatch):
    job = settle(store, reserve(1))
    first = bg_jobs.claim_bound_followup(job, owner='alice', account_id='account')['followup']
    assert bg_jobs.bound_followup_candidates() == []
    monkeypatch.setattr(bg_jobs, '_claim_owner_gone', lambda follow: follow['claim_id'] == first['claim_id'])
    second = bg_jobs.claim_bound_followup(job, owner='alice', account_id='account')['followup']
    assert second['logical_id'] == first['logical_id']
    assert second['claim_id'] != first['claim_id']
    bg_jobs.issue_bound_followup(job, second['attempt_id'], second['claim_id'], {})
    assert bg_jobs.bound_followup_candidates() == []
    with pytest.raises(bg_jobs.JobStoreError):
        bg_jobs.claim_bound_followup(job, owner='alice', account_id='account')
    bg_jobs.record_bound_cleanup(job, second['attempt_id'], second['claim_id'], dict(
        direct_settled=True, model_terminal=True, session_closed=True, worker_released=True))
    with bg_jobs._store_lock():
        row = bg_jobs._load()[job]
    assert bg_jobs.bound_shell_watch(row)['blockedReason'] == 'terminal_result_missing'


def test_bound_exit_listener_uses_original_handle_without_stdin():
    async def run():
        hints = bg_monitor._BoundHints()
        close = bg_jobs.listen_for_bound_exits(hints.notify)
        try:
            process = subprocess.Popen([sys.executable, '-c', 'raise SystemExit(1)'],
                                       stdin=subprocess.DEVNULL)
            bg_jobs._observe_bound_process('bound-job', process)
            await asyncio.wait_for(hints.wakeup.wait(), timeout=5)
            assert hints.take() == (('bound-job',), False)
            assert process.returncode == 1
        finally:
            hints.close()
            close()
    asyncio.run(run())


@pytest.mark.parametrize("refresh_first", [False, True])
def test_legacy_cleanup_persists_outcome_and_proof(store, refresh_first):
    from src.shell_policy import write_shell_outcome

    job_id = "legacy-shell"
    nonce = "cleanup-claim"
    exit_path = store / f"{job_id}.exit"
    row = dict(id=job_id, kind="shell", status="running", exit_path=str(exit_path),
               cleanup_claim_sha256=hashlib.sha256(nonce.encode()).hexdigest())
    with bg_jobs._store_lock():
        bg_jobs._save({job_id: row})

    write_shell_outcome(exit_path, cause="output_incomplete", child_exit_code=0, output_complete=False)
    exit_path.write_text("0", encoding="ascii")
    if refresh_first:
        assert bg_jobs.refresh()[job_id]["status"] == "failed"

    bg_jobs.settle_legacy_cleanup(job_id, nonce, child_exit_code=0, worker_exit_code=0)
    settled = bg_jobs.get(job_id)
    assert settled["outcome"] == "output_incomplete"
    assert settled["output_complete"] is False
    assert settled["status"] == "failed"
    assert bg_jobs._cleanup_settled(settled)


@pytest.mark.asyncio
@pytest.mark.skipif(sys.platform != "linux", reason="Uses the Linux durable shell worker")
async def test_legacy_wait_wakes_from_real_worker_exit(tmp_path, monkeypatch):
    from src.agent_tools.bg_job_tools import ManageBgJobsTool

    jobs_dir = tmp_path / "bg_jobs"
    monkeypatch.setattr(bg_jobs, "_JOBS_DIR", jobs_dir)
    monkeypatch.setattr(bg_jobs, "_STORE", tmp_path / "bg_jobs.json")
    monkeypatch.setattr(bg_jobs, "_EXECUTION_GATE", jobs_dir / ".execution-gate.lock")
    monkeypatch.setenv("OPEN_CLANK_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("OPEN_CLANK_SHELL_SANDBOX", "off")
    scope = dict(session_id="chat", owner="alice", workspace=str(tmp_path))
    close = bg_jobs.listen_for_bound_exits(lambda _job_id: None)
    try:
        job = bg_jobs.launch("sleep 0.5; printf done", **scope)
        tool = ManageBgJobsTool()
        request = dict(action="wait", job_id=job["id"], timeout_s=15)
        denied = await tool.execute(json.dumps(request), {**scope, "owner": "other"})
        assert denied["exit_code"] == 1

        waiting = asyncio.create_task(tool.execute(json.dumps(request), scope))
        await asyncio.sleep(0)
        assert job["id"] in bg_jobs._JOB_WAKEUPS
        waiting.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiting
        assert job["id"] not in bg_jobs._JOB_WAKEUPS

        result = await asyncio.wait_for(tool.execute(json.dumps(request), scope), timeout=4)
        assert result["exit_code"] == 0 and result["timed_out"] is False
        assert bg_jobs.get_scoped(job["id"], **scope)["output"] == "done"
    finally:
        close()


def test_bound_wait_expiry_keeps_receipt(store):
    job = settle(store, reserve(1))
    with bg_jobs._store_lock():
        rows = bg_jobs._load()
        rows[job]['ended_at'] = time.time() - bg_jobs._TERMINAL_RETENTION_S - 1
        bg_jobs._save(rows)
    assert bg_jobs.bound_followup_candidates() == []
    snapshot = bg_jobs.bound_followup_snapshot(job, owner='alice', account_id='account')
    assert snapshot['watch']['state'] == 'expired'


def test_native_proof_requires_exact_issued_attempt_and_route(store):
    job = settle(store, reserve(1, native=True))
    attempt = bg_jobs.claim_bound_followup(job, owner='alice', account_id='account')['followup']
    keys = (job, attempt['attempt_id'], attempt['claim_id'])
    scope = dict(owner='alice', account_id='account', session_id='chat-1', workspace_id='work',
                 workspace='/workspace', engine_session_id='engine', route_id='route', runtime_model='connection/model')
    assert bg_jobs.native_bound_followup_current(*keys, **scope) is False
    bg_jobs.issue_bound_followup(*keys, {'route': dict(model_route_id='route', connection_id='connection',
                                                       provider_model_id='model', provider_grant_id=None)})
    assert bg_jobs.native_bound_followup_current(*keys, **scope) is True
    assert bg_jobs.native_bound_followup_current(*keys, **scope, read_result=True)['shell_output'] == 'shell output'
    assert bg_jobs.native_bound_followup_current(*keys, **{**scope, 'route_id': 'another-route'}) is False
    assert bg_jobs.native_bound_followup_current(*keys, **{**scope, 'account_id': 'another-account'}) is False


@pytest.mark.asyncio
async def test_native_publication_rechecks_run_and_agent_privilege(store, monkeypatch):
    from core.session_manager import SessionManager
    from src.openclank.account_request_barrier import AccountRequestBarrier

    job = settle(store, reserve(1, native=True))
    attempt = bg_jobs.claim_bound_followup(job, owner='alice', account_id='account')['followup']
    keys = (job, attempt['attempt_id'], attempt['claim_id'])
    bg_jobs.issue_bound_followup(*keys, {'route': {}})
    bg_jobs.record_bound_terminal(*keys, 'Fixture completion', {})
    proof = bg_jobs.begin_bound_publication(*keys)
    barrier = AccountRequestBarrier(lambda owner: False)
    run_current = False
    agent_allowed = True
    manager = SessionManager.__new__(SessionManager)
    manager.lifecycle_context = SimpleNamespace(
        account_request_barrier=barrier,
        auth_manager=SimpleNamespace(account_id=lambda owner: 'account', username_for_account_id=lambda account: 'alice',
                                     get_privileges=lambda owner: {'can_use_agent': agent_allowed}),
    )
    inserts = []

    def guarded_writer(receipt, validate, *, native_scope):
        assert native_scope['root_operation_id'] == 'root-1'
        validate()
        if receipt.claim_insert():
            inserts.append(receipt.message_id)
            return 'inserted'
        return 'already_present'

    monkeypatch.setattr(manager, '_publish_bound_shell_locked', guarded_writer)
    admission = await barrier.acquire('alice')
    try:
        async def publish():
            return await manager.publish_native_bound_shell(proof, admission=admission, current=lambda: run_current)

        assert await publish() == 'unavailable'
        run_current = True
        agent_allowed = False
        assert await publish() == 'unavailable'
        agent_allowed = True
        assert await publish() == 'inserted'
        assert await publish() == 'already_present'
        assert inserts == [proof.message_id]
    finally:
        await barrier.release(admission)


def test_bound_dispatch_yields_until_queued_messages_settle(monkeypatch):
    from core import models
    from src import agent_runs
    from src.openclank.browser_followups import BrowserFollowups

    async def check():
        queue = BrowserFollowups(None, None, None)
        state = SimpleNamespace(browser_followups=queue)
        manager = SimpleNamespace(lifecycle_context=state)
        monkeypatch.setattr(models, 'get_session_manager_instance', lambda: manager)
        monkeypatch.setattr(agent_runs, 'get_run', lambda chat: None)

        starts = []
        def start(chat, producer, **options):
            starts.append((chat, producer, options))
            return SimpleNamespace(root_operation_id=None)

        monkeypatch.setattr(agent_runs, 'start', start)
        queued = asyncio.create_task(asyncio.sleep(0))
        queue.jobs['chat'] = queued
        hints = bg_monitor._BoundHints()
        candidate = dict(job_id='job', owner='alice', session_id='chat', root_operation_id='root')
        try:
            bg_monitor._dispatch_bound(candidate, hints)
            assert starts == []
            await queued
            queue.jobs.pop('chat')
            await asyncio.wait_for(hints.wakeup.wait(), 1)
            assert hints.take() == (('job',), False)
            bg_monitor._dispatch_bound(candidate, hints)
            chat, producer, options = starts.pop()
            await producer.aclose()
            assert (chat, options) == ('chat', {'owner': 'alice', 'replace_existing': False})
        finally:
            hints.close()

    asyncio.run(check())
