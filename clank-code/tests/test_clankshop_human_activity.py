"""Exercise real preference persistence, including overlapping browser deliveries."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest

from routes import prefs_routes as prefs
from services.stats import clankshop as shop


@pytest.fixture
def browser(tmp_path, monkeypatch):
    monkeypatch.setattr(prefs, "PREFS_FILE", str(tmp_path / "prefs.json"))
    manager = Mock()
    manager.account_id.side_effect = {"alice": "a1", "bob": "b1"}.get
    manager.is_account_lifecycle_fenced.return_value = False
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(auth_manager=manager)))


def test_concurrent_tabs_and_retries_survive_reload(browser):
    batches = [str(uuid4()) for _ in range(4)]

    def submit(batch):
        return shop.human_activity(browser, "alice", "a1", batch_id=batch,
                                   counts={"typing": 7, "notes": 1, "clicks": 2, "navigation": 1})

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(submit, batches + batches[::-1]))

    report = shop.human_activity(browser, "alice", "a1")
    assert report == {"typing": 28, "notes": 4, "clicks": 8, "navigation": 4,
                      "total": 44, "history": report["history"]}
    assert sum(row["total"] for row in report["history"]) == 44
    assert submit(batches[0].upper()) == report
    raw = Path(prefs.PREFS_FILE).read_text(encoding="utf-8")
    assert all(batch not in raw for batch in batches)


def test_account_recreation_and_lifecycle_fence(browser):
    batch = str(uuid4())
    submit = {"batch_id": batch, "counts": {"notes": 1}}
    assert shop.human_activity(browser, "alice", "a1", **submit)["notes"] == 1
    assert shop.human_activity(browser, "bob", "b1")["history"] == []
    assert shop.human_activity(browser, "bob", "b1", **submit)["notes"] == 1
    before = Path(prefs.PREFS_FILE).read_bytes()
    manager = browser.app.state.auth_manager
    manager.is_account_lifecycle_fenced.return_value = True
    assert shop.human_activity(browser, "alice", "a1", batch_id=str(uuid4()), counts={"notes": 2}) is None
    manager.is_account_lifecycle_fenced.return_value = False
    manager.account_id.side_effect = {"alice": "a2", "bob": "b1"}.get
    assert shop.human_activity(browser, "alice", "a1", **submit) is None
    assert shop.human_activity(browser, "alice", "a2")["total"] == 0
    assert Path(prefs.PREFS_FILE).read_bytes() == before
    assert shop.human_activity(browser, "alice", "a2", **submit)["total"] == 1
    assert shop.human_activity(browser, "bob", "b1")["notes"] == 1


def test_recent_active_days_do_not_truncate_lifetime_totals(browser, monkeypatch):
    clock = Mock()
    monkeypatch.setattr(shop, "datetime", clock)
    monkeypatch.setattr(shop, "HISTORY_DAYS", 2)
    for day in (1, 1, 4, 8):
        clock.now.return_value = datetime(2026, 1, day, tzinfo=timezone.utc)
        shop.human_activity(browser, "alice", "a1", batch_id=str(uuid4()), counts={"clicks": day})
    report = shop.human_activity(browser, "alice", "a1")
    assert report["clicks"] == report["total"] == 14
    assert [(r["date"], r["clicks"]) for r in report["history"]] == [
        ("2026-01-08", 8), ("2026-01-04", 4),
    ]


def test_generic_preference_save_cannot_mint_upgrades_or_counts(browser):
    key = prefs._CLANKSHOP_PROGRESSION
    proposed = {key: {"account_id": "a1", "version": 1, "tier": 3,
                      "peak_completed_calls": 500, "human": {"totals": {"notes": 999}}}}
    assert key not in prefs._protected_preferences({}, proposed)
    shop.human_activity(browser, "alice", "a1", batch_id=str(uuid4()), counts={"notes": 1})
    current = prefs._load_for_user("alice")
    assert prefs._protected_preferences(current, proposed)[key] == current[key]


def test_legacy_tier_and_human_counts_survive_partial_agent_refresh(browser):
    prefs._save_for_user_unlocked("alice", {
        prefs._CLANKSHOP_PROGRESSION: {"account_id": "a1", "version": 1, "tier": 2},
    })
    human = shop.human_activity(browser, "alice", "a1", batch_id=str(uuid4()), counts={"typing": 1000})

    def refresh(count, state):
        return shop.shop_progression(browser, "alice", "a1",
                                     {"completed_calls": count, "coverage": {"state": state}})

    assert refresh(2, "partial")["tier"] == 2
    assert refresh(900, "unavailable")["peak_completed_calls"] == 2
    assert refresh(520, "complete")["tier"] == 3
    assert refresh(1, "partial")["peak_completed_calls"] == 520
    assert shop.human_activity(browser, "alice", "a1") == human
