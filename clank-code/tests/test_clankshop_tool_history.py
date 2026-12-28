"""Daily Workshop counts use the same scoped facts as the lifetime roster."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

from services.stats import clankshop as shop


def test_tool_calendar_window_and_missing_dates(monkeypatch):
    today = datetime(2026, 12, 31, tzinfo=timezone.utc)
    clock = MagicMock()
    clock.now.return_value = today
    monkeypatch.setattr(shop, "datetime", clock)

    def fact(days, status, generation="a"):
        stamp = None if days is None else int((today - timedelta(days=days)).timestamp() * 1000)
        return dict(session_id="chat", runtime_generation=generation, actor_id="worker",
                    event_time_ms=stamp, status=status, terminal=status != "running")

    facts = [fact(0, "completed"), fact(0, "running"), fact(89, "error"),
             fact(90, "completed"), fact(None, "failed", "b")]
    coverage = {"state": "reported"}
    monkeypatch.setattr(shop, "load_evidence", lambda *a, **k: {"facts": facts, "coverage": coverage})
    monkeypatch.setattr(shop, "_tool_usage_links", lambda *a, **k: {})
    monkeypatch.setattr(shop, "_install_progress_handler", lambda *a: None)
    monkeypatch.setattr(shop, "_handle", lambda owner, kind, key: key)
    monkeypatch.setattr(shop, "identity_handle", lambda owner, kind, key: key)
    db = MagicMock()
    db.query.return_value.filter.return_value.order_by.return_value.limit.return_value.all.return_value = []

    def read():
        return shop.shop_tool_totals(db, SimpleNamespace(owner="alice"),
                                     (SimpleNamespace(events=[]), False), cancel_event=None, deadline=None)

    report = read()
    tools = report["tools"]
    assert (tools["calls"], tools["completed_calls"], tools["failures"]) == (5, 2, 2)
    assert tools["history_partial"]
    assert tools["history"] == [
        {"date": "2026-12-31", "calls": 2, "completed_calls": 1, "failures": 0},
        {"date": "2026-10-03", "calls": 1, "completed_calls": 0, "failures": 1},
    ]
    a, b = report["actors"]
    assert a["history"] == tools["history"] and not a["history_partial"]
    assert b["history"] == [] and b["history_partial"]
    assert a["failed_tools"] == b["failed_tools"] == 1
    coverage["state"] = "partial"
    assert read()["actors"][0]["history_partial"]
