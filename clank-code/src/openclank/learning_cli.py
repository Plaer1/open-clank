"""Opt-in, text-only tutoring in an enrolled account's CLI profile."""
import asyncio
from contextlib import suppress
import json
import os
from pathlib import Path
import shutil
import signal
import sys
import tempfile

from services.search import antigravity_profile as profiles


def _launch(engine, account):
    if engine == "agy":
        return profiles.research_launch(account)
    binary = shutil.which("claude")
    if engine != "claude" or not sys.platform.startswith("linux") or not binary:
        raise ValueError("Claude Code is unavailable on this host")
    # A host administrator must enroll this account separately. Never read the
    # server user's default Claude profile or inherit API keys from the service.
    profile = profiles._profile(account).parent.parent / "claude-tutoring" / account
    profiles._private_directory(profile.parent)
    profiles._private_directory(profile)
    config = profile / ".claude"
    profiles._private_directory(config)
    if not (config / ".credentials.json").is_file():
        raise ValueError("Sign in to Claude Code in this account's tutoring profile")
    return [os.path.abspath(binary)], {"HOME": str(profile), "CLAUDE_CONFIG_DIR": str(config),
        "CLAUDE_CODE_DISABLE_ARTIFACT": "1",
        "DBUS_SESSION_BUS_ADDRESS": "unix:path=/dev/null", "LANG": "C.UTF-8", "PATH": os.defpath}


def available(engine, account):
    if engine == "agy":
        return profiles.research_available(account) and bool(shutil.which("agy"))
    try:
        _launch(engine, account)
        return True
    except (OSError, ValueError):
        return False


def handoff(messages):
    """Keep at most four complete exchanges plus the current question. No tool history."""
    if not messages or messages[-1].get("role") != "user":
        raise ValueError("A learner question is required")
    def entry(row):
        content = row.get("content")
        if not isinstance(content, str) or not content.strip() or len(content) > 6000:
            raise ValueError("CLI tutoring accepts text messages of up to 6000 characters")
        return {"role": row["role"], "content": content}

    result = [entry(messages[-1])]
    for i in range(len(messages) - 2, 0, -2):
        if len(result) >= 9 or messages[i].get("role") != "assistant" or messages[i - 1].get("role") != "user":
            break
        pair = [entry(messages[i - 1]), entry(messages[i])]
        if sum(len(m["content"]) for m in pair + result) > 16000:
            break
        result[:0] = pair
    return json.dumps(result, ensure_ascii=False)


async def tutor(engine, account, prompt, messages, current):
    transcript = handoff(messages)
    try:
        argv, env = _launch(engine, account)
    except (ValueError, OSError) as exc:
        raise ValueError("The selected tutoring CLI is unavailable. Check this account's enrollment.") from exc
    with tempfile.TemporaryDirectory(prefix="openclank-teaching-") as directory:
        if engine == "claude":
            instructions = Path(directory, "instructions.txt")
            instructions.write_text(prompt, encoding="utf-8")
            argv += ["--print", "--output-format", "json", "--no-session-persistence", "--tools", "",
                     "--disable-slash-commands", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
                     "--restricted", "--system-prompt-file", str(instructions)]
            payload = transcript
        else:
            agent = Path(directory, ".agents", "agents", "open-clank-tutor", "agent.md")
            agent.parent.mkdir(parents=True)
            agent.write_text("---\nname: open-clank-tutor\ndescription: Answer the current lesson question.\n"
                             "mainAgent: true\ntools: []\n---\n" + prompt, encoding="utf-8")
            settings = {"disableSlashCommands": True, "allowNonWorkspaceAccess": False,
                        "toolPermission": "request-review", "trustedWorkspaces": [directory],
                        "permissions": {"deny": ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)",
                                                  "execute_url(*)", "search_web(*)", "mcp(*)"]}}
            schema = {"type": "object", "properties": {"reply": {"type": "string"}}, "required": ["reply"]}
            argv += ["--agent", "open-clank-tutor", "--disable-slash-commands", "--settings", json.dumps(settings),
                     "--input-format", "stream-json", "--output-format", "stream-json",
                     "--json-schema", json.dumps(schema), "--print-timeout", "90s"]
            payload = json.dumps({"event": "user", "message": {"content": transcript}}) + "\n"
        if current() is not True:
            raise PermissionError("Tutoring consent changed")
        process = await asyncio.create_subprocess_exec(*argv, cwd=directory, env=env, start_new_session=True,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            limit=512000)
        try:
            async with asyncio.timeout(90):
                process.stdin.write(payload.encode())
                await process.stdin.drain()
                process.stdin.close()
                reply = None
                total = 0
                async for line in process.stdout:
                    total += len(line)
                    if total > 512000 or current() is not True:
                        raise PermissionError("Tutoring result unavailable")
                    event = json.loads(line)
                    if engine == "claude":
                        if event.get("is_error") is False and event.get("type") == "result":
                            reply = event.get("result")
                    elif (event.get("step_update") or {}).get("step_type") == "tool":
                        raise PermissionError("Tutoring does not allow tools")
                    elif event.get("event") == "result":
                        result = event.get("result") or {}
                        if result.get("status") == "SUCCESS":
                            reply = (result.get("structured_output") or {}).get("reply")
                if await process.wait() or not isinstance(reply, str) or not reply.strip() or current() is not True:
                    raise ValueError("Tutoring CLI returned no usable answer")
                return reply
        finally:
            if process.returncode is None:
                with suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGKILL)
                await process.communicate()
