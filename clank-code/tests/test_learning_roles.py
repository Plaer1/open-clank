from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from routes import learning_role_routes as api
from src.openclank import learning_roles as roles, learning_cli, chat_routing, modality_facade
from src.openclank.provider_request_options import learning_request_options


def test_ordered_prompts_blank_unavailable_reset_and_unreadable(monkeypatch):
    config = {"sections": {"style": {"text": "Quiet", "roles": ["teacher"]}, "teacher": {"text": ""},
                           "evidence": {"disabled": True}}}
    prefs = {"learning_roles": roles.validate_settings(config)}
    projection = roles.compose_role("teacher", prefs)
    assert projection["prompt"] == "Quiet\n\n" + roles.MANDATORY
    assert [s["source"] for s in projection["sections"]] == ["custom", "disabled", "unavailable", "unavailable", "custom"]
    assert "Quiet" not in roles.compose_role("researcher", prefs)["prompt"]
    assert "one researcher" in roles.compose_role("teacher", prefs, tools=("search",))["prompt"]
    del config["sections"]["teacher"]
    assert roles.compose_role("teacher", prefs)["sections"][-1]["source"] == "default"
    monkeypatch.setattr(roles, "_default", lambda _: None)
    assert roles.compose_role("teacher", prefs)["sections"][-1]["source"] == "unreadable"
    with pytest.raises(ValueError):
        roles.validate_settings({"sections": {"history": {"roles": ["memory"]}}})


def test_mixed_model_settings_and_unsupported_options():
    config = {"roles": {"teacher": {"slot": "economical", "reasoning": "high"}},
              "slots": {"economical": {"model": "p1", "cache": "short"}}}
    route = roles.effective_route("teacher", {"learning_roles": roles.validate_settings(config)}, session={"model": "p2"})
    assert route == dict(model="p2", slot="economical", reasoning="high", cache="short", transport="session")
    selected = SimpleNamespace(option_route_id="option", model_route_id="p2", connection_id="c",
        provider_model_id="claude", catalog_revision=4, family_id="anthropic", capabilities={"reasoning_effort":["high"]})
    options = learning_request_options(selected, route)
    assert options["learningCache"] == "short" and options["modelRequestOptions"]["options"] == {"reasoning_effort":"high"}
    selected.family_id = "custom"
    with pytest.raises(ValueError, match="cache"):
        learning_request_options(selected, route)
    with pytest.raises(ValueError, match="reasoning"):
        learning_request_options(selected, {**route, "reasoning": "invalid"})


@pytest.mark.asyncio
async def test_never_fallback_on_missing_model_or_cli(monkeypatch):
    async def unexpected(**kwargs):
        pytest.fail("unexpected provider fallback")
    monkeypatch.setattr(modality_facade, "complete_text", unexpected)
    monkeypatch.setattr(chat_routing, "resolve_chat_route", lambda **kwargs: None)
    prefs = {"learning_roles": {"account_id":"account-a", "roles":{"teacher":{"model":"missing"}}}}
    args = dict(owner="alice", prefs=prefs, messages=[{"role":"user","content":"hello"}],
                account_id="account-a", current=lambda:True)
    with pytest.raises(ValueError, match="available"):
        await roles.complete_role("teacher", **args)
    prefs["learning_roles"]["roles"]["teacher"] = {"transport":"claude"}
    with pytest.raises(ValueError, match="separately"):
        await roles.complete_role("teacher", **args)
    prefs["learning_roles"]["cli"] = {"claude":True}
    monkeypatch.setattr(learning_cli.shutil, "which", lambda _:None)
    with pytest.raises(ValueError, match="unavailable"):
        await roles.complete_role("teacher", **args)
    with pytest.raises(PermissionError):
        await roles.complete_role("teacher", **{**args,"current":lambda:False})


def test_only_complete_recent_pairs_in_cli_handoff():
    import json
    pair = [{"role":"user","content":"ask"}, {"role":"assistant","content":"reply"}]
    transcript = [{"role":"system","content":"hidden"}] + pair * 8 + [pair[0]]
    assert json.loads(learning_cli.handoff(transcript)) == pair * 4 + [pair[0]]
    with pytest.raises(ValueError):
        learning_cli.handoff(pair)


@pytest.mark.asyncio
async def test_research_uses_multiple_angles_once_and_corrects_conflicts(monkeypatch):
    from src.deep_research import DeepResearcher
    researcher = DeepResearcher()
    async def fake(*args, **kwargs):
        return '["One angle", "ONE  ANGLE", "second angle"]'
    monkeypatch.setattr(researcher, "_llm", fake)
    assert await researcher._generate_queries("topic", "", 1) == ["One angle", "second angle"]
    assert await researcher._generate_queries("topic", "", 2) == []
    prompt = roles.compose_role("researcher", {}, tools=("search",))["prompt"]
    assert "correct earlier claims" in prompt and "Cite returned sources" in prompt


def test_editor_preview_revision_account_logout_and_reset(tmp_path, monkeypatch):
    monkeypatch.setattr(api.store, "PREFS_FILE", str(tmp_path / "prefs.json"))
    monkeypatch.setattr(api.store, "binder_owner", lambda _: ("alice", "account-a"))
    monkeypatch.setattr(api, "list_chat_routes", lambda _: ([], []))
    monkeypatch.setattr(api, "available", lambda *_: False)
    app = FastAPI()
    app.state.auth_manager = SimpleNamespace(get_username_for_token=lambda _: "alice",
        account_id=lambda _: "account-a", is_account_lifecycle_fenced=lambda _: False)
    api.register_learning_role_routes(app)
    url = "/api/learning/roles"
    with TestClient(app) as client:
        client.cookies.set("open_clank_session", "browser")
        body = {"account_id":"account-a", "revision":0, "settings":{"sections":{"style":{"text":"Quiet"}}}}
        assert client.post(url, json=body).json()["roles"]["teacher"]["prompt"].startswith("Quiet")
        assert client.get(url).json()["revision"] == 0
        assert client.put(url, json=body).json()["revision"] == 1
        assert client.put(url, json=body).status_code == 409
        assert client.put(url, json={**body, "account_id":"account-b", "revision":1}).status_code == 409
        assert client.put(url, json={**body, "revision":1, "settings":{}}).json()["settings"] == {}
        app.state.auth_manager.get_username_for_token = lambda _: None
        assert client.get(url).status_code == 409


@pytest.mark.asyncio
@pytest.mark.parametrize("engine", ["agy", "claude"])
async def test_tool_free_cli_uses_stdin_and_isolated_directory(monkeypatch, engine):
    import sys
    # Run a disposable fake CLI. A tool or prompt in argv fails the fixture.
    program = """
from pathlib import Path
import json, sys
data = sys.stdin.read()
assert 'learner' in data and 'learner' not in str(sys.argv)
assert 'role prompt' not in str(sys.argv)
if '--agent' in sys.argv:
    assert 'tools: []' in Path('.agents/agents/open-clank-tutor/agent.md').read_text()
    assert 'search_web(*)' in sys.argv[sys.argv.index('--settings') + 1]
    print(json.dumps(dict(event='result',result=dict(status='SUCCESS',structured_output=dict(reply='answer')))))
else:
    assert sys.argv[sys.argv.index('--tools') + 1] == ''
    assert '--restricted' in sys.argv and '--strict-mcp-config' in sys.argv and '--no-session-persistence' in sys.argv
    assert Path(sys.argv[sys.argv.index('--system-prompt-file')+1]).read_text() == 'role prompt'
    print(json.dumps(dict(type='result',is_error=False,result='answer')))
"""
    monkeypatch.setattr(learning_cli, "_launch", lambda *_: ([sys.executable, "-c", program], {}))
    result = await learning_cli.tutor(engine, "account-a", "role prompt",
                                     [{"role":"user","content":"learner"}], lambda:True)
    assert result == "answer"


@pytest.mark.asyncio
async def test_provider_dispatch_and_vision_route(monkeypatch):
    selected = SimpleNamespace(option_route_id="o", model_route_id="owned", connection_id="c",
        provider_model_id="model", provider_grant_id=None, catalog_revision=1,
        family_id="anthropic", capabilities={}, operations=["chat.complete","vision.describe"])
    monkeypatch.setattr(chat_routing, "resolve_chat_route", lambda **kwargs: selected)
    observed = {}
    async def generate(**kwargs):
        observed.update(kwargs)
        return SimpleNamespace(state="complete", output={"text":"answer"})
    monkeypatch.setattr(modality_facade, "execute_model_operation", generate)
    prefs = {"learning_roles":{"slots":{s:{"model":"owned","cache":"long"} for s in roles.SLOTS}}}
    assert roles.prepare_vision("visual", prefs, owner="alice")["options"] == {"learningCache":"long"}
    await roles.complete_role("researcher", owner="alice", prefs=prefs, tools=("search",),
        messages=[{"role":"system","content":"Use Ada's voice."},{"role":"user","content":"question"}])
    assert observed["model_route_id"] == "owned" and observed["options"] == {"learningCache":"long"}
    assert [m["role"] for m in observed["input"]["messages"]] == ["system","user"]
    assert "Ada's voice" in observed["input"]["messages"][0]["content"]
