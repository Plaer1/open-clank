"""Test the managed elevation path with a disposable sudo stand-in."""

import asyncio
import os
import time
from pathlib import Path

import pytest

from src import bg_jobs, shell_policy


@pytest.mark.parametrize(("command", "shell"), [
    ("sudo -n true", "/bin/bash"),
    ("runas.exe /user:Administrator cmd", "cmd.exe"),
    ("Start-Process cmd.exe -Verb RunAs", "powershell.exe"),
])
def test_elevation_approval_is_once_and_never_requests_password(tmp_path, monkeypatch, command, shell):
    monkeypatch.setattr("src.constants.DATA_DIR", str(tmp_path / "data"))
    prefer_yolo = {"version": 1, "profile": "legacy", "overrides": {}}
    monkeypatch.setattr("src.permission_mode._load_review", lambda owner: (prefer_yolo, "yolo"))
    events = []

    async def scenario():
        async def progress(event):
            events.append(event)
            assert event["type"] == "permission_request"
            payload = event["data"]
            assert payload["options"] == ["once", "reject"]
            assert shell_policy.resolve_shell_approval(
                payload["request_id"], "once", owner="alice", session_id="chat-a",
            )

        return await shell_policy.require_shell_approval(
            command,
            ctx={"owner": "alice", "session_id": "chat-a", "progress_cb": progress},
            cwd=str(tmp_path), containment="platform-default", shell=shell,
        )

    assert asyncio.run(scenario())
    assert len(events) == 1


@pytest.mark.skipif(os.name == "nt", reason="The disposable sudo stand-in is a POSIX executable")
def test_approved_background_command_keeps_argv_and_discards_old_credential_env(tmp_path, monkeypatch):
    directory = tmp_path / "bin"
    directory.mkdir()
    fake_sudo = directory / "sudo"
    fake_sudo.write_text(
        '#!/bin/sh\nprintf "%s|%s|%s\\n" "$*" "${SUDO_ASKPASS-unset}" "${OPEN_CLANK_SUDO_SECRET-unset}"\n'
    )
    fake_sudo.chmod(0o700)
    monkeypatch.setenv("PATH", f"{directory}{os.pathsep}{os.environ.get('PATH', os.defpath)}")
    monkeypatch.setenv("OPEN_CLANK_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr("src.constants.DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("OPEN_CLANK_SHELL_SANDBOX", "off")
    monkeypatch.setenv("OPEN_CLANK_SUDO_SECRET", "disposable-test-value")
    monkeypatch.setenv("SUDO_ASKPASS", str(tmp_path / "nonexistent-helper"))
    jobs = tmp_path / "data" / "bg_jobs"
    monkeypatch.setattr(bg_jobs, "_STORE", tmp_path / "data" / "bg_jobs.json")
    monkeypatch.setattr(bg_jobs, "_JOBS_DIR", jobs)
    monkeypatch.setattr(bg_jobs, "_EXECUTION_GATE", jobs / ".execution-gate.lock")
    review = {"version": 1, "profile": "routine", "overrides": {}}
    monkeypatch.setattr("src.permission_mode._load_review", lambda owner: (review, "manual"))
    workspace = str(tmp_path)
    command = "sudo -n true"
    _, containment = shell_policy.contained_argv(
        ["bash", "-c", "true"], workspace=workspace, cwd=workspace,
    )
    binding = shell_policy.shell_approval_binding(
        command, cwd=workspace, containment=containment,
        network="enabled", workspace=workspace,
    )
    worker_environments = []
    real_popen = bg_jobs.subprocess.Popen

    def start_worker(*args, **kwargs):
        worker_environments.append(kwargs["env"])
        return real_popen(*args, **kwargs)

    monkeypatch.setattr(bg_jobs.subprocess, "Popen", start_worker)
    record = bg_jobs.launch(
        command, session_id="chat-a", owner="alice", workspace=workspace,
        cwd=workspace, approval_binding=binding,
    )
    deadline = time.monotonic() + 15
    current = record
    while time.monotonic() < deadline and current["status"] == "running":
        time.sleep(0.05)
        current = bg_jobs.refresh()[record["id"]]
    assert current["status"] == "done"
    assert worker_environments
    for env in worker_environments:
        assert "SUDO_ASKPASS" not in env
        assert "OPEN_CLANK_SUDO_SECRET" not in env
    assert Path(record["log_path"]).read_text(encoding="utf-8").strip() == "-n true|unset|unset"


@pytest.mark.parametrize("cmd", ["sudo -S id", "sudo id; id", "sudo ./local", "sudo sudo id",
                                 "sudo id | cat", "sudo id > result", "sudo id $(whoami)"])
def test_dialog_refuses_shell_operators_and_untrusted_programs(cmd):
    from src.openclank.os_authorization import dialog_argv
    with pytest.raises(shell_policy.ShellApprovalError):
        dialog_argv(cmd, "/tmp")


def test_admin_review_keeps_file_and_remote_denies():
    for command, denied in [("sudo rm test", "file_delete"), ("sudo git push", "git_remote")]:
        decision = shell_policy.shell_execution_review(
            "admin", shell_policy.classify_shell_command(command),
            preferences=({"profile": "routine", "overrides": {denied: "deny"}}, "manual"))
        assert decision.action == "deny"


@pytest.mark.asyncio
@pytest.mark.skipif(not Path("/usr/bin/id").exists(), reason="needs a POSIX host")
async def test_dialog_rechecks_approval_and_never_uses_jobs(tmp_path, monkeypatch):
    from src.agent_tools.subprocess_tools import BashTool
    from src.openclank import os_authorization
    from unittest.mock import AsyncMock
    monkeypatch.setattr("src.tool_execution.agent_cwd", lambda: str(tmp_path))
    monkeypatch.setattr("src.constants.DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("OPEN_CLANK_SHELL_SANDBOX", "off")
    monkeypatch.setattr("src.permission_mode._load_review", lambda _: ({"profile":"legacy","overrides":{}}, "yolo"))
    proc = AsyncMock(returncode=0)
    proc.stdout.read.side_effect = [b"0\n", b""]
    proc.wait.return_value = 0
    launch = AsyncMock(return_value=proc)
    monkeypatch.setattr(os_authorization.asyncio, "create_subprocess_exec", launch)
    prompts = []

    async def progress(event):
        card = event["data"]
        prompts.append(card)
        assert card["options"] == ["once", "reject"]
        assert shell_policy.resolve_shell_approval(card["request_id"], "once", owner="alice", session_id="a")

    ctx = dict(owner="alice", session_id="a", workspace=str(tmp_path), progress_cb=progress)
    cmd = "sudo /usr/bin/id -u"
    assert (await BashTool().execute(cmd, ctx))["exit_code"] == 126
    assert not prompts
    ctx["admin_current"] = AsyncMock(side_effect=[True,False,True,True])
    assert (await BashTool().execute(cmd, ctx))["exit_code"] == 126
    launch.assert_not_called()
    assert (await BashTool().execute(cmd, ctx))["exit_code"] == 0
    assert len(prompts) == 2
    launch.assert_awaited_once()
    assert launch.await_args.args[-2:] == ("/usr/bin/id", "-u")
    assert launch.await_args.kwargs["stdin"] == asyncio.subprocess.DEVNULL
    assert set(launch.await_args.kwargs["env"]) == {"PATH", "LANG"}
