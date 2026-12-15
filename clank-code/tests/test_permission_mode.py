"""Permission mode (manual / yolo / auto) — QOL-pass slice 5.

Pins: pref parsing fails closed to manual; yolo/auto auto-approve the shell
and file approval lanes with once semantics (no durable grant, no UI wait);
interactive clarification is available across modes.
"""

import asyncio

import pytest

import routes.prefs_routes as prefs_routes
from src.permission_mode import (
    auto_approves,
    permission_mode_for_owner,
)


@pytest.fixture
def prefs_file(tmp_path, monkeypatch):
    path = tmp_path / "user_prefs.json"
    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(path))
    return path


def _set_mode(owner, mode):
    prefs_routes._save_for_user(owner, {"permission_mode": mode})


# ── pref parsing ──


def test_default_is_manual(prefs_file):
    assert permission_mode_for_owner("alice") == "manual"
    assert permission_mode_for_owner("") == "manual"
    assert permission_mode_for_owner(None) == "manual"


def test_mode_roundtrip(prefs_file):
    _set_mode("alice", "yolo")
    assert permission_mode_for_owner("alice") == "yolo"
    assert auto_approves("alice") is True
    _set_mode("alice", "auto")
    assert auto_approves("alice") is True
    _set_mode("bob", "manual")
    assert auto_approves("bob") is False
    # Modes are per-owner.
    assert permission_mode_for_owner("alice") == "auto"
    assert permission_mode_for_owner("bob") == "manual"


def test_garbage_value_fails_closed(prefs_file):
    _set_mode("alice", "anything-goes")
    assert permission_mode_for_owner("alice") == "manual"
    assert auto_approves("alice") is False


# ── shell lane ──


def _shell_ctx(owner, workspace):
    return {"session_id": "chat-a", "owner": owner, "workspace": workspace}


def test_yolo_auto_approves_destructive_shell(prefs_file, tmp_path):
    from src import shell_policy

    workspace = tmp_path / "ws"
    workspace.mkdir()
    _set_mode("alice", "yolo")

    binding = asyncio.run(
        shell_policy.require_shell_approval(
            "rm stale.txt",
            ctx=_shell_ctx("alice", str(workspace)),
            cwd=str(workspace),
            containment="none",
            network="enabled",
        )
    )
    assert binding  # approved without any progress_cb or durable grant


def test_manual_shell_still_requires_interactive(prefs_file, tmp_path):
    from src import shell_policy

    workspace = tmp_path / "ws"
    workspace.mkdir()
    _set_mode("alice", "manual")

    with pytest.raises(shell_policy.ShellApprovalError, match="interactive approval"):
        asyncio.run(
            shell_policy.require_shell_approval(
                "rm stale.txt",
                ctx=_shell_ctx("alice", str(workspace)),
                cwd=str(workspace),
                containment="none",
                network="enabled",
            )
        )


def test_yolo_writes_no_durable_grant(prefs_file, tmp_path, monkeypatch):
    from src import shell_policy

    workspace = tmp_path / "ws"
    workspace.mkdir()
    _set_mode("alice", "yolo")
    ctx = _shell_ctx("alice", str(workspace))

    from unittest.mock import Mock
    from src.openclank import operation_approvals

    record = Mock()
    monkeypatch.setattr(operation_approvals, "record_operation_approval", record)
    assert asyncio.run(
        shell_policy.require_shell_approval(
            "rm stale.txt", ctx=ctx, cwd=str(workspace),
            containment="none", network="enabled",
        )
    )
    record.assert_not_called()


# ── file-mutation lane ──


def test_auto_approves_file_mutation(prefs_file, tmp_path):
    from src.agent_tools.filesystem_tools import _require_file_approval

    workspace = tmp_path / "ws"
    workspace.mkdir()
    _set_mode("alice", "auto")

    binding = asyncio.run(
        _require_file_approval(
            "move",
            ctx=_shell_ctx("alice", str(workspace)),
            owner="alice",
            workspace=str(workspace),
            source=str(workspace / "a.txt"),
            destination=str(workspace / "b.txt"),
        )
    )
    assert binding


def test_manual_file_mutation_requires_interactive(prefs_file, tmp_path):
    from src.agent_tools.filesystem_tools import _require_file_approval

    workspace = tmp_path / "ws"
    workspace.mkdir()
    _set_mode("alice", "manual")

    with pytest.raises(PermissionError, match="interactive approval"):
        asyncio.run(
            _require_file_approval(
                "move",
                ctx=_shell_ctx("alice", str(workspace)),
                owner="alice",
                workspace=str(workspace),
                source=str(workspace / "a.txt"),
            )
        )


# ── question channels ──


@pytest.mark.parametrize("mode", ["manual", "yolo", "auto"])
def test_interactive_question_channels_deliver_real_answers(prefs_file, mode):
    from src.agent_tools.interaction_tools import AskUserTool
    from src.openclank.acp_bridge import QuestionHandler

    _set_mode("alice", mode)
    context = {"owner": "alice", "odysseus_session_id": "chat-a", "incognito": True}
    content = '{"question": "Which one?", "options": ["A", "B"]}'
    _, result = asyncio.run(AskUserTool().execute(content, context))
    assert result["ask_user"]["question"] == "Which one?"

    handler = QuestionHandler()
    handler.set_context_resolver(lambda _: context)

    async def answer(req):
        assert handler.resolve(req.request_id, owner="alice", session_id="chat-a", answers=[["B"]])

    handler.on_request(answer)
    params = {"sessionId": "native-a", "requestId": "req-1", "questions": [result["ask_user"]]}
    assert asyncio.run(handler.handle(params)) == {"answers": [["B"]]}
    assert not handler.pending_requests

    context["interaction_policy"] = "fail_on_interaction"
    assert asyncio.run(handler.handle(params)) == {"rejected": True}
    _, unavailable = asyncio.run(AskUserTool().execute(content, context))
    assert unavailable["exit_code"] == 1
    assert "ask_user" not in unavailable


def test_manual_acp_permission_still_waits_for_ui(prefs_file):
    from src.openclank.acp_bridge import PermissionHandler

    _set_mode("alice", "manual")
    handler = PermissionHandler()
    handler.set_context_resolver(
        lambda _sid: {"owner": "alice", "odysseus_session_id": "chat-a", "is_admin": True}
    )
    # No UI callback registered: manual mode must reject (not auto-approve).
    out = asyncio.run(
        handler.handle(
            {
                "sessionId": "mimo_sess_1",
                "toolCall": {"toolCallId": "tc1", "title": "bash", "rawInput": {}},
                "options": [{"optionId": "once", "kind": "allow_once"}],
            }
        )
    )
    assert out == {"outcome": {"outcome": "selected", "optionId": "reject"}}


def test_yolo_acp_permission_auto_approves_once(prefs_file):
    from src.openclank.acp_bridge import PermissionHandler

    _set_mode("alice", "yolo")
    handler = PermissionHandler()
    handler.set_context_resolver(
        lambda _sid: {"owner": "alice", "odysseus_session_id": "chat-a", "is_admin": True}
    )
    out = asyncio.run(
        handler.handle(
            {
                "sessionId": "mimo_sess_1",
                "toolCall": {"toolCallId": "tc1", "title": "bash", "rawInput": {}},
                "options": [{"optionId": "once", "kind": "allow_once"}],
            }
        )
    )
    assert out == {"outcome": {"outcome": "selected", "optionId": "once"}}


def test_yolo_never_overrides_non_admin_reject(prefs_file):
    from src.openclank.acp_bridge import PermissionHandler

    _set_mode("bob", "yolo")
    handler = PermissionHandler()
    handler.set_context_resolver(
        lambda _sid: {"owner": "bob", "odysseus_session_id": "chat-b", "is_admin": False}
    )
    out = asyncio.run(
        handler.handle(
            {
                "sessionId": "mimo_sess_2",
                "toolCall": {"toolCallId": "tc1", "title": "bash", "rawInput": {}},
                "options": [{"optionId": "once", "kind": "allow_once"}],
            }
        )
    )
    assert out == {"outcome": {"outcome": "selected", "optionId": "reject"}}
