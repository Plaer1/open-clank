"""Tool cards must pair start/finish by tool-call id across the whole stream.

Live failure 2026-07-17 (mimo agent lane): the UI tracked only ONE
`currentToolBubble`; mimo runs tool calls in parallel and interleaves text
(agent_step nulls the slot), so completions closed the wrong card — or none —
and every stranded card kept its 50ms/100ms animation intervals running until
the tab crawled and the user had to refresh (killing the stream). The bridge
now stamps every tool event with the ACP toolCallId plus an exit_code the UI
understands, and the UI resolves cards through an id-keyed map with a
stream-end sweep for stragglers.
"""
import json
from pathlib import Path

import pytest

from src.openclank.acp_bridge import ACPBridge, _TurnState

_REPO = Path(__file__).resolve().parent.parent


class _Client:
    def register_callback(self, *_args):
        pass

    def on_session_update(self, *_args):
        pass


@pytest.fixture
def bridge(tmp_path):
    return ACPBridge(_Client(), str(tmp_path), owner="alice")


def _events(sses):
    return [json.loads(s[len("data: "):]) for s in sses]


def test_parallel_calls_complete_by_id_with_exit_codes(bridge):
    state = _TurnState()
    sses = []
    sses += bridge._process_update(
        "ses", {"sessionUpdate": "tool_call", "toolCallId": "a", "title": "read", "status": "pending"}, state)
    sses += bridge._process_update(
        "ses", {"sessionUpdate": "tool_call", "toolCallId": "b", "title": "grep", "status": "pending"}, state)
    # Completions arrive out of order and WITHOUT titles — the update often
    # omits them; the card must keep the name the tool_call carried.
    sses += bridge._process_update(
        "ses", {"sessionUpdate": "tool_call_update", "toolCallId": "b", "status": "failed"}, state)
    sses += bridge._process_update(
        "ses", {"sessionUpdate": "tool_call_update", "toolCallId": "a", "status": "completed"}, state)

    events = _events(sses)
    starts = [e for e in events if e["type"] == "tool_start"]
    outputs = [e for e in events if e["type"] == "tool_output"]
    assert [(e["id"], e["tool"]) for e in starts] == [("a", "read"), ("b", "grep")]
    by_id = {e["id"]: e for e in outputs}
    assert by_id["a"]["exit_code"] == 0 and by_id["a"]["tool"] == "read"
    assert by_id["b"]["exit_code"] == 1 and by_id["b"]["tool"] == "grep"


def test_progress_events_carry_id_but_no_exit_code(bridge):
    state = _TurnState()
    bridge._process_update(
        "ses", {"sessionUpdate": "tool_call", "toolCallId": "a", "title": "bash", "status": "pending"}, state)
    sses = bridge._process_update(
        "ses", {"sessionUpdate": "tool_call_update", "toolCallId": "a", "status": "in_progress"}, state)
    (event,) = _events(sses)
    assert event["type"] == "tool_progress"
    assert event["id"] == "a"
    assert "exit_code" not in event


def test_update_without_prior_call_synthesizes_a_start(bridge):
    state = _TurnState()
    sses = bridge._process_update(
        "ses",
        {"sessionUpdate": "tool_call_update", "toolCallId": "ghost", "title": "write", "status": "completed"},
        state,
    )
    events = _events(sses)
    assert [e["type"] for e in events] == ["tool_start", "tool_output"]
    assert all(e["id"] == "ghost" for e in events)
    # And the id is now known, so a duplicate start is not emitted later.
    again = _events(bridge._process_update(
        "ses", {"sessionUpdate": "tool_call", "toolCallId": "ghost", "title": "write", "status": "pending"}, state))
    assert again == []


def test_acp_stdout_limit_sized_for_tool_traffic():
    """A single ACP tool result embeds whole file contents; asyncio's default
    64 KiB readline limit raised LimitOverrunError mid-turn and took the whole
    mimo worker down (live failure 2026-07-18: "Separator is found, but chunk
    is longer than limit" → Error 500). The spawn must size the stdout buffer
    for real tool traffic."""
    import inspect

    from src.openclank import mimo_supervisor as ms

    assert ms.ACP_STDOUT_LIMIT >= 8 * 1024 * 1024
    source = inspect.getsource(ms)
    assert '"limit": ACP_STDOUT_LIMIT' in source, (
        "create_subprocess_exec spawn options must carry the enlarged limit"
    )


def test_chat_js_pairs_tool_cards_by_id():
    chat = (_REPO / "static" / "js" / "chat.js").read_text(encoding="utf-8")
    # tool_start registers the card under its id.
    assert "if (json.id) toolNodesById[json.id] = node;" in chat
    # progress + output resolve THIS call's card, not the newest one.
    assert chat.count("(json.id && toolNodesById[json.id]) || currentToolBubble") == 2
    # completion releases the map entry.
    assert "if (json.id) delete toolNodesById[json.id];" in chat


def test_resume_reader_shows_live_tool_activity():
    """Re-attaching to a detached run (page refresh) must not be a blind
    spinner while the agent is mid-tool-phase — that reads as a dead turn
    even though the run is alive server-side and saves on completion."""
    chat = (_REPO / "static" / "js" / "chat.js").read_text(encoding="utf-8")
    resume_at = chat.index("export async function resumeStream")
    reader = chat[resume_at:chat.index("export function checkBackgroundStream", resume_at)]
    assert "resume-tool-feed" in reader
    assert "data-tool-id" in reader and "CSS.escape(json.id)" in reader, (
        "feed rows pair completions by tool-call id, same as live cards"
    )
    assert "setInterval" not in reader, "the feed must not leak timers"


def test_resume_reader_claims_session_before_network_await():
    """Concurrent refresh/session hooks must attach at most one SSE reader."""
    chat = (_REPO / "static" / "js" / "chat.js").read_text(encoding="utf-8")
    resume_at = chat.index("export async function resumeStream")
    reader = chat[resume_at:chat.index("export function checkBackgroundStream", resume_at)]
    guard_at = reader.index("if (hasActiveStream(sessionId)) return false;")
    claim_at = reader.index("_resumingStreams.set(sessionId, '');", guard_at)
    fetch_at = reader.index("await fetch(`${API_BASE}/api/chat/resume/${encodeURIComponent(sessionId)}`", claim_at)
    assert guard_at < claim_at < fetch_at, (
        "resumeStream must claim the session synchronously before its first await"
    )
    assert reader.count("_resumingStreams.set(sessionId, '');") == 1
    assert "_resumingStreams.delete(sessionId);" in reader


def test_stop_abort_paths_do_not_duplicate_cancelled_markers_or_rows():
    """The click handler and aborted fetch catch may both process one Stop."""
    chat = (_REPO / "static" / "js" / "chat.js").read_text(encoding="utf-8")
    assert "holder.dataset.cancelledByUser === 'true'" in chat
    assert "holder.dataset.cancelledByUser = 'true';" in chat
    assert "!holder.querySelector('.stopped-indicator')" in chat


def test_resume_reader_surfaces_interactive_events_like_live_stream():
    """Page-refresh replay must restore the same question and permission cards
    that the foreground reader renders when their SSE events arrive live."""
    chat = (_REPO / "static" / "js" / "chat.js").read_text(encoding="utf-8")
    resume_at = chat.index("export async function resumeStream")
    reader = chat[resume_at:chat.index("export function checkBackgroundStream", resume_at)]
    ask_at = reader.index("json.type === 'ask_user'")
    permission_at = reader.index("json.type === 'permission_request'", ask_at)
    tool_at = reader.index("json.type === 'tool_start'", permission_at)
    ask = reader[ask_at:permission_at]
    permission = reader[permission_at:tool_at]

    assert "_storeSessionState('question', sessionId, question)" in ask
    assert "spinner.destroy()" in ask
    assert "chatRenderer.renderAskUserCard(json.data || {})" in ask
    assert "_storeSessionState('permission', sessionId, json.data || {})" in permission
    assert "spinner.destroy()" in permission
    assert "chatRenderer.renderPermissionCard(json.data || {}, sessionId)" in permission


def test_destructive_permission_card_shows_exact_working_directory():
    renderer = (_REPO / "static" / "js" / "chatRenderer.js").read_text(
        encoding="utf-8"
    )
    assert "Working directory: ${d.workdir}" in renderer
    assert "white-space:pre-wrap" in renderer


def test_chat_js_sweeps_stranded_running_cards_at_stream_end():
    chat = (_REPO / "static" / "js" / "chat.js").read_text(encoding="utf-8")
    finally_at = chat.index("} finally {", chat.index("agent-thread-node running"))
    sweep_at = chat.index("document.querySelectorAll('.agent-thread-node.running').forEach((n)", finally_at)
    assert finally_at < sweep_at
    sweep = chat[sweep_at:sweep_at + 1800]
    assert ".agent-thread-node.running" in sweep, "stream end sweeps stragglers"
    assert "clearInterval(n._waveInterval)" in sweep
    assert "clearInterval(n._elapsedTicker)" in sweep
    assert "interrupted" in sweep
