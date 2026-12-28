import asyncio
import codecs
import hashlib
import os
import re
import shlex
import shutil
import sys
import time
import collections
from contextlib import ExitStack
from pathlib import Path
from typing import Optional, Callable, Awaitable, Tuple, Dict
from core.platform_compat import kill_process_tree, workspace_shell
from src.constants import MAX_OUTPUT_CHARS
from src.shell_policy import (
    ShellApprovalError,
    ShellContainmentError,
    append_shell_audit,
    classify_shell_command,
    contained_argv,
    destructive_actions,
    minimal_shell_env,
    redact_text,
    require_shell_approval,
    shell_approval_binding,
    shell_command_argv,
    shell_execution_review,
    StreamingRedactor,
)
from src.openclank.history_capture import declared_root_baseline

DEFAULT_BASH_TIMEOUT = 60 * 60     # 1 hour
DEFAULT_PYTHON_TIMEOUT = 60 * 60

PROGRESS_INTERVAL_S = 2.0
PROGRESS_TAIL_LINES = 12
TMUX_CAPTURE_LINES = 2000
TOOL_RESULT_PREVIEW_BYTES = 50 * 1024


def _declared_root_receipt(workspace: str) -> dict:
    """Return an honest pre/post baseline for configured subprocess roots."""
    configured = os.environ.get("OPENCLANK_HISTORY_DECLARED_ROOTS", "")
    roots = [workspace]
    if configured.strip():
        roots.extend(item for item in configured.split(os.pathsep) if item.strip())
    return declared_root_baseline(roots)


def _tmux_session_name(session_id: Optional[str]) -> str:
    raw = re.sub(r"[^A-Za-z0-9_.-]+", "-", str(session_id or "default")).strip("-")
    return f"ody-agent-{raw[:80] or 'default'}"


async def _run_exec(*args: str, timeout: float = 10) -> Tuple[str, str, int]:
    proc = await asyncio.create_subprocess_exec(
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        out_b, err_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except Exception:
            pass
        return "", "timeout", 124
    return (
        out_b.decode("utf-8", errors="replace"),
        err_b.decode("utf-8", errors="replace"),
        proc.returncode or 0,
    )


async def _tmux_has_session(name: str) -> bool:
    _, _, rc = await _run_exec("tmux", "has-session", "-t", name, timeout=3)
    return rc == 0


async def _tmux_capture(name: str) -> str:
    out, _, _ = await _run_exec(
        "tmux", "capture-pane", "-p", "-J", "-S", f"-{TMUX_CAPTURE_LINES}", "-t", name,
        timeout=5,
    )
    return out


async def _tmux_send_line(name: str, line: str) -> None:
    if line:
        await _run_exec("tmux", "send-keys", "-t", name, "-l", line, timeout=5)
    await _run_exec("tmux", "send-keys", "-t", name, "C-m", timeout=5)


async def _ensure_tmux_session(name: str, cwd: str, env: Optional[dict]) -> None:
    if await _tmux_has_session(name):
        await _run_exec("tmux", "send-keys", "-t", name, "stty -echo", "C-m", timeout=5)
        return
    await _run_exec(
        "tmux", "new-session", "-d", "-s", name, "-c", cwd,
        "env",
        f"TERM={env.get('TERM', 'xterm-256color') if env else 'xterm-256color'}",
        f"COLUMNS={env.get('COLUMNS', '120') if env else '120'}",
        f"LINES={env.get('LINES', '40') if env else '40'}",
        "/bin/bash",
        "--noprofile",
        "--norc",
        timeout=10,
    )
    if not await _tmux_has_session(name):
        raise RuntimeError(f"failed to create tmux session {name}")
    await _run_exec("tmux", "send-keys", "-t", name, "stty -echo", "C-m", timeout=5)


def _output_after_marker(capture: str, start_marker: str, end_marker: str) -> Tuple[str, bool]:
    lines = capture.splitlines()
    start_idx = -1
    for idx, line in enumerate(lines):
        if line.strip() == start_marker:
            start_idx = idx
    if start_idx < 0:
        return capture, False
    end_idx = -1
    for idx in range(start_idx + 1, len(lines)):
        if lines[idx].strip().startswith(end_marker):
            end_idx = idx
    if end_idx < 0:
        return "\n".join(lines[start_idx + 1:]), False
    return "\n".join(lines[start_idx + 1:end_idx]), True


def _extract_marker_rc(capture: str, end_marker: str) -> int:
    for line in reversed(capture.splitlines()):
        stripped = line.strip()
        if stripped.startswith(end_marker):
            suffix = stripped[len(end_marker):].strip()
            if suffix.isdigit():
                return int(suffix)
    return 0


async def _run_tmux_bash(
    content: str,
    *,
    session_id: str,
    cwd: str,
    env: Optional[dict],
    timeout: float,
    progress_cb: Optional[Callable[[Dict], Awaitable[None]]] = None,
) -> Tuple[str, str, Optional[int], bool]:
    name = _tmux_session_name(session_id)
    await _ensure_tmux_session(name, cwd, env)

    stamp = f"{int(time.time() * 1000)}-{abs(hash(content)) % 1000000}"
    start_marker = f"__OPEN_CLANK_CMD_START_{stamp}__"
    end_prefix = f"__OPEN_CLANK_CMD_END_{stamp}__:"
    wrapped = (
        f"printf '\\n{start_marker}\\n'\n"
        f"{content}\n"
        f"__ody_rc=$?\n"
        f"printf '\\n{end_prefix}%s\\n' \"$__ody_rc\"\n"
    )
    for line in wrapped.splitlines():
        await _tmux_send_line(name, line)

    started = time.time()
    last_tail = ""
    while True:
        capture = await _tmux_capture(name)
        body, done = _output_after_marker(capture, start_marker, end_prefix)
        tail = "\n".join(body.splitlines()[-PROGRESS_TAIL_LINES:])
        if progress_cb and tail != last_tail:
            last_tail = tail
            try:
                await progress_cb({
                    "elapsed_s": round(time.time() - started, 1),
                    "tail": tail,
                    "tmux_session": name,
                })
            except Exception:
                pass
        if done:
            rc = _extract_marker_rc(capture, end_prefix)
            cleaned = _clean_tmux_command_output(body, wrapped)
            return cleaned, "", rc, False
        if time.time() - started > timeout:
            try:
                await _run_exec("tmux", "send-keys", "-t", name, "C-c", timeout=3)
            except Exception:
                pass
            cleaned = _clean_tmux_command_output(body, wrapped)
            return cleaned, "", 124, True
        await asyncio.sleep(0.5)


def _clean_tmux_command_output(text: str, wrapped_command: str) -> str:
    lines = text.splitlines()
    wrapped_lines = {ln.rstrip() for ln in wrapped_command.splitlines() if ln.strip()}
    cleaned = []
    for line in lines:
        raw = line.rstrip()
        stripped = raw.strip()
        if not stripped:
            cleaned.append(raw)
            continue
        if stripped in wrapped_lines:
            continue
        if stripped.startswith("__ody_rc=") or stripped.startswith("printf "):
            continue
        if re.fullmatch(r"(?:bash|sh)-[\d.]+\$ ?", stripped):
            continue
        if re.fullmatch(r"[\w.@:/~+-]+[#$] ?", stripped):
            continue
        cleaned.append(raw)
    return "\n".join(cleaned).strip()

async def _run_subprocess_streaming(
    proc: asyncio.subprocess.Process,
    *,
    timeout: float,
    max_output_bytes: int = MAX_OUTPUT_CHARS * 2,
    progress_cb: Optional[Callable[[Dict], Awaitable[None]]] = None,
) -> Tuple[str, str, Optional[int], bool, Dict, Dict]:
    started = time.time()
    stdout_full = _BoundedCapture(max_output_bytes)
    stderr_full = _BoundedCapture(max_output_bytes)
    tail = collections.deque(maxlen=PROGRESS_TAIL_LINES)

    async def _reader(stream, full_buf, label: str):
        if stream is None:
            return
        redactor = StreamingRedactor()
        decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")

        def retain(value: str) -> None:
            full_buf.append_chunk(value)
            for decoded in value.rstrip("\n").rsplit(
                "\n",
                PROGRESS_TAIL_LINES,
            )[-PROGRESS_TAIL_LINES:]:
                if label == "err":
                    tail.append(f"! {decoded}")
                else:
                    tail.append(decoded)

        while True:
            chunk = await stream.read(64 * 1024)
            if not chunk:
                break
            safe = redactor.feed(decoder.decode(chunk))
            if safe:
                retain(safe)
        decoded_tail = decoder.decode(b"", final=True)
        if decoded_tail:
            safe = redactor.feed(decoded_tail)
            if safe:
                retain(safe)
        final = redactor.finish()
        if final:
            retain(final)

    async def _progress_emitter():
        await asyncio.sleep(PROGRESS_INTERVAL_S)
        while True:
            if progress_cb:
                try:
                    await progress_cb({
                        "elapsed_s": round(time.time() - started, 1),
                        "tail": "\n".join(list(tail)),
                    })
                except Exception:
                    pass
            await asyncio.sleep(PROGRESS_INTERVAL_S)

    rd_out = asyncio.create_task(_reader(proc.stdout, stdout_full, "out"))
    rd_err = asyncio.create_task(_reader(proc.stderr, stderr_full, "err"))
    prog_task = asyncio.create_task(_progress_emitter()) if progress_cb else None

    timed_out = False
    try:
        await asyncio.wait_for(proc.wait(), timeout=timeout)
    except asyncio.TimeoutError:
        timed_out = True
        kill_process_tree(proc.pid)
        try:
            await asyncio.wait_for(proc.wait(), timeout=2)
        except Exception:
            pass
    except asyncio.CancelledError:
        kill_process_tree(proc.pid)
        try:
            await asyncio.wait_for(proc.wait(), timeout=2)
        except Exception:
            pass
        for t in (rd_out, rd_err):
            t.cancel()
        if prog_task is not None:
            prog_task.cancel()
        raise
    finally:
        if prog_task is not None and not prog_task.done():
            prog_task.cancel()
            try:
                await prog_task
            except (asyncio.CancelledError, Exception):
                pass
        for t in (rd_out, rd_err):
            try:
                await asyncio.wait_for(t, timeout=1)
            except Exception:
                pass

    return (
        stdout_full.text(),
        stderr_full.text(),
        proc.returncode,
        timed_out,
        stdout_full.metadata(),
        stderr_full.metadata(),
    )


class _BoundedCapture:
    def __init__(self, max_bytes: int):
        self._max_bytes = max(1024, max_bytes)
        self._head = ""
        self._tail = ""
        self._seen_bytes = 0
        self._seen_lines = 0
        self._ends_newline = True
        self._digest = hashlib.sha256()

    @staticmethod
    def _prefix(value: str, budget: int) -> str:
        return value.encode("utf-8", errors="replace")[:budget].decode("utf-8", errors="ignore")

    @staticmethod
    def _suffix(value: str, budget: int) -> str:
        return value.encode("utf-8", errors="replace")[-budget:].decode("utf-8", errors="ignore")

    def append(self, line: str) -> None:
        self.append_chunk(line + "\n")

    def append_chunk(self, chunk: str) -> None:
        encoded = chunk.encode("utf-8", errors="replace")
        self._seen_bytes += len(encoded)
        self._seen_lines += chunk.count("\n")
        self._ends_newline = chunk.endswith("\n")
        self._digest.update(encoded)
        half = self._max_bytes // 2
        head_room = max(0, half - len(self._head.encode("utf-8", errors="replace")))
        head_chunk = self._prefix(chunk, head_room)
        self._head += head_chunk
        remainder = chunk[len(head_chunk):]
        self._tail = self._suffix(self._tail + remainder, half)

    def text(self) -> str:
        if self._seen_bytes <= self._max_bytes:
            return (self._head + self._tail).rstrip("\n")
        marker = "\n...[bytes omitted; see output_capture digest]...\n"
        available = max(0, self._max_bytes - len(marker.encode("utf-8")))
        head = self._prefix(self._head, available // 2).rstrip()
        tail_budget = max(0, available - len(head.encode("utf-8", errors="replace")))
        tail = self._suffix(self._tail, tail_budget).lstrip()
        return (
            f"{head}\n"
            "...[bytes omitted; see output_capture digest]...\n"
            f"{tail}"
        ).rstrip()

    def metadata(self, *, source_complete: bool = True) -> Dict:
        """Describe the complete observed stream independently of inline retention."""
        return {
            "algorithm": "sha256",
            "value": self._digest.hexdigest(),
            "source_bytes": self._seen_bytes,
            "source_lines": self._seen_lines + int(self._seen_bytes > 0 and not self._ends_newline),
            "inline_max_bytes": self._max_bytes,
            "inline_truncated": self._seen_bytes > self._max_bytes,
            "source_complete": source_complete,
        }


def _bounded_text(value: str, max_bytes: int = MAX_OUTPUT_CHARS) -> str:
    capture = _BoundedCapture(max_bytes)
    capture.append_chunk(value)
    return capture.text()


def _standalone_exit_one(command: str, shell: str) -> Optional[str]:
    # A compound script exposes only its final status, even when it runs grep.
    if os.name == "nt" or os.path.basename(shell) != "bash" or re.search(r"[\r\n|&;()<>`$\\]", command):
        return None
    try:
        args = shlex.split(command, comments=True)
    except ValueError:
        return None
    if not args or args[0] not in {
        "/bin/grep", "/usr/bin/grep", "/bin/diff", "/usr/bin/diff", "/bin/cmp", "/usr/bin/cmp",
    }:
        return None
    return "No matching lines." if os.path.basename(args[0]) == "grep" else "Inputs differ."


def _shell_finish(row, code):
    """Project the durable outcome without interpreting stdout as evidence."""
    cause = row.get("outcome")
    if row.get("timed_out") or cause == "timeout":
        return "timed_out", "timeout", "Runtime limit reached. Check the job before retrying.", False
    if row.get("killed") or cause == "cancelled":
        return "cancelled", "cancelled", "Stop was requested. Check the job for settlement.", False
    if cause == "launch_refused":
        return "failed", cause, "Shell runtime unavailable. Check the configured shell and workspace.", False
    if cause == "output_incomplete":
        return "unknown", cause, "Output drain did not complete. Inspect the retained output.", False
    if cause == "reconciliation":
        return "failed", cause, "Shell job reconciliation failed. Check the job before retrying.", False
    if row.get("died") or row.get("status") == "unknown" or type(code) is not int:
        return "unknown", "missing_result", "No terminal shell result is available. Check the job before retrying.", False
    if row.get("status") == "failed" and code == 0:
        return "failed", "reconciliation", "Shell exited with status 0, but job reconciliation failed.", False
    complete = row.get("output_complete", True)
    return ("done", "exited", None, complete) if code == 0 else ("failed", "nonzero_exit", None, complete)


class BashTool:
    async def execute(self, content: str, ctx: dict) -> dict:
        from src import bg_jobs
        from src.tool_execution import agent_cwd

        network = ctx.get("shell_network")
        if isinstance(content, dict):
            network = content.get("network", network)
            content = str(content.get("command") or content.get("cmd") or content.get("code") or "")
        progress_cb = ctx.get("progress_cb")
        foreground_only = ctx.get("shell_foreground_only") is True
        cwd = agent_cwd()
        workspace = os.path.realpath(str(ctx.get("workspace") or cwd))
        owner = str(ctx.get("owner") or "")
        session_id = str(ctx.get("session_id") or "")
        if not owner or not session_id:
            return {
                "error": "bash: an authenticated owner and chat session are required",
                "exit_code": 1,
            }
        if "\0" in content:
            return {"error": "bash: command contains an embedded NUL. Remove it and try again.",
                    "exit_code": 126, "state": "launch_refused"}
        shell = workspace_shell()
        baseline_before = _declared_root_receipt(workspace)
        base_argv = shell_command_argv(shell, content)
        try:
            _, containment = contained_argv(
                base_argv,
                workspace=workspace,
                cwd=cwd,
                network=network,
            )
        except ShellContainmentError as exc:
            return {"error": f"bash: {redact_text(exc)}", "exit_code": 1, "state": "launch_refused"}
        network_mode = str(network or os.getenv("OPEN_CLANK_SHELL_NETWORK", "enabled")).lower()
        actions = destructive_actions(content, shell=shell)
        try:
            foreground_wait_s = max(0.0, min(float(ctx.get("shell_foreground_wait_s", 30.0)), 300.0))
        except (TypeError, ValueError):
            foreground_wait_s = 30.0
        try:
            if "privilege" in actions and sys.platform in ("darwin", "linux"):
                from src.openclank.os_authorization import dialog_argv, run_dialog
                from src.shell_policy import sandbox_policy
                admin_current = ctx.get("admin_current")
                if (network_mode != "enabled" or sandbox_policy() == "required"
                        or not callable(admin_current) or not await admin_current()):
                    raise ShellApprovalError("Administrator access requires a foreground admin chat and host execution.")
                argv = dialog_argv(content, cwd)
                await require_shell_approval(content, ctx=ctx, cwd=cwd, containment="os-dialog",
                                             network=network_mode, shell=shell)
                result = await run_dialog(argv, cwd, admin_current, _BoundedCapture(TOOL_RESULT_PREVIEW_BYTES))
                result["containment"] = "os-dialog"
                result["coverage"] = {"kind": "DeclaredRootsBaseline", "before": baseline_before,
                                      "after": _declared_root_receipt(workspace)}
                return result
            pool = ctx.get("native_shell_pool")
            key = ctx.get("native_shell_key")
            if (
                pool is not None and key and foreground_wait_s > 0
                and sys.platform == "linux" and containment in {"off", "bwrap"}
                and os.path.basename(shell) == "bash"
                and os.path.realpath(shutil.which(shell) or shell) == os.path.realpath("/bin/bash")
                and ctx.get("interaction_policy") == "interactive"
                and "privilege" not in actions
            ):
                from src.permission_mode import _load_review

                review, review_mode = _load_review(owner)
                # A retained Bash can resolve functions, aliases and commands differently.
                # Use a fresh interpreter wherever shell review depends on those distinctions.
                if review["profile"] == "legacy" and review_mode in {"yolo", "auto"}:
                    return await self._persistent(
                        pool, (*key, workspace, network_mode, containment, str(review["version"]), review_mode),
                        content, ctx, workspace, owner, session_id, shell, containment, network_mode,
                        actions, baseline_before, review, review_mode,
                    )
            approval_binding = await require_shell_approval(
                content,
                ctx=ctx,
                cwd=cwd,
                containment=containment,
                network=network_mode,
                shell=shell,
            )
            execution_current = ctx.get("execution_current")
            if execution_current is not None and (not callable(execution_current) or not await execution_current()):
                raise ShellApprovalError("shell execution authority changed")
            rec = bg_jobs.launch(
                content,
                foreground_wait_s=DEFAULT_BASH_TIMEOUT if foreground_only else foreground_wait_s,
                session_id=session_id,
                owner=owner,
                workspace=workspace,
                cwd=cwd,
                max_runtime_s=DEFAULT_BASH_TIMEOUT,
                network=network_mode,
                approval_binding=approval_binding,
                history_context=bg_jobs.history_context_mapping(ctx.get("history_context")),
                run_id=str(ctx.get("run_id") or ""),
                task_id=str(ctx.get("task_id") or ""),
                tool_id="bash",
            )
        except ShellApprovalError as exc:
            return {"error": f"bash: {redact_text(exc)}", "exit_code": 126, "state": "launch_refused"}
        except FileNotFoundError:
            return {"error": "bash: shell runtime unavailable. Check the configured shell and workspace.",
                    "exit_code": 126, "state": "launch_refused"}
        except (ShellContainmentError, bg_jobs.JobStoreError, ValueError) as exc:
            return {"error": f"bash: {redact_text(exc)}", "exit_code": 1, "state": "launch_refused"}

        deadline = time.monotonic() + foreground_wait_s
        cursor = 0
        capture = _BoundedCapture(TOOL_RESULT_PREVIEW_BYTES)
        preview = None
        if os.name == "nt" and progress_cb:
            from src.openclank.shell_output import WindowsShellPreview

            preview = WindowsShellPreview(lines=PROGRESS_TAIL_LINES)
        current = rec
        def stop_foreground():
            bg_jobs.kill(rec["id"], session_id=session_id, owner=owner, workspace=workspace)
            bg_jobs.mark_followed_up(rec["id"])

        with bg_jobs.job_wakeup(rec["id"]) as wakeup, ExitStack() as lifecycle:
            if foreground_only:
                lifecycle.callback(stop_foreground)
            while True:
                wakeup.clear()
                current = bg_jobs.get_scoped(
                    rec["id"],
                    session_id=session_id,
                    owner=owner,
                    workspace=workspace,
                )
                if current is None:
                    return {
                        "error": "bash: durable shell session left its authenticated scope",
                        "exit_code": 1,
                    }
                try:
                    frame = bg_jobs.tail(
                        rec["id"],
                        cursor=cursor,
                        limit=64 * 1024,
                        session_id=session_id,
                        owner=owner,
                        workspace=workspace,
                    )
                except KeyError:
                    return {"error": "bash: durable shell session left its authenticated scope",
                            "exit_code": 1}
                cursor = frame["next_cursor"]
                if frame["output"]:
                    capture.append_chunk(frame["output"])
                    if progress_cb:
                        if preview is not None:
                            preview.feed(frame["output"])
                        try:
                            await progress_cb(
                                {
                                    "elapsed_s": round(
                                        time.time() - rec["started_at"],
                                        1,
                                    ),
                                    "tail": redact_text(preview.text()) if preview is not None else "\n".join(
                                        frame["output"].splitlines()[-PROGRESS_TAIL_LINES:]
                                    ),
                                    "shell_session": rec["id"],
                                }
                            )
                        except Exception:
                            pass
                if frame["status"] != current.get("status"):
                    continue
                if not bg_jobs.is_active(current) and frame["eof"]:
                    bg_jobs.mark_followed_up(rec["id"])
                    lifecycle.pop_all()
                    break
                if not foreground_only and bg_jobs.is_active(current) and time.monotonic() >= deadline:
                    partial = capture.text()
                    return {
                        "output": (
                            partial + "\n\n" if partial else ""
                        ) + (
                            f"Shell session `{rec['id']}` is {current.get('status', 'running')}. "
                            "Use manage_bg_jobs to poll, write, wait, tail, or terminate it."
                        ),
                        "exit_code": None,
                        "state": current.get("status", "running"),
                        "job_id": rec["id"],
                        "promoted": True,
                        "cursor": cursor,
                        "containment": containment,
                        "network": network_mode,
                        "destructive_actions": actions,
                        "output_capture": {
                            **capture.metadata(source_complete=False),
                            "artifact": {"kind": "durable_shell_session", "job_id": rec["id"]},
                        },
                        "coverage": {
                            "kind": "DeclaredRootsBaseline",
                            "before": baseline_before,
                            "after": None,
                            "capture_gate": "S03_command_mutation_capture_required",
                            "honest_limit": "informational root baseline; arbitrary direct writes are not captured",
                        },
                    }
                if frame["eof"]:
                    remaining = deadline - time.monotonic()
                    await bg_jobs.wait_for_job_hint(
                        wakeup, remaining if not foreground_only and bg_jobs.is_active(current)
                        else bg_jobs.JOB_REPAIR_INTERVAL_S,
                        repair_s=0.5 if progress_cb else bg_jobs.JOB_REPAIR_INTERVAL_S,
                    )
                else:
                    await asyncio.sleep(0)

        output = capture.text()
        rc = current.get("exit_code")
        state, cause, message, complete = _shell_finish(current, rc)
        started_at = current.get("started_at")
        ended_at = current.get("ended_at")
        elapsed = (round(max(0, (ended_at or time.time()) - started_at), 1)
                   if type(started_at) in (int, float) else None)
        result = {
            "exit_code": rc if message is None else None,
            "state": state,
            "cause": cause,
            "elapsed_s": elapsed,
            "job_id": rec["id"],
            "containment": containment,
            "network": network_mode,
            "destructive_actions": actions,
            "output_capture": {
                **capture.metadata(source_complete=complete),
                "artifact": {"kind": "durable_shell_session", "job_id": rec["id"]},
            },
            "coverage": {
                "kind": "DeclaredRootsBaseline",
                "before": baseline_before,
                "after": _declared_root_receipt(workspace),
                "capture_gate": "S03_command_mutation_capture_required",
                "honest_limit": "informational root baseline; arbitrary direct writes are not captured",
            },
        }
        if message:
            if type(current.get("child_exit_code")) is int:
                result["child_exit_code"] = current["child_exit_code"]
            elif rc == 0 and cause == "reconciliation":
                result["child_exit_code"] = rc
            if current.get("tree_empty") is True:
                result["tree_empty"] = True
            result.update(error=f"bash: {message} Shell session `{rec['id']}`.", stdout=output)
        else:
            result["output"] = output or "(no output)"
            if rc == 1 and (note := _standalone_exit_one(content, shell)):
                result["note"] = note
        return result

    async def _persistent(
        self, pool, key, content, ctx, workspace, owner, session_id,
        shell, containment, network, actions, baseline_before, review, review_mode,
    ):
        from src.openclank.persistent_shell import ShellError
        from src.permission_mode import _load_review

        if len(content.encode("utf-8")) > 1024 * 1024:
            raise ValueError("shell command exceeds 1 MiB")
        execution_current = ctx["execution_current"]
        classification = classify_shell_command(content, shell=shell)
        async def persistent_current():
            return await execution_current() and _load_review(owner) == (review, review_mode)

        shell_argv = ["/bin/bash", "--noprofile", "--norc"]
        launch_argv, mode = contained_argv(shell_argv, workspace=workspace, cwd=workspace, network=network)
        if mode != containment:
            raise ShellContainmentError("shell containment changed before execution")
        key = (*key, hashlib.sha256(os.fsencode("\0".join(launch_argv))).hexdigest())

        def sandboxed_bash(output_dir):
            command_start = len(launch_argv) - len(shell_argv) - 1
            path = str(output_dir)
            return [*launch_argv[:command_start], "--ro-bind", path, path, *launch_argv[command_start:]]

        async def before_run(active_cwd):
            if not await persistent_current():
                raise ShellApprovalError("shell execution authority changed")
            cwd = str(active_cwd)
            active_argv, active_containment = contained_argv(
                shell_argv, workspace=workspace, cwd=workspace, network=network,
            )
            if active_containment != containment or active_argv != launch_argv:
                raise ShellContainmentError("shell containment changed before execution")
            if os.path.commonpath([workspace, cwd]) != workspace:
                raise ShellContainmentError("shell cwd must stay inside the active workspace")
            binding = await require_shell_approval(
                content, ctx=ctx, cwd=cwd, containment=containment, network=network, shell=shell,
            )
            if not await persistent_current() or os.path.realpath(cwd) != cwd:
                raise ShellApprovalError("shell execution authority changed")
            decision = shell_execution_review(owner, classification, preferences=(review, review_mode))
            if decision.action == "deny":
                raise ShellApprovalError(decision.reason)
            if (actions or decision.action != "allow") and binding != shell_approval_binding(
                content, cwd=cwd, containment=containment, network=network, workspace=workspace,
            ):
                raise ShellApprovalError("shell execution tuple changed before launch")
            append_shell_audit(
                command=content, owner=owner, session_id=session_id, workspace=workspace,
                containment=containment, network=network, actions=actions,
            )

        capture = _BoundedCapture(TOOL_RESULT_PREVIEW_BYTES)
        redactor = StreamingRedactor(terminal_lines=True)
        started_at = time.monotonic()
        next_progress_at = started_at + PROGRESS_INTERVAL_S
        progress_cb = ctx.get("progress_cb")

        async def on_output(chunk):
            nonlocal next_progress_at
            if safe := redactor.feed(chunk):
                capture.append_chunk(safe)
                now = time.monotonic()
                if progress_cb and now >= next_progress_at:
                    next_progress_at = now + PROGRESS_INTERVAL_S
                    await progress_cb({
                        "elapsed_s": round(now - started_at, 1),
                        "tail": "\n".join(capture.text().splitlines()[-PROGRESS_TAIL_LINES:]),
                    })

        rc = None
        message = None
        try:
            invocation = asyncio.create_task(pool.run(
                key=key, command=content, cwd=Path(workspace), env=minimal_shell_env(cwd=workspace),
                timeout=DEFAULT_BASH_TIMEOUT, before_run=before_run, on_output=on_output,
                argv_factory=sandboxed_bash if containment == "bwrap" else None,
            ))
            try:
                while not invocation.done():
                    done, _ = await asyncio.wait((invocation,), timeout=2.0)
                    if not done and not await persistent_current():
                        raise ShellApprovalError("shell execution authority changed")
                completed = invocation.result()
                if not await persistent_current():
                    await pool.discard(key)
                    raise ShellApprovalError("shell execution authority changed")
            finally:
                if not invocation.done():
                    invocation.cancel()
                await asyncio.gather(invocation, return_exceptions=True)
        except TimeoutError:
            state, cause, message = (
                "timed_out", "timeout", "Foreground runtime limit reached. Use #!bg for long commands.",
            )
        except (ShellError, OSError):
            state, cause, message = "unknown", "missing_result", "Persistent shell ended before reporting a result."
        else:
            rc = completed.returncode
            state, cause = ("done", "exited") if rc == 0 else ("failed", "nonzero_exit")
        if safe := redactor.finish():
            capture.append_chunk(safe)
        output = capture.text()
        result = {
            "exit_code": rc, "state": state, "cause": cause,
            "elapsed_s": round(time.monotonic() - started_at, 1),
            "containment": containment, "network": network, "destructive_actions": actions,
            "output_capture": capture.metadata(source_complete=message is None),
            "coverage": {
                "kind": "DeclaredRootsBaseline",
                "before": baseline_before,
                "after": _declared_root_receipt(workspace),
                "capture_gate": "S03_command_mutation_capture_required",
                "honest_limit": "informational root baseline; arbitrary direct writes are not captured",
            },
        }
        if message:
            result.update(error=f"bash: {message}", stdout=output)
        else:
            result["output"] = output or "(no output)"
            if rc == 1 and (note := _standalone_exit_one(content, shell)):
                result["note"] = note
        return result

class PythonTool:
    async def execute(self, content: str, ctx: dict) -> dict:
        from src.tool_execution import agent_cwd
        network = ctx.get("shell_network")
        if isinstance(content, dict):
            network = content.get("network", network)
            content = str(content.get("code") or content.get("command") or "")
        progress_cb = ctx.get("progress_cb")
        cwd = agent_cwd()
        baseline_before = _declared_root_receipt(cwd)
        try:
            argv, containment = contained_argv(
                [(sys.executable or "python"), "-I", "-c", content],
                workspace=cwd,
                cwd=cwd,
                network=network,
            )
        except ShellContainmentError as exc:
            return {"error": f"python: {exc}", "exit_code": 1}
        network_mode = str(network or os.getenv("OPEN_CLANK_SHELL_NETWORK", "enabled")).lower()
        append_shell_audit(
            command=f"python -I -c {content}",
            owner=ctx.get("owner"),
            session_id=ctx.get("session_id"),
            workspace=cwd,
            containment=containment,
            network=network_mode,
        )
        proc = await asyncio.create_subprocess_exec(
            *argv,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=minimal_shell_env(ctx.get("subproc_env"), cwd=cwd),
            cwd=cwd,
            start_new_session=os.name != "nt",
        )
        stdout, stderr, rc, timed_out, stdout_capture, stderr_capture = await _run_subprocess_streaming(
            proc,
            timeout=DEFAULT_PYTHON_TIMEOUT,
            max_output_bytes=TOOL_RESULT_PREVIEW_BYTES,
            progress_cb=progress_cb,
        )
        if timed_out:
            return {
                "error": f"python: timed out after {DEFAULT_PYTHON_TIMEOUT}s — process tree killed",
                "exit_code": 124,
                "stdout": _bounded_text(stdout),
                "stderr": _bounded_text(stderr),
                "containment": containment,
                "network": network_mode,
                "output_capture": {"stdout": stdout_capture, "stderr": stderr_capture},
                "coverage": {
                    "kind": "DeclaredRootsBaseline",
                    "before": baseline_before,
                    "after": _declared_root_receipt(cwd),
                    "capture_gate": "S03_command_mutation_capture_required",
                    "honest_limit": "informational root baseline; arbitrary direct writes are not captured",
                },
            }
        output = stdout.rstrip()
        err = stderr.rstrip()
        if err:
            output = (output + "\nSTDERR: " + err).strip() if output else "STDERR: " + err
        output = _bounded_text(output, TOOL_RESULT_PREVIEW_BYTES)
        return {
            "output": output or "(no output)",
            "exit_code": rc or 0,
            "containment": containment,
            "network": network_mode,
            "output_capture": {"stdout": stdout_capture, "stderr": stderr_capture},
            "coverage": {
                "kind": "DeclaredRootsBaseline",
                "before": baseline_before,
                "after": _declared_root_receipt(cwd),
                "capture_gate": "S03_command_mutation_capture_required",
                "honest_limit": "informational root baseline; arbitrary direct writes are not captured",
            },
        }
