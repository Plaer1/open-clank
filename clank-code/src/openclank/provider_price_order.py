"""Optional ordering within a single authorized metered account pool."""

from datetime import date
from decimal import Decimal, InvalidOperation
from hashlib import sha256
import json
import re

from src.openclank import provider_pressure
from src.owner_identity import LOCAL_INSTALLATION_OWNER


PREFERENCE = "prefer_cheapest_provider_account"
RATES = "provider_account_metered_rates"
# Constant baseline for ranking one requested model, independent of prompt
# content and the individual account being considered.
_ESTIMATED_INPUT = 2_000
_ESTIMATED_OUTPUT = 500


def preference_owner(owner):
    return None if owner == LOCAL_INSTALLATION_OWNER else owner


def _identity(connection, account, route):
    endpoint = [connection.family_id, connection.adapter_id, connection.kind, connection.normalized_url,
                connection.settings, account.credential_version, route.revision, route.catalog_revision]
    return sha256(json.dumps(endpoint, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def normalized_rates(value, today):
    if type(value) is not dict or set(value) != {"currency", "input_per_million", "output_per_million", "valid_through"}:
        raise ValueError("Provide currency, input and output prices per million tokens, and a valid-through date")
    currency = value["currency"]
    if type(currency) is not str or re.fullmatch(r"[A-Z]{3}", currency) is None:
        raise ValueError("Enter a three-letter currency code")
    expires = value["valid_through"]
    if type(expires) is not str or re.fullmatch(r"\d{4}-\d{2}-\d{2}", expires) is None or date.fromisoformat(expires) < today:
        raise ValueError("Price estimates require a current valid-through date")
    output = dict(value)
    for field in ("input_per_million", "output_per_million"):
        raw = value[field]
        if type(raw) is not str or re.fullmatch(r"\d{1,7}(?:\.\d{1,6})?", raw) is None:
            raise ValueError("Enter a nonnegative decimal price per million tokens")
        output[field] = str(Decimal(raw))
    return output


def current_rates(entries, connection, account, route, today):
    if not isinstance(entries, dict):
        return None
    record = entries.get(f"{account.id}:{route.id}")
    if not isinstance(record, dict) or record.get("identity") != _identity(connection, account, route):
        return None
    try:
        return normalized_rates(record.get("rate"), today)
    except (ValueError, InvalidOperation):
        return None


def update_rates(entries, connection, account, route, today, value):
    entries = dict(entries) if isinstance(entries, dict) else {}
    key = f"{account.id}:{route.id}"
    if value is None:
        entries.pop(key, None)
    else:
        entries[key] = {"identity": _identity(connection, account, route), "rate": normalized_rates(value, today)}
    return entries


def rank(db, *, owner, connection, route, candidates, timestamp):
    from routes.prefs_routes import _load_for_user

    # Explicit pins, inherited accounts and preferred accounts are resolved
    # before this helper. Donor pricing stays in the donor's own pool.
    if route is None or connection.billing_lane != "metered_api" or len(candidates) < 2:
        return None
    try:
        prefs = _load_for_user(preference_owner(owner))
    except (OSError, ValueError):
        return None
    if prefs.get(PREFERENCE) is not True:
        return None
    entries = prefs.get(RATES)
    costs = []
    currency = None
    tenant = (candidates[0].safe_identity or {}).get("organization_tenant")
    for account in candidates:
        if (account.auth_class != "metered"
                or (account.safe_identity or {}).get("organization_tenant") != tenant):
            return None
        if provider_pressure.blocked(db, provider_pressure.scope_for(owner, connection, account, route), timestamp):
            continue
        rate = current_rates(entries, connection, account, route, timestamp.date())
        if rate is None or (currency is not None and currency != rate["currency"]):
            return None
        currency = rate["currency"]
        cost = (_ESTIMATED_INPUT * Decimal(rate["input_per_million"])
                + _ESTIMATED_OUTPUT * Decimal(rate["output_per_million"]))
        costs.append((cost, account))
    return sorted(costs, key=lambda item: item[0]) or None
