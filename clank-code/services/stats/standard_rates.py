"""Versioned API-equivalent estimates, never a historical or subscription invoice."""
from datetime import datetime
from functools import lru_cache
from hashlib import sha256

from core.stats_models import StatsPriceSchedule

REVISION = "standard-equivalent-2026-12-18"
SOURCES = {
    "openai": ("https://developers.openai.com/api/docs/pricing/",
               "c27cdc2f808fd6a4263edca79c7c1f51ee291e1a36862bc17795eb8bfb32126c"),
    "anthropic": ("https://platform.claude.com/docs/en/about-claude/pricing",
                  "9dc83303ed66c47b9a287de5fdb64ebb40bcf7e11dd63ab8053acdc3d7ed6a46"),
}
# USD per million: standard input, output, cache hit, short-duration cache write.
# Use integer cents to keep sub-cent token charges exact through aggregation.
RATES = {
    "gpt-6.3-astra": (800, 4000, 40, 1000),
    "gpt-6.2-astra": (800, 4000, 40, 1000),
    "gpt-6.2-sol": (200, 1000, 10, 250),
    "gpt-6.1-terra": (100, 500, 5, 125),
    "claude-fable-5-2": (800, 4000, 20, 1000),
    "claude-opus-5-5": (400, 2000, 20, 500),
    "claude-sonnet-5-5": (200, 1000, 10, 250),
    "claude-haiku-4-5": (100, 500, 10, 125),
}
CATEGORIES = ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "reasoning_tokens")


def seed_rates(db):
    from .pricing import admit_schedule

    known = {key for key, in db.query(StatsPriceSchedule.id).filter(
        StatsPriceSchedule.admission_revision == REVISION)}
    for model, (inp, out, hit, write) in RATES.items():
        provider = "openai" if model.startswith("gpt-") else "anthropic"
        url, digest = SOURCES[provider]
        for tier in (("standard", "long") if provider == "openai" else ("standard",)):
            rates = (inp, out, hit, write, out)
            if tier == "long":
                rates = (2*inp, 3*out//2, 2*hit, 2*write, 3*out//2)
            for category, cents in zip(CATEGORIES, rates):
                key = REVISION + "/" + sha256(f"{tier}/{model}/{category}".encode()).hexdigest()[:20]
                if key in known:
                    continue
                admit_schedule(db, schedule_id=key, provider_id=provider,
                    billing_lane=f"{REVISION}/{tier}", model_identity=model, route_id=None,
                    token_category=category, currency="USD", rate_numerator=cents,
                    rate_denominator=100_000_000, effective_start=datetime(2026, 12, 18),
                    effective_end=None, source_url=url, source_hash=digest,
                    retrieved_at=datetime(2026, 12, 18), admission_revision=REVISION)


def equivalent_key(event, category):
    """Revalue at the snapshot date. Never overwrite the original model or lane."""
    metadata = event.event_metadata or {}
    if metadata.get("billing_lane") not in ("subscription", "metered_api", None):
        return None
    model = event.actual_model or event.requested_model
    if not isinstance(model, str):
        return None
    prefix, _, leaf = model.partition("/")
    if prefix.startswith("pcn_") and leaf:
        model = leaf
    if model == "claude-haiku-4-5-20251001":
        model = "claude-haiku-4-5"
    if model not in RATES:
        return None
    provider = "openai" if model.startswith("gpt-") else "anthropic"
    if event.provider_id not in (None, provider):
        return None
    tier = "standard"
    if provider == "openai":
        if event.input_tokens is None:
            return None
        if event.input_tokens > 272_000:
            tier = "long"
    return provider, f"{REVISION}/{tier}", category, model, None


@lru_cache(maxsize=1)
def standard_schedules():
    """Admit once in isolation. Never write a customer DB from a report request."""
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    engine = create_engine("sqlite://")
    try:
        StatsPriceSchedule.__table__.create(engine)
        with Session(engine) as db:
            seed_rates(db)
            return {(row.provider_id, row.billing_lane, row.token_category, row.model_identity, None): row
                    for row in db.query(StatsPriceSchedule).all()}
    finally:
        engine.dispose()
