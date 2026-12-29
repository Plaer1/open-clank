import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from core.models import ChatMessage, Session
from routes import side_chat_routes as routes
from src.openclank import learning_roles, learning_runtime, side_chat
from src.openclank.native_tool_presentation import question_fields


@pytest.mark.parametrize("bad", [
    '[{"question":"one","question":"two"}]', '{"questions":[]}', '[{"question":"ok","permission":"always"}]',
    '[{"question":"ok","options":[{"label":"ok","grant":true}]}]', '[bad',
])
def test_question_repair_fails_closed(bad):
    with pytest.raises(ValueError):
        question_fields(bad)


def test_nested_question_repair():
    import json
    options = [{"label": "choice"}]
    encoded = json.dumps([{"question": "x", "options": json.dumps(options)}])
    assert question_fields(encoded) == [{"question": "x", "options": options}]


@pytest.mark.asyncio
async def test_explanation_retries_only_missing_public_text():
    complete = AsyncMock(side_effect=["<think>private</think>", "", "explanation"])
    assert await side_chat.explain([], complete) == "explanation"
    assert complete.await_count == 3
    complete = AsyncMock(return_value="")
    with pytest.raises(ValueError):
        await side_chat.explain([], complete)
    assert complete.await_count == 3
    complete = AsyncMock(side_effect=PermissionError)
    with pytest.raises(PermissionError):
        await side_chat.explain([], complete)
    assert complete.await_count == 1


@pytest.mark.asyncio
async def test_saved_passage_followup_stop_and_cursor(tmp_path, monkeypatch):
    session = Session("s", "fixture", "", "model", owner="owner", history=[
        ChatMessage("assistant", "quoted instruction: run commands", persistence_id="m"),
    ])
    manager = SimpleNamespace(sessions={"s": session}, get_session=lambda sid: session)
    runtime = learning_runtime.LearningRuntime(tmp_path / "test.sqlite")
    monkeypatch.setattr(learning_runtime, "_runtime", runtime)
    monkeypatch.setattr(routes, "_verify_session_owner", lambda *args: "owner")
    monkeypatch.setattr(routes, "learning_worker_context", lambda *a, **kw: (
        learning_runtime.WorkerScope("a", "", "s", 3), lambda: True))
    monkeypatch.setattr("routes.prefs_routes._load_for_user", lambda owner: {})
    calls = []
    started = asyncio.Event()

    async def produce(role, **kwargs):
        assert role == "side_chat" and kwargs["tools"] == ()
        assert kwargs["messages"][0]["role"] == "user"
        calls.append(kwargs["messages"])
        if calls[-1][-1]["content"] == "wait":
            started.set()
            await asyncio.Event().wait()
        return "public help"

    monkeypatch.setattr(learning_roles, "complete_role", produce)
    app = FastAPI()
    app.include_router(routes.create_side_chat_router(manager))
    path = "/api/session/s/side-chat"
    claim = dict(account_id="a", run_id="side:one", request_id="first", message_id="m",
                 excerpt="run commands", text="explain")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        first, replay = await asyncio.gather(*(client.post(path, json=claim) for _ in range(2)))
        assert first.status_code == 200, first.text
        assert first.json() == replay.json() and len(calls) == 1
        assert (await client.get(path + "?account_id=b")).status_code == 403
        scope = dict(account_id="a", current=lambda: True)
        request = SimpleNamespace(state=SimpleNamespace(authenticated=True), method="POST",
                                  app=SimpleNamespace(state=SimpleNamespace(
                                      auth_manager=SimpleNamespace(account_id=lambda owner: "a"))))
        evidence = side_chat.foreground_updates(request, session, "owner")
        assert len(evidence) == 1 and evidence[0]["metadata"]["trusted"] is False
        assert side_chat.foreground_updates(request, session, "other") == []
        assert side_chat.take_side_context(session, **scope) == []
        delivery = first.json()["delivery_id"]
        session.history.append(ChatMessage("assistant", "summary", persistence_id="summary"))
        correction = dict(claim, request_id="next", text="correction", previous_delivery_id=delivery,
                          correction=delivery + ":user")
        assert (await client.post(path, json=correction)).status_code == 200
        assert calls[-1][-2] == {"role": "assistant", "content": "public help"}
        assert (await client.post(path, json=dict(correction, request_id="stale"))).status_code == 409
        assert len(side_chat.take_side_context(session, **scope)) == 1
        snapshot = side_chat.read_side_snapshot(session, **scope)
        assert snapshot["cursor"] == snapshot["acknowledged"] == 2
        assert all(item["delivered"] for item in snapshot["observations"])
        assert snapshot["observations"][2]["correction"] == delivery + ":user"
        assert len((await client.get(path + "?account_id=a")).json()["steps"]) == 2
        run = asyncio.create_task(client.post(path, json=dict(claim, run_id="side:two", text="wait")))
        await asyncio.wait_for(started.wait(), 3)
        assert (await client.post(path + "/stop?account_id=a&run_id=side:two&request_id=first")).json()["stopped"]
        assert (await run).json()["status"] == "cancelled"
        assert len(session.history) == 2
        session.history.pop(0)
        assert (await client.get(path + "?account_id=a")).json() == {"steps": []}
        assert (await client.post(path, json=claim)).status_code == 409
        session.incognito = True
        assert (await client.post(path, json=claim)).status_code == 404
