"""Isolated worker ledger and Copal provider. No model calls or production data."""
from dataclasses import replace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from routes import copal_routes
from routes.treehouse_learning_extensions_routes import learning_host_router
from src.openclank import agent_session_gateway, learning_runtime
from src.openclank.treehouse_learning_extensions import learning_extensions
from test_copal_routes import PlanningBridge


class NotebookBridge(PlanningBridge):
    async def call(self, operation, args, timeout=20):
        if operation == "get" and args["id"] not in self.docs:
            raise copal_routes.CopalBridgeError("not found")
        return await super().call(operation, args, timeout)


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(copal_routes, "require_user", lambda _: None)
    monkeypatch.setenv("COPAL_CALENDAR_PROJECTION_ENABLED", "false")
    scope = learning_runtime.WorkerScope("local-installation", "", "chat", 3)
    monkeypatch.setattr(agent_session_gateway, "learning_worker_context",
                        lambda *args, **kwargs: (scope, lambda: True))
    runtime = learning_runtime.LearningRuntime(tmp_path / "workers.db")
    monkeypatch.setattr(learning_runtime, "_runtime", runtime)
    app = FastAPI()
    app.include_router(learning_host_router, prefix="/api")
    app.include_router(copal_routes.setup_copal_routes())
    app.state.copal_bridge = NotebookBridge(tmp_path)
    with TestClient(app, headers={"X-Copal-Account": scope.account_id}) as http:
        yield http


def test_extension_roundtrip(client, monkeypatch):
    path = "/api/sessions/chat/learning-extensions"
    submission = dict(schemaVersion=1, version=1, sessionKind="recall", action="explain",
                      runId="run", requestId="first", answers={"idea": "Half"}, revision=3)
    for invalid in [dict(revision=4), dict(version=2), dict(answers={"wrong": "x"}),
                    dict(attachments=["private"]), dict(sessionKind="missing")]:
        assert client.post(path, json={**submission, **invalid}).status_code == 409
    assert client.post(path, json={**submission, "cost": 10}).status_code == 422
    first = client.post(path, json=submission).json()
    assert first["status"] == "waiting"
    assert client.post(path, json=submission).json() == first
    assert len(client.get(path).json()["waiting"]) == 1
    submission.update(previousDeliveryId=first["deliveryId"], requestId="next")
    with monkeypatch.context() as disabled:
        disabled.setitem(learning_extensions, "recall", replace(learning_extensions["recall"], enabled=lambda _: False))
        assert client.post(path, json=submission).status_code == 409
        assert not client.get(path).json()["waiting"]
    assert client.post(path, json=submission).json()["status"] == "completed"
    assert not client.get(path).json()["waiting"]
    submission.update(action="double", runId="job", answers={"answer": "8"}, previousDeliveryId=None)
    assert client.post(path, json=submission).json()["result"] == "Correct."


def test_notebook_two_tabs(client):
    path = "/api/copal/session-notebook/chat"
    assert client.get(path).json() == {"doc": None}
    assert not any(op == "create" for op, *_ in client.app.state.copal_bridge.calls)
    edit = {"content": "# Notes", "actionId": "initial"}
    first = client.put(path, json=edit).json()
    assert first["outcome"] == "created" and not first["replayed"]
    assert client.put(path, json=edit).json()["replayed"]
    assert client.put(path, json={**edit, "content": "racing"}).status_code == 409
    doc = client.get(path).json()["doc"]
    assert doc["text"] == "# Notes"
    edit.update(actionId="update", base=doc["head"], content="Winner")
    assert client.put(path, json=edit).json()["outcome"] == "committed"
    edit.update(actionId="stale", content="Other draft")
    assert client.put(path, json=edit).status_code == 409
    assert client.put(path, json={**edit, "saveCopy": True}).json()["outcome"] == "created"
    assert client.get(path).json()["doc"]["text"] == "Winner"
    assert client.put(path, json=edit, headers={"X-Copal-Account": "someone-else"}).status_code == 409
    del client.app.state.copal_bridge.docs[doc["id"]]
    assert client.get(path).status_code >= 400
    assert client.put(path, json=edit).status_code >= 400
