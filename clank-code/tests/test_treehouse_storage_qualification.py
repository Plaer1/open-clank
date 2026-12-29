from copy import deepcopy
from pathlib import Path
import sys

import pytest

from scripts import qualify_treehouse as qualification
from src.openclank.treehouse_topics import topic_catalogue


def test_packaged_child_flow_contract_on_source_interpreter(tmp_path):
    # Source rehearsal of the same child protocol; installed proof remains release-owned.
    proof = qualification.qualify_storage_activation(Path.cwd(), Path(sys.executable), tmp_path)
    assert proof["proof"] == "offline-packaged-child"
    assert all(proof[key] for key in (
        "missingAllFourBeforeActivation", "fiveEditedCoursesAndAllOldSchemaRowsUnchanged",
        "replay", "fourCategories", "incompatibleRefused",
    ))


def test_topics_use_normal_auth_and_keep_accounts_separate(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from core.auth import AuthManager
    from core.database import ApiToken, SessionLocal
    from routes.auth_routes import SESSION_COOKIE, setup_auth_routes
    from routes.copal_treehouse_routes import setup_treehouse_routes
    from src.openclank.request_auth import install_request_auth

    app = FastAPI()
    manager = AuthManager(str(tmp_path / "auth.json"))
    app.state.auth_manager = manager
    monkeypatch.setenv("TREEHOUSE_REPOSITORY_PATH", str(tmp_path / "treehouse.sqlite3"))

    async def scoped_next(request, call_next, owner):
        return await call_next(request)

    install_request_auth(
        app, auth_manager=manager, session_factory=SessionLocal, api_token_model=ApiToken,
        account_call_next=scoped_next, trusted_loopback=lambda request: False,
        desktop_ready_path="/fixture-ready", session_cookie=SESSION_COOKIE,
    )
    app.include_router(setup_auth_routes(manager))
    app.include_router(setup_treehouse_routes(
        call=None, scope_for=lambda request, workspace: {"workspace_id": workspace or "default"},
        publish=None,
    ), prefix="/api/copal")
    password = "Synthetic-qualification-only-password"
    assert manager.setup("fixtureowner", password)
    assert manager.create_user("fixturelearner", password)
    for username in ("fixtureowner", "fixturelearner"):
        with TestClient(app, base_url="https://testserver") as client:
            assert client.get(qualification.PREFIX).status_code == 401
            credentials = {"username": username, "password": password}
            assert client.post("/api/auth/login", json=credentials).status_code == 200
            result = client.get(qualification.PREFIX)
            assert result.status_code == 200
            assert result.json() == {
                **topic_catalogue(), "accountId": manager.account_id(username), "workspace": "default",
            }
    assert manager.account_id("fixtureowner") != manager.account_id("fixturelearner")


@pytest.mark.parametrize("tamper", [None, "topics", "resource", "awards"])
def test_qualification_checks_packaged_topics_resources_and_milestones(monkeypatch, tamper):
    root = Path(__file__).resolve().parents[1]
    journey = qualification.Journey
    checked = []

    def denied(self, path, *, status, opener):
        assert path == qualification.PREFIX and status == 401 and opener is not self.opener
        checked.append("anonymous")

    def snapshot(self):
        result = deepcopy(topic_catalogue())
        if tamper == "topics":
            result["categories"].pop()
        return result

    def raw(self, path):
        checked.append(path)
        return 200, {}, b"changed" if tamper == "resource" else (root / path.lstrip("/")).read_bytes()

    def request(self, path):
        assert path == qualification.PREFIX + "/achievements"
        ids = [] if tamper == "awards" else ["N01", "N02", "N25", "N43"]
        return {"entries": [{"id": key} for key in ids]}

    monkeypatch.setattr(journey, "denied", denied)
    monkeypatch.setattr(journey, "snapshot", snapshot)
    monkeypatch.setattr(journey, "raw", raw)
    monkeypatch.setattr(journey, "request", request)

    def probe():
        return qualification.qualify_treehouse("http://127.0.0.1:18888", object(), root, detailed=True)

    if tamper:
        with pytest.raises(RuntimeError, match="differ|Unexpected achievements"):
            probe()
    else:
        receipt = probe().receipt
        assert checked == ["anonymous", "/static/js/copal/treehouse.js", "/static/js/copal/topics.css"]
        assert receipt["resource_count"] == 2
        assert receipt["coverage"] == "detailed"
