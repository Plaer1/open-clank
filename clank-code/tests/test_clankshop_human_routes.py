"""Exercise the browser-only activity endpoint through the actual Stats router."""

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
    )
    identity = {"current_user": "alice", "authenticated": True}

    @app.middleware("http")
    async def trusted_identity(request, call_next):
        for key, value in identity.items():
            setattr(request.state, key, value)
        return await call_next(request)

    save = Mock()
    monkeypatch.setattr(prefs_routes, "_load_for_user", lambda owner: {})
    monkeypatch.setattr(prefs_routes, "_save_for_user_unlocked", save)
    app.include_router(stats_routes.setup_stats_routes())
    with TestClient(app) as client:
        yield client, identity, save


def batch(**changes):
    return {"expected_account_id": ACCOUNT, "batch_id": str(uuid4()),
            "counts": {"clicks": 1}, **changes}


def test_activity_response_contains_only_account_and_aggregates(shop):
    client, _, save = shop
    counts = {"typing": 8, "clicks": 4, "navigation": 2, "notes": 1}
    body = batch(counts=counts)
    response = client.post(URL, json=body)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    day, = response.json()["human"]["history"]
    totals = {**counts, "total": 15}
    assert response.json() == {
        "account_id": ACCOUNT,
        "human": {**totals, "history": [{"date": day["date"], **totals}]},
    }
    save.assert_called_once()
    assert save.call_args.args[0] == "alice"
    assert body["batch_id"] not in repr(save.call_args)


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
    assert client.post(URL, json=batch(expected_account_id="previous")).status_code == 409
    client.app.state.auth_manager.is_account_lifecycle_fenced = lambda owner: True
    assert client.post(URL, json=batch()).status_code == 409
    save.assert_not_called()


def test_rejects_extra_data_and_invalid_counters_without_echoing_input(shop):
    client, _, save = shop
    for body in (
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
