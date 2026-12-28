"""Bounded account rollup for Clankshop's measured activity."""

from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from hashlib import blake2s
from uuid import UUID

from core.database import Session as DbSession
from services.stats.activity import _handle, _tool_usage_links
from services.stats.privacy import identity_handle
from services.stats.query import _aggregate, _event_state, _install_progress_handler
from services.stats.tool_evidence import cohort, load_evidence


PROGRESSION_VERSION = 1
UPGRADES = ((25, "Bench lighting"), (100, "Station trim"), (500, "Workshop finish"))
ROSTER_LIMIT = 1000
HUMAN_FIELDS = ("notes", "typing", "clicks", "navigation")
HISTORY_DAYS = 90
RETRY_WINDOW = 512
# Mirror the automatic parts in clankshopIdleModel.js. Clear keeps the
# highest installed part, never the number of actions that purchased it.
IDLE_THRESHOLDS = (1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000,
                   10000, 25000, 50000, 100000, 250000)
MAX_BATCH_ACTIONS = 200
MAX_MINUTE_ACTIONS = 2400
# Three minutes can overlap four UTC minute buckets. At most 480 batches
# can therefore land during a retry window, below the 512-receipt bound.
MAX_MINUTE_BATCHES = 120


class ActivityRateLimited(Exception):
    """New activity exceeded the account's write or action budget."""


def _token_totals(events):
    return {
        field: _aggregate([(getattr(event, field), _event_state(event, field)) for event in events])
        for field in ("input_tokens", "output_tokens")
    }


def _tool_history(days, partial):
    return {"history": [days[day] for day in sorted(days, reverse=True)],
            "history_partial": partial}


def _session_label(handle):
    # Account-wide history can span confidential workspaces. Keep the full
    # opaque handle for navigation and show only its stable suffix.
    return f"Chat · {handle[-10:]}" if handle else "Unattributed work"


def shop_tool_totals(db, scope, admitted, *, cancel_event, deadline):
    projection, truncated = admitted
    evidence = load_evidence(scope.owner, cancel_event=cancel_event, deadline=deadline)
    facts = evidence["facts"]
    links = _tool_usage_links(db, scope.owner, scope, projection, truncated,
                              cancel_event=cancel_event, deadline=deadline, retain_events=True).get("events", {})
    completed = Counter()
    failed = Counter()
    calls = Counter()
    today = datetime.now(timezone.utc).date()
    first_day = today - timedelta(days=HISTORY_DAYS - 1)
    by_actor = defaultdict(dict)
    all_days = {}
    undated = set()
    partial = evidence["coverage"].get("state") in {"unavailable", "partial"}
    candidates = defaultdict(set)
    attributed_events = {}
    for fact in facts:
        # These are archive actor identities, scoped to the source session and
        # runtime generation. A display name or a root rollup is not identity.
        key = (fact.get("session_id"), fact.get("runtime_generation"), fact.get("actor_id"))
        calls[key] += 1
        terminal = bool(fact.get("terminal"))
        success = terminal and fact.get("status") == "completed"
        failure = terminal and fact.get("status") in {"failed", "error"}
        if success:
            completed[key] += 1
        if failure:
            failed[key] += 1
        # Date coalesced operations by the archive's last canonical update.
        # Missing dates affect calendar coverage but not lifetime counts.
        stamp = fact.get("event_time_ms")
        if type(stamp) not in (int, float) or not 0 < stamp < 253402300799000:
            undated.add(key)
        else:
            day = date(1970, 1, 1) + timedelta(days=int(stamp) // 86_400_000)
            if day > today:
                undated.add(key)
            elif day >= first_day:
                for days in (all_days, by_actor[key]):
                    row = days.setdefault(day, {"date": day.isoformat(), "calls": 0,
                                                "completed_calls": 0, "failures": 0})
                    row["calls"] += 1
                    row["completed_calls"] += int(success)
                    row["failures"] += int(failure)
        join = (fact.get("qualified_tool") or {}).get("join_handle")
        event = links.get(join)
        if event is not None and all(key):
            candidates[event.id].add(key)
            attributed_events[event.id] = event

    actor_events = defaultdict(list)
    for event_id, keys in candidates.items():
        if len(keys) == 1:
            actor_events[next(iter(keys))].append(attributed_events[event_id])

    session_events = defaultdict(list)
    for event in projection.events:
        session_events[event.session_id].append(event)
    handle = lambda session: identity_handle(scope.owner, "session_id", session) if session else None

    raw = _install_progress_handler(db, cancel_event, deadline)
    try:
        sessions = db.query(DbSession.id).filter(DbSession.owner == scope.owner).order_by(
            DbSession.updated_at.desc(), DbSession.id
        ).limit(ROSTER_LIMIT + 1).all()
    finally:
        if raw is not None:
            raw.set_progress_handler(None, 0)
    openable = {row[0] for row in sessions[:ROSTER_LIMIT]}
    tools_per_session = Counter()
    for (session, _, _), count in calls.items():
        tools_per_session[session] += count
    session_keys = sorted(set(session_events) | set(tools_per_session) | openable,
                          key=lambda session: (session not in openable, session or ""))
    actor_rows = []
    for (session, generation, actor), count in calls.most_common(ROSTER_LIMIT):
        if not (session and generation and actor):
            continue
        session_handle = handle(session)
        actor_rows.append({
            "key": _handle(scope.owner, "actor", repr((session, generation, actor))),
            "session": session_handle,
            "scope": _session_label(session_handle),
            "main": actor == "main",
            "tools": count,
            "completed_tools": completed[(session, generation, actor)],
            "failed_tools": failed[(session, generation, actor)],
            **_tool_history(by_actor[(session, generation, actor)],
                            partial or (session, generation, actor) in undated),
            "attributed_tokens": _token_totals(actor_events[(session, generation, actor)]),
        })
    session_rows = []
    for session in session_keys[:ROSTER_LIMIT]:
        session_handle = handle(session)
        session_rows.append({
            "key": session_handle,
            "label": _session_label(session_handle),
            "openable": session in openable,
            "tools": tools_per_session[session],
            "tokens": _token_totals(session_events[session]),
        })
    return {
        "tools": {**cohort(facts, evidence["coverage"]), "completed_calls": sum(completed.values()),
                  **_tool_history(all_days, partial or bool(undated))},
        "sessions": session_rows,
        "actors": actor_rows,
        "unattributed_tools": sum(count for (session, generation, actor), count in calls.items()
                                  if not (session and generation and actor)),
        "partial_roster": len(session_keys) > ROSTER_LIMIT or len(calls) > ROSTER_LIMIT or len(sessions) > ROSTER_LIMIT,
    }


def _account_state(prefs, key, account):
    state = prefs.get(key)
    if (isinstance(state, dict) and state.get("account_id") == account
            and state.get("version") == PROGRESSION_VERSION):
        return state
    return {"account_id": account, "version": PROGRESSION_VERSION, "tier": 0}


def _batch_receipt(batch_id, counts):
    if (not isinstance(batch_id, str) or len(batch_id) != 36
            or not isinstance(counts, dict) or not counts.keys() <= set(HUMAN_FIELDS)
            or any(type(n) is not int or n < 0 for n in counts.values())
            or not 0 < sum(counts.values()) <= MAX_BATCH_ACTIONS):
        raise ValueError("Invalid activity batch")
    batch = UUID(batch_id)
    if batch.version != 4 or str(batch) != batch_id.lower():
        raise ValueError("Invalid activity identifier")
    # Keep a bounded retry filter, never a log of browser-supplied identifiers.
    return blake2s(batch.bytes, digest_size=12).hexdigest()


def _human_row(values):
    counts = {key: values.get(key, 0) for key in HUMAN_FIELDS}
    return {**counts, "total": sum(counts.values())}


def _retained_credits(state, human):
    tier = state.get("tier", 0)
    legacy = UPGRADES[tier - 1][0] if type(tier) is int and 1 <= tier <= len(UPGRADES) else 0
    peak = state.get("peak_completed_calls", 0)
    best = max(legacy, peak if type(peak) is int else 0)
    earned = best + _human_row(human.get("totals", {}))["total"] // 20
    unlocked = max((cost for cost in IDLE_THRESHOLDS if cost <= earned), default=0)
    return max(unlocked, human.get("retained_credits", 0))


def _merge_batch(human, receipt, counts):
    now = datetime.now(timezone.utc)
    minute = int(now.timestamp()) // 60
    budget = human.get("budget", {})
    if budget.get("minute") != minute:
        budget = {"minute": minute, "batches": 0, "actions": 0}
    actions = budget["actions"] + sum(counts.values())
    if budget["batches"] >= MAX_MINUTE_BATCHES or actions > MAX_MINUTE_ACTIONS:
        raise ActivityRateLimited
    human["budget"] = {"minute": minute, "batches": budget["batches"] + 1, "actions": actions}
    days = human.setdefault("days", {})
    for target in (human.setdefault("totals", {}), days.setdefault(now.date().isoformat(), {})):
        for field, delta in counts.items():
            target[field] = target.get(field, 0) + delta
    while len(days) > HISTORY_DAYS:
        del days[min(days)]
    human["receipts"] = (human.get("receipts", []) + [receipt])[-RETRY_WINDOW:]


_READ = object()


def human_activity(request, owner, account, *, generation=_READ, action=_READ, batch_id=_READ, counts=_READ):
    """Read totals, apply a consent transition or merge one browser batch."""
    from routes.prefs_routes import (
        PREFERENCE_LOCK, _CLANKSHOP_PROGRESSION, _load_for_user, _save_for_user_unlocked,
    )

    reading = action is _READ and batch_id is _READ and counts is _READ and generation is _READ
    if not reading and (type(generation) is not int or generation < 0):
        raise ValueError("Invalid consent generation")
    if action is not _READ and (action not in ("enable", "pause", "clear")
                                or batch_id is not _READ or counts is not _READ):
        raise ValueError("Invalid activity control")
    receipt = _batch_receipt(batch_id, counts) if not reading and action is _READ else None
    manager = request.app.state.auth_manager
    with PREFERENCE_LOCK:
        if manager.is_account_lifecycle_fenced(owner) or manager.account_id(owner) != account:
            return None
        prefs = _load_for_user(owner)
        state = _account_state(prefs, _CLANKSHOP_PROGRESSION, account)
        human = state.get("human", {})
        enabled = human.get("enabled") is True
        if not reading and (generation != human.get("generation", 0) or (receipt and not enabled)):
            return None
        # Recheck the browser session after waiting on file I/O and while
        # holding the same lock as account preference writes, even for retries.
        if not reading and manager.get_username_for_token(request.cookies.get("open_clank_session")) != owner:
            return None
        if not reading and receipt not in human.get("receipts", []):
            if action == "clear":
                human = {"enabled": enabled, "generation": generation + 1,
                         "retained_credits": _retained_credits(state, human)}
            elif action is not _READ:
                human.update(enabled=action == "enable", generation=generation + 1)
            else:
                _merge_batch(human, receipt, counts)
            state["human"] = human
            prefs[_CLANKSHOP_PROGRESSION] = state
            _save_for_user_unlocked(owner, prefs)
        days = human.get("days", {})
        history = [{"date": day, **_human_row(days[day])} for day in sorted(days, reverse=True)]
        return {**_human_row(human.get("totals", {})), "history": history,
                "enabled": human.get("enabled") is True, "generation": human.get("generation", 0),
                "retained_credits": human.get("retained_credits", 0)}


def shop_progression(request, owner, account, tools):
    # Use the existing account preference lock and lifecycle fence so an
    # overlapping refresh or an account deletion cannot recreate old progress.
    from routes.prefs_routes import (
        PREFERENCE_LOCK, _CLANKSHOP_PROGRESSION, _load_for_user, _save_for_user_unlocked,
    )

    manager = request.app.state.auth_manager
    measured = tools["completed_calls"] if tools["coverage"]["state"] != "unavailable" else 0
    with PREFERENCE_LOCK:
        if manager.is_account_lifecycle_fenced(owner) or manager.account_id(owner) != account:
            return None
        prefs = _load_for_user(owner)
        previous = _account_state(prefs, _CLANKSHOP_PROGRESSION, account)
        previous_tier = previous.get("tier", 0)
        previous_tier = max(0, min(len(UPGRADES), previous_tier)) if type(previous_tier) is int else 0
        previous_peak = previous.get("peak_completed_calls", 0)
        previous_peak = max(0, previous_peak) if type(previous_peak) is int else 0
        peak = max(previous_peak, measured)
        tier = max(previous_tier, sum(peak >= threshold for threshold, _ in UPGRADES))
        if tier > previous_tier or peak > previous_peak:
            prefs[_CLANKSHOP_PROGRESSION] = {**previous, "tier": tier, "peak_completed_calls": peak}
            _save_for_user_unlocked(owner, prefs)
    return {"version": PROGRESSION_VERSION, "tier": tier, "peak_completed_calls": peak,
            "upgrades": [{"threshold": threshold, "label": label} for threshold, label in UPGRADES]}
