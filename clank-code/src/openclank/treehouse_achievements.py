"""Account milestones earned once from acknowledged actions."""

from __future__ import annotations

import hashlib
import json
import time
from dataclasses import dataclass, field
from typing import Any, Iterable, Mapping, Sequence

# ---------------------------------------------------------------------------
# Versions
# ---------------------------------------------------------------------------

CATALOG_REVISION = "2026-12-18.1"
PREDICATE_VERSION = "2"
EVENT_SCHEMA_VERSION = 1

ULTRA_COUNT = 0

# ---------------------------------------------------------------------------
# Event kinds, results and actor policy
# ---------------------------------------------------------------------------

KIND_RECEIPT = "R"
KIND_UI = "U"
KIND_AGGREGATE = "T"

RESULT_COMMITTED = "committed"
RESULT_ACKNOWLEDGED = "acknowledged"
NON_QUALIFYING_RESULTS = frozenset({"pending", "failed", "rolled_back", "cancelled", "stale"})

# Actors that may produce qualifying user activity.
QUALIFYING_ACTOR_KINDS = frozenset({"user", "agent_on_user_request"})
# Explicitly never real-user activity.
NON_QUALIFYING_ACTOR_KINDS = frozenset(
    {"installer", "maintenance", "template_seed", "test_fixture", "import", "background_maintenance"}
)

# ---------------------------------------------------------------------------
# Event families (proposed producer contracts)
# ---------------------------------------------------------------------------

class EventFamily:
    SHELL_READY = "shell.ready"
    CONVERSATION_TURN_COMPLETED = "conversation.turn.completed"
    THEME_PREFERENCE_SAVED = "theme.preference.saved"
    DOCUMENT_SAVED = "document.saved"


@dataclass(frozen=True)
class AchievementDefinition:
    id: str
    key: str
    title: str
    rarity: str
    evidence_kind: str
    event_families: tuple[str, ...]
    summary: str
    # Aggregate achievements depend on other earned achievement ids.
    depends_on: tuple[str, ...] = ()
    # Extra secrecy notes for presentation.
    hidden_until_earned: bool = False


def _n(num: int, key: str, title: str, kind: str, families: Sequence[str], summary: str, *, depends_on: tuple[str, ...] = ()) -> AchievementDefinition:
    return AchievementDefinition(
        id=f"N{num:02d}",
        key=key,
        title=title,
        rarity="normal",
        evidence_kind=kind,
        event_families=tuple(families),
        summary=summary,
        depends_on=depends_on,
    )


# Keep existing milestones stable. Never recycle retired award identities.
CATALOG: tuple[AchievementDefinition, ...] = (
    _n(1, "oc.first-light", "First launch", KIND_UI, (EventFamily.SHELL_READY,),
       "Open the app."),
    _n(2, "oc.in-good-company", "First chat", KIND_RECEIPT, (EventFamily.CONVERSATION_TURN_COMPLETED,),
       "Get a reply in a chat."),
    _n(25, "oc.house-colours", "Customize your clanker", KIND_RECEIPT, (EventFamily.THEME_PREFERENCE_SAVED,),
       "Save a theme."),
    _n(43, "oc.first-save", "First saved file", KIND_RECEIPT, (EventFamily.DOCUMENT_SAVED,),
       "Save an edit in the Orb."),
)

BY_ID: dict[str, AchievementDefinition] = {item.id: item for item in CATALOG}
BY_KEY: dict[str, AchievementDefinition] = {item.key: item for item in CATALOG}
NORMAL_IDS: tuple[str, ...] = tuple(item.id for item in CATALOG if item.rarity != "ultra")
NORMAL_COUNT = len(NORMAL_IDS)
ULTRA_IDS: tuple[str, ...] = tuple(item.id for item in CATALOG if item.rarity == "ultra")
VISIBLE_NORMAL_IDS: tuple[str, ...] = tuple(item.id for item in CATALOG if item.rarity == "normal")
MYSTERY_IDS: tuple[str, ...] = tuple(item.id for item in CATALOG if item.rarity == "mystery")

ACTIVE_FAMILIES = frozenset(family for item in CATALOG for family in item.event_families)


@dataclass(frozen=True)
class ActivityEvent:
    """One structured evidence record.

    ``source_event_id`` is the stable producer identity used for dedupe.
    ``facts`` carries only the minimal predicate facts, never full document or
    chat bodies.
    """

    source_event_id: str
    event_family: str
    kind: str
    result: str
    actor_kind: str
    occurred_at: str
    facts: Mapping[str, Any]
    workspace_id: str | None = None
    schema_version: int = EVENT_SCHEMA_VERSION
    source_hash: str | None = None

    def normalized(self) -> dict[str, Any]:
        return {
            "source_event_id": self.source_event_id,
            "event_family": self.event_family,
            "kind": self.kind,
            "result": self.result,
            "actor_kind": self.actor_kind,
            "occurred_at": self.occurred_at,
            "workspace_id": self.workspace_id,
            "schema_version": int(self.schema_version),
            "facts": dict(self.facts),
            "source_hash": self.source_hash,
        }


class EventValidationError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _require(condition: bool, code: str, message: str) -> None:
    if not condition:
        raise EventValidationError(code, message)


def validate_event(event: ActivityEvent) -> None:
    _require(bool(event.source_event_id and str(event.source_event_id).strip()), "missing_source_event_id", "source_event_id is required")
    _require(bool(event.event_family and str(event.event_family).strip()), "missing_event_family", "event_family is required")
    _require(event.kind in {KIND_RECEIPT, KIND_UI}, "bad_kind", "kind must be R or U")
    _require(bool(event.actor_kind), "missing_actor_kind", "actor_kind is required")
    _require(event.actor_kind not in NON_QUALIFYING_ACTOR_KINDS, "non_qualifying_actor", "installer/maintenance/seed/test actors cannot award")
    _require(event.actor_kind in QUALIFYING_ACTOR_KINDS, "non_qualifying_actor", "actor_kind cannot qualify as user activity")
    _require(bool(event.occurred_at), "missing_occurred_at", "occurred_at is required")
    if event.kind == KIND_RECEIPT:
        _require(event.result == RESULT_COMMITTED, "non_qualifying_result", "R events must be committed")
    else:
        _require(event.result == RESULT_ACKNOWLEDGED, "non_qualifying_result", "U events must be acknowledged")
    _require(not isinstance(event.facts, (str, bytes)), "bad_facts", "facts must be a mapping")
    if int(event.schema_version) > EVENT_SCHEMA_VERSION:
        raise EventValidationError("schema_too_new", "event schema version is newer than this evaluator")


def event_qualifies_for_scoring(event: ActivityEvent) -> bool:
    """True when an event may contribute to an award.

    Failed/pending/rolled-back operations never qualify.  Non-user actors never
    qualify.  Malformed events raise rather than silently scoring.
    """
    validate_event(event)
    return True


# ---------------------------------------------------------------------------
# Incremental predicate state
# ---------------------------------------------------------------------------

@dataclass
class PredicateState:
    """Small counters/sets updated per event.  Never a full vault rescan."""

    counters: dict[str, int] = field(default_factory=dict)
    sets: dict[str, set[str]] = field(default_factory=dict)
    flags: dict[str, bool] = field(default_factory=dict)
    last_events: dict[str, dict[str, Any]] = field(default_factory=dict)

    def bump(self, key: str, amount: int = 1) -> int:
        value = int(self.counters.get(key, 0)) + int(amount)
        self.counters[key] = value
        return value

    def add(self, key: str, member: str) -> set[str]:
        bucket = self.sets.setdefault(key, set())
        bucket.add(member)
        return bucket

    def members(self, key: str) -> set[str]:
        return set(self.sets.get(key, set()))

    def set_flag(self, key: str, value: bool) -> None:
        self.flags[key] = bool(value)

    def flag(self, key: str) -> bool:
        return bool(self.flags.get(key, False))

    def remember(self, key: str, payload: Mapping[str, Any]) -> None:
        self.last_events[key] = dict(payload)

    def recall(self, key: str) -> dict[str, Any]:
        return dict(self.last_events.get(key, {}))

    def snapshot(self) -> dict[str, Any]:
        return {
            "counters": dict(self.counters),
            "sets": {key: sorted(value) for key, value in self.sets.items()},
            "flags": dict(self.flags),
            "last_events": {key: dict(value) for key, value in self.last_events.items()},
        }

    def restore(self, payload: Mapping[str, Any]) -> None:
        self.counters = {str(key): int(value) for key, value in dict(payload.get("counters") or {}).items()}
        self.sets = {str(key): set(value or []) for key, value in dict(payload.get("sets") or {}).items()}
        self.flags = {str(key): bool(value) for key, value in dict(payload.get("flags") or {}).items()}
        self.last_events = {str(key): dict(value) for key, value in dict(payload.get("last_events") or {}).items()}


@dataclass(frozen=True)
class Qualification:
    achievement_id: str
    evidence_refs: tuple[str, ...]
    facts: Mapping[str, Any]


def _f(event: ActivityEvent) -> Mapping[str, Any]:
    return event.facts or {}


def _truth(facts: Mapping[str, Any], name: str) -> bool:
    return bool(facts.get(name))


def _ident(facts: Mapping[str, Any], name: str) -> str:
    value = facts.get(name)
    return "" if value is None else str(value)


# --- individual deterministic checkers ------------------------------------

def _check_n01(state: PredicateState, event: ActivityEvent) -> Qualification | None:
    # First shell.ready U after the shell resolves this account and visibly mounts.
    if event.event_family != EventFamily.SHELL_READY:
        return None
    facts = _f(event)
    if not (_truth(facts, "accountResolved") and _truth(facts, "visiblyMounted")):
        return None
    if state.flag("N01"):
        return None
    state.set_flag("N01", True)
    return Qualification("N01", (event.source_event_id,), {"shellId": _ident(facts, "shellId")})


def _check_n02(state: PredicateState, event: ActivityEvent) -> Qualification | None:
    if event.event_family != EventFamily.CONVERSATION_TURN_COMPLETED:
        return None
    facts = _f(event)
    if not (_truth(facts, "userTurnPersisted") and _truth(facts, "assistantCompleted")):
        return None
    if _ident(facts, "origin") in {"seed", "import", "background_maintenance", "maintenance"}:
        return None
    if _ident(facts, "origin") and _ident(facts, "origin") not in {"user", "user_initiated", "agent_on_user_request"}:
        return None
    if not (_ident(facts, "origin") or _truth(facts, "ownerInitiated")):
        return None
    if state.flag("N02"):
        return None
    state.set_flag("N02", True)
    return Qualification("N02", (event.source_event_id,), {
        "conversationId": _ident(facts, "conversationId"),
        "sessionId": _ident(facts, "sessionId"),
        "taskId": _ident(facts, "taskId"),
    })


def _check_n25(state: PredicateState, event: ActivityEvent) -> Qualification | None:
    if _truth(event.facts, "confirmed") and _ident(event.facts, "themeDigest"):
        return Qualification("N25", (event.source_event_id,), {})


def _check_n43(state: PredicateState, event: ActivityEvent) -> Qualification | None:
    if _truth(event.facts, "confirmed"):
        return Qualification("N43", (event.source_event_id,), {})


_SINGLE_CHECKERS = {"N01": _check_n01, "N02": _check_n02, "N25": _check_n25, "N43": _check_n43}
_FAMILY_INDEX_FROZEN = {family: (item.id,) for item in CATALOG for family in item.event_families}


def families_index() -> Mapping[str, tuple[str, ...]]:
    return dict(_FAMILY_INDEX_FROZEN)


# ---------------------------------------------------------------------------
# Engine
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class AwardRecord:
    account_id: str
    achievement_id: str
    earned_at: str
    evidence_refs: tuple[str, ...]
    awarded_via: str
    facts: Mapping[str, Any] = field(default_factory=dict)
    predicate_version: str = PREDICATE_VERSION
    catalog_revision: str = CATALOG_REVISION

    def as_dict(self) -> dict[str, Any]:
        return {
            "accountId": self.account_id,
            "achievementId": self.achievement_id,
            "achievementKey": BY_ID[self.achievement_id].key,
            "earnedAt": self.earned_at,
            "evidenceRefs": list(self.evidence_refs),
            "awardedVia": self.awarded_via,
            "predicateVersion": self.predicate_version,
            "catalogRevision": self.catalog_revision,
        }


class TreeHouseAchievementEngine:
    """Deterministic account-wide award engine.

    Ingestion is idempotent on ``(account_id, source_event_id)``.  Awards are
    unique on ``(account_id, achievement_id)``.  Duplicate, out-of-order and
    backfill/live overlapping deliveries never double-award.
    """

    def __init__(self, repository: Any):
        self.repository = repository

    # -- live / backfill ingestion -----------------------------------------

    def ingest(self, account_id, events, *, via="live"):
        # Keep receipt, predicate, award and outbox writes together with reset.
        transaction = getattr(self.repository, "achievement_transaction", None)
        with transaction() if transaction else self.repository._lock:
            return self._ingest_locked(account_id, events, via=via)

    def _ingest_locked(
        self,
        account_id: str,
        events: Sequence[ActivityEvent | Mapping[str, Any]],
        *,
        via: str = "live",
    ) -> dict[str, Any]:
        account = str(account_id)
        accepted: list[str] = []
        rejected: list[dict[str, str]] = []
        new_awards: list[AwardRecord] = []
        for raw in events:
            event = self._coerce(raw)
            if event.event_family not in ACTIVE_FAMILIES:
                # Acknowledging obsolete pending receipts drains old clients without scoring them.
                accepted.append(event.source_event_id)
                continue
            try:
                event_qualifies_for_scoring(event)
            except EventValidationError as exc:
                rejected.append({"sourceEventId": getattr(event, "source_event_id", ""), "code": exc.code, "message": exc.message})
                continue
            stored = self.repository.put_activity_receipt(account, event, via=via)
            if not stored.get("inserted"):
                # Duplicate delivery: keep existing receipt, do not re-score.
                accepted.append(event.source_event_id)
                continue
            accepted.append(event.source_event_id)
            awards = self._score_event(account, event, via=via)
            new_awards.extend(awards)
        for award in new_awards:
            self.repository.enqueue_award_notification(account, award.achievement_id, batch_id=via if via == "backfill" else None)
        return {
            "accepted": accepted,
            "rejected": rejected,
            "newAwards": [item.as_dict() for item in new_awards],
        }

    def _coerce(self, raw: ActivityEvent | Mapping[str, Any]) -> ActivityEvent:
        if isinstance(raw, ActivityEvent):
            return raw
        payload = dict(raw)
        return ActivityEvent(
            source_event_id=str(payload.get("source_event_id") or payload.get("sourceEventId") or ""),
            event_family=str(payload.get("event_family") or payload.get("eventFamily") or ""),
            kind=str(payload.get("kind") or KIND_RECEIPT),
            result=str(payload.get("result") or ""),
            actor_kind=str(payload.get("actor_kind") or payload.get("actorKind") or ""),
            occurred_at=str(payload.get("occurred_at") or payload.get("occurredAt") or ""),
            facts=dict(payload.get("facts") or {}),
            workspace_id=payload.get("workspace_id") or payload.get("workspaceId"),
            schema_version=int(payload.get("schema_version") or payload.get("schemaVersion") or EVENT_SCHEMA_VERSION),
            source_hash=payload.get("source_hash") or payload.get("sourceHash"),
        )

    def _score_event(self, account_id: str, event: ActivityEvent, *, via: str) -> list[AwardRecord]:
        state = self._load_state(account_id)
        earned = set(self.repository.earned_achievement_ids(account_id))
        produced: list[AwardRecord] = []
        checkers = _FAMILY_INDEX_FROZEN.get(event.event_family, ())
        for name in checkers:
            if event.kind != BY_ID[name].evidence_kind:
                continue
            qualification = _SINGLE_CHECKERS[name](state, event)
            if qualification is None:
                continue
            if qualification.achievement_id in earned:
                continue
            record = self._commit_award(account_id, qualification, via=via, occurred_at=event.occurred_at)
            if record is not None:
                produced.append(record)
                earned.add(record.achievement_id)
        self._save_state(account_id, state)
        return produced

    def _commit_award(self, account_id: str, qualification: Qualification, *, via: str, occurred_at: str) -> AwardRecord | None:
        record = AwardRecord(
            account_id=account_id,
            achievement_id=qualification.achievement_id,
            earned_at=occurred_at or _now_iso(),
            evidence_refs=tuple(qualification.evidence_refs),
            awarded_via=via,
            facts=dict(qualification.facts),
        )
        stored = self.repository.put_achievement_award(record)
        if not stored.get("inserted"):
            return None
        return record

    def _load_state(self, account_id: str) -> PredicateState:
        state = PredicateState()
        payload = self.repository.get_predicate_state(account_id)
        if payload:
            state.restore(payload)
        return state

    def _save_state(self, account_id: str, state: PredicateState) -> None:
        self.repository.put_predicate_state(account_id, state.snapshot())

    # -- presentation ------------------------------------------------------

    def presentation(self, account_id: str, *, admin: bool = False) -> dict[str, Any]:
        presentation = build_presentation(self.repository.earned_achievement_ids(account_id), admin=admin)
        # Presentation metadata comes from the same account's existing award.
        # Reference identifiers stay diagnostic; no underlying payload is copied.
        for entry in presentation["entries"]:
            if not entry.get("earned"):
                continue
            award = self.repository.get_achievement_award(account_id, entry["id"])
            if award:
                entry["earnedAt"] = award.get("earned_at")
                entry["evidenceRefs"] = list((award.get("evidence") or {}).get("evidenceRefs") or [])
        return presentation

    # -- backfill ----------------------------------------------------------

    def backfill(self, account_id, source_family, records, *, cursor=None):
        with self.repository._lock:
            return self._backfill_locked(account_id, source_family, records, cursor=cursor)

    def _backfill_locked(
        self,
        account_id: str,
        source_family: str,
        records: Sequence[Mapping[str, Any]],
        *,
        cursor: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Ingest historical structured evidence with resumable cursors.

        Only compatible structured proof is accepted.  Ambiguous owner/history,
        digest-only restore claims and prose descriptions are rejected.  No LLM
        reads Lore/chat to decide achievements.
        """
        events: list[ActivityEvent] = []
        rejected: list[dict[str, str]] = []
        for record in records:
            try:
                events.append(self._backfill_event(source_family, record))
            except EventValidationError as exc:
                rejected.append({"sourceEventId": str(record.get("source_event_id") or record.get("sourceEventId") or ""), "code": exc.code, "message": exc.message})
        result = self.ingest(account_id, events, via="backfill")
        result["rejected"] = rejected + result.get("rejected", [])
        self.repository.put_backfill_cursor(account_id, source_family, {
            "cursor": dict(cursor or {}),
            "predicateVersion": PREDICATE_VERSION,
            "catalogRevision": CATALOG_REVISION,
            "processed": len(events),
        })
        return result

    def _backfill_event(self, source_family: str, record: Mapping[str, Any]) -> ActivityEvent:
        evidence_kind = str(record.get("evidence_kind") or record.get("evidenceKind") or "")
        if evidence_kind not in {KIND_RECEIPT, KIND_UI}:
            raise EventValidationError("bad_evidence_kind", "backfill evidence must be structured R or U proof")
        if record.get("prose") or record.get("description_only"):
            raise EventValidationError("prose_evidence", "prose descriptions cannot mint action evidence")
        if record.get("digest_only") or record.get("receiptKind") == "ObservedAfterOnly":
            raise EventValidationError("digest_only", "digest-only restore claims are insufficient")
        if not record.get("owner_account_id") and not record.get("ownerAccountId") and not record.get("account_id"):
            raise EventValidationError("ambiguous_owner", "historical evidence must carry an explicit owner")
        payload = dict(record)
        payload.setdefault("kind", evidence_kind)
        payload.setdefault("result", RESULT_COMMITTED if evidence_kind == KIND_RECEIPT else RESULT_ACKNOWLEDGED)
        payload.setdefault("actor_kind", record.get("actor_kind") or record.get("actorKind") or "user")
        payload.setdefault("actorKind", payload["actor_kind"])
        event = self._coerce(payload)
        if event.source_hash is None and record.get("source_hash"):
            event = ActivityEvent(**{**event.normalized(), "source_hash": record.get("source_hash")})
        # Bind the source family into the stable identity so backfill records
        # keep a distinct receipt identity from live delivery.  Overlap between
        # live and backfill is deduped at the award layer (once per account per
        # achievement), not the receipt layer.
        if source_family and not event.source_event_id.startswith(f"{source_family}:"):
            event = ActivityEvent(
                source_event_id=f"{source_family}:{event.source_event_id}",
                event_family=event.event_family,
                kind=event.kind,
                result=event.result,
                actor_kind=event.actor_kind,
                occurred_at=event.occurred_at,
                facts=event.facts,
                workspace_id=event.workspace_id,
                schema_version=event.schema_version,
                source_hash=event.source_hash,
            )
        return event


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# ---------------------------------------------------------------------------
# Presentation rules
# ---------------------------------------------------------------------------

def build_presentation(earned_ids: Iterable[str], *, admin: bool = False) -> dict[str, Any]:
    earned = set(earned_ids).intersection(BY_ID)
    entries = [{
        "id": item.id, "key": item.key, "title": item.title, "summary": item.summary,
        "earned": item.id in earned, "locked": item.id not in earned,
        "rarity": item.rarity, "evidenceKind": item.evidence_kind,
    } for item in CATALOG]
    return {
        "catalogRevision": CATALOG_REVISION, "predicateVersion": PREDICATE_VERSION,
        "counter": f"{len(earned)}/{len(entries)}", "normalTotal": len(entries),
        "normalEarned": len(earned), "entries": entries, "earnedIds": sorted(earned),
    }


def payload_digest(payload: Mapping[str, Any]) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()
