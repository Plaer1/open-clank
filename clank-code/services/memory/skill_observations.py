"""Account-scoped installed skill observations and reversible selection policy."""
import hashlib
import json
import re
import time
from collections import Counter
from contextlib import contextmanager

from .skill_lifecycle import append_usage_event, load_state, load_usage_events, locked, read_snapshot

SIGNALS = ("success", "failure", "correction", "mismatch", "inconclusive")
MIN_USES = 10
FAILURES = 8
REFERENCE = re.compile(r"[0-9a-f]{48}\Z")


@contextmanager
def exact_skill(manager, owner, skill_id):
    found = manager._find_skill(skill_id, owner)
    if not found or found[1].skill_id != skill_id:
        raise LookupError("Skill unavailable")
    path, expected = found
    with locked(path):
        head = manager._read_skill(path)
        if not manager._matches_locked_head(head, expected, skill_id, owner):
            raise LookupError("Skill changed")
        yield path, head, load_state(path)


def historical_source(path, state, revision, content_hash=None):
    history = [row for row in state.get("history", []) if isinstance(row, dict)
               and row.get("revision") == revision
               and (content_hash is None or row.get("content_hash") == content_hash)]
    if len(history) != 1:
        raise LookupError("Skill revision unavailable")
    descriptor = history[0]
    if descriptor.get("skill_id") != state.get("skill_id"):
        raise LookupError("Skill revision unavailable")
    body = read_snapshot(path, descriptor)
    proof = hashlib.sha256(body.encode()).hexdigest() if body is not None else None
    if proof is None or proof != descriptor.get("snapshot_sha256"):
        raise LookupError("Skill revision unavailable")
    return descriptor, body


def _same_skill(row, owner, skill_id):
    return row.get("owner") == owner and row.get("skill_id") == skill_id


def _exact_revision(row, revision, content_hash):
    return row.get("revision") == revision and row.get("content_hash") == content_hash


def _ratings(rows):
    return {row["observation_ref"]: row for row in rows
            if row.get("event") == "observed_skill_rating" and row.get("signal") in SIGNALS
            and isinstance(row.get("observation_ref"), str)}


def policy_view(rows, revision, content_hash):
    enabled = False
    paused = None
    reset = 0
    threshold = FAILURES
    for index, row in enumerate(rows):
        if not _exact_revision(row, revision, content_hash):
            continue
        event = row.get("event")
        if event == "skill_pause_policy":
            enabled = row.get("enabled") is True
            threshold = row.get("failure_threshold", FAILURES)
            paused = None
            reset = index + 1
        elif event == "observed_skill_rating" and enabled and paused is None:
            if row.get("pause") is True:
                paused = {"failures": row["pause_failures"], "graded": MIN_USES, "at": row["timestamp"]}
    return {"enabled": enabled, "paused": paused, "reset": reset, "failure_threshold": threshold}


def is_paused(rows, owner, skill_id, revision, content_hash):
    policy_rows = (row for row in rows if _same_skill(row, owner, skill_id))
    return policy_view(policy_rows, revision, content_hash)["paused"] is not None


def set_policy(manager, owner, account, skill_id, revision, content_hash, action, failure_threshold=FAILURES):
    with exact_skill(manager, owner, skill_id) as (_, _, state):
        current = state.get("published") or {}
        if not _exact_revision(current, revision, content_hash):
            raise LookupError("Published revision changed")
        rows = [row for row in load_usage_events(manager.skills_root) if _same_skill(row, owner, skill_id)]
        policy = policy_view(rows, revision, content_hash)
        if action == "restore":
            enabled = policy["enabled"]
            failure_threshold = policy["failure_threshold"]
            changed = policy["paused"] is not None
        else:
            enabled = action == "enroll"
            changed = enabled != policy["enabled"] or (enabled and failure_threshold != policy["failure_threshold"])
        if changed:
            append_usage_event(manager.skills_root, {
                "event": "skill_pause_policy", "owner": owner, "account_id": account,
                "skill_id": skill_id, "revision": revision, "content_hash": content_hash,
                "enabled": enabled, "failure_threshold": failure_threshold, "timestamp": int(time.time()),
            })
        return {"enabled": enabled, "paused": None}


def visible_invocation(owner, account, observation):
    from core.database import ChatMessage, Session, SessionLocal
    from src.openclank.session_operations import visibility

    with SessionLocal() as db:
        chat = db.query(Session).filter_by(id=observation["chat_id"], owner=owner, archived=False).first()
        if chat is None:
            return False
        state = chat.mimo_state or {}
        hidden = visibility(state, require_settled=True)
        root = observation["root_id"]
        native = state.get("native_text_v1") or {}
        turn = (native.get("turns") or {}).get(root) or {}
        host_text = turn.get("host_text") or {}
        responder = host_text.get("assistant_id")
        browser = (state.get("native_browser_v1") or {}).get(root) or {}
        if (state.get("directory_retired_by") or state.get("managed_binding") or chat.mimo_session_id
                or root in hidden or responder in hidden or not responder
                or host_text.get("user_id") != root
                or turn.get("account_id") != account or browser.get("account") != account
                or browser.get("assistant_id") != responder or browser.get("status") != "done"
                or turn.get("engine_session_id") != observation["engine_id"]
                or (native.get("binding") or {}).get("engine_session_id") != observation["engine_id"]
                or turn.get("workspace_id") != str(chat.workspace_id or "")
                or turn.get("state") != "terminal_observed"
                or (turn.get("terminal") or {}).get("status") != "completed"):
            return False
        prompt = db.query(ChatMessage).filter_by(id=root, session_id=chat.id, role="user").first()
        if prompt is None or hashlib.sha256(prompt.content.encode()).hexdigest() != host_text.get("user_sha256"):
            return False
        message = db.query(ChatMessage).filter_by(id=responder, session_id=chat.id, role="assistant").first()
        if (message is None or not message.meta_data or len(message.meta_data.encode()) > 1024 * 1024
                or hashlib.sha256(message.content.encode()).hexdigest() != host_text.get("assistant_sha256")):
            return False
        try:
            metadata = json.loads(message.meta_data)
        except (TypeError, ValueError, RecursionError):
            return False
        if not isinstance(metadata, dict) or metadata.get("hidden") or metadata.get("stopped"):
            return False
        events = metadata.get("tool_events")
        if not isinstance(events, list):
            return False
        calls = [row for row in events if isinstance(row, dict) and row.get("id") == observation["call_id"]]
        if len(calls) != 1 or calls[0].get("tool") != "skill" or calls[0].get("exit_code") != 0:
            return False
        try:
            receipt = calls[0]["structured"]["rawOutput"]["metadata"]["skillUse"]
            return (receipt["version"] == 1 and receipt["origin"] == "installed"
                    and receipt["observationRef"] == observation["observation_ref"]
                    and receipt["chatID"] == observation["chat_id"] and receipt["callID"] == observation["call_id"]
                    and receipt["skillID"] == observation["skill_id"] and receipt["revision"] == observation["revision"])
        except (KeyError, TypeError):
            return False


def observed_rating(manager, owner, account, skill_id, chat_id, call_id, reference, signal=None, expected=0):
    with exact_skill(manager, owner, skill_id) as (path, _, state):
        if not REFERENCE.fullmatch(reference):
            raise LookupError("Observed use unavailable")
        rows = [row for row in load_usage_events(manager.skills_root) if _same_skill(row, owner, skill_id)]
        sources = [row for row in rows if row.get("event") == "use"
                   and row.get("observation_ref") == reference]
        if len(sources) != 1:
            raise LookupError("Observed use unavailable")
        source = sources[0]
        if (source.get("account_id") != account or source.get("chat_id") != chat_id or source.get("call_id") != call_id
                or not visible_invocation(owner, account, source)):
            raise LookupError("Observed use unavailable")
        revision, content_hash = source["revision"], source["content_hash"]
        historical_source(path, state, revision, content_hash)
        account_rows = [row for row in rows if row.get("account_id") == account]
        latest = _ratings(account_rows).get(reference, {})
        counter = latest.get("rating_revision", 0)
        previous = latest.get("signal")
        if signal is None or signal == previous:
            return {"revision": revision, "signal": previous, "rating_revision": counter}
        if expected != counter:
            raise ValueError("Feedback changed. Refresh the observed use.")
        event = {
            "event": "observed_skill_rating", "owner": owner, "account_id": account,
            "skill_id": skill_id, "revision": revision, "content_hash": content_hash,
            "observation_ref": reference, "rating_revision": counter + 1, "signal": signal,
            "observed_at": source["timestamp"], "timestamp": int(time.time()),
        }
        policy = policy_view(account_rows, revision, content_hash)
        published = state.get("published") or {}
        if policy["enabled"] and not policy["paused"] and _exact_revision(published, revision, content_hash):
            window = account_rows[policy["reset"]:]
            eligible = {row["observation_ref"]: i for i, row in enumerate(window)
                        if row.get("event") == "use" and isinstance(row.get("observation_ref"), str)
                        and _exact_revision(row, revision, content_hash)}
            grades = _ratings([*window, event])
            latest_uses = sorted((ref for ref in eligible if grades.get(ref, {}).get("signal") in ("success", "failure")),
                                 key=eligible.__getitem__, reverse=True)[:MIN_USES]
            failures = sum(grades[ref]["signal"] == "failure" for ref in latest_uses)
            if len(latest_uses) == MIN_USES and failures >= policy["failure_threshold"]:
                event["pause"] = True
                event["pause_failures"] = failures
        append_usage_event(manager.skills_root, event)
        result = {"revision": revision, "signal": signal, "rating_revision": counter + 1}
        if event.get("pause"):
            result["paused"] = {"failures": event["pause_failures"], "graded": MIN_USES, "content_hash": content_hash}
        return result


def comparison(manager, owner, account, skill_id):
    with exact_skill(manager, owner, skill_id) as (_, head, state):
        rows = [row for row in load_usage_events(manager.skills_root) if _same_skill(row, owner, skill_id)]
        revisions = {(row["revision"], row["content_hash"]): [] for row in state.get("history", [])
                     if isinstance(row, dict) and type(row.get("revision")) is int
                     and isinstance(row.get("content_hash"), str)}
        exact = [row for row in rows if row.get("account_id") == account]
        for row in _ratings(exact).values():
            identity = row["revision"], row["content_hash"]
            if identity in revisions:
                revisions[identity].append(row)
        result = []
        for (revision, digest), values in sorted(revisions.items()):
            counts = Counter(row["signal"] for row in values)
            result.append({
                "revision": revision, "content_hash": digest, "counts": {key: counts[key] for key in SIGNALS},
                "sample_size": len(values), "graded": counts["success"] + counts["failure"],
                "first_at": min((row["observed_at"] for row in values), default=None),
                "last_at": max((row["observed_at"] for row in values), default=None),
            })
        published = state.get("published") or {}
        revision, digest = published.get("revision"), published.get("content_hash")
        policy = policy_view(exact, revision, digest)
        legacy = Counter(row.get("event") for row in rows if row.get("event") in (*SIGNALS, "contradiction"))
        return {"skill_id": head.skill_id, "revisions": result, "unattributed": dict(legacy),
                "policy": {"enabled": policy["enabled"], "paused": policy["paused"],
                           "minimum_uses": MIN_USES, "failure_threshold": policy["failure_threshold"],
                           "revision": revision, "content_hash": digest}}
