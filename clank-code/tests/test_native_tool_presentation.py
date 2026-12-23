import asyncio
import hashlib
import json

import pytest

from src.openclank.native_chat_tools import NativeHostToolBinding
from src.openclank.native_o08_turn import NativeO08Turn
from src.openclank.native_tool_presentation import describe_native_tool
from src.openclank.rust_supervisor_adapter import _turn_with_question_updates


@pytest.mark.asyncio
async def test_native_host_and_registry_receipts_expose_only_safe_display_fields(monkeypatch):
    policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": None,
              "disabledTools": [], "hiddenTools": []}

    async def fresh(_tool):
        return policy

    private_value = "untrusted secret sample"
    output = json.dumps({"exit_code": 2, "output": private_value})

    async def invoke(self, *_args, **_kwargs):
        return output, lambda: True

    monkeypatch.setattr(NativeHostToolBinding, "invoke", invoke)
    host = NativeHostToolBinding("bash", "owner", "account", "chat", "root", None, "",
                                 frozenset(), lambda: True)
    turn = NativeO08Turn(session_id="session", root="root", revision=1, current=lambda: True,
                         initial_policy=policy, resolve_policy=fresh, tool_limit=2,
                         known_tools={"mcp_tool_search"}, host_tools={"bash": host})
    for tool in ("bash", "mcp_tool_search"):
        call = {**turn.identity, "toolCallID": "call_" + tool, "toolName": tool}
        args = json.dumps({"command": private_value})
        digest = hashlib.sha256(args.encode()).hexdigest()
        admission = {**call, "argumentsSHA256": digest, "kind": "tool"}
        if tool == "bash":
            admission.update(kind="host_tool", messageID="assistant")
        receipt = await turn.handle("admit", json.dumps(admission))
        call["receiptID"] = receipt["receiptID"]
        if tool == "bash":
            assert turn.workflow_results == [{"type": "tool_start", "tool": "bash", "id": "call_bash"}]
            result = await turn.handle("invoke", json.dumps({**call, "messageID": "assistant", "arguments": args}))
            if result.get("pending"):
                for _ in range(12):
                    await asyncio.sleep(0)
                    result = await turn.handle("status", json.dumps(call))
                    if not result.get("pending"):
                        break
            assert result["output"] == output
        settled = await turn.handle("settle", json.dumps({
            **call, "outputSHA256": hashlib.sha256(output.encode()).hexdigest(), "status": "completed",
        }))
        assert settled == {"accepted": True}
    assert private_value not in json.dumps(turn.workflow_results)
    first, shell, search = turn.workflow_results
    assert describe_native_tool(first["tool"]) == "Run a shell command"
    assert (shell["status"], shell["exit_code"], shell["output"]) == ("error", 2, "Shell exited with code 2.")
    assert (search["status"], describe_native_tool(search["tool"])) == ("completed", "Find available tools")


@pytest.mark.asyncio
async def test_native_tool_update_precedes_immediately_ready_terminal_frame():
    changed = asyncio.Event()

    async def events():
        changed.set()
        yield {"op": "run_completed"}

    stream = _turn_with_question_updates(events(), None, workflow_changed=changed)
    assert [item async for item in stream] == [
        {"type": "native_workflow_result"},
        {"op": "run_completed"},
    ]
