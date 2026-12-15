import asyncio
import os
from pathlib import Path
import sys
import threading

import pytest

from services.search import antigravity as agy


@pytest.fixture
def cli(tmp_path, monkeypatch):
    script = tmp_path / "cli.py"
    accounts = []

    def run(body):
        script.write_text(body, encoding="utf-8")
        def launch(account_id):
            accounts.append(account_id)
            return [sys.executable, str(script)], {"HOME": str(tmp_path), "PATH": os.defpath}
        monkeypatch.setattr(agy, "research_launch", launch)
        return accounts
    return run


def test_web_tool_evidence_and_profile(cli):
    accounts = cli("""
import json, os, pathlib, sys
args = sys.argv[1:]
def arg(key): return args[args.index(key)+1]
assert arg('--agent') == 'open-clank-web'
assert 'tools: [search_web]' in pathlib.Path('.agents/agents/open-clank-web/agent.md').read_text()
assert 'read_file(*)' in json.loads(arg('--settings'))['permissions']['deny']
assert 'unique research question' not in str(args)
assert 'unique research question' in json.loads(sys.stdin.readline())['message']['content']
url = 'https://example.com/news'
print(json.dumps({'event':'step_update','step_update':{'step_type':'tool','state':'DONE','tool_name':'search_web','tool_info':{'output':f'[report]({url})'}}}))
rows = [{'title':'source','url':u,'content':'text'} for u in (url, url, 'https://example.com/invented')]
print(json.dumps({'event':'result','result':{'status':'SUCCESS','structured_output':{'sources':rows}}}))
""")
    assert asyncio.run(agy.research_web(account_id="account-test", query="unique research question", count=5, timeout=2)) == [
        {"title": "source", "url": "https://example.com/news", "content": "text"}]
    assert accounts == ["account-test"]


@pytest.mark.parametrize("body,code", [
    ("print('not json')", "invalid_response"),
    ("print('{}')", "research_failed"),
    ("import sys; print('authentication required: private diagnostic', file=sys.stderr); sys.exit(1)", "auth_required"),
    ("""print('{"event":"result","result":{"status":"SUCCESS","structured_output":{"sources":[]}}}')""", "invalid_response"),
    ("""print('{"event":"step_update","step_update":{"step_type":"tool","tool_name":"run_command"}}')""", "research_failed"),
])
def test_no_raw_result_or_private_diagnostic(cli, body, code):
    cli(body)
    with pytest.raises(agy.AntigravityResearchError) as exc:
        asyncio.run(agy.research_web(account_id="account-a", query="test", count=1, timeout=2))
    assert exc.value.code == code
    assert "private diagnostic" not in str(exc.value)


@pytest.mark.parametrize("stop", ["cancelled", "cancel_task", "timeout"])
def test_cancellation_terminates_the_cli(cli, tmp_path, stop):
    marker = tmp_path / "pid"
    cli(f"import os,time,pathlib\npathlib.Path({str(marker)!r}).write_text(str(os.getpid()))\ntime.sleep(20)")
    async def run():
        event = threading.Event()
        task = asyncio.create_task(agy.research_web(account_id="account-a", query="test", count=1,
                                                   timeout=0.5 if stop == "timeout" else 5, cancelled=event))
        for _ in range(100):
            if marker.exists():
                break
            await asyncio.sleep(0.01)
        pid = int(marker.read_text())
        if stop == "cancel_task":
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        else:
            if stop == "cancelled":
                event.set()
            with pytest.raises(agy.AntigravityResearchError) as exc:
                await task
            assert exc.value.code == stop
        with pytest.raises(ProcessLookupError):
            os.kill(pid, 0)
    asyncio.run(run())
