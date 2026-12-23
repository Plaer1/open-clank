"""Bounded account rollup for Clankshop's measured activity."""

from collections import Counter, defaultdict

from core.database import Session as DbSession
from services.stats.activity import _handle, _tool_usage_links
from services.stats.privacy import identity_handle
from services.stats.query import _aggregate, _event_state, _install_progress_handler
from services.stats.tool_evidence import cohort, load_evidence


PROGRESSION_VERSION = 1
UPGRADES = ((25, "Bench lighting"), (100, "Station trim"), (500, "Workshop finish"))
ROSTER_LIMIT = 1000


def _token_totals(events):
    return {
        field: _aggregate([(getattr(event, field), _event_state(event, field)) for event in events])
        for field in ("input_tokens", "output_tokens")
    }


def shop_tool_totals(db, scope, admitted, *, cancel_event, deadline):
    projection, truncated = admitted
    evidence = load_evidence(scope.owner, cancel_event=cancel_event, deadline=deadline)
    facts = evidence["facts"]
    links = _tool_usage_links(db, scope.owner, scope, projection, truncated,
                              cancel_event=cancel_event, deadline=deadline, retain_events=True).get("events", {})
    completed = Counter()
    calls = Counter()
    candidates = defaultdict(set)
    attributed_events = {}
    for fact in facts:
        # These are archive actor identities, scoped to the source session and
        # runtime generation. A display name or a root rollup is not identity.
        key = (fact.get("session_id"), fact.get("runtime_generation"), fact.get("actor_id"))
        calls[key] += 1
        if fact.get("terminal") and fact.get("status") == "completed":
            completed[key] += 1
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
        sessions = db.query(DbSession.id, DbSession.name).filter(DbSession.owner == scope.owner).order_by(
            DbSession.updated_at.desc(), DbSession.id
        ).limit(ROSTER_LIMIT + 1).all()
    finally:
        if raw is not None:
            raw.set_progress_handler(None, 0)
    names = {session: name for session, name in sessions[:ROSTER_LIMIT]}
    tools_per_session = Counter()
    for (session, _, _), count in calls.items():
        tools_per_session[session] += count
    session_keys = sorted(set(session_events) | set(tools_per_session) | set(names),
                          key=lambda session: (session not in names, session or ""))
    actor_rows = []
    for (session, generation, actor), count in calls.most_common(ROSTER_LIMIT):
        if not (session and generation and actor):
            continue
        actor_rows.append({
            "key": _handle(scope.owner, "actor", repr((session, generation, actor))),
            "session": handle(session),
            "scope": (names.get(session) or "Saved conversation")[:120],
            "main": actor == "main",
            "tools": count,
            "completed_tools": completed[(session, generation, actor)],
            "attributed_tokens": _token_totals(actor_events[(session, generation, actor)]),
        })
    session_rows = []
    for session in session_keys[:ROSTER_LIMIT]:
        session_rows.append({
            "key": handle(session),
            "label": (names.get(session) or ("Saved conversation" if session else "Unattributed work"))[:120],
            "openable": session in names,
            "tools": tools_per_session[session],
            "tokens": _token_totals(session_events[session]),
        })
    return {
        "tools": {**cohort(facts, evidence["coverage"]), "completed_calls": sum(completed.values())},
        "sessions": session_rows,
        "actors": actor_rows,
        "unattributed_tools": sum(count for (session, generation, actor), count in calls.items()
                                  if not (session and generation and actor)),
        "partial_roster": len(session_keys) > ROSTER_LIMIT or len(calls) > ROSTER_LIMIT or len(sessions) > ROSTER_LIMIT,
    }


def shop_progression(request, owner, account, tools):
    # Use the existing account preference lock and lifecycle fence so an
    # overlapping refresh or an account deletion cannot recreate old progress.
    from routes.prefs_routes import (
        PREFERENCE_LOCK, _CLANKSHOP_PROGRESSION, _load_for_user, _save_for_user_unlocked,
    )

    manager = request.app.state.auth_manager
    derived = 0
    if tools["coverage"]["state"] != "unavailable":
        derived = sum(tools["completed_calls"] >= threshold for threshold, _ in UPGRADES)
    with PREFERENCE_LOCK:
        if manager.is_account_lifecycle_fenced(owner) or manager.account_id(owner) != account:
            return None
        prefs = _load_for_user(owner)
        previous = prefs.get(_CLANKSHOP_PROGRESSION)
        persisted = (
            isinstance(previous, dict)
            and previous.get("account_id") == account
            and previous.get("version") == PROGRESSION_VERSION
        )
        previous_tier = previous.get("tier", 0) if persisted else 0
        previous_tier = max(0, min(len(UPGRADES), previous_tier)) if type(previous_tier) is int else 0
        tier = max(previous_tier, derived)
        if tier > previous_tier:
            prefs[_CLANKSHOP_PROGRESSION] = {"account_id": account, "version": PROGRESSION_VERSION, "tier": tier}
            _save_for_user_unlocked(owner, prefs)
    return {"version": PROGRESSION_VERSION, "tier": tier,
            "upgrades": [{"threshold": threshold, "label": label} for threshold, label in UPGRADES]}
