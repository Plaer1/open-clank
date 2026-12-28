"""Clankshop accounting against the real preference file and lock."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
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
    manager.get_username_for_token.side_effect = {"tab": "alice", "phone": "alice", "other": "bob"}.get
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(auth_manager=manager)),
                           cookies={"open_clank_session": "tab"})


def control(browser, action="enable", generation=0):
    return shop.human_activity(browser, "alice", "a1", generation=generation, action=action)


def submit(browser, n=1, generation=1, batch_id=None):
    return shop.human_activity(browser, "alice", "a1", generation=generation,
                               batch_id=batch_id or str(uuid4()), counts={"typing": n})


def test_concurrent_devices_and_retries_survive_reload(browser):
    control(browser)
    phone = SimpleNamespace(app=browser.app, cookies={"open_clank_session": "phone"})
    batches = [str(uuid4()) for _ in range(4)]

    def send(device, batch):
        return shop.human_activity(device, "alice", "a1", batch_id=batch, generation=1,
                                   counts={"typing": 7, "notes": 1, "clicks": 2, "navigation": 1})

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(send, [browser, phone] * 4, batches + batches[::-1]))

    report = shop.human_activity(browser, "alice", "a1")
    expected = {"typing": 28, "notes": 4, "clicks": 8, "navigation": 4, "total": 44}
    assert {key: report[key] for key in expected} == expected
    assert sum(row["total"] for row in report["history"]) == 44
    assert send(browser, batches[0].upper()) == report
    raw = Path(prefs.PREFS_FILE).read_text(encoding="utf-8")
    assert all(batch not in raw for batch in batches)


def test_account_recreation_logout_and_lifecycle_fence(browser):
    control(browser)
    batch = str(uuid4())
    assert submit(browser, batch_id=batch)["typing"] == 1
    bob = SimpleNamespace(app=browser.app, cookies={"open_clank_session": "other"})
    assert shop.human_activity(bob, "bob", "b1")["history"] == []
    shop.human_activity(bob, "bob", "b1", generation=0, action="enable")
    assert shop.human_activity(bob, "bob", "b1", generation=1, batch_id=batch, counts={"notes": 1})["notes"] == 1
    before = Path(prefs.PREFS_FILE).read_bytes()
    manager = browser.app.state.auth_manager
    manager.is_account_lifecycle_fenced.return_value = True
    assert submit(browser) is None
    manager.is_account_lifecycle_fenced.return_value = False
    assert submit(bob) is None
    with ThreadPoolExecutor(max_workers=1) as pool:
        # Token expires after dispatch but before the worker takes the lock.
        with prefs.PREFERENCE_LOCK:
            pending = pool.submit(submit, browser)
            manager.get_username_for_token.side_effect = {"other": "bob", "phone": "alice"}.get
        assert pending.result(timeout=5) is None
    manager.account_id.side_effect = {"alice": "a2", "bob": "b1"}.get
    browser.cookies["open_clank_session"] = "phone"
    assert submit(browser) is None
    assert shop.human_activity(browser, "alice", "a2")["total"] == 0
    assert Path(prefs.PREFS_FILE).read_bytes() == before
    shop.human_activity(browser, "alice", "a2", generation=0, action="enable")
    assert shop.human_activity(browser, "alice", "a2", generation=1, batch_id=batch, counts={"notes": 2})["total"] == 2
    assert shop.human_activity(bob, "bob", "b1")["notes"] == 1


@pytest.mark.parametrize("actions,credits", [(19, 0), (20, 1), (21, 1)])
def test_opt_in_pause_clear_and_stale_generations(browser, actions, credits):
    initial = shop.human_activity(browser, "alice", "a1")
    assert not initial["enabled"] and initial["generation"] == 0
    assert submit(browser, generation=0) is None
    assert control(browser)["enabled"]
    assert submit(browser, actions)["total"] == actions
    assert control(browser, "pause", 1)["total"] == actions
    assert submit(browser) is None
    assert submit(browser, generation=2) is None
    assert control(browser, "enable", 1) is None
    assert control(browser, "enable", 2)["generation"] == 3
    assert submit(browser) is None
    cleared = control(browser, "clear", 3)
    assert cleared["total"] == 0 and cleared["history"] == []
    assert cleared["enabled"] and cleared["retained_credits"] == credits
    assert submit(browser, generation=3) is None
    assert control(browser, "clear", 4)["retained_credits"] == credits
    assert submit(browser, 20, generation=5)["total"] == 20
    assert control(browser, "clear", 5)["retained_credits"] == 1


def test_rate_limits_distinguish_duplicates_from_new_work(browser, monkeypatch):
    # Three minutes of retries may straddle four fixed UTC minute buckets.
    assert shop.MAX_MINUTE_BATCHES * 4 <= shop.RETRY_WINDOW
    control(browser)
    clock = Mock()
    monkeypatch.setattr(shop, "datetime", clock)
    clock.now.return_value = datetime(2026, 1, 1, tzinfo=timezone.utc)
    monkeypatch.setattr(shop, "MAX_MINUTE_BATCHES", 2)
    monkeypatch.setattr(shop, "MAX_MINUTE_ACTIONS", 30)
    batch = str(uuid4())
    assert submit(browser, 20, batch_id=batch)["total"] == 20
    with pytest.raises(shop.ActivityRateLimited):
        submit(browser, 11)
    assert submit(browser, 5)["total"] == 25
    with pytest.raises(shop.ActivityRateLimited):
        submit(browser, 1)
    assert submit(browser, 20, batch_id=batch)["total"] == 25
    clock.now.return_value += timedelta(minutes=1)
    assert submit(browser, 10)["total"] == 35


def test_overlapping_preference_writes_preserve_progress_and_settings(browser):
    control(browser)

    def update_review():
        with prefs.PREFERENCE_LOCK:
            current = prefs._load_for_user("alice")
            current[prefs._PERMISSION_REVIEW_KEY] = {"version": 1}
            prefs._save_for_user_unlocked("alice", current)

    with ThreadPoolExecutor(max_workers=4) as pool:
        writes = [pool.submit(submit, browser, 20) for _ in range(2)]
        writes.append(pool.submit(prefs._update_for_user, "alice", {"theme": "light", "font_size": 16}))
        writes.append(pool.submit(update_review))
        writes.extend(pool.submit(submit, browser, 20) for _ in range(2))
        for write in writes:
            write.result()

    saved = prefs._load_for_user("alice")
    assert saved[prefs._PERMISSION_REVIEW_KEY] == {"version": 1}
    assert saved["theme"] == "light" and saved["font_size"] == 16
    assert shop.human_activity(browser, "alice", "a1")["total"] == 80


def test_recent_active_days_do_not_truncate_lifetime_totals(browser, monkeypatch):
    control(browser)
    clock = Mock()
    monkeypatch.setattr(shop, "datetime", clock)
    monkeypatch.setattr(shop, "HISTORY_DAYS", 2)
    start = datetime(2026, 1, 1, 23, 59, 59, tzinfo=timezone.utc)
    batch = str(uuid4())
    clock.now.return_value = start
    submit(browser, 2, batch_id=batch)
    clock.now.return_value = start + timedelta(seconds=1)
    assert submit(browser, 2, batch_id=batch)["total"] == 2
    assert submit(browser, 4)["history"][0]["date"] == "2026-01-02"
    clock.now.return_value = start + timedelta(days=7)
    report = submit(browser, 8)
    assert report["typing"] == report["total"] == 14
    assert [(r["date"], r["typing"]) for r in report["history"]] == [
        ("2026-01-08", 8), ("2026-01-02", 4),
    ]


def test_generic_preference_save_cannot_mint_upgrades_or_counts(browser):
    key = prefs._CLANKSHOP_PROGRESSION
    proposed = {key: {"account_id": "a1", "version": 1, "tier": 3,
                      "peak_completed_calls": 500, "human": {"totals": {"notes": 999}}}}
    assert key not in prefs._protected_preferences({}, proposed)
    control(browser)
    submit(browser)
    current = prefs._load_for_user("alice")
    assert prefs._protected_preferences(current, proposed)[key] == current[key]


def test_legacy_tier_and_human_counts_survive_partial_agent_refresh(browser):
    prefs._save_for_user_unlocked("alice", {
        prefs._CLANKSHOP_PROGRESSION: {"account_id": "a1", "version": 1, "tier": 2},
    })
    control(browser)
    human = submit(browser, 21)

    def refresh(count, state):
        return shop.shop_progression(browser, "alice", "a1",
                                     {"completed_calls": count, "coverage": {"state": state}})

    assert refresh(2, "partial")["tier"] == 2
    assert refresh(900, "unavailable")["peak_completed_calls"] == 2
    assert refresh(520, "complete")["tier"] == 3
    assert refresh(1, "partial")["peak_completed_calls"] == 520
    assert shop.human_activity(browser, "alice", "a1") == human
    control(browser, "clear", 1)
    restored = refresh(520, "complete")
    assert restored["peak_completed_calls"] == 520 and restored["tier"] == 3
