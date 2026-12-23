"""Local admission limits for managed credential-backed attempts."""

from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
import math

from core.provider_models import ProviderConnection, ProviderIdempotencyRecord, ProviderModelRoute


_WINDOW = 30_000
_REFILL = 10_000
_PROBE_TIMEOUT = 120_000
_MAX_TOKENS = 3
_OPERATION = "internal:provider-pressure:v1"
_SNAPSHOT_KEY = "pressure_admission"


def scope_for(owner, connection, account, route):
    identity = [owner, account.owner, connection.id, connection.revision, account.id,
                account.credential_version, route.id, route.revision, route.catalog_revision]
    return sha256(json.dumps(identity, separators=(",", ":")).encode()).hexdigest()


def _target(db, binding, account):
    if binding.model_route_id is None or binding.billing_lane == "local":
        return None
    connection = db.get(ProviderConnection, binding.connection_id)
    route = db.get(ProviderModelRoute, binding.model_route_id)
    if (connection is None or route is None or not connection.enabled or not route.enabled
            or connection.deleted_at is not None or route.deleted_at is not None
            or not account.enabled or account.credential_version != binding.credential_revision):
        return None
    return scope_for(binding.owner, connection, account, route)


def _lookup(db, scope):
    return db.get(ProviderIdempotencyRecord, f"pressure:{scope}")


def _now_ms(now):
    return math.floor(now.replace(tzinfo=timezone.utc).timestamp() * 1000)


def _save(db, row, owner, scope, state, now_ms):
    # Internal replay state has its own namespace. Reuse the provider owner's
    # existing SQLite serialization and snapshot/erasure lifecycle.
    timestamp = datetime.fromtimestamp(now_ms / 1000, timezone.utc).replace(tzinfo=None)
    db.query(ProviderIdempotencyRecord).filter(
        ProviderIdempotencyRecord.operation == _OPERATION,
        ProviderIdempotencyRecord.owner == owner,
        ProviderIdempotencyRecord.updated_at < timestamp - timedelta(minutes=4),
        ProviderIdempotencyRecord.id != f"pressure:{scope}",
    ).delete(synchronize_session=False)
    if row is None:
        row = ProviderIdempotencyRecord(id=f"pressure:{scope}", owner=owner, operation=_OPERATION,
                                        key_digest=scope, request_digest=scope, status_code=200)
        db.add(row)
    row.response_body = state
    row.updated_at = timestamp


def _attempt_id(binding):
    return f"{binding.id}:{binding.attempt}"


def _admission(binding, scope, holder_id):
    return {"scope": scope, "attempt_id": _attempt_id(binding), "holder_id": holder_id}


def blocked(db, scope, now):
    row = _lookup(db, scope)
    if row is None:
        return False
    now_ms = _now_ms(now)
    return max(row.response_body.get("cooldown", 0), row.response_body.get("probe_expires", 0)) > now_ms


def admit(db, binding, account, holder_id, now, *, retry=False, not_before=None):
    scope = _target(db, binding, account)
    if scope is None:
        return None
    now_ms = _now_ms(now)
    floor_ms = _now_ms(not_before) if not_before is not None else now_ms
    row = _lookup(db, scope)
    state = dict(row.response_body) if row is not None else {}
    snapshot = binding.policy_snapshot or {}
    admission = _admission(binding, scope, holder_id)
    previous = snapshot.get(_SNAPSHOT_KEY) or {}
    pending_retry = previous == {**admission, "pending_retry": True}
    if previous.get("pending_retry") is True and not pending_retry:
        return ("stale_admission", 0)
    reserved_probe = (pending_retry and not retry and state.get("probe_attempt_id") == admission["attempt_id"]
                      and state.get("probe_expires", 0) > now_ms)
    if state.get("cooldown", 0) > now_ms:
        return ("cooldown", max(state["cooldown"], floor_ms) - now_ms)
    if state.get("probe_expires", 0) > now_ms and not reserved_probe:
        return ("recovery_in_flight", max(state["probe_expires"], floor_ms) - now_ms)
    if retry:
        refilled_at = state.get("refilled_at", now_ms)
        gained = max(0, (now_ms - refilled_at) // _REFILL)
        tokens = min(_MAX_TOKENS, state.get("retry_tokens", _MAX_TOKENS) + gained)
        if not tokens:
            return ("retry_budget", max(refilled_at + _REFILL, floor_ms) - now_ms)
        state.update(retry_tokens=tokens - 1,
                     refilled_at=now_ms if tokens == _MAX_TOKENS else refilled_at + gained * _REFILL)
    if state.get("cooldown") and not reserved_probe:
        state.update(probe_attempt_id=admission["attempt_id"], probe_holder_id=holder_id,
                     probe_expires=now_ms + _PROBE_TIMEOUT)
    if retry or state.get("probe_attempt_id"):
        _save(db, row, binding.owner, scope, state, now_ms)
    binding.policy_snapshot = {**snapshot, _SNAPSHOT_KEY: {**admission, "pending_retry": retry}}
    return None


def _release_probe(state):
    for key in ("probe_attempt_id", "probe_holder_id", "probe_expires"):
        state.pop(key, None)


def finish(db, binding, account, holder_id, now, *, success, transient_http):
    """Count at most once for a live admission. Ignore stale revision outcomes."""
    scope = _target(db, binding, account)
    snapshot = binding.policy_snapshot or {}
    admission = snapshot.get(_SNAPSHOT_KEY)
    if scope is None or admission != {**_admission(binding, scope, holder_id), "pending_retry": False}:
        return False
    binding.policy_snapshot = {key: value for key, value in snapshot.items() if key != _SNAPSHOT_KEY}
    row = _lookup(db, scope)
    state = dict(row.response_body) if row is not None else {}
    now_ms = _now_ms(now)
    probe = state.get("probe_attempt_id") == _attempt_id(binding)
    if probe:
        _release_probe(state)
        if success:
            state.pop("cooldown", None)
            state.pop("failures", None)
        else:
            # Unknown results leave recovery unverified without counting as
            # a service failure. The next authorized caller can test later.
            state["cooldown"] = now_ms + _WINDOW
    if transient_http:
        recent = [stamp for stamp in state.get("failures", []) if stamp > now_ms - _WINDOW]
        state["failures"] = (recent + [now_ms])[-5:]
        if len(state["failures"]) == 5 and state.get("cooldown", 0) <= now_ms:
            state["cooldown"] = now_ms + _WINDOW
    if probe or transient_http:
        _save(db, row, binding.owner, scope, state, now_ms)
        db.flush()
    return True


def retire_holder(db, owner, holder_id, now):
    now_ms = _now_ms(now)
    for row in db.query(ProviderIdempotencyRecord).filter(
        ProviderIdempotencyRecord.owner == owner,
        ProviderIdempotencyRecord.operation == _OPERATION,
        ProviderIdempotencyRecord.response_body["probe_holder_id"].as_string() == holder_id,
    ):
        state = dict(row.response_body)
        _release_probe(state)
        state["cooldown"] = max(state.get("cooldown", 0), now_ms + _WINDOW)
        row.response_body = state
        row.updated_at = now
