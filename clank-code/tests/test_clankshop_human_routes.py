"""Exercise the browser-only activity endpoint through the actual Stats router."""

from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from routes import prefs_routes, stats_routes


URL = "/api/stats/v1/clankshop/human"
ACCOUNT = "alice-account"


@pytest.fixture
def shop(monkeypatch):
    app = FastAPI()
    app.state.auth_manager = SimpleNamespace(
        users={"alice": {}},
        account_id=lambda owner: ACCOUNT,
        is_account_lifecycle_fenced=lambda owner: False,
        get_username_for_token=lambda token: "alice" if token == "browser-session" else None,
    )
    identity = {"current_user": "alice", "authenticated": True}

    @app.middleware("http")
    async def trusted_identity(request, call_next):
        for key, value in identity.items():
            setattr(request.state, key, value)
        return await call_next(request)

    prefs = {}
    save = Mock(side_effect=lambda owner, data: prefs.update(deepcopy(data)))
    monkeypatch.setattr(prefs_routes, "_load_for_user", lambda owner: deepcopy(prefs))
    monkeypatch.setattr(prefs_routes, "_save_for_user_unlocked", save)
    app.include_router(stats_routes.setup_stats_routes())
    with TestClient(app) as client:
        client.cookies.set("open_clank_session", "browser-session")
        yield client, identity, save


def batch(**changes):
    return {"expected_account_id": ACCOUNT, "batch_id": str(uuid4()), "generation": 1,
            "counts": {"clicks": 1}, **changes}


def control(action, **changes):
    return {"expected_account_id": ACCOUNT, "action": action, **changes}


def enable(client, save):
    response = client.post(URL, json=control("enable", generation=0))
    assert response.status_code == 200
    assert response.json()["human"]["enabled"] is True
    assert response.json()["human"]["generation"] == 1
    save.reset_mock()


def test_activity_response_contains_only_account_and_aggregates(shop):
    client, _, save = shop
    enable(client, save)
    counts = {"typing": 8, "clicks": 4, "navigation": 2, "notes": 1}
    body = batch(counts=counts)
    response = client.post(URL, json=body)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    day, = response.json()["human"]["history"]
    totals = {**counts, "total": 15}
    assert response.json() == {
        "account_id": ACCOUNT,
        "human": {**totals, "enabled": True, "generation": 1, "retained_credits": 0,
                  "history": [{"date": day["date"], **totals}]},
    }
    save.assert_called_once()
    assert save.call_args.args[0] == "alice"
    assert body["batch_id"] not in repr(save.call_args)


def test_consent_changes_prevent_old_tabs_restoring_activity(shop):
    client, _, save = shop
    status = client.post(URL, json=control("status")).json()["human"]
    assert status["enabled"] is False and status["generation"] == 0
    assert client.post(URL, json=batch(generation=0)).status_code == 409
    save.assert_not_called()

    enable(client, save)
    old = batch(counts={"typing": 21})
    assert client.post(URL, json=old).json()["human"]["total"] == 21
    paused = client.post(URL, json=control("pause", generation=1)).json()["human"]
    assert paused["enabled"] is False and paused["total"] == 21
    assert paused["generation"] == 2
    assert client.post(URL, json=control("enable", generation=1)).status_code == 409
    assert client.post(URL, json=batch(generation=2)).status_code == 409
    resumed = client.post(URL, json=control("enable", generation=2)).json()["human"]
    assert resumed["total"] == 21 and resumed["generation"] == 3
    cleared = client.post(URL, json=control("clear", generation=3)).json()["human"]
    assert cleared["enabled"] is True and cleared["generation"] == 4
    assert cleared["history"] == [] and cleared["total"] == 0
    assert cleared["retained_credits"] == 1
    save.reset_mock()
    assert client.post(URL, json=old).status_code == 409
    assert client.post(URL, json=batch(generation=3)).status_code == 409
    assert client.post(URL, json=control("status")).json()["human"] == cleared
    save.assert_not_called()


def test_revoked_session_after_middleware_cannot_submit_or_clear(shop):
    client, _, save = shop
    enable(client, save)
    client.app.state.auth_manager.get_username_for_token = lambda token: None
    assert client.post(URL, json=batch()).status_code == 409
    assert client.post(URL, json=control("clear", generation=1)).status_code == 409
    save.assert_not_called()


@pytest.mark.parametrize("path,body", [
    (URL, control("status")),
    ("/api/stats/v1/clankshop", {"expected_account_id": ACCOUNT}),
])
@pytest.mark.parametrize("change", ["logout", "recreated", "fenced"])
def test_delayed_read_discards_private_result_after_auth_change(shop, monkeypatch, path, body, change):
    client, _, save = shop
    manager = client.app.state.auth_manager

    async def delayed_result(run):
        # Simulate a worker that finished its read immediately before revocation.
        payload = {"history": ["private-sample"]}
        if change == "logout":
            manager.get_username_for_token = lambda token: None
        elif change == "recreated":
            manager.account_id = lambda owner: "replacement"
        else:
            manager.is_account_lifecycle_fenced = lambda owner: True
        return payload

    monkeypatch.setattr(stats_routes, "_run_bounded", delayed_result)
    response = client.post(path, json=body)
    assert response.status_code == 409
    assert response.headers["cache-control"] == "no-store"
    assert "private-sample" not in response.text
    save.assert_not_called()


def test_submission_limit_maps_to_http_429(shop, monkeypatch):
    from services.stats import clankshop

    client, _, save = shop
    enable(client, save)
    monkeypatch.setattr(clankshop, "human_activity", Mock(side_effect=clankshop.ActivityRateLimited))
    assert client.post(URL, json=batch()).status_code == 429
    save.assert_not_called()


@pytest.mark.parametrize("state,status", [
    ({"authenticated": False}, 401),
    ({"current_user": "api", "api_token": True, "api_token_owner": "alice"}, 403),
    ({"current_user": "internal-tool", "internal_tool_authenticated": True}, 403),
])
def test_rejects_non_browser_identities(shop, state, status):
    client, identity, save = shop
    identity.update(state)
    assert client.post(URL, json=batch()).status_code == status
    save.assert_not_called()


def test_stale_account_and_lifecycle_fence_prevent_writes(shop):
    client, _, save = shop
    enable(client, save)
    assert client.post(URL, json=batch(expected_account_id="previous")).status_code == 409
    client.app.state.auth_manager.is_account_lifecycle_fenced = lambda owner: True
    assert client.post(URL, json=batch()).status_code == 409
    save.assert_not_called()


def test_rejects_extra_data_and_invalid_counters_without_echoing_input(shop):
    client, _, save = shop
    enable(client, save)
    for body in (
        control("enable"), control("status", generation=1), control("clear", generation=True),
        control("unknown", generation=1), control("pause", generation=-1),
        batch(action="enable"), batch(generation=1.0), batch(generation=None),
        [], {}, batch(text="private-sample"), batch(batch_id="private-sample"),
        batch(counts={"clicks": 1, "key": "private-sample"}),
        batch(counts={"score": 50}), batch(counts=[]), batch(counts={}),
        *(batch(counts={"typing": n}) for n in (True, 1.5, -1, 0, 10001, "private-sample")),
    ):
        response = client.post(URL, json=body)
        assert response.status_code == 422
        assert "private-sample" not in response.text
    save.assert_not_called()


def test_rejects_unbounded_or_malformed_requests_before_storage(shop):
    client, _, save = shop
    for content, media, status in (
        (b"private-sample", "text/plain", 415),
        (b'{"private-sample":', "application/json", 422),
        (b"private-sample" + b" " * 1024, "application/json", 413),
    ):
        response = client.post(URL, content=content, headers={"Content-Type": media})
        assert response.status_code == status
        assert "private-sample" not in response.text
    save.assert_not_called()
