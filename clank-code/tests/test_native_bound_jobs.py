import json
from types import SimpleNamespace

import pytest

from src import bg_jobs
from src.agent_tools import bg_job_tools
from src.openclank import native_turn_state


def route():
    return SimpleNamespace(model_route_id="route", provider_grant_id=None, connection_id="conn",
                           provider_model_id="model")


def identity():
    return dict(sessionID="engine", rootOperationID="root", actorID="main",
                executionRevision=1, innerTurnID="root", toolCallID="call")


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", [None, "status_only"])
async def test_native_tool_registers_closed_default_or_explicit_mode(tmp_path, monkeypatch, mode):
    from src import shell_policy

    monkeypatch.setattr(bg_jobs, "_STORE", tmp_path / "jobs.json")
    monkeypatch.setattr(native_turn_state, "native_bound_completion_source", lambda **kwargs: "engine")
    monkeypatch.setattr(shell_policy, "contained_argv", lambda *a, **kw: ([], "none"))

    async def approve(*args, ctx, **kwargs):
        assert ctx["approval_account_id"] == "account" and await ctx["approval_current"]()
        return "approved"

    monkeypatch.setattr(shell_policy, "require_shell_approval", approve)
    launched = []

    def launch(command, **kwargs):
        assert kwargs["approval_binding"] == "approved"
        row = kwargs["bound_reservation"]
        launched.append(row["id"])
        return row

    monkeypatch.setattr(bg_jobs, "launch", launch)
    context = dict(owner="alice", session_id="chat", workspace=str(tmp_path), authority_workspace_id="work")
    native = await bg_job_tools.native_job_source(
        owner="alice", account="account", chat="chat", workspace=str(tmp_path), workspace_id="work",
        identity=identity(), model_route=route(),
    )
    token = bg_job_tools.NATIVE_JOB_SOURCE.set((lambda: True, *native))
    try:
        args = {"action": "start", "command": "true", **({"watch_mode": mode} if mode else {})}
        result = await bg_job_tools.ManageBgJobsTool().execute(json.dumps(args), context)
    finally:
        bg_job_tools.NATIVE_JOB_SOURCE.reset(token)
    assert result["exit_code"] == 0
    assert result["session"]["watchMode"] == (mode or "continue")
    assert "without polling" in result["output"]
    assert len(launched) == 1
    row = bg_jobs.bound_followup_snapshot(launched[0], owner="alice", account_id="account")
    assert row["watch"]["scope"]["runtime"] == "native"


@pytest.mark.asyncio
async def test_managed_native_bash_marker_calls_bound_launch_not_foreground(tmp_path, monkeypatch):
    from src.agent_tools.subprocess_tools import BashTool
    from src.openclank import history_capture
    from src.openclank.native_agent_intercepts import NativeAgentIntercepts

    async def forbidden(*args, **kwargs):
        pytest.fail("foreground BashTool handled an explicit background marker")

    async def manage(self, content, ctx):
        check, source, scope = bg_job_tools.NATIVE_JOB_SOURCE.get()
        assert await check()
        assert source["message_id"] == "assistant-message" and source["tool_call_id"] == "bash-call"
        assert scope["runtime"] == "native"
        assert json.loads(content)["action"] == "start"
        return {"exit_code": 0}

    monkeypatch.setattr(BashTool, "execute", forbidden)
    monkeypatch.setattr(bg_job_tools.ManageBgJobsTool, "execute", manage)
    monkeypatch.setattr(native_turn_state, "native_bound_completion_source", lambda **kwargs: "engine")
    monkeypatch.setattr(history_capture, "trusted_tool_context", lambda **kwargs: None)
    auth = SimpleNamespace(get_privileges=lambda owner: {"can_use_bash": True})
    intercepts = NativeAgentIntercepts(None, auth, None, "alice", "account", "chat", str(tmp_path), "work",
                                      background_route=route())

    async def current():
        return True

    assert await intercepts._bash({"command": "#!bg\ntrue"}, identity(), current, str(tmp_path),
                                  "assistant-message", "bash-call") == {"exit_code": 0}


def test_completion_source_requires_original_native_account_and_positive_terminal(tmp_path, monkeypatch):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from core import database

    engine = create_engine(f"sqlite:///{tmp_path / 'source.db'}")
    database.Session.__table__.create(engine)
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    binding = dict(workspace_id="work", workspace_directory="/workspace", engine_session_id="ses_fixture")
    receipt = dict(state="submitted", account_id="account", workspace_id="work", engine_session_id="ses_fixture")

    def save_scope(receipt):
        with sessions.begin() as db:
            row = db.get(database.Session, "chat")
            if row is None:
                row = database.Session(id="chat", owner="alice", workspace_id="work", archived=False,
                                       name="Fixture", endpoint_url="", model="model")
                db.add(row)
            row.mimo_state = {"native_text_v1": {"binding": binding, "turns": {"root": receipt}}}

    scope = dict(owner="alice", account="account", chat="chat", workspace_id="work", workspace="/workspace", root="root")
    save_scope(receipt)
    try:
        lookup = native_turn_state.native_bound_completion_source
        assert lookup(**scope, terminal=False) == "ses_fixture"
        assert lookup(**scope) is None
        save_scope({**receipt, "state": "terminal_observed", "terminal": {"status": "stopped"}})
        assert lookup(**scope) is None
        save_scope({**receipt, "state": "terminal_observed", "terminal": {"status": "completed"}})
        assert lookup(**scope) == "ses_fixture"
        assert lookup(**{**scope, "account": "another-account"}) is None
        assert lookup(**{**scope, "workspace": "/another-workspace"}) is None
    finally:
        engine.dispose()
