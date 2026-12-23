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
    evaluate_review,
    permission_mode_for_owner,
    review_preference,
    validate_review_preference,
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


def test_review_default_requires_an_explicit_fresh_account_marker(prefs_file, tmp_path, monkeypatch):
    import json

    auth = tmp_path / "auth.json"
    auth.write_text(json.dumps({"users": {
        "fresh": {"account_id": "fresh-id", "is_admin": True, "review_preference_version": 1},
        "existing": {"account_id": "existing-id", "is_admin": True},
    }}))
    monkeypatch.setenv("OPEN_CLANK_AUTHORITY_AUTH_PATH", str(auth))
    assert evaluate_review("fresh", "file_read", legacy_prompt=True).action == "allow"
    assert evaluate_review("existing", "file_read", legacy_prompt=True).action == "scoped"
    _set_mode("fresh", "manual")
    assert evaluate_review("fresh", "file_read", legacy_prompt=True).action == "scoped"
    assert review_preference({"permission_mode": "manual"}, fresh_eligible=True)["profile"] == "legacy"


def test_review_preferences_choose_strictest_effect_and_fail_closed_unattended(prefs_file):
    prefs_routes._save_for_user_unlocked("alice", {"permission_mode": "yolo", "permission_review": {
        "version": 1,
        "profile": "routine",
        "overrides": {"file_delete": "deny", "file_edit": "ask"},
    }})
    assert evaluate_review("alice", ("file_list", "file_delete"), legacy_prompt=False).action == "deny"
    assert evaluate_review("alice", ("file_list", "file_edit"), legacy_prompt=False).choices("workspace") == ("once", "reject")
    assert evaluate_review("alice", "file_list", legacy_prompt=False).action == "allow"
    assert evaluate_review("alice", "shell_execute", legacy_prompt=False, fail_on_interaction=True).action == "deny"
    prefs_file.write_text("corrupt")
    assert evaluate_review("alice", "shell_execute", legacy_prompt=True).action == "scoped"


def test_review_import_rejects_unsafe_allow():
    with pytest.raises(ValueError, match="separate authority"):
        validate_review_preference({"version": 1, "profile": "routine", "overrides": {"elevation": "allow"}})


@pytest.mark.asyncio
async def test_api_token_changes_obey_review_and_account_scope(tmp_path, monkeypatch):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from core import database
    from src import permission_mode
    from src.agent_tools.admin_tools import do_manage_tokens

    engine = create_engine(f"sqlite:///{tmp_path / 'tokens.sqlite3'}")
    database.ApiToken.__table__.create(engine)
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    overrides = {"credential_change": "deny"}
    monkeypatch.setattr(permission_mode, "_load_review", lambda owner: (
        {"profile": "routine", "overrides": overrides if owner == "alice" else {}}, "manual",
    ))
    with sessions.begin() as db:
        for identifier, owner, kind in (("mine", "alice", "api"), ("foreign", "bob", "api"),
                                        ("device", "alice", "tui")):
            db.add(database.ApiToken(id=identifier, owner=owner, name=identifier,
                                      token_hash="fixture-hash", token_prefix="fixture", client_kind=kind))
    assert (await do_manage_tokens('{"action":"create"}', owner="alice"))["blocked"]
    assert (await do_manage_tokens('{"action":"delete","token_id":"mine"}', owner="alice"))["blocked"]
    assert [token["id"] for token in (await do_manage_tokens('{"action":"list"}', owner="alice"))["tokens"]] == ["mine"]
    overrides.clear()
    assert (await do_manage_tokens('{"action":"delete","token_id":"mine"}', owner="alice"))["blocked"]
    for identifier in ("foreign", "device", "mine"):
        token = permission_mode.HOST_REVIEW.set(("credential_change", "alice", "delete", identifier, None))
        try:
            assert (await do_manage_tokens('{"action":"create"}', owner="alice"))["blocked"]
            result = await do_manage_tokens('{"action":"delete","token_id":"' + identifier + '"}', owner="alice")
            assert result["exit_code"] == (0 if identifier == "mine" else 1)
        finally:
            permission_mode.HOST_REVIEW.reset(token)


def test_strict_shell_approval_is_exact_once_and_rechecked(prefs_file, tmp_path):
    from src import shell_policy

    strict = {"version": 1, "profile": "strict", "overrides": {}}
    prefs_routes._save_for_user_unlocked("alice", {"permission_review": strict})
    context = _shell_ctx("alice", str(tmp_path))

    async def respond(event):
        request = event["data"]
        assert request["options"] == ["once", "reject"]
        assert request["detail"]["effects"]
        identity = {"owner": "alice", "session_id": context["session_id"]}
        resolve = shell_policy.resolve_shell_approval
        assert not resolve(request["request_id"], "always", **identity)
        assert resolve(request["request_id"], "once", **identity)
        assert not resolve(request["request_id"], "once", **identity)
        strict["overrides"]["shell_execute"] = "deny"
        prefs_routes._save_for_user_unlocked("alice", {"permission_review": strict})

    context["progress_cb"] = respond
    with pytest.raises(shell_policy.ShellApprovalError, match="Blocked by your review settings"):
        asyncio.run(shell_policy.require_shell_approval("echo test", ctx=context, cwd=str(tmp_path), containment="none"))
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
