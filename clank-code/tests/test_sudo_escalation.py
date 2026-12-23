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
