"""Feature receipts come only from committed, signed-in workflows."""
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker


@pytest.fixture
def feature_routes(tmp_path, monkeypatch):
    from core.database import Comparison
    from routes.compare import compare_routes
    from routes.copal_treehouse_routes import setup_treehouse_routes
    from routes.general_hex_routes import setup_general_hex_routes
    from src.general_hex_library import ensure_general_hex_schema
    from src.openclank import achievement_producers

    app = FastAPI()
    app.state.auth_manager = SimpleNamespace(users={"reader": {}}, account_id=lambda _: "account-1")
    receipts = []
    monkeypatch.setattr(achievement_producers, "record_activity",
                        lambda request, family, occurrence, facts: receipts.append((family, occurrence, facts)))
    @app.middleware("http")
    async def session(request, call_next):
        request.state.current_user = "reader"
        request.state.authenticated = True
        request.state.api_token = bool(request.headers.get("authorization"))
        return await call_next(request)

    engine = create_engine(f"sqlite:///{tmp_path / 'compare.db'}")
    Comparison.__table__.create(engine)
    monkeypatch.setattr(compare_routes, "SessionLocal", sessionmaker(bind=engine))
    from fastapi import APIRouter
    monkeypatch.setattr(compare_routes, "router", APIRouter(prefix="/api/compare"))
    app.include_router(compare_routes.setup_compare_routes(None))
    hex_db = tmp_path / "hex.db"
    ensure_general_hex_schema(hex_db)
    app.include_router(setup_general_hex_routes(db_path=hex_db))
    app.include_router(setup_treehouse_routes(call=None, scope_for=lambda *_: {}, publish=None))
    with TestClient(app) as client:
        yield client, receipts
    engine.dispose()


def test_general_hex_receipt_only_after_manual_save(feature_routes):
    client, receipts = feature_routes
    url = "/api/hexes/general"
    entry = {"title": "A reminder", "body": "Private text"}
    assert client.post(url, json={**entry, "body": ""}).status_code == 422
    assert client.post(url, json={**entry, "authorship": "agent"}).status_code == 200
    assert client.post(url, json=entry, headers={"Authorization": "Bearer example"}).status_code == 403
    response = client.post(url, json=entry)
    assert response.status_code == 200
    assert receipts == [("hex.general.created", response.json()["hex_id"], {})]


def test_comparison_ui_vote_receipt(feature_routes):
    client, receipts = feature_routes
    url = "/api/compare/record"
    vote = {"prompt": "Private prompt", "models": ["Model A", "Model B"], "winner": "tie"}
    for unqualified in ({**vote, "winner": "unknown"}, {**vote, "models": ["Model A"]}):
        assert client.post(url, json=unqualified).status_code == 200
    assert client.post(url, json=vote, headers={"Authorization": "Bearer example"}).status_code == 200
    response = client.post(url, json=vote)
    assert response.status_code == 200
    assert receipts == [("compare.vote.recorded", response.json()["id"], {})]


def test_public_endpoints_require_workflow_receipts(feature_routes):
    client, receipts = feature_routes
    for family in ("hex.general.created", "compare.vote.recorded", "skill.recording.drafted"):
        for path, body in (
                ("events", {"events": [{"eventFamily": family}]}),
                ("backfill", {"sourceFamily": "example", "records": [{"event_family": family}]})):
            response = client.post("/treehouse/achievements/" + path, json=body)
            assert response.status_code == 403
            assert response.json()["detail"]["code"] == "trusted_receipt_required"
    assert receipts == []


def test_existing_comparison_vote_once(feature_routes):
    from core.database import Comparison
    from routes.compare import compare_routes

    client, receipts = feature_routes
    with compare_routes.SessionLocal() as database:
        database.add(Comparison(id="pair", owner="reader", prompt="Private prompt",
                                model_a="A", model_b="B", endpoint_a="", endpoint_b=""))
        database.commit()
    url = "/api/compare/pair/vote"
    assert client.post(url, data={"winner": "unknown"}).status_code == 400
    assert client.post(url, data={"winner": "left"}).status_code == 200
    assert client.post(url, data={"winner": "right"}).status_code == 400
    assert receipts == [("compare.vote.recorded", "pair", {})]


@pytest.mark.asyncio
async def test_recording_draft_requires_success_and_current_source(monkeypatch):
    from contextlib import nullcontext
    from unittest.mock import AsyncMock, Mock
    from fastapi import HTTPException
    from routes import skill_recording_draft as route
    from routes.skills_routes import SkillAddRequest
    from src.openclank import achievement_producers

    source_current = AsyncMock(return_value=True)
    source = {"source_resource_id": "video", "source_revision": {"kind": "hostFingerprint", "value": "rev"},
              "source_sha256": "a" * 64, "source_object_tag": "b" * 64, "source_size": 412}
    facade = SimpleNamespace(_host_video_source=AsyncMock(return_value=(source, source_current)))
    state = SimpleNamespace(files_policy_repository=SimpleNamespace(generation=lambda: 1),
                            files_facade_state_factory=lambda _: facade, skill_history_scopes=object(),
                            auth_manager=SimpleNamespace(is_admin=lambda _: False))
    barrier = SimpleNamespace(admitted=lambda _: nullcontext())
    monkeypatch.setattr(route, "_principal", lambda _: (state, "reader", "account-1", barrier, lambda: True))
    monkeypatch.setattr(route, "resolve_resource_ref", lambda *args, **kwargs: SimpleNamespace(workspace_id="space"))
    receipt = Mock()
    monkeypatch.setattr(achievement_producers, "record_activity", receipt)
    manager = SimpleNamespace(add_recording_draft=Mock(return_value={"skill_id": "draft"}))
    request = object()
    body = SkillAddRequest(recordingRequestKey="request", recordingTarget={
        "resourceRef": "video", "expectedRevision": "rev", "anchor": {"kind": "frame", "timeMs": 2}})
    source_current.side_effect = [True, False]
    with pytest.raises(HTTPException):
        await route.create_recording_draft(request, body, manager)
    receipt.assert_not_called()
    source_current.side_effect = None
    manager.add_recording_draft.side_effect = ValueError("write failed")
    with pytest.raises(HTTPException):
        await route.create_recording_draft(request, body, manager)
    receipt.assert_not_called()
    manager.add_recording_draft.side_effect = None
    assert (await route.create_recording_draft(request, body, manager))["ok"]
    receipt.assert_called_once_with(request, "skill.recording.drafted", "draft", {}, workspace_id="space")
