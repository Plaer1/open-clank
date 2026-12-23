import asyncio
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
from types import SimpleNamespace

import pytest

from src import bg_jobs, tool_execution
from src.agent_tools import subprocess_tools
from src.agent_tools.bg_job_tools import ManageBgJobsTool
from src.agent_tools.subprocess_tools import BashTool, _shell_finish, _standalone_exit_one
from src.openclank.shell_output import WindowsShellOutput, WindowsShellPreview
from src.openclank.windows_git_toolchain import PrivateGitToolchain
from src.shell_policy import read_shell_outcome, shell_command_argv, write_shell_outcome


def _decode(raw, *, encoding=None, source_env=None):
    stream = WindowsShellOutput(producer_encoding=encoding, source_env=source_env)
    chunks = [stream.feed(bytes([value])) for value in raw]
    return "".join(chunks) + stream.feed(b"", final=True), stream.complete


@pytest.mark.parametrize("encoding", ["utf-16", "utf-32", "utf-8-sig", "utf-8"])
def test_windows_split_bom_and_unicode(encoding):
    text = "café 猫 🦀\r\n"
    assert _decode(text.encode(encoding)) == (text, True)


def test_windows_encoding_requires_evidence():
    assert _decode("café".encode("cp1252"), encoding="cp1252") == ("café", True)
    for raw in (b"\xffunknown", b"printable\x00binary", b"incomplete: \xe2\x82"):
        output, complete = _decode(raw)
        assert not complete and "output withheld" in output
        assert "\ufffd" not in output


def test_windows_redacts_across_controls_and_keeps_streams_independent():
    secret = "synthetic-example-value"
    output, complete = _decode(b"synthetic-\x1b[38;5;12mexample-\x1b]title\x1b\\value",
                               source_env={"EXAMPLE_TOKEN": secret})
    assert (output, complete) == ("<redacted>", True)
    output, complete = _decode(b"synthetic-\rexample-value", source_env={"EXAMPLE_TOKEN": secret})
    assert (output, complete) == ("<redacted>", True)
    other = WindowsShellOutput()
    first = WindowsShellOutput()
    first.feed(b"\xff\xfe")
    assert other.feed(b"hello", final=True) == "hello"
    assert first.feed("猫".encode("utf-16-le"), final=True) == "猫"


def test_windows_preview_preserves_crlf_collapses_redraw_and_bounds_long_line():
    preview = WindowsShellPreview(lines=3, line_limit=8)
    for chunk in ("one\r", "\nobsolete\r", "\x1b[3", "1m2/2\r\n", "x" * 100_000):
        preview.feed(chunk)
    assert preview.text() == "one\n2/2\nxxxxxxxx"


def test_shell_runtime_receipt_and_terminal_projection(tmp_path):
    path = tmp_path / "example.exit"
    assert read_shell_outcome(path) == {}
    assert _shell_finish({"status": "done"}, None)[:2] == ("unknown", "missing_result")
    assert _shell_finish({"status": "done"}, 0) == ("done", "exited", None, True)
    assert _shell_finish({"status": "failed", "died": True}, -1)[:2] == ("unknown", "missing_result")
    assert _shell_finish({"status": "failed", "killed": True}, -1)[:2] == ("cancelled", "cancelled")
    assert _shell_finish({"status": "failed", "timed_out": True}, -1)[:2] == ("timed_out", "timeout")
    write_shell_outcome(path, cause="output_incomplete", child_exit_code=0, output_complete=False)
    receipt = read_shell_outcome(path)
    assert receipt["child_exit_code"] == 0
    assert _shell_finish({"status": "failed", **receipt}, 1)[:2] == ("unknown", "output_incomplete")


def test_unattended_git_pager_and_explicit_script_preference(tmp_path):
    git = shutil.which("git")
    bash = shutil.which("bash")
    if os.name == "nt" or not git or not bash:
        pytest.skip("Local Git and POSIX Bash are required for the environment probe")
    (tmp_path / "stage").mkdir()
    default = PrivateGitToolchain.environment(SimpleNamespace(root=tmp_path), Path(git))
    assert default["GIT_TERMINAL_PROMPT"] == "0" and default["GIT_PAGER"] == "cat"
    command = 'GIT_PAGER=openclank-explicit-pager git var GIT_PAGER'
    result = subprocess.run(shell_command_argv(bash, command), check=True, capture_output=True, text=True)
    assert result.stdout == "openclank-explicit-pager\n"


@pytest.mark.skipif(os.name == "nt", reason="Uses Bash argv and POSIX grep")
def test_unchanged_script_argv_and_only_standalone_exit_one_is_explained():
    shell = shutil.which("bash")
    assert shell is not None
    script = r"""printf '<%s>\n' 'sp ace' 'a"b' '猫' '' 'C:\ending\'"""
    argv = shell_command_argv(shell, script)
    assert argv[-1] == script
    result = subprocess.run(argv, check=True, stdout=subprocess.PIPE, text=True)
    assert result.stdout.splitlines() == ['<sp ace>', '<a"b>', '<猫>', '<>', '<C:\\ending\\>']
    assert _standalone_exit_one("/usr/bin/grep -F 'no match' ./file", shell) == "No matching lines."
    for command in ("grep x ./file", "/usr/bin/grep x ./file || true", "/usr/bin/grep x ./file | cat"):
        assert _standalone_exit_one(command, shell) is None


@pytest.mark.skipif(sys.platform != "linux", reason="Uses the Linux durable worker fixture")
def test_bash_result_matches_reloaded_job_and_missing_runtime(tmp_path, monkeypatch):
    data_dir = tmp_path / "data"
    jobs_dir = data_dir / "bg_jobs"
    jobs_dir.mkdir(parents=True)
    monkeypatch.setattr(bg_jobs, "_STORE", data_dir / "bg_jobs.json")
    monkeypatch.setattr(bg_jobs, "_JOBS_DIR", jobs_dir)
    monkeypatch.setattr(bg_jobs, "_EXECUTION_GATE", jobs_dir / ".execution-gate.lock")
    monkeypatch.setenv("OPEN_CLANK_DATA_DIR", str(data_dir))
    monkeypatch.setenv("OPEN_CLANK_SHELL_SANDBOX", "off")
    monkeypatch.setenv("OPEN_CLANK_SHELL", "/bin/bash")
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    scope = {"session_id": "chat", "owner": "shell-test", "workspace": str(workspace)}
    ctx = {**scope, "shell_foreground_wait_s": 3}
    cwd = tool_execution._active_workspace.set(str(workspace))
    try:
        (workspace / "input").write_text("present\n", encoding="utf-8")
        for script, code in (("/usr/bin/grep present input", 0), ("/usr/bin/grep absent input", 1),
                             ("/usr/bin/grep present nonexistent", 2), ("/usr/bin/grep absent input || true", 0)):
            result = asyncio.run(BashTool().execute(script, ctx))
            assert result["exit_code"] == code, result
            assert (result.get("note") == "No matching lines.") == (code == 1)
            stored = bg_jobs.get_scoped(result["job_id"], **scope)
            assert stored["outcome"] == "exited" and stored["exit_code"] == code
            assert bg_jobs.get_scoped(result["job_id"], **{**scope, "owner": "other"}) is None

        handoff = asyncio.run(BashTool().execute('read -r line; printf "%s" "$line"',
                                                {**ctx, "shell_foreground_wait_s": 0}))
        assert handoff["state"] == "running" and handoff["exit_code"] is None
        denied = {**scope, "owner": "other"}
        assert bg_jobs.write(handoff["job_id"], "foreign\n", **denied) is False
        assert bg_jobs.write(handoff["job_id"], "approved input\n", **scope) is True
        settled = bg_jobs.wait(handoff["job_id"], timeout_s=3)
        assert settled["exit_code"] == 0 and settled["output"] == "approved input"

        other = tmp_path / "other"
        other.mkdir()
        other_cwd = tool_execution._active_workspace.set(str(other))
        try:
            result = asyncio.run(BashTool().execute("pwd", {**ctx, "owner": "other", "workspace": str(other)}))
            assert result["output"] == str(other)
            assert bg_jobs.get_scoped(result["job_id"], **scope) is None
        finally:
            tool_execution._active_workspace.reset(other_cwd)

        stopping = asyncio.run(BashTool().execute("sleep 10 & wait", {**ctx, "shell_foreground_wait_s": 0}))
        child_record = Path(bg_jobs.get_scoped(stopping["job_id"], **scope)["child_pid_path"])
        ready_deadline = time.monotonic() + 3
        while not child_record.exists() and time.monotonic() < ready_deadline:
            time.sleep(0.02)
        assert child_record.exists()
        stop = asyncio.run(ManageBgJobsTool().execute(
            json.dumps({"action": "terminate", "job_id": stopping["job_id"]}), ctx))
        assert stop["output"].endswith("stop requested.")
        stopped = bg_jobs.wait(stopping["job_id"], timeout_s=5)
        assert stopped["killed"] and _shell_finish(stopped, stopped["exit_code"])[1] == "cancelled"

        with monkeypatch.context() as short_limit:
            short_limit.setattr(subprocess_tools, "DEFAULT_BASH_TIMEOUT", 1)
            timed = asyncio.run(BashTool().execute("sleep 10 & wait", {**ctx, "shell_foreground_wait_s": 8}))
        assert timed["cause"] == "timeout" and timed["exit_code"] is None
        assert "tree_empty" not in timed

        monkeypatch.setenv("OPEN_CLANK_SHELL", str(tmp_path / "unavailable-runtime"))
        result = asyncio.run(BashTool().execute("printf ok", ctx))
        assert result["cause"] == "launch_refused" and result["exit_code"] is None
        assert "unavailable-runtime" not in result["stdout"]
    finally:
        tool_execution._active_workspace.reset(cwd)
