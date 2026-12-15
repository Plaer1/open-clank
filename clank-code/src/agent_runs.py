"""Detached agent-run manager.

Keeps an agent/chat stream running server-side after the SSE client disconnects
(tab close, navigate away, refresh). The streaming generator is drained by a
background asyncio task into a per-session replay buffer; SSE clients SUBSCRIBE
to that buffer by sequence number (bounded replay, then live). Closing the SSE only drops
the subscriber — the drain task keeps going.

The wrapped generator already persists the assistant message to the session on
completion, so reopening the session shows the finished result even if nobody
was connected when it finished. Reconnecting mid-run replays the buffer + streams
live (pick up where it is).

Durability scope: in-memory, survives as long as the server process runs (tab
close / navigation / refresh). It does NOT survive a server restart.
"""
import asyncio
import json
import logging
import uuid
from typing import AsyncGenerator, Dict, Optional

logger = logging.getLogger(__name__)


class _Run:
    __slots__ = (
        "buffer", "buffer_bytes", "first_seq", "subscribers", "status", "task", "evict_task", "next_seq", "settled",
        "owner", "run_id", "root_operation_id", "client_turn_id", "admission_barrier", "drain_started", "admission", "cleanup_unresolved", "tui_origin",
    )

    def __init__(self, owner: str = "", run_id: str | None = None) -> None:
        self.buffer: dict[int, tuple[str, int]] = {}
        self.buffer_bytes = 0
        self.first_seq = 1
        self.subscribers: set[asyncio.Event] = set()
        self.status: str = "running"    # running | done | error | stopped
        self.task: Optional[asyncio.Task] = None
        self.evict_task: Optional[asyncio.Task] = None
        self.settled: asyncio.Future[bool] = asyncio.get_running_loop().create_future()
        self.next_seq: int = 1
        self.owner: str = str(owner or "").strip().lower()
        self.run_id: str = run_id or uuid.uuid4().hex
        self.root_operation_id: str | None = None
        self.client_turn_id: str | None = None
        self.admission_barrier = _ACCOUNT_REQUEST_BARRIER
        self.drain_started = False
        self.admission = None
        self.cleanup_unresolved = False
        self.tui_origin = None


_RUNS: Dict[str, _Run] = {}
_DRAIN_TASKS: set[asyncio.Task] = set()
_DRAIN_TASK_OWNERS: dict[asyncio.Task, str] = {}

_ACCOUNT_REQUEST_BARRIER = None
_WORKSPACE_PLAN_STATE = None
_accepting_runs = True
_drains_in_progress = 0


class RunAdmissionClosed(RuntimeError):
    pass


def set_accepting_runs(enabled: bool) -> None:
    global _accepting_runs
    _accepting_runs = enabled


def require_admission_open() -> None:
    if not _accepting_runs or _drains_in_progress:
        raise RunAdmissionClosed("Server is shutting down")


def configure_request_barrier(barrier, *, workspace_plan_state=None) -> None:
    """Install the app-owned admission authority for subsequently created runs."""
    global _ACCOUNT_REQUEST_BARRIER, _WORKSPACE_PLAN_STATE
    _ACCOUNT_REQUEST_BARRIER = barrier
    _WORKSPACE_PLAN_STATE = workspace_plan_state


async def _settle_cleanup(awaitable) -> bool:
    """Drain one cleanup despite repeated cancellation; errors remain unknown."""
    task = asyncio.create_task(awaitable)
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            continue
        except Exception:
            break
    try:
        task.result()
        return True
    except BaseException:
        return False


# How long a FINISHED run (and its remaining replay buffer) is retained after the
# last subscriber disconnects, so a reconnect within the window can still
# replay the result. After this, the run is evicted to bound memory — without
# it, every session that ever streamed kept its entire event log forever.
_EVICT_GRACE_S = 180


# Bound both UTF-8 payload and per-frame Python bookkeeping. Each subscriber
# keeps a cursor and a wakeup, never a private queue of stream content.
_REPLAY_MAX_BYTES = 2 * 1024 * 1024
_REPLAY_MAX_FRAMES = 4096


def _publish(run: _Run, ev: str) -> None:
    seq = run.next_seq
    run.next_seq += 1
    frame = f"id: {seq}\n{ev}" if not ev.startswith(":") else ev
    size = len(frame) if frame.isascii() else len(frame.encode("utf-8"))
    run.buffer[seq] = (frame, size)
    run.buffer_bytes += size
    while run.buffer_bytes > _REPLAY_MAX_BYTES or len(run.buffer) > _REPLAY_MAX_FRAMES:
        _, dropped_bytes = run.buffer.pop(run.first_seq)
        run.first_seq += 1
        run.buffer_bytes -= dropped_bytes
    for wakeup in run.subscribers:
        wakeup.set()


def _replay_notice(kind: str, run: _Run, **fields) -> str:
    payload = {"type": kind, "run_id": run.run_id, **fields}
    return f"event: {kind}\ndata: {json.dumps(payload)}\n\n"


def _has_interaction(frame: str) -> bool:
    # A subscriber waiting for durable history still needs to answer a
    # blocking question/approval. Don't deliver partial transcript deltas.
    for line in frame.splitlines():
        if line.startswith("data:") and any(kind in line for kind in
                ('"ask_user"', '"permission_request"', '"sudo_password_request"')):
            try:
                payload = json.loads(line[5:])
            except ValueError:
                continue
            if isinstance(payload, dict) and payload.get("type") in (
                    "ask_user", "permission_request", "sudo_password_request"):
                return True
    return False


def _schedule_evict(session_id: str, expected_run: _Run) -> None:
    """(Re)arm a grace-period eviction for a terminal run with no subscribers.

    Drains and SSE subscribers outlive the session mapping they began with.
    Only the current mapping may alter its eviction timer; a replaced run must
    not cancel, arm, or shorten the replacement's replay grace.
    """
    if _RUNS.get(session_id) is not expected_run or expected_run.cleanup_unresolved or not expected_run.settled.done():
        return
    run = expected_run
    if run.evict_task and not run.evict_task.done():
        run.evict_task.cancel()

    async def _evict(run_ref: _Run) -> None:
        try:
            await asyncio.sleep(_EVICT_GRACE_S)
        except asyncio.CancelledError:
            return
        cur = _RUNS.get(session_id)
        if cur is run_ref and cur.status != "running" and not cur.subscribers and not cur.cleanup_unresolved:
            _RUNS.pop(session_id, None)

    run.evict_task = asyncio.create_task(_evict(run))


def is_active(session_id: str) -> bool:
    r = _RUNS.get(session_id)
    return bool(r and r.status == "running")


def get_status(session_id: str) -> Optional[str]:
    r = _RUNS.get(session_id)
    return r.status if r else None


def get_run_id(session_id: str) -> Optional[str]:
    """Return the retained run identity for a session, including terminal replay."""
    run = _RUNS.get(session_id)
    return run.run_id if run else None


def get_run(session_id: str) -> Optional[_Run]:
    """Return the current retained run so callers can bind a response to it.

    A reconnect must subscribe to the same object whose identity it advertises;
    looking the run up separately inside ``subscribe`` could otherwise attach a
    replacement that reused the session between those two operations.
    """
    return _RUNS.get(session_id)


def _finish_run(session_id: str, run: _Run, predecessor: Optional[asyncio.Future]) -> None:
    # A cancelled replacement may never enter its producer. Its successor must
    # still wait for every earlier writer on this session to finish cleanup.
    def settled(previous):
        run.cleanup_unresolved |= previous is not None and not previous.result()
        run.settled.set_result(not run.cleanup_unresolved)
        for wakeup in run.subscribers:
            wakeup.set()
        _schedule_evict(session_id, run)

    if predecessor is not None and not predecessor.done():
        predecessor.add_done_callback(settled)
    else:
        settled(predecessor)


def _cancel_once(task: asyncio.Task) -> None:
    # A second cancellation can interrupt awaited persistence in a generator's
    # own finally block, before the drain reaches its shielded aclose().
    if not task.done() and not task.cancelling():
        task.cancel()


async def _drain(session_id: str, run: _Run, agen: AsyncGenerator[str, None],
                 predecessor: Optional[asyncio.Future] = None, *, bind_admission: bool = False) -> None:
    """Pull every event from the wrapped generator into the run buffer, fanning
    each out to live subscribers. Runs to completion regardless of subscribers."""
    run.drain_started = True
    admission = None
    admission_token = None
    try:
        if run.owner and run.admission_barrier is not None:
            admission = await run.admission_barrier.acquire(run.owner)
            run.admission = admission
        if bind_admission:
            if admission is None:
                raise RuntimeError('Connector run admission unavailable')
            from src.openclank.account_request_barrier import _current_admission
            admission_token = _current_admission.set(admission)
        # If this run replaced an in-flight one (rapid double-send), wait for
        # that one to fully finish first. Keep this wait inside the cancellation
        # boundary: an owner quiesce may cancel the replacement before it ever
        # starts iterating, and its generator still must be closed before the
        # lifecycle inventory is taken.
        if predecessor is not None and not await asyncio.shield(predecessor):
            raise RuntimeError("Previous run cleanup unavailable")
        # A typed error can precede persisted-message and [DONE] frames.
        # Keep reconnects subscribed until the producer has yielded its tail.
        outcome = "done"
        async for ev in agen:
            if ev.startswith("event: error"):
                outcome = "error"
            _publish(run, ev)
        run.status = outcome
    except asyncio.CancelledError:
        run.status = "stopped"
    except Exception as e:
        logger.error("[agent-run] %s failed: %s", session_id, e, exc_info=True)
        run.status = "error"
        _publish(
            run,
            "event: error\n"
            f"data: {json.dumps({'error': 'Agent run failed before completion.', 'status': 500})}\n\n",
        )
        _publish(run, "data: [DONE]\n\n")
    finally:
        # A closed subscriber is not a closed producer. Keep the exact
        # admission until generator cleanup is positively complete.
        try:
            closed = await _settle_cleanup(agen.aclose())
        except BaseException:
            closed = False
        if admission_token is not None:
            from src.openclank.account_request_barrier import _current_admission
            _current_admission.reset(admission_token)
        if closed and admission is not None:
            if await _settle_cleanup(run.admission_barrier.release(admission)):
                run.admission = None
            else:
                run.cleanup_unresolved = True
                logger.warning("agent run admission settlement unavailable")
        elif not closed:
            run.cleanup_unresolved = True
            logger.warning("agent run cleanup unavailable; owner admission retained")
        # Run is terminal — arm the grace timer so it (and its buffer) is
        # eventually freed even if nobody ever reconnects. subscribe() cancels
        # this on connect and re-arms on disconnect.
        _finish_run(session_id, run, predecessor)


def start(
    session_id: str,
    agen: AsyncGenerator[str, None],
    *,
    owner: str = "",
    run_id: str | None = None,
    replace_existing: bool = True,
    bind_admission: bool = False,
    tui_origin=None,
    client_turn_id: str | None = None,
) -> _Run:
    """Start a detached run draining `agen` for a session. If a run is already in
    flight for this session (e.g. a rapid double-send), it's cancelled first."""
    require_admission_open()
    prev = _RUNS.get(session_id)
    predecessor = prev.settled if prev else None
    if prev:
        if not prev.settled.done() and not replace_existing:
            raise RuntimeError("Session already has an active run")
        if prev.cleanup_unresolved:
            raise RuntimeError("Previous run cleanup unavailable")
        if prev.task:
            _cancel_once(prev.task)
        if prev.evict_task and not prev.evict_task.done():
            prev.evict_task.cancel()
    run = _Run(owner, run_id=run_id)
    run.client_turn_id = client_turn_id
    run.tui_origin = tui_origin
    _RUNS[session_id] = run
    run.task = asyncio.create_task(_drain(session_id, run, agen, predecessor, bind_admission=bind_admission))
    run.task._openclank_run = run
    _DRAIN_TASKS.add(run.task)
    if run.owner:
        _DRAIN_TASK_OWNERS[run.task] = run.owner

    def _done(done: asyncio.Task) -> None:
        if not run.cleanup_unresolved:
            _DRAIN_TASKS.discard(done)
            _DRAIN_TASK_OWNERS.pop(done, None)
        if not run.drain_started:
            # Cancellation before the coroutine's first instruction skips its
            # finally. Keep the existing task inventory until close finishes.
            run.status = "stopped"
            async def close_unstarted():
                try:
                    run.cleanup_unresolved = not await _settle_cleanup(agen.aclose())
                except BaseException:
                    run.cleanup_unresolved = True
                _finish_run(session_id, run, predecessor)
            cleanup = asyncio.create_task(close_unstarted())
            cleanup._openclank_run = run
            _DRAIN_TASKS.add(cleanup)
            if run.owner:
                _DRAIN_TASK_OWNERS[cleanup] = run.owner
            def cleanup_done(task):
                if not run.cleanup_unresolved:
                    _DRAIN_TASKS.discard(task)
                    _DRAIN_TASK_OWNERS.pop(task, None)
            cleanup.add_done_callback(cleanup_done)

    run.task.add_done_callback(_done)
    return run


async def quiesce_owner(owner: str) -> dict[str, object]:
    """Cancel and join all detached generators for one exact owner."""

    owner_key = str(owner or "").strip().lower()
    drained: set[asyncio.Task] = set()
    while True:
        if any(task_owner == owner_key and task.done()
               and getattr(getattr(task, '_openclank_run', None), 'cleanup_unresolved', False)
               for task, task_owner in list(_DRAIN_TASK_OWNERS.items())):
            raise RuntimeError("agent run cleanup unavailable")
        tasks = {
            task
            for task, task_owner in list(_DRAIN_TASK_OWNERS.items())
            if task_owner == owner_key and not task.done()
        }
        if not tasks:
            # Finished runs retain their bounded SSE replay buffer during the
            # reconnect grace window.  That buffer is account-owned runtime
            # state too, so an account rename/delete must not leave it behind
            # under the retired owner key.
            for session_id, run in list(_RUNS.items()):
                if run.owner != owner_key:
                    continue
                if run.evict_task and not run.evict_task.done():
                    run.evict_task.cancel()
                if _RUNS.get(session_id) is run:
                    _RUNS.pop(session_id, None)
            return {"owner": owner_key, "drained": len(drained)}
        for task in tasks:
            # A replacement run may already be waiting for a predecessor whose
            # generator is unwinding.  Re-cancelling that predecessor interrupts
            # ordinary awaited persistence cleanup and lets this boundary return
            # too early.  Join every task, but issue at most one cancellation.
            if task is getattr(task._openclank_run, "task", None):
                _cancel_once(task)
        drained.update(tasks)
        await asyncio.shield(asyncio.gather(*tasks, return_exceptions=True))


async def subscribe(
    session_id: str,
    expected_run: Optional[_Run] = None,
    after_seq: int = 0,
) -> AsyncGenerator[str, None]:
    """Replay one identified run, never a replacement that reused its session."""
    run = expected_run or _RUNS.get(session_id)
    if run is None:
        return
    wakeup = asyncio.Event()
    run.subscribers.add(wakeup)
    if run.evict_task and not run.evict_task.done():
        run.evict_task.cancel()
    try:
        next_seq = max(0, after_seq) + 1
        gap = False
        while True:
            if next_seq < run.first_seq:
                if not gap:
                    gap = True
                    yield _replay_notice("replay_gap", run, requested_after=next_seq - 1,
                                         first_available=run.first_seq)
                next_seq = run.first_seq
            if next_seq < run.next_seq:
                frame = run.buffer[next_seq][0]
                next_seq += 1
                if not gap or _has_interaction(frame):
                    yield frame
                continue
            if run.settled.done():
                if gap:
                    yield _replay_notice("replay_settled", run, status=run.status,
                                         cleanup_unresolved=run.cleanup_unresolved)
                return
            # No await between reading the producer cursor and clearing the
            # wakeup. An event published after this point wakes this cursor.
            wakeup.clear()
            try:
                await asyncio.wait_for(wakeup.wait(), timeout=10.0)
            except asyncio.TimeoutError:
                yield ": heartbeat\n\n"
    finally:
        run.subscribers.discard(wakeup)
        # Last subscriber gone on a finished run — (re)arm eviction so the
        # buffer doesn't linger indefinitely.
        if not run.subscribers and run.status != "running":
            _schedule_evict(session_id, run)


def stop(session_id: str, expected_run_id: Optional[str] = None) -> bool:
    """Cancel an identified in-flight run without stopping a replacement."""
    run = _RUNS.get(session_id)
    if expected_run_id and (run is None or run.run_id != expected_run_id):
        return False
    if run and run.task and not run.task.done():
        _cancel_once(run.task)
        return True
    return False


async def shutdown() -> None:
    """Cancel and join every detached drain before its agent workers stop."""
    global _drains_in_progress
    _drains_in_progress += 1
    try:
        # Admission is fenced for this entire inventory. Application shutdown
        # also closes the gate before its first await and keeps it closed.
        runs = set(_RUNS.values()) | {task._openclank_run for task in _DRAIN_TASKS}
        for run in runs:
            if run.task:
                _cancel_once(run.task)
        if runs:
            # Settlement includes cleanup scheduled for a pre-start cancellation.
            # A timed-out shutdown waiter must not cancel the underlying cleanup.
            outstanding = {run.settled for run in runs if not run.settled.done()}
            if outstanding:
                await asyncio.wait(outstanding)
            if any(not run.settled.result() for run in runs):
                raise RuntimeError("Agent run cleanup unavailable")
        evictions = {run.evict_task for run in runs if run.evict_task and not run.evict_task.done()}
        for task in evictions:
            task.cancel()
        if evictions:
            await asyncio.gather(*evictions, return_exceptions=True)
        _RUNS.clear()
    finally:
        _drains_in_progress -= 1
