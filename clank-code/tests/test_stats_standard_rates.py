from datetime import datetime
from fractions import Fraction

from core.stats_models import StatsEvent
from services.stats.pricing import cost_envelope, price_event, resolve_profile
from services.stats.standard_rates import REVISION, standard_schedules


def event(**changes):
    fields = dict(provider_id="openai", requested_model="gpt-6.2-sol", event_time=datetime(2026, 11, 22),
                  input_tokens=1000, output_tokens=200, cache_read_tokens=400,
                  input_tokens_state="reported", output_tokens_state="reported",
                  cache_read_tokens_state="reported", event_metadata={
                      "billing_lane": "subscription", "normalization_profile": "openai-wire-inclusive-v1"})
    fields.update(changes)
    return StatsEvent(**fields)


def test_equivalent_snapshot_and_cached_tokens():
    assert standard_schedules() is standard_schedules()
    item = event()
    result = cost_envelope([item], [], profiles={})
    assert Fraction(result["totals"]["estimated"]["USD"]) == Fraction(3240, 1_000_000)
    assert result["totals"]["billed"] == {}
    assert result["provenance"]["equivalent"]["revision"] == REVISION
    long = event(input_tokens=272001)
    assert Fraction(cost_envelope([long], [], profiles={})["totals"]["estimated"]["USD"]) == Fraction(
        271601 * 4 + 400 // 5 + 200 * 15, 1_000_000)


def test_missing_and_provider_billing():
    for item in (event(actual_model="unknown"), event(provider_id="other"), event(event_metadata={})):
        assert not cost_envelope([item], [], profiles={})["totals"]["estimated"]
    item = event()
    item.event_metadata["billed_charge"] = {"output_tokens":{"currency":"EUR","amount_minor":123,"currency_exponent":2}}
    components = price_event(item, [], inclusion_profile=resolve_profile(item, {}))
    assert [c.amount for c in components if c.category == "output_tokens"] == [Fraction(123, 100)]
    assert cost_envelope([item], [], profiles={})["totals"]["billed"] == {"EUR": "123/100"}


def test_http_estimate_owner_boundary(tmp_path):
    from types import SimpleNamespace
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from routes.stats_routes import setup_stats_routes
    from core.database import Base

    engine = create_engine(f"sqlite:///{tmp_path / 'isolated.db'}")
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine)
    with factory.begin() as db:
        for name in ("owner", "other"):
            db.add(event(id=name, replay_key=name, owner=name, source="sdk",
                         producer_revision="test", event_kind="response"))
    app = FastAPI()
    app.state.auth_manager = SimpleNamespace(users={"owner": {}})

    @app.middleware("http")
    async def identity(request, call_next):
        request.state.authenticated = True
        request.state.current_user = "owner"
        return await call_next(request)

    app.include_router(setup_stats_routes(session_factory=factory))
    response = TestClient(app).get("/api/stats/v1/cost?period=all")
    assert response.status_code == 200, response.text
    result = response.json()
    assert Fraction(result["totals"]["estimated"]["USD"]) == Fraction(3240, 1_000_000)
    assert result["provenance"]["equivalent"]["revision"] == REVISION


def test_recent_review_is_bounded_owner_scoped_and_content_free():
    import json
    import pytest
    from services.stats.privacy import identity_handle
    from services.stats.tool_evidence import review_history

    def call(session, tool, status, time_ms):
        return dict(owner="alice", terminal=True, session_id=session, tool_name=tool,
                    event_time_ms=time_ms, status=status, input="secret",
                    source_ref=dict(authority="conversation_archive", part_id=str(time_ms),
                                    session_handle=identity_handle("alice", "session_id", session)))

    facts = [call("private-a", "edit_file", "completed", 1),
             call("private-b", "apply_patch", "completed", 3),
             call("private-c", "secret-custom-tool", "error", 2)]
    review = review_history("alice", facts, limit=1)
    assert review["edits"]["count"] == 2
    assert review["edits"]["items"][0]["part_id"] == "3"
    assert review["failures"]["items"][0]["tool"] is None
    assert "secret" not in json.dumps(review) and "private-" not in json.dumps(review)
    with pytest.raises(ValueError):
        review_history("bob", facts)
    facts[0]["source_ref"]["session_handle"] = identity_handle("bob", "session_id", "private-a")
    assert review_history("alice", facts)["edits"]["count"] == 1
