import asyncio
import os
import sys
from pathlib import Path

import pytest

from src.openclank.persistent_shell import PersistentShellPool, ShellError


pytestmark = pytest.mark.skipif(sys.platform != 'linux', reason='Linux Bash worker')


def command_runner(pool, workspace):
    async def run(command, key=('account', 'chat', 'workspace'), **kwargs):
        kwargs.setdefault('timeout', 3)
        return await pool.run(key=key, command=command, cwd=workspace, env={}, **kwargs)

    return run


async def test_sessions_preserve_real_cwd_and_exports_and_isolate_identity(tmp_path):
    pool = PersistentShellPool()
    run = command_runner(pool, tmp_path)
    try:
        subdir = tmp_path / 'nested\n'
        subdir.mkdir()
        first = await run("cd $'nested\\n'; export SESSION_VALUE=retained; PWD=/fake; false")
        assert (first.returncode, first.cwd) == (1, subdir)
        checked_paths = []

        async def check(cwd):
            checked_paths.append(cwd)

        result = await run('printf "%s" "$SESSION_VALUE"', before_run=check)
        assert result.output == 'retained'
        assert checked_paths == [subdir]
        for key in [('other', 'chat', 'workspace'), ('account', 'other', 'workspace'),
                    ('account', 'chat', 'other')]:
            isolated = await run('printf "%s" "$SESSION_VALUE"', key)
            assert (isolated.output, isolated.cwd) == ('', tmp_path)
        await run('cd ..; rmdir $\'nested\\n\'; cd /tmp')
        recovered = await run('printf "%s" "$SESSION_VALUE"')
        assert (recovered.output, recovered.cwd) == ('', tmp_path)
    finally:
        await pool.aclose()


async def test_busy_session_is_serialized_and_idle_expiry_starts_after_last_call(tmp_path):
    pool = PersistentShellPool(idle_seconds=0.05)
    run = command_runner(pool, tmp_path)
    started = asyncio.Event()
    unblock = asyncio.Event()

    async def on_output(text):
        assert text == 'ready'
        started.set()
        await unblock.wait()

    first = asyncio.create_task(run(
        'printf ready; until [[ -e gate ]]; do sleep 0.01; done; export STATE=active',
        on_output=on_output,
    ))
    try:
        await asyncio.wait_for(started.wait(), 1)
        second = asyncio.create_task(run('printf "%s" "$STATE"'))
        await asyncio.sleep(0.07)
        assert not second.done()
        (tmp_path / 'gate').touch()
        unblock.set()
        await first
        assert (await second).output == 'active'
        await asyncio.sleep(0.10)
        assert (await run('printf "%s" "$STATE"')).output == ''
    finally:
        unblock.set()
        await pool.aclose()


async def test_output_is_bounded_with_full_live_stream_and_separate_background_pipes(tmp_path):
    pool = PersistentShellPool(max_output_bytes=7)
    run = command_runner(pool, tmp_path)
    chunks = []

    async def record(text):
        chunks.append(text)

    try:
        result = await run("printf '0123456789漢字'; (sleep 0.10; echo stale) &", on_output=record)
        assert (result.output, result.truncated) == ('0123456', True)
        assert ''.join(chunks) == '0123456789漢字'
        clean = await run('sleep 0.2; printf fresh')
        assert (clean.output, clean.truncated) == ('fresh', False)
    finally:
        await pool.aclose()


@pytest.mark.parametrize('cancel', [True, False])
async def test_timeout_and_cancellation_kill_process_group_and_reset_state(tmp_path, cancel):
    pool = PersistentShellPool()
    run = command_runner(pool, tmp_path)
    spawn = asyncio.Event()
    pids = []

    async def record(text):
        pids.extend(int(part) for part in text.split())
        spawn.set()

    task = asyncio.create_task(run(
        'export STATE=set; sleep 60 & printf "%s %s\\n" "$BASHPID" "$!"; wait',
        on_output=record, timeout=3 if cancel else 0.30,
    ))
    try:
        await asyncio.wait_for(spawn.wait(), 1)
        if cancel:
            task.cancel()
        with pytest.raises(asyncio.CancelledError if cancel else TimeoutError):
            await task
        assert len(pids) == 2
        assert not Path(f'/proc/{pids[0]}').exists()
        # A child can remain briefly as a reparented zombie after group cleanup.
        for _ in range(20):
            try:
                state = Path(f'/proc/{pids[1]}/stat').read_text().rsplit(')', 1)[1].split()[0]
            except FileNotFoundError:
                break
            if state == 'Z':
                break
            await asyncio.sleep(0.01)
        else:
            pytest.fail(f'Bash child {pids[1]} is still running')
        assert (await run('printf "%s" "$STATE"')).output == ''
    finally:
        await pool.aclose()


async def test_discard_terminates_worker_and_keeps_pool_usable(tmp_path):
    pool = PersistentShellPool()
    run = command_runner(pool, tmp_path)
    try:
        first = await run('echo "$BASHPID"')
        await pool.discard(('account', 'chat', 'workspace'))
        assert not os.path.exists(f'/proc/{first.output.strip()}')
        assert (await run('printf working')).output == 'working'
    finally:
        await pool.aclose()


async def test_shell_exit_and_cwd_change_during_approval_recover_cleanly(tmp_path):
    pool = PersistentShellPool()
    run = command_runner(pool, tmp_path)
    try:
        await run('mkdir sub; cd sub; export STATE=retained')

        async def move_cwd(cwd):
            cwd.rename(cwd.with_name('moved'))
            cwd.mkdir()

        with pytest.raises(ShellError, match='working directory changed'):
            await run('touch unauthorized', before_run=move_cwd)
        assert not (tmp_path / 'moved' / 'unauthorized').exists()
        assert not (tmp_path / 'sub' / 'unauthorized').exists()
        with pytest.raises(ShellError, match='exited with status 9'):
            await run('exit 9')
        assert (await run('printf "%s" "$STATE"')).output == ''
    finally:
        await pool.aclose()
