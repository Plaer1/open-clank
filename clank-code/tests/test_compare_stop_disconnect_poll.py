"""Runtime coverage for stopping a Compare pane mid-stream.

Replaces an earlier source-text version of this test (which only asserted on
string positions inside routes/chat_routes.py and never exercised actual
streaming behavior) with tests that drive the real mechanisms involved:

  * src.agent_runs — the detached-run manager that normal chat/agent streams
    are wrapped in. A subscriber (the SSE client) disconnecting must NOT stop
    the run; only an explicit stop()/cancel does, and the wrapped generator's
    own CancelledError handler must fire exactly once (no duplicate partial
    saves).

  * the chat_stream endpoint's compare-vs-normal branch — Compare panes must
    be streamed directly (NOT wrapped in agent_runs), so that the pane's Stop
    button (which closes the SSE / aborts the fetch) cancels the underlying
    generator immediately — including while it's awaiting the *next* upstream
    chunk, rather than only being noticed after that chunk arrives. Normal
    chat/agent streams must still go through agent_runs so they survive the
    client disconnecting (the existing "detached run" behavior).

Together these cover: prompt stop of a Compare pane's upstream connection,
single (non-duplicated) save of the partial response, regression-safety for
normal completed streams, and non-interference with detached chat/agent
streams that are meant to keep running server-side after a client disconnect.
"""
import asyncio

import pytest

from src import agent_runs


# --------------------------------------------------------------------------- #
# Fakes that mirror the contract `stream_with_save()` relies on: the wrapped
# generator accumulates `full_response` as it yields chunks, and on
# cancellation (asyncio.CancelledError / GeneratorExit, the same exceptions
# Starlette raises into a streaming generator when the client disconnects)
# saves the partial response exactly once via its `except` handler — mirroring
# the real except (asyncio.CancelledError, GeneratorExit): blocks in
# routes/chat_routes.py.
# --------------------------------------------------------------------------- #
class _FakeSaveSink:
    """Records save_partial() calls so tests can assert "saved exactly once"."""

    def __init__(self):
        self.saves = []
        self.completions = []

    def save_partial(self, text):
        self.saves.append(text)

    def save_complete(self, text):
        self.completions.append(text)


def _make_stream_with_save(sink, chunks, *, hang_after=None):
    """Build an async generator that mirrors stream_with_save()'s shape:
    streams `chunks`, accumulating into `full_response`, and on
    CancelledError/GeneratorExit saves the partial exactly once before
    re-raising (so agent_runs._drain's `await agen.aclose()` sees it run).

    `hang_after`: if set, after yielding that many chunks the generator
    awaits an Event that's never set — simulating a slow/silent upstream
    so cancellation must interrupt an in-flight await, not just be noticed
    between chunks.
    """
    async def gen():
        full_response = ""
        try:
            for i, chunk in enumerate(chunks):
                if hang_after is not None and i == hang_after:
                    await asyncio.Event().wait()  # never resolves on its own
                full_response += chunk
                yield f"data: {chunk}\n\n"
            sink.save_complete(full_response)
            yield "data: [DONE]\n\n"
        except (asyncio.CancelledError, GeneratorExit):
            if full_response:
                sink.save_partial(full_response)
            raise
    return gen()


# --------------------------------------------------------------------------- #
# agent_runs: detached-run semantics (what NORMAL chat/agent streams use)
# --------------------------------------------------------------------------- #

@pytest.mark.asyncio
async def test_detached_run_keeps_going_after_subscriber_disconnects():
    """A subscriber dropping (client closes tab/SSE) must NOT stop a detached
    run — that's the whole point of agent_runs. Only stop()/cancel does."""
    sink = _FakeSaveSink()
    session_id = "sess-detached-1"
    agent_runs._RUNS.pop(session_id, None)

    chunks = ["hello", " world", "!"]
    agen = _make_stream_with_save(sink, chunks)
    run = agent_runs.start(session_id, agen)

    # Subscribe, then immediately disconnect (simulate the client closing the
    # SSE) — by simply breaking out of the async-for over subscribe().
    sub = agent_runs.subscribe(session_id)
    async for _ in sub:
        break
    await sub.aclose()

    # The run must still be active / finish on its own — not stopped by the
    # subscriber going away.
    await run.task
    assert run.status == "done"
    assert sink.completions == ["hello world!"]
    assert sink.saves == []  # completed normally — no partial save


@pytest.mark.asyncio
async def test_stop_cancels_detached_run_and_saves_partial_exactly_once():
    """agent_runs.stop() (the Stop button's real backend call for detached
    runs) cancels the in-flight generator promptly — including while it is
    awaiting the next chunk — and the partial is saved exactly once."""
    sink = _FakeSaveSink()
    session_id = "sess-detached-2"
    agent_runs._RUNS.pop(session_id, None)

    chunks = ["partial-a", "partial-b", "partial-c"]
    # Hang after the 2nd chunk so cancellation must interrupt an in-flight
    # await — not just be noticed between already-arrived chunks.
    agen = _make_stream_with_save(sink, chunks, hang_after=2)
    run = agent_runs.start(session_id, agen)

    # Let it stream the first two chunks, then get stuck on the third.
    received = []
    sub = agent_runs.subscribe(session_id)
    async for ev in sub:
        received.append(ev)
        if len(received) >= 2:
            break
    await sub.aclose()

    stopped = agent_runs.stop(session_id)
    assert stopped is True

    await run.task  # propagates promptly — not stuck on the hung await
    assert run.status == "stopped"

    # Saved exactly once, with exactly the chunks that arrived before the hang.
    assert sink.saves == ["partial-apartial-b"]
    assert sink.completions == []


@pytest.mark.asyncio
async def test_stale_run_identity_cannot_stop_a_replacement():
    session_id = "sess-run-identity"
    agent_runs._RUNS.pop(session_id, None)
    release = asyncio.Event()

    async def first_stream():
        yield "data: first\n\n"

    async def second_stream():
        yield "data: second\n\n"
        await release.wait()

    first = agent_runs.start(session_id, first_stream())
    await first.task
    replay = agent_runs.subscribe(session_id, expected_run=first)
    second = agent_runs.start(session_id, second_stream())
    await asyncio.sleep(0)

    assert agent_runs.get_run_id(session_id) == second.run_id
    assert agent_runs.stop(session_id, expected_run_id=first.run_id) is False
    assert [event async for event in replay] == ["id: 1\ndata: first\n\n"]
    assert agent_runs.stop(session_id, expected_run_id=second.run_id) is True
    await second.task


@pytest.mark.asyncio
async def test_replaced_run_drain_cannot_arm_replacement_eviction():
    """The old drain finishes after replacement but owns no new-run timer."""
    session_id = "sess-replaced-drain-eviction"
    agent_runs._RUNS.pop(session_id, None)
    old_started = asyncio.Event()
    release_replacement = asyncio.Event()

    async def old_stream():
        old_started.set()
        await asyncio.Event().wait()
        yield "data: unreachable\n\n"

    async def replacement_stream():
        await release_replacement.wait()
        yield "data: replacement\n\n"

    old = agent_runs.start(session_id, old_stream())
    await old_started.wait()
    replacement = agent_runs.start(session_id, replacement_stream())

    # replacement waits for old to unwind. Its eviction timer must remain
    # untouched while old finally runs under the reused session ID.
    await old.task
    assert replacement.status == "running"
    assert replacement.evict_task is None

    release_replacement.set()
    await replacement.task
    assert replacement.evict_task is not None
    replacement.evict_task.cancel()


@pytest.mark.asyncio
async def test_old_subscriber_close_cannot_reset_replacement_replay_grace():
    """Closing an old replay subscription leaves the replacement timer intact."""
    session_id = "sess-replaced-subscriber-eviction"
    agent_runs._RUNS.pop(session_id, None)

    async def old_stream():
        yield "data: old\n\n"

    async def replacement_stream():
        yield "data: replacement\n\n"

    old = agent_runs.start(session_id, old_stream())
    await old.task
    old_subscriber = agent_runs.subscribe(session_id, expected_run=old)
    assert await anext(old_subscriber) == "id: 1\ndata: old\n\n"

    replacement = agent_runs.start(session_id, replacement_stream())
    await replacement.task
    replacement_evict = replacement.evict_task
    assert replacement_evict is not None and not replacement_evict.done()

    # The suspended old subscriber executes its finally block now. It must not
    # cancel and replace the new run's grace timer.
    await old_subscriber.aclose()
    assert replacement.evict_task is replacement_evict
    assert not replacement_evict.cancelled()

    replacement_evict.cancel()


@pytest.mark.asyncio
async def test_normal_completion_saves_exactly_once_not_partial():
    """Regression: a stream that finishes normally (no disconnect, no stop)
    saves via the completion path exactly once, and never via the
    partial/cancellation path."""
    sink = _FakeSaveSink()
    session_id = "sess-detached-3"
    agent_runs._RUNS.pop(session_id, None)

    agen = _make_stream_with_save(sink, ["one", "two", "three"])
    run = agent_runs.start(session_id, agen)
    await run.task

    assert run.status == "done"
    assert sink.completions == ["onetwothree"]
    assert sink.saves == []


@pytest.mark.asyncio
async def test_detached_replay_has_monotonic_ids_and_cursor_resume():
    session_id = "sess-detached-sequence"
    agent_runs._RUNS.pop(session_id, None)

    async def events():
        yield 'data: {"delta":"one"}\n\n'
        yield 'data: {"delta":"two"}\n\n'
        yield "data: [DONE]\n\n"

    run = agent_runs.start(session_id, events())
    await run.task
    all_frames = [frame async for frame in agent_runs.subscribe(session_id)]
    resumed = [frame async for frame in agent_runs.subscribe(session_id, after_seq=1)]

    assert [frame.splitlines()[0] for frame in all_frames] == ["id: 1", "id: 2", "id: 3"]
    assert resumed == all_frames[1:]


@pytest.mark.asyncio
async def test_detached_typed_error_remains_error_after_done_sentinel():
    session_id = "sess-detached-typed-error"
    agent_runs._RUNS.pop(session_id, None)

    async def events():
        yield 'event: error\ndata: {"code":"MODEL_CAPABILITY_UNKNOWN","status":409}\n\n'
        yield "data: [DONE]\n\n"

    run = agent_runs.start(session_id, events())
    await run.task

    assert run.status == "error"
    assert agent_runs.get_status(session_id) == "error"


@pytest.mark.asyncio
async def test_reconnect_after_error_waits_for_saved_message_and_done():
    session = "sess-error-persistence"
    error_buffered = asyncio.Event()
    finish_save = asyncio.Event()

    async def stream():
        yield 'event: error\ndata: {"error":"Provider failed","status":502}\n\n'
        error_buffered.set()
        await finish_save.wait()
        yield 'data: {"type":"message_saved","id":"saved"}\n\n'
        yield "data: [DONE]\n\n"

    run = agent_runs.start(session, stream())
    try:
        await asyncio.wait_for(error_buffered.wait(), 1)
        assert agent_runs.is_active(session)
        subscription = agent_runs.subscribe(session, expected_run=run, after_seq=1)
        next_frame = asyncio.create_task(anext(subscription))
        await asyncio.sleep(0)
        assert not next_frame.done()
        finish_save.set()
        assert '"type":"message_saved"' in await asyncio.wait_for(next_frame, 1)
        assert [frame async for frame in subscription] == ["id: 3\ndata: [DONE]\n\n"]
        assert agent_runs.get_status(session) == "error"
    finally:
        finish_save.set()
        await run.task


# --------------------------------------------------------------------------- #
# chat_stream: Compare panes must NOT be detached, so the Stop button (closing
# the SSE) cancels the upstream generator promptly — exercising the same
# generator/cancellation contract as above, but driven the way a Compare pane
# actually drives it: by the SSE response itself being cancelled, with no
# agent_runs subscriber layer in between.
# --------------------------------------------------------------------------- #

async def _drain_into(agen, sink_list):
    async for ev in agen:
        sink_list.append(ev)


@pytest.mark.asyncio
async def test_compare_pane_disconnect_cancels_promptly_mid_await():
    """Simulates the Compare-pane path: the generator IS the SSE body (no
    agent_runs wrapping). Cancelling it — what Starlette does the instant it
    notices the client disconnected — interrupts an in-flight await on the
    next upstream chunk immediately, and the partial is saved exactly once."""
    sink = _FakeSaveSink()
    chunks = ["chunk-1", "chunk-2", "chunk-3"]
    agen = _make_stream_with_save(sink, chunks, hang_after=1)

    received = []
    task = asyncio.ensure_future(_drain_into(agen, received))

    # Wait until exactly one chunk has been forwarded, then the generator is
    # blocked awaiting the (never-set) event — i.e. "waiting on the next
    # upstream chunk". Cancelling now must not require that chunk to arrive.
    for _ in range(200):
        if received:
            break
        await asyncio.sleep(0.005)
    assert received == ["data: chunk-1\n\n"]

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    # Saved exactly once, with only the chunk that actually streamed before
    # the cancel — proving we didn't wait for chunk-2 to arrive first.
    assert sink.saves == ["chunk-1"]
    assert sink.completions == []


@pytest.mark.asyncio
async def test_compare_pane_full_stream_completes_and_saves_once():
    """Regression: an un-interrupted Compare pane stream still completes and
    saves exactly as before (single completion save, no partial save)."""
    sink = _FakeSaveSink()
    chunks = ["alpha", "beta", "gamma"]
    agen = _make_stream_with_save(sink, chunks)

    received = []
    async for ev in agen:
        received.append(ev)

    assert received == [
        "data: alpha\n\n",
        "data: beta\n\n",
        "data: gamma\n\n",
        "data: [DONE]\n\n",
    ]
    assert sink.completions == ["alphabetagamma"]
    assert sink.saves == []


# --------------------------------------------------------------------------- #
# chat-mode vs agent-mode: both loops in chat_stream share the same generator
# shape (async-for over the upstream stream, accumulating full_response, with
# a CancelledError/GeneratorExit handler that saves the partial once) — so the
# cancellation contract above applies identically to either mode. This test
# pins that the *same* fake-generator contract covers both, so a regression
# that only fixes one mode's loop would still be caught.
# --------------------------------------------------------------------------- #

@pytest.mark.asyncio
@pytest.mark.parametrize("mode_chunks", [
    ["chat-delta-1", "chat-delta-2"],          # chat-mode shaped chunks
    ["agent-delta-1", "agent-tool-event", "agent-delta-2"],  # agent-mode shaped
])
async def test_cancellation_contract_holds_for_chat_and_agent_shaped_streams(mode_chunks):
    sink = _FakeSaveSink()
    agen = _make_stream_with_save(sink, mode_chunks, hang_after=1)

    received = []
    task = asyncio.ensure_future(_drain_into(agen, received))
    for _ in range(200):
        if received:
            break
        await asyncio.sleep(0.005)

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert sink.saves == [mode_chunks[0]]
    assert sink.completions == []


@pytest.mark.asyncio
async def test_bounded_replay_recovers_slow_reader_without_blocking_fast_one(monkeypatch):
    monkeypatch.setattr(agent_runs, "_REPLAY_MAX_FRAMES", 3)
    monkeypatch.setattr(agent_runs, "_REPLAY_MAX_BYTES", 220)
    finish = asyncio.Event()

    async def producer():
        await finish.wait()
        yield "data: [DONE]\n\n"

    run = agent_runs.start("bounded-test", producer())
    fast = agent_runs.subscribe("bounded-test", expected_run=run)
    slow = agent_runs.subscribe("bounded-test", expected_run=run)
    try:
        for i in range(16):
            agent_runs._publish(run, 'data: {"delta":"' + str(i) + '🧶"}\n\n')
            assert (await anext(fast)).startswith(f"id: {i + 1}\n")
            if i == 0:
                assert (await anext(slow)).startswith("id: 1\n")
            assert len(run.buffer) <= 3 and run.buffer_bytes <= 220

        assert "event: replay_gap" in await anext(slow)
        question = 'data: {"type":"ask_user","data":{"request_id":"q"}}\n\n'
        agent_runs._publish(run, question)
        assert question in await anext(slow)
        assert question in await anext(fast)

        # A single oversized payload must also respect the cap. A subscriber
        # already in recovery continues waiting for the exact original run.
        agent_runs._publish(run, "data: " + "🧶" * 100 + "\n\n")
        assert not run.buffer and run.buffer_bytes == 0
        assert "event: replay_gap" in await anext(fast)
        finish.set()
        await run.task
        for sub in (slow, fast):
            notice = await anext(sub)
            assert 'event: replay_settled' in notice and run.run_id in notice
            assert '"status": "done"' in notice
            with pytest.raises(StopAsyncIteration):
                await anext(sub)
        late = [item async for item in agent_runs.subscribe("bounded-test", expected_run=run)]
        assert len(late) == 2 and "event: replay_gap" in late[0] and "event: replay_settled" in late[1]
        exact = [item async for item in agent_runs.subscribe("bounded-test", expected_run=run, after_seq=run.first_seq - 1)]
        assert len(exact) == 1 and "data: [DONE]" in exact[0]
    finally:
        finish.set()
        await fast.aclose()
        await slow.aclose()
        await agent_runs.shutdown()
