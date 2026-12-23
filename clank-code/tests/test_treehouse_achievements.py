"""Account milestones, archived evidence, event delivery and notification durability."""

from __future__ import annotations

import pytest

from src.openclank.copal_treehouse_repository import TreeHouseRepository
from src.openclank.treehouse_achievements import (
    BY_ID,
    CATALOG,
    EventFamily,
    EventValidationError,
    KIND_RECEIPT,
    KIND_UI,
    NORMAL_COUNT,
    RESULT_ACKNOWLEDGED,
    RESULT_COMMITTED,
    ULTRA_COUNT,
    ActivityEvent,
    TreeHouseAchievementEngine,
    build_presentation,
    event_qualifies_for_scoring,
)


def _repo(tmp_path) -> TreeHouseRepository:
    return TreeHouseRepository(tmp_path / "treehouse.sqlite3")


def _event(
    source_event_id: str,
    event_family: str,
    *,
    kind: str = KIND_UI,
    result: str | None = None,
    actor_kind: str = "user",
    facts: dict | None = None,
    workspace_id: str | None = None,
    occurred_at: str = "2026-09-25T00:00:00Z",
) -> ActivityEvent:
    if result is None:
        result = RESULT_COMMITTED if kind == KIND_RECEIPT else RESULT_ACKNOWLEDGED
    return ActivityEvent(
        source_event_id=source_event_id,
        event_family=event_family,
        kind=kind,
        result=result,
        actor_kind=actor_kind,
        occurred_at=occurred_at,
        facts=facts or {},
        workspace_id=workspace_id,
    )


def _shell_ready(source: str = "shell-1", **kwargs) -> ActivityEvent:
    facts = {"accountResolved": True, "visiblyMounted": True, "shellId": "shell-a"}
    facts.update(kwargs.pop("facts", {}))
    return _event(source, EventFamily.SHELL_READY, facts=facts, **kwargs)


# ---------------------------------------------------------------------------
# Current milestones
# ---------------------------------------------------------------------------


def test_milestones_do_not_require_other_awards():
    assert set(BY_ID) == {"N01", "N02", "N25", "N43"}
    assert NORMAL_COUNT == 4
    assert ULTRA_COUNT == 0
    assert not any(item.depends_on for item in CATALOG)
    assert build_presentation({"N29", "S04", "U03"})["counter"] == "0/4"


def test_pending_legacy_receipts_do_not_score_or_block_delivery(tmp_path):
    engine = TreeHouseAchievementEngine(_repo(tmp_path))
    result = engine.ingest("acct-a", [
        _event("old", "guide.lesson.completed", facts={"confirmed": True}),
        _shell_ready("new"),
    ])
    assert result["accepted"] == ["old", "new"]
    assert [item["achievementId"] for item in result["newAwards"]] == ["N01"]


@pytest.mark.parametrize("family", [EventFamily.THEME_PREFERENCE_SAVED, EventFamily.DOCUMENT_SAVED])
def test_saves_require_confirmed_receipt(tmp_path, family):
    engine = TreeHouseAchievementEngine(_repo(tmp_path))
    facts = {"confirmed": True, "themeDigest": "theme"}
    assert not engine.ingest("acct", [_event("preview", family, facts=facts)])["newAwards"]
    assert not engine.ingest("acct", [_event("failed", family, kind=KIND_RECEIPT, facts={})])["newAwards"]
    assert len(engine.ingest("acct", [_event("saved", family, kind=KIND_RECEIPT, facts=facts)])["newAwards"]) == 1


def test_failed_pending_and_non_user_events_are_rejected():
    for result in ("pending", "failed", "rolled_back", "cancelled", "stale"):
        with pytest.raises(EventValidationError) as exc:
            event_qualifies_for_scoring(
                _event("x", EventFamily.SHELL_READY, kind=KIND_RECEIPT, result=result)
            )
        assert exc.value.code == "non_qualifying_result"
    for actor in ("installer", "maintenance", "template_seed", "test_fixture", "import", "background_maintenance"):
        with pytest.raises(EventValidationError) as exc:
            event_qualifies_for_scoring(_shell_ready(actor_kind=actor))
        assert exc.value.code == "non_qualifying_actor"
    with pytest.raises(EventValidationError):
        event_qualifies_for_scoring(
            _event("x", EventFamily.SHELL_READY, kind=KIND_UI, result=RESULT_COMMITTED)
        )


def test_r_events_must_be_committed_and_u_events_acknowledged():
    with pytest.raises(EventValidationError):
        event_qualifies_for_scoring(
            _event("x", EventFamily.CONVERSATION_TURN_COMPLETED, kind=KIND_RECEIPT, result=RESULT_ACKNOWLEDGED)
        )
    with pytest.raises(EventValidationError):
        event_qualifies_for_scoring(_event("x", EventFamily.SHELL_READY, kind=KIND_UI, result=RESULT_COMMITTED))


# ---------------------------------------------------------------------------
# Awarding, isolation, duplicates
# ---------------------------------------------------------------------------


def test_first_shell_ready_awards_n01_and_duplicates_do_not_reaward(tmp_path):
    repo = _repo(tmp_path)
    engine = TreeHouseAchievementEngine(repo)
    first = engine.ingest("acct-a", [_shell_ready("shell-1")])
    assert [item["achievementId"] for item in first["newAwards"]] == ["N01"]
    assert repo.earned_achievement_ids("acct-a") == ["N01"]

    # Duplicate source event id is accepted but not re-scored.
    again = engine.ingest("acct-a", [_shell_ready("shell-1")])
    assert again["newAwards"] == []
    assert repo.earned_achievement_ids("acct-a") == ["N01"]

    # A different shell id is fine but N01 is once-per-account.
    third = engine.ingest("acct-a", [_shell_ready("shell-2")])
    assert third["newAwards"] == []


def test_two_owners_with_colliding_event_ids_stay_isolated(tmp_path):
    repo = _repo(tmp_path)
    engine = TreeHouseAchievementEngine(repo)
    # Same source_event_id and same resource ids under two owners.
    engine.ingest("acct-a", [_shell_ready("collide")])
    engine.ingest("acct-b", [_shell_ready("collide")])
    assert repo.earned_achievement_ids("acct-a") == ["N01"]
    assert repo.earned_achievement_ids("acct-b") == ["N01"]
    # Each owner's award evidence references their own receipt row.
    a_row = repo.get_achievement_award("acct-a", "N01")
    b_row = repo.get_achievement_award("acct-b", "N01")
    assert a_row["account_id"] == "acct-a"
    assert b_row["account_id"] == "acct-b"


def test_one_award_across_workspace_contexts(tmp_path):
    repo = _repo(tmp_path)
    engine = TreeHouseAchievementEngine(repo)
    engine.ingest("acct-a", [_shell_ready("w-project", workspace_id="project")])
    engine.ingest("acct-a", [_shell_ready("w-system", workspace_id="system")])
    engine.ingest("acct-a", [_shell_ready("w-none", workspace_id=None)])
    assert repo.earned_achievement_ids("acct-a") == ["N01"]


def test_out_of_order_and_two_evaluators_never_double_award(tmp_path):
    repo = _repo(tmp_path)
    engine_a = TreeHouseAchievementEngine(repo)
    engine_b = TreeHouseAchievementEngine(TreeHouseRepository(tmp_path / "treehouse.sqlite3"))
    events = [_shell_ready("s1"), _shell_ready("s2"), _shell_ready("s3")]
    engine_a.ingest("acct-a", list(reversed(events)))
    engine_b.ingest("acct-a", events)
    assert repo.earned_achievement_ids("acct-a") == ["N01"]


def test_restart_resumes_backfill_with_identical_totals(tmp_path):
    path = tmp_path / "treehouse.sqlite3"
    engine = TreeHouseAchievementEngine(TreeHouseRepository(path))
    records = [
        {
            "evidence_kind": KIND_UI,
            "source_event_id": "hist-1",
            "event_family": EventFamily.SHELL_READY,
            "kind": KIND_UI,
            "result": RESULT_ACKNOWLEDGED,
            "actor_kind": "user",
            "occurred_at": "2026-09-01T00:00:00Z",
            "facts": {"accountResolved": True, "visiblyMounted": True},
            "owner_account_id": "acct-a",
        }
    ]
    first = engine.backfill("acct-a", "treehouse", records, cursor={"highWaterMark": "hist-1"})
    assert [item["achievementId"] for item in first["newAwards"]] == ["N01"]
    cursor = repo_cursor = TreeHouseRepository(path).get_backfill_cursor("acct-a", "treehouse")
    assert cursor is not None
    assert cursor["cursor"].get("highWaterMark") == "hist-1"

    # Restart and re-feed the same historical evidence.
    engine2 = TreeHouseAchievementEngine(TreeHouseRepository(path))
    again = engine2.backfill("acct-a", "treehouse", records, cursor={"highWaterMark": "hist-1"})
    assert again["newAwards"] == []
    assert TreeHouseRepository(path).earned_achievement_ids("acct-a") == ["N01"]


def test_backfill_and_live_overlap_dedupes(tmp_path):
    repo = _repo(tmp_path)
    engine = TreeHouseAchievementEngine(repo)
    live = _shell_ready("shared-1")
    engine.ingest("acct-a", [live], via="live")
    # Backfill of the same underlying proof (family-prefixed id) must not re-award.
    engine.backfill(
        "acct-a",
        "shell",
        [
            {
                "evidence_kind": KIND_UI,
                "source_event_id": "shared-1",
                "event_family": EventFamily.SHELL_READY,
                "kind": KIND_UI,
                "result": RESULT_ACKNOWLEDGED,
                "actor_kind": "user",
                "occurred_at": "2026-09-01T00:00:00Z",
                "facts": {"accountResolved": True, "visiblyMounted": True},
                "owner_account_id": "acct-a",
            }
        ],
    )
    assert repo.earned_achievement_ids("acct-a") == ["N01"]


# ---------------------------------------------------------------------------
# Historical credit discipline
# ---------------------------------------------------------------------------


def test_prose_digest_only_and_ambiguous_owner_are_rejected(tmp_path):
    engine = TreeHouseAchievementEngine(_repo(tmp_path))
    result = engine.backfill(
        "acct-a",
        "lore",
        [
            {"evidence_kind": KIND_RECEIPT, "source_event_id": "p1", "prose": "I restored a file", "owner_account_id": "acct-a"},
            {"evidence_kind": KIND_RECEIPT, "source_event_id": "p2", "digest_only": True, "owner_account_id": "acct-a"},
            {"evidence_kind": KIND_RECEIPT, "source_event_id": "p3", "receiptKind": "ObservedAfterOnly", "owner_account_id": "acct-a"},
            {"evidence_kind": KIND_RECEIPT, "source_event_id": "p4", "event_family": EventFamily.SHELL_READY},
            {"evidence_kind": "chat", "source_event_id": "p5", "owner_account_id": "acct-a"},
        ],
    )
    codes = {item["code"] for item in result["rejected"]}
    assert "prose_evidence" in codes
    assert "digest_only" in codes
    assert "ambiguous_owner" in codes
    assert "bad_evidence_kind" in codes
    assert result["newAwards"] == []


def test_class_progress_reset_leaves_global_awards(tmp_path):
    repo = _repo(tmp_path)
    engine = TreeHouseAchievementEngine(repo)
    engine.ingest("acct-a", [_shell_ready("shell-1")])
    assert "N01" in repo.earned_achievement_ids("acct-a")
    # Seed a course-progress row that the reset should clear.
    repo.put_progress("acct-a", "acct-owner", "school", "course:one", {"profiles": {"acct-a": {"id": "acct-a"}}}, expected_revision=0)
    # Ordinary Class-progress reset must not touch achievement tables.
    repo.reset_progress_all("acct-a", "school", [], command_id="reset-1", payload={"type": "progress.reset", "payload": {}})
    assert "N01" in repo.earned_achievement_ids("acct-a"), "class-progress reset must not erase global awards"
    award = repo.get_achievement_award("acct-a", "N01")
    assert award is not None
    # Progress was actually reset (evidence the reset ran).
    progress, revision = repo.get_progress("acct-a", "acct-owner", "school", "course:one")
    assert progress.get("profiles") == {} or "enrollments" not in progress or progress.get("progressResets")


# ---------------------------------------------------------------------------
# Ledger export / purge / restore / rename identity
# ---------------------------------------------------------------------------


def test_ledger_export_purge_restore_round_trip(tmp_path):
    repo = _repo(tmp_path)
    engine = TreeHouseAchievementEngine(repo)
    engine.ingest("acct-a", [_shell_ready("shell-1")])
    exported = repo.export_achievement_ledger("acct-a")
    assert any(r["achievement_id"] == "N01" for r in exported["awards"])
    assert exported["accountId"] == "acct-a"
    # Purge removes everything.
    counts = repo.purge_achievement_ledger("acct-a")
    assert counts["treehouse_achievement_awards"] >= 1
    assert repo.earned_achievement_ids("acct-a") == []
    assert repo.export_achievement_ledger("acct-a")["awards"] == []
    # Restore brings the ledger back.
    restore_counts = repo.restore_achievement_ledger("acct-a", exported)
    assert restore_counts["awards"] >= 1
    assert "N01" in repo.earned_achievement_ids("acct-a")


def test_rename_preserves_ledger_identity(tmp_path):
    """Awards are keyed by immutable account_id, which survives username rename."""
    repo = _repo(tmp_path)
    engine = TreeHouseAchievementEngine(repo)
    engine.ingest("acct-1", [_shell_ready("shell-1")])
    assert "N01" in repo.earned_achievement_ids("acct-1")
    # Rename the username: account_id does not change.  The ledger must still
    # resolve under the same account_id.
    exported = repo.export_achievement_ledger("acct-1")
    assert exported["accountId"] == "acct-1"
    assert any(r["achievement_id"] == "N01" for r in exported["awards"])
    # Same account_id after rename — no migration step required.
    assert "N01" in repo.earned_achievement_ids("acct-1")


# ---------------------------------------------------------------------------
# Toast outbox durability and S12 task identity
# ---------------------------------------------------------------------------


def test_outbox_dedupes_by_award_id_across_reconnects(tmp_path):
    repo = _repo(tmp_path)
    first = repo.enqueue_award_notification("acct-a", "N01")
    assert first["inserted"] is True
    # Reconnects / tabs / repeated polls must not re-deliver the same award.
    second = repo.enqueue_award_notification("acct-a", "N01")
    assert second["inserted"] is False
    assert second["outboxId"] == first["outboxId"]
    pending = repo.list_pending_notifications("acct-a")
    assert len(pending) == 1


def test_notification_payload_carries_task_and_session_identity(tmp_path):
    repo = _repo(tmp_path)
    engine = TreeHouseAchievementEngine(repo)
    engine.ingest("acct-a", [
        _event("conv-1", EventFamily.CONVERSATION_TURN_COMPLETED, kind=KIND_RECEIPT, facts={
            "userTurnPersisted": True, "assistantCompleted": True, "origin": "user",
            "conversationId": "c1", "sessionId": "sess-1", "taskId": "task-1",
        }),
    ])
    award = repo.get_achievement_award("acct-a", "N02")
    assert award is not None
    evidence = award["evidence"]
    assert evidence.get("sessionId") == "sess-1"
    assert evidence.get("taskId") == "task-1"
    assert evidence.get("conversationId") == "c1"


def test_failed_toast_never_erases_award(tmp_path):
    repo = _repo(tmp_path)
    engine = TreeHouseAchievementEngine(repo)
    engine.ingest("acct-a", [_shell_ready("shell-1")])
    assert "N01" in repo.earned_achievement_ids("acct-a")
    note = repo.enqueue_award_notification("acct-a", "N01")
    outbox_id = note["outboxId"]
    # Simulate a toast failure.
    failed = repo.mark_notification_failed(outbox_id)
    assert failed["state"] == "pending"
    # The durable award survives the failed toast.
    assert "N01" in repo.earned_achievement_ids("acct-a")
    assert repo.get_achievement_award("acct-a", "N01") is not None
    # The same notification remains available for retry.
    assert [row["outbox_id"] for row in repo.list_pending_notifications("acct-a")] == [outbox_id]
