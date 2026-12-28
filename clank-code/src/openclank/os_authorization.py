"""One interactive operation. The OS owns the authentication UI and any credentials."""
import asyncio
import os
import shlex
import shutil
import sys

from src.shell_policy import ShellApprovalError, redact_text, sandbox_policy

_SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"
_MAC_SCRIPT = """on run args
    set cmd to "cd " & quoted form of (item 1 of args) & " && exec"
    repeat with arg in rest of args
        set cmd to cmd & " " & quoted form of (contents of arg as text)
    end repeat
    do shell script cmd with administrator privileges
end run"""


def dialog_argv(command, cwd):
    # Deliberately support only one literal command. Never run a shell fragment as root.
    if any(ch in command for ch in "\n\r\0;&|<>`$*?[](){}~#"):
        raise ShellApprovalError("Use one direct sudo command with literal arguments, without shell operators.")
    try:
        args = shlex.split(command)
    except ValueError as exc:
        raise ShellApprovalError("Check the quotes in the administrator command.") from exc
    if not args or args.pop(0) not in ("sudo", "/usr/bin/sudo", "pkexec", "/usr/bin/pkexec"):
        raise ShellApprovalError("Use sudo followed by a single system program.")
    if args[:1] == ["--"]:
        args.pop(0)
    if not args or args[0].startswith("-") or "=" in args[0]:
        raise ShellApprovalError("Use a direct command without sudo options or environment overrides.")
    executable = shutil.which(args[0], path=_SYSTEM_PATH)
    if (not executable or os.path.dirname(executable) not in _SYSTEM_PATH.split(":")
            or os.path.dirname(os.path.realpath(executable)) not in _SYSTEM_PATH.split(":")
            or os.stat(executable).st_uid != 0 or os.stat(executable).st_mode & 0o022):
        raise ShellApprovalError("Choose a system-owned program in /usr/bin, /bin, /usr/sbin or /sbin.")
    if os.path.basename(executable) in {"sudo", "su", "doas", "pkexec", "osascript"}:
        raise ShellApprovalError("Nested authorization requests are unavailable.")
    args[0] = executable
    if sys.platform == "darwin":
        return ["/usr/bin/osascript", "-e", _MAC_SCRIPT, "--", cwd, *args]
    if sys.platform == "linux":
        return ["/usr/bin/pkexec", "--disable-internal-agent", "--keep-cwd", *args]
    raise ShellApprovalError("Use the local operating system's administrator prompt.")


async def run_dialog(argv, cwd, current, capture):
    if sandbox_policy() == "required" or not await current():
        raise ShellApprovalError("The foreground chat no longer has permission to request administrator access.")
    try:
        proc = await asyncio.create_subprocess_exec(
            *argv, cwd=cwd, env={"PATH": _SYSTEM_PATH, "LANG": "en_US.UTF-8"},
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT, start_new_session=True)
    except OSError as exc:
        raise ShellApprovalError("Cannot open the local administrator dialog. Check the desktop session and OS helper.") from exc
    try:
        async with asyncio.timeout(120):
            while chunk := await proc.stdout.read(8192):
                capture.append_chunk(chunk.decode("utf-8", "replace"))
            code = await proc.wait()
    except TimeoutError as exc:
        raise ShellApprovalError("Administrator request timed out. Check the host before repeating the command.") from exc
    finally:
        if proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            await proc.wait()
    output = redact_text(capture.text())
    if code and (code in (126, 127) or "(-128)" in output or "(-60007)" in output):
        return {"exit_code": code, "error": "The OS declined or could not complete the administrator request. "
                "Check the local desktop prompt and command status before retrying.", "output": output}
    return {"exit_code": code, "output": output or "(no output)", "state": "done" if not code else "failed"}
