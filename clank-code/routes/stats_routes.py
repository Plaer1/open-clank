"""Owner-scoped, bounded Stats S04 base API."""

from __future__ import annotations

import asyncio
import inspect
import json
import time
import threading
import hashlib
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from fastapi import APIRouter, HTTPException, Query, Request, Body
from fastapi.responses import JSONResponse, Response
from sqlalchemy.exc import OperationalError

from core.database import Session as DbSession, SessionLocal
from core.stats_models import StatsPriceSchedule, StatsEvent
from services.stats.query import (StatsQueryError, discover_filters, export_csv, export_json,
                                  admitted_events, parse_scope, percentile, prior_period,
                                  query_summary, session_drilldown, temporal_buckets, top_n, _aggregate)
from services.stats.query import _public_report
from services.stats.pricing import InclusionProfile, PricingError, cache_counterfactual, cache_rate, cost_envelope, price_event, resolve_profile
from services.stats.privacy import IdentityCatalog, identity_handle, safe_scope
from services.stats.presentation import canonical_labels, chart_events, chart_values
from services.stats.quota import QuotaError, quota_snapshot
from services.stats.query import _install_progress_handler
from src.auth_helpers import effective_user, require_authenticated_request

_QUERY_EXECUTOR = ThreadPoolExecutor(max_workers=2, thread_name_prefix="stats-query")
_QUERY_CAPACITY = threading.BoundedSemaphore(2)
_QUERY_DEADLINE_SECONDS = 10.0
_PRICING_PROFILES = {"managed-sdk-inclusive-v1": InclusionProfile(
    "managed-sdk-inclusive-v1", frozenset({"input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "reasoning_tokens"}),
    input_includes_cache_read=True, input_includes_cache_write=True,
    output_includes_reasoning=True, reasoning_billing="separate"),
    "openai-wire-inclusive-v1": InclusionProfile("openai-wire-inclusive-v1", frozenset({"input_tokens", "output_tokens", "cache_read_tokens", "reasoning_tokens"}),
        input_includes_cache_read=True, input_includes_cache_write=False, output_includes_reasoning=True, reasoning_billing="included_in_output"),
    "anthropic-wire-separated-v1": InclusionProfile("anthropic-wire-separated-v1", frozenset({"input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"}))}
_FILTER_NAMES = ("provider_id", "account_id", "workspace_id", "route_id", "requested_model",
                 "actual_model", "actor_kind", "source", "status")
_OPAQUE_FILTERS = {"provider_id", "account_id", "workspace_id", "route_id", "requested_model", "actual_model"}


def _require_opaque_filters(filters: dict[str, str]) -> None:
    for field, value in filters.items():
        if field in _OPAQUE_FILTERS and value and not value.startswith(field.removesuffix("_id").replace("_", "-") + "_"):
            raise StatsQueryError(f"{field} must be an opaque identity handle")


def _request_scope(owner, *, period, timezone, start, end, resolution, values):
    scope = parse_scope(owner=owner, period=period, timezone_name=timezone,
                        start=start, end=end, resolution=resolution)
    filters = {key: values.get(key) for key in _FILTER_NAMES if values.get(key) is not None}
    _require_opaque_filters(filters)
    return scope, filters


def _active_price_schedules(db, cancel_event, deadline):
    """Load the bounded catalog while preserving real database failures."""
    raw = _install_progress_handler(db, cancel_event, deadline)
    try:
        try:
            return db.query(StatsPriceSchedule).filter(
                StatsPriceSchedule.active.is_(True)
            ).limit(10001).all()
        except OperationalError as exc:
            if cancel_event.is_set() or time.monotonic() >= deadline:
                raise TimeoutError("price schedule query cancelled or deadline exceeded") from exc
            raise
    finally:
        if raw is not None:
            raw.set_progress_handler(None, 0)


async def _run_bounded(function):
    """Bound queue + execution; capacity is released only after worker exit."""
    deadline = time.monotonic() + _QUERY_DEADLINE_SECONDS
    cancel_event = threading.Event()
    while not _QUERY_CAPACITY.acquire(blocking=False):
        if time.monotonic() >= deadline:
            raise HTTPException(503, "Stats query capacity is busy")
        await asyncio.sleep(0.01)
    try:
        if len(inspect.signature(function).parameters) >= 2:
            future = _QUERY_EXECUTOR.submit(function, cancel_event, deadline)
        else:
            future = _QUERY_EXECUTOR.submit(function)
    except Exception:
        _QUERY_CAPACITY.release()
        raise
    wrapped = asyncio.wrap_future(future)
    future.add_done_callback(lambda _done: _QUERY_CAPACITY.release())
    try:
        remaining = max(0.0, deadline - time.monotonic())
        return await asyncio.wait_for(wrapped, timeout=remaining)
    except asyncio.TimeoutError as exc:
        cancel_event.set()
        # The worker retains its lease and will release it when its DB call
        # actually exits; this prevents cancelled requests from overfilling
        # the executor. SQLite work has a bounded fact query and no model call.
        raise HTTPException(504, "Stats query deadline exceeded") from exc
    except TimeoutError as exc:
        raise HTTPException(504, str(exc)) from exc
    except asyncio.CancelledError:
        cancel_event.set()
        raise


def _owner(request: Request) -> str:
    require_authenticated_request(request)
    owner = str(effective_user(request) or "").strip().lower()
    if not owner:
        raise HTTPException(401, "trusted Stats owner scope is required")
    return owner


async def _clankshop_response(request: Request, owner: str, account: str, payload: dict):
    # A queued query can finish after logout or account recreation. Recheck the
    # original browser session after the worker returns, outside preference locks.
    response = JSONResponse(payload, headers={"Cache-Control": "no-store"})
    manager = request.app.state.auth_manager
    token = request.cookies.get("open_clank_session")

    def still_current():
        return (token and manager.get_username_for_token(token) == owner
                and manager.account_id(owner) == account and not manager.is_account_lifecycle_fenced(owner))

    if not await asyncio.to_thread(still_current):
        raise HTTPException(409, "The authenticated account changed", headers={"Cache-Control": "no-store"})
    return response


def setup_stats_routes(*, session_factory=SessionLocal) -> APIRouter:
    router = APIRouter(prefix="/api/stats/v1", tags=["stats"])

    @router.get("/capabilities")
    async def capabilities(request: Request):
        _owner(request)
        return {
            "schema": "open-clank.stats.v1",
            "resources": {
                "summary": {"status": "implemented", "owner_scoped": True},
                "export": {"status": "implemented", "owner_scoped": True},
                "quota": {"status": "partial", "owner": "S02",
                           "details": "owner-scoped passive API capacity adapters and snapshots are implemented; subscription quota, provider cache refresh, and single-flight wiring remain unavailable"},
                "pricing": {"status": "implemented", "owner": "S03", "details": "admitted schedules only; missing or mixed-currency facts remain explicitly unpriced"},
                "activity": {"status": "implemented", "owner": "S08", "details": "owner-scoped bounded activity projection with measured tool and skill evidence from the canonical archive; missing evidence and timing remain explicitly unavailable"},
                "trends": {"status": "implemented", "owner": "S09", "details": "explicit content opt-in and owner-scoped POST body terms"},
                "quality": {"status": "implemented", "owner": "S09", "details": "formula-versioned quality projection with opaque evidence handles"},
                "precision_logging": {"status": "implemented", "owner_scoped": True,
                                      "details": "ordinary usage is recorded independently of Advanced capture; optional diagnostic detail follows account policy, redaction, and retention",
                                      "policy_path": "/api/logging/v1/policy", "status_path": "/api/logging/v1/status"},
            },
            "limits": {"max_facts": 100000, "max_buckets": 1000, "max_page": 100,
                       "max_top": 20, "max_export_bytes": 5 * 1024 * 1024},
        }

    @router.get("/summary")
    async def summary(request: Request, period: str = "7d", timezone: str = "UTC",
                      start: str | None = None, end: str | None = None,
                      resolution: str = "day", page: int = Query(1, ge=1),
                      page_size: int = Query(100, ge=1, le=100),
                      provider_id: str | None = None, account_id: str | None = None,
                      workspace_id: str | None = None, route_id: str | None = None,
                      requested_model: str | None = None, actual_model: str | None = None,
                      actor_kind: str | None = None, source: str | None = None,
                      status: str | None = None):
        try:
            scope, filters = _request_scope(_owner(request), period=period, timezone=timezone,
                                            start=start, end=end, resolution=resolution, values=locals())
            def run(cancel_event, deadline):
                db = session_factory()
                try:
                    return query_summary(db, scope, filters=filters, page=page, page_size=page_size,
                                         cancel_event=cancel_event, deadline=deadline)
                finally:
                    db.close()
            return await _run_bounded(run)
        except TimeoutError as exc:
            raise HTTPException(504, str(exc)) from exc
        except StatsQueryError as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.post("/clankshop")
    async def clankshop(request: Request, body: dict = Body(...)):
        from routes.prefs_routes import binder_owner
        from services.stats.clankshop import human_activity, shop_progression, shop_tool_totals

        user, account = binder_owner(request)
        owner = _owner(request)
        if user != owner or body != {"expected_account_id": account}:
            raise HTTPException(409, "The authenticated account changed")
        scope = parse_scope(owner=owner, period="all", timezone_name="UTC")

        def run(cancel_event, deadline):
            db = session_factory()
            try:
                admitted = admitted_events(db, scope, cancel_event=cancel_event, deadline=deadline)
                usage = query_summary(db, scope, page_size=1, admitted=admitted,
                                      cancel_event=cancel_event, deadline=deadline)
                report = shop_tool_totals(db, scope, admitted,
                                          cancel_event=cancel_event, deadline=deadline)
            finally:
                db.close()
            report["progression"] = shop_progression(request, owner, account, report["tools"])
            if report["progression"] is None:
                raise HTTPException(409, "The authenticated account changed")
            report["human"] = human_activity(request, owner, account)
            if report["human"] is None:
                raise HTTPException(409, "The authenticated account changed")
            report["account_id"] = account
            report["usage"] = {key: usage[key] for key in ("totals", "coverage", "operation_counts", "freshness")}
            return report

        try:
            report = await _run_bounded(run)
            return await _clankshop_response(request, owner, account, report)
        except TimeoutError as exc:
            raise HTTPException(504, str(exc)) from exc

    @router.post("/clankshop/human")
    async def clankshop_human(request: Request):
        """Inspect consent, update it or merge one generation-bound aggregate batch."""
        from routes.prefs_routes import binder_owner
        from services.stats.clankshop import ActivityRateLimited, human_activity

        user, account = binder_owner(request)
        owner = _owner(request)
        # Bound input before parsing it and never echo rejected input in validation errors.
        if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "application/json":
            raise HTTPException(415, "Expected JSON")
        payload = bytearray()
        async for chunk in request.stream():
            if len(payload) + len(chunk) > 1024:
                raise HTTPException(413, "Activity batch is too large")
            payload.extend(chunk)
        try:
            body = json.loads(payload)
        except (ValueError, RecursionError):
            raise HTTPException(422, "Invalid activity batch") from None
        if not isinstance(body, dict) or "expected_account_id" not in body:
            raise HTTPException(422, "Invalid activity batch")
        if user != owner or body.pop("expected_account_id") != account:
            raise HTTPException(409, "The authenticated account changed")

        if body == {"action": "status"}:
            body = {}
        else:
            # A delayed request cannot re-enable tracking or restore cleared data.
            generation = body.get("generation")
            control = set(body) == {"generation", "action"} and body["action"] in ("enable", "pause", "clear")
            batch = (set(body) == {"generation", "batch_id", "counts"}
                     and isinstance(body["batch_id"], str) and isinstance(body["counts"], dict))
            if type(generation) is not int or generation < 0 or not (control or batch):
                raise HTTPException(422, "Invalid activity batch")

        def run():
            try:
                return human_activity(request, owner, account, **body)
            except ActivityRateLimited:
                raise HTTPException(429, "Activity submission limit reached") from None
            except ValueError:
                raise HTTPException(422, "Invalid activity batch") from None

        result = await _run_bounded(run)
        if result is None:
            raise HTTPException(409, "Account or activity settings changed")
        return await _clankshop_response(request, owner, account, {"account_id": account, "human": result})

    @router.get("/export.csv")
    async def export(request: Request, period: str = "7d", timezone: str = "UTC",
                     start: str | None = None, end: str | None = None,
                     resolution: str = "day", provider_id: str | None = None,
                     account_id: str | None = None, workspace_id: str | None = None,
                     route_id: str | None = None, requested_model: str | None = None,
                     actual_model: str | None = None, actor_kind: str | None = None,
                     source: str | None = None, status: str | None = None):
        try:
            scope, filters = _request_scope(_owner(request), period=period, timezone=timezone,
                                            start=start, end=end, resolution=resolution, values=locals())
            def run(cancel_event, deadline):
                db = session_factory()
                try:
                    return query_summary(db, scope, filters=filters, page=1, page_size=100, all_rows=True,
                                         cancel_event=cancel_event, deadline=deadline)
                finally:
                    db.close()
            report = await _run_bounded(run)
            if report["coverage"].get("truncated"):
                raise StatsQueryError("export fact cap reached; narrow the scope")
            return Response(export_csv(report), media_type="text/csv",
                            headers={"Content-Disposition": "attachment; filename=stats.csv"})
        except TimeoutError as exc:
            raise HTTPException(504, str(exc)) from exc
        except StatsQueryError as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.get("/export.json")
    async def export_json_route(request: Request, period: str = "7d", timezone: str = "UTC",
                                start: str | None = None, end: str | None = None,
                                resolution: str = "day", provider_id: str | None = None,
                                account_id: str | None = None, workspace_id: str | None = None,
                                route_id: str | None = None, requested_model: str | None = None,
                                actual_model: str | None = None, actor_kind: str | None = None,
                                source: str | None = None, status: str | None = None):
        try:
            scope, filters = _request_scope(_owner(request), period=period, timezone=timezone,
                                            start=start, end=end, resolution=resolution, values=locals())
            def run(cancel_event, deadline):
                db = session_factory()
                try:
                    return query_summary(db, scope, filters=filters, page=1, page_size=100, all_rows=True, cancel_event=cancel_event, deadline=deadline)
                finally:
                    db.close()
            report = await _run_bounded(run)
            if report["coverage"].get("truncated"):
                raise StatsQueryError("export fact cap reached; narrow the scope")
            return Response(export_json(report), media_type="application/json")
        except TimeoutError as exc:
            raise HTTPException(504, str(exc)) from exc
        except StatsQueryError as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.get("/filters/{field}")
    async def filters(request: Request, field: str, period: str = "7d", timezone: str = "UTC",
                      start: str | None = None, end: str | None = None, resolution: str = "day",
                      provider_id: str | None = None, account_id: str | None = None,
                      workspace_id: str | None = None, route_id: str | None = None,
                      requested_model: str | None = None, actual_model: str | None = None,
                      actor_kind: str | None = None, source: str | None = None,
                      status: str | None = None):
        try:
            scope, filters = _request_scope(_owner(request), period=period, timezone=timezone,
                                            start=start, end=end, resolution=resolution,
                                            values=locals())
            _require_opaque_filters(filters)
            def run(cancel_event, deadline):
                db = session_factory()
                try:
                    return discover_filters(db, scope, field, filters=filters,
                                            cancel_event=cancel_event, deadline=deadline)
                finally:
                    db.close()
            return await _run_bounded(run)
        except TimeoutError as exc:
            raise HTTPException(504, str(exc)) from exc
        except StatsQueryError as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.get("/sessions/top")
    async def top_sessions_early(request: Request, period: str = "30d", timezone: str = "UTC",
                                 rank: str = Query("tokens", pattern="^(tokens|cost)$"), limit: int = Query(10, ge=1, le=20),
                                 start: str | None = None, end: str | None = None,
                                 provider_id: str | None = None, account_id: str | None = None,
                                 actual_model: str | None = None, workspace_id: str | None = None):
        """Rank admitted observations, keeping unavailable metrics after numbers."""
        owner = _owner(request)
        try:
            scope, filters = _request_scope(owner, period=period, timezone=timezone, start=start, end=end,
                                            resolution="day", values=locals())
        except StatsQueryError as exc:
            raise HTTPException(422, str(exc)) from exc
        def run(cancel_event, deadline):
            from services.stats.presentation import session_metrics, catalogs
            from fractions import Fraction
            db = session_factory()
            try:
                request_filters = {**filters, 'period': period, 'timezone': timezone}
                if start is not None: request_filters['start'] = start
                if end is not None: request_filters['end'] = end
                metrics, _, projection, truncated, _, labels = session_metrics(db, owner, request_filters,
                    cancel_event=cancel_event, deadline=deadline)
                rows = db.query(DbSession.id, DbSession.name).filter(DbSession.owner == owner, DbSession.id.in_(metrics)).limit(100001).all()
                result = [{'handle': identity_handle(owner, 'session_id', sid), 'label': name,
                           'name': name, 'status': 'available', **metrics[sid]} for sid, name in rows]
                def value(row):
                    if rank == 'tokens':
                        metric = row['tokens']
                        return metric.get('value') if metric.get('value') is not None else int(metric['exact']) if metric.get('exact') else None
                    amount = row['cost'].get('amount')
                    try:
                        return Fraction(amount) if amount is not None else None
                    except (ValueError, TypeError, ZeroDivisionError):
                        return None
                result.sort(key=lambda row: row['handle'])
                populated = [row for row in result if value(row) is not None]
                populated.sort(key=value, reverse=True)
                result = (populated + [row for row in result if value(row) is None])[:limit]
                identity_catalogs = catalogs(owner, projection.events, labels)
                from services.stats.query import _resolve_filter_handles
                resolved = _resolve_filter_handles(db, owner, filters)
                for dimension, raw in resolved.items():
                    identity_catalogs[dimension] = IdentityCatalog(owner, dimension,
                        [raw, *(getattr(event, dimension, None) for event in projection.events)], labels=labels.get(dimension, {}))
                return {'schema': 'open-clank.stats.v1', 'sessions': result,
                        'scope': safe_scope(owner, {'period': scope.period, 'timezone': scope.timezone,
                            'start': scope.start_utc.isoformat() + 'Z' if scope.start_utc else None,
                            'end': scope.end_utc.isoformat() + 'Z' if scope.end_utc else None,
                            'resolution': scope.resolution, 'filters': filters}, catalogs=identity_catalogs),
                        'choices': {dimension: identity_catalogs[dimension].choices() for dimension in ('actual_model', 'workspace_id')},
                        'filter_semantics': 'session_cohort',
                        'coverage': {'state': 'partial_truncated' if truncated else projection.coverage, 'truncated': truncated},
                        'warnings': ['fact_cap_reached'] if truncated else []}
            finally:
                db.close()
        try:
            return await _run_bounded(run)
        except TimeoutError as exc:
            raise HTTPException(504, str(exc)) from exc
        except (StatsQueryError, PricingError) as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.get("/sessions/{session_id}")
    async def session(request: Request, session_id: str, period: str = "7d", timezone: str = "UTC",
                      start: str | None = None, end: str | None = None, resolution: str = "day",
                      page: int = Query(1, ge=1), page_size: int = Query(100, ge=1, le=100),
                      provider_id: str | None = None, account_id: str | None = None,
                      workspace_id: str | None = None, route_id: str | None = None,
                      requested_model: str | None = None, actual_model: str | None = None,
                      actor_kind: str | None = None, source: str | None = None,
                      status: str | None = None):
        try:
            scope, filters = _request_scope(_owner(request), period=period, timezone=timezone,
                                            start=start, end=end, resolution=resolution,
                                            values=locals())
            _require_opaque_filters(filters)
            def run(cancel_event, deadline):
                db = session_factory()
                try:
                    owner = scope.owner
                    requested_session_id = session_id
                    if not requested_session_id.startswith("session_"):
                        raise HTTPException(422, "session_id must be an opaque identity handle")
                    ids = [row[0] for row in db.query(DbSession.id).filter(DbSession.owner == owner).limit(10001).all()]
                    try:
                        requested_session_id = IdentityCatalog(owner, "session_id", ids).resolve(requested_session_id)
                    except Exception as exc:
                        raise HTTPException(404, "Stats session handle unavailable") from exc
                    raw = _install_progress_handler(db, cancel_event, deadline)
                    try:
                        try:
                            found = db.query(DbSession.id).filter(DbSession.id == requested_session_id, DbSession.owner == owner).first()
                        except OperationalError as exc:
                            if cancel_event.is_set() or time.monotonic() >= deadline:
                                raise TimeoutError("Stats session lookup cancelled or deadline exceeded") from exc
                            raise
                    finally:
                        if raw is not None:
                            raw.set_progress_handler(None, 0)
                    if found is None:
                        raise HTTPException(404, "Stats session not found")
                    return session_drilldown(db, scope, session_id=requested_session_id, filters=filters, page=page, page_size=page_size,
                                             cancel_event=cancel_event, deadline=deadline)
                finally:
                    db.close()
            return await _run_bounded(run)
        except TimeoutError as exc:
            raise HTTPException(504, str(exc)) from exc
        except StatsQueryError as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.get("/buckets")
    async def buckets(request: Request, period: str = "7d", timezone: str = "UTC", resolution: str = "day", start: str | None = None, end: str | None = None, provider_id: str | None = None, account_id: str | None = None, workspace_id: str | None = None, route_id: str | None = None, requested_model: str | None = None, actual_model: str | None = None, actor_kind: str | None = None, source: str | None = None, status: str | None = None, metric: str = "output_tokens", group_by: str | None = None):
        try:
            scope, filters = _request_scope(_owner(request), period=period, timezone=timezone, start=start, end=end, resolution=resolution, values=locals())
            def run(cancel_event, deadline):
                db = session_factory()
                try:
                    projection, truncated = admitted_events(db, scope, filters=filters, cancel_event=cancel_event, deadline=deadline)
                    observations, currency = chart_events(db, projection.events, metric, cancel_event=cancel_event, deadline=deadline)
                    bucket_rows = chart_values(temporal_buckets(observations, scope, coverage_known=projection.coverage == "complete" and not truncated,
                                                cancel_event=cancel_event, deadline=deadline), metric, currency)
                    series = []
                    if group_by is not None:
                        if group_by not in {'actual_model', 'workspace_id', 'provider_id'}:
                            raise StatsQueryError('unsupported chart grouping')
                        labels = canonical_labels(db, scope.owner)
                        catalog = IdentityCatalog(scope.owner, group_by, [getattr(e, group_by) for e in observations], labels=labels.get(group_by, {}))
                        grouped = defaultdict(list)
                        for event in observations: grouped[getattr(event, group_by)].append(event)
                        if len(grouped) > 20: raise StatsQueryError('chart series cap exceeded; narrow the scope')
                        for raw, events in grouped.items():
                            identity = catalog.project(raw)
                            series.append({'identity': identity, 'label': identity['label'] if identity else 'Unavailable',
                                'buckets': chart_values(temporal_buckets(events, scope, coverage_known=projection.coverage == 'complete' and not truncated,
                                    cancel_event=cancel_event, deadline=deadline), metric, currency)})
                    return _public_report({"schema": "open-clank.stats.v1", "scope": {"owner": scope.owner, "timezone": scope.timezone, "start": scope.start_utc.isoformat() + "Z" if scope.start_utc else None, "end": scope.end_utc.isoformat() + "Z" if scope.end_utc else None, "resolution": scope.resolution, "filters": filters}, "formula_revision": "s04-base-v1", "provenance": {"source": "stats_events", "projection": "s01-ledger"}, "metric": metric, "group_by": group_by, "series": series, "buckets": bucket_rows}, owner=scope.owner, db=db) | {"coverage": {"state": "partial_truncated" if truncated else projection.coverage, "truncated": truncated}, "warnings": ["fact_cap_reached"] if truncated else []}
                finally: db.close()
            return await _run_bounded(run)
        except TimeoutError as exc: raise HTTPException(504, str(exc)) from exc
        except (StatsQueryError, PricingError) as exc: raise HTTPException(422, str(exc)) from exc

    @router.get("/groups")
    async def groups(request: Request, field: str, limit: int = Query(10, ge=1, le=20), period: str = "7d", timezone: str = "UTC", start: str | None = None, end: str | None = None, resolution: str = "day", provider_id: str | None = None, account_id: str | None = None, workspace_id: str | None = None, route_id: str | None = None, requested_model: str | None = None, actual_model: str | None = None, actor_kind: str | None = None, source: str | None = None, status: str | None = None, metric: str = "output_tokens"):
        try:
            scope, filters = _request_scope(_owner(request), period=period, timezone=timezone, start=start, end=end, resolution=resolution, values=locals())
            def run(cancel_event, deadline):
                db = session_factory()
                try:
                    projection, truncated = admitted_events(db, scope, filters=filters, cancel_event=cancel_event, deadline=deadline)
                    observations, currency = chart_events(db, projection.events, metric, cancel_event=cancel_event, deadline=deadline)
                    groups = chart_values(top_n(observations, field, limit=limit), metric, currency)
                    if field in {"provider_id", "account_id", "workspace_id", "route_id", "requested_model", "actual_model"}:
                        catalog = IdentityCatalog(scope.owner, field, [row.get("key") for row in groups if row.get("kind") == "value"], labels=canonical_labels(db, scope.owner).get(field, {}))
                        for row in groups:
                            projected = catalog.project(row.get("key"))
                            if projected:
                                row["identity"] = projected
                                row["key"] = projected["label"]
                    return _public_report({"schema": "open-clank.stats.v1", "scope": {"owner": scope.owner, "timezone": scope.timezone, "start": scope.start_utc.isoformat() + "Z" if scope.start_utc else None, "end": scope.end_utc.isoformat() + "Z" if scope.end_utc else None, "resolution": scope.resolution, "filters": filters}, "formula_revision": "s04-base-v1", "provenance": {"source": "stats_events", "projection": "s01-ledger"}, "metric": metric, "groups": groups}, owner=scope.owner, db=db) | {"coverage": {"state": "partial_truncated" if truncated else projection.coverage, "truncated": truncated}, "warnings": ["fact_cap_reached"] if truncated else []}
                finally: db.close()
            return await _run_bounded(run)
        except TimeoutError as exc: raise HTTPException(504, str(exc)) from exc
        except (StatsQueryError, PricingError) as exc: raise HTTPException(422, str(exc)) from exc

    @router.get("/cost")
    async def cost(request: Request, period: str = "7d", timezone: str = "UTC", start: str | None = None,
                   end: str | None = None, resolution: str = "day", provider_id: str | None = None,
                   account_id: str | None = None, workspace_id: str | None = None, route_id: str | None = None,
                   requested_model: str | None = None, actual_model: str | None = None, actor_kind: str | None = None,
                   source: str | None = None, status: str | None = None):
        try:
            scope, filters = _request_scope(_owner(request), period=period, timezone=timezone,
                                            start=start, end=end, resolution=resolution, values=locals())
            def run(cancel_event, deadline):
                db = session_factory()
                try:
                    projection, truncated = admitted_events(db, scope, filters=filters, cancel_event=cancel_event, deadline=deadline)
                    schedules = _active_price_schedules(db, cancel_event, deadline)
                    if len(schedules) > 10000: raise StatsQueryError("price schedule cap reached")
                    report = cost_envelope(projection.events, schedules, profiles=_PRICING_PROFILES, cancel_event=cancel_event, deadline=deadline, scope={"owner": scope.owner, "timezone": scope.timezone, "start": scope.start_utc.isoformat() + "Z" if scope.start_utc else None, "end": scope.end_utc.isoformat() + "Z" if scope.end_utc else None, "resolution": scope.resolution, "filters": filters})
                    report["coverage"].update({"truncated": truncated, "state": "partial_truncated" if truncated else report["coverage"].get("state", "complete")})
                    if truncated: report["warnings"].append("fact_cap_reached")
                    return _public_report(report, owner=scope.owner, db=db)
                finally:
                    db.close()
            return await _run_bounded(run)
        except TimeoutError as exc: raise HTTPException(504, str(exc)) from exc
        except (StatsQueryError, PricingError) as exc: raise HTTPException(422, str(exc)) from exc

    @router.get("/cache")
    async def cache(request: Request, period: str = "7d", timezone: str = "UTC", start: str | None = None,
                    end: str | None = None, resolution: str = "day", provider_id: str | None = None,
                    account_id: str | None = None, workspace_id: str | None = None, route_id: str | None = None,
                    requested_model: str | None = None, actual_model: str | None = None, actor_kind: str | None = None,
                    source: str | None = None, status: str | None = None):
        try:
            scope, filters = _request_scope(_owner(request), period=period, timezone=timezone, start=start, end=end, resolution=resolution, values=locals())
            def run(cancel_event, deadline):
                db = session_factory()
                try:
                    projection, truncated = admitted_events(db, scope, filters=filters, cancel_event=cancel_event, deadline=deadline)
                    schedules = _active_price_schedules(db, cancel_event, deadline)
                    if len(schedules) > 10000: raise StatsQueryError("price schedule cap reached")
                    result = cache_counterfactual(projection.events, schedules, profiles=_PRICING_PROFILES, cancel_event=cancel_event, deadline=deadline)
                    result["cache_rate"] = cache_rate(projection.events, profiles=_PRICING_PROFILES, cancel_event=cancel_event, deadline=deadline)
                    result.update({"schema": "open-clank.stats.v1", "scope": {"owner": scope.owner, "timezone": scope.timezone, "start": scope.start_utc.isoformat() + "Z" if scope.start_utc else None, "end": scope.end_utc.isoformat() + "Z" if scope.end_utc else None, "resolution": scope.resolution, "filters": filters}, "coverage": {"truncated": truncated, "state": "partial_truncated" if truncated else projection.coverage}, "formula_revision": "s03-cache-v1", "warnings": (["fact_cap_reached"] if truncated else []) + (["cache_unavailable"] if result.get("state") == "unavailable" else [])})
                    return _public_report(result, owner=scope.owner, db=db)
                finally: db.close()
            return await _run_bounded(run)
        except TimeoutError as exc: raise HTTPException(504, str(exc)) from exc
        except (StatsQueryError, PricingError) as exc: raise HTTPException(422, str(exc)) from exc

    @router.post("/sessions/open")
    async def open_stats_session(request: Request, payload: dict = Body(...)):
        owner = _owner(request); handle = payload.get("handle")
        if not isinstance(handle, str) or len(handle) < 16 or len(handle) > 64: raise HTTPException(422, "invalid session handle")
        db = session_factory()
        try:
            rows = db.query(DbSession).filter(DbSession.owner == owner).limit(10001).all()
            for row in rows:
                if identity_handle(owner, "session_id", row.id) == handle:
                    # This ID is a one-request authenticated navigation payload.
                    # It is never included in Stats projections, URLs, storage,
                    # or logs; no-store prevents intermediary persistence.
                    return JSONResponse(
                        {"schema":"open-clank.stats.v1", "handle":handle,
                         "session_id":row.id,
                         "owner_scope":hashlib.sha256(owner.encode()).hexdigest()[:16],
                         "status":"authorized"},
                        headers={"Cache-Control": "no-store"},
                    )
            raise HTTPException(404, "session handle unavailable")
        finally: db.close()

    @router.post("/compare")
    async def compare_post(request: Request, payload: dict = Body(...)):
        owner = _owner(request)
        dimension = payload.get("dimension", "actual_model")
        if dimension not in {"actual_model", "workspace_id"}: raise HTTPException(422, "unsupported comparison dimension")
        metric = payload.get("metric", "tokens")
        normalization = payload.get("normalization", "total")
        if metric not in {"tokens", "cost"} or normalization not in {"total", "per_session"}:
            raise HTTPException(422, "unsupported comparison metric or normalization")
        if not isinstance(payload.get("filters", {}), dict): raise HTTPException(422, "filters must be an object")
        if set(payload.get("filters") or {}) - set(_FILTER_NAMES): raise HTTPException(422, "unsupported comparison filter")
        handles = payload.get("handles") or []
        if not isinstance(handles, list) or len(handles) != 2: raise HTTPException(422, "two comparison handles are required")
        def run(cancel_event, deadline):
            db = session_factory()
            try:
                scope, filters = _request_scope(owner, period=payload.get("period", "30d"), timezone=payload.get("timezone", "UTC"), start=payload.get("start"), end=payload.get("end"), resolution="day", values=payload.get("filters") or {})
                projection, truncated = admitted_events(db, scope, filters=filters, cancel_event=cancel_event, deadline=deadline)
                rows = projection.events
                choices = sorted({getattr(row, dimension, None) for row in rows if getattr(row, dimension, None)})
                catalog = IdentityCatalog(owner, dimension, choices, labels=canonical_labels(db, owner).get(dimension, {}))
                schedules = _active_price_schedules(db, cancel_event, deadline)
                resolved=[]
                for handle in handles:
                    try: choice = catalog.resolve(handle)
                    except ValueError as exc: raise HTTPException(422, "comparison choice unavailable") from exc
                    selected=[row for row in rows if getattr(row, dimension, None)==choice]
                    token_records=[]
                    for row in selected:
                        known = row.input_tokens is not None or row.output_tokens is not None
                        state = "estimated" if "estimated" in {row.input_tokens_state, row.output_tokens_state} else "reported"
                        if not known: state = "unavailable"
                        elif row.input_tokens is None or row.output_tokens is None: state = "partial"
                        token_records.append((((row.input_tokens or 0) + (row.output_tokens or 0)) if known else None, state))
                    token_total = _aggregate(token_records)
                    costs = defaultdict(int); priced = True; estimated_cost = False
                    for row in selected:
                        components = price_event(row, schedules, inclusion_profile=resolve_profile(row, _PRICING_PROFILES), cancel_event=cancel_event, deadline=deadline)
                        payable = [component for component in components if component.amount is not None]
                        estimated_cost = estimated_cost or any(component.state == "estimated" for component in payable)
                        currencies = {component.currency for component in payable}
                        blocking = {component.reason for component in components if component.state == "unpriced"} & {"missing_required_subset", "invalid_count", "no_exact_effective_schedule"}
                        if not payable or len(currencies) != 1 or blocking:
                            priced = False
                        else: costs[next(iter(currencies))] += sum(component.amount for component in payable)
                    public = catalog.project(choice)
                    resolved.append({"label": public["label"] if public["label"] else ("Model" if dimension=="actual_model" else "Workspace"), "tokens":{**token_total,"unit":"tokens"},"sessions":len({row.session_id for row in selected if row.session_id}), "cost": {"state": "estimated" if estimated_cost else "reported", "currency": next(iter(costs), None), "amount": str(next(iter(costs.values()))) } if priced and len(costs) == 1 else {"state": "unpriced"}})
                from fractions import Fraction
                amounts = []
                currencies = set()
                reason = None
                for side in resolved:
                    source = side[metric]
                    if metric == "tokens":
                        if source.get("value") is None or source.get("state") == "unavailable":
                            reason = "token_coverage_unavailable"
                            break
                        amount = Fraction(str(source["value"]))
                    else:
                        if source.get("state") not in {"reported", "estimated"}:
                            reason = "unpriced_or_incompatible_currency"
                            break
                        currencies.add(source["currency"])
                        amount = Fraction(source["amount"])
                    if normalization == "per_session":
                        if not side["sessions"]:
                            reason = "session_attribution_unavailable"
                            break
                        amount /= side["sessions"]
                    side["compared_amount"] = str(amount)
                    amounts.append(amount)
                if metric == "cost" and len(currencies) != 1:
                    reason = "unpriced_or_incompatible_currency"
                if reason or len(amounts) != 2:
                    comparison = {"state": "unavailable", "reason": reason or "coverage_unavailable"}
                else:
                    ratio = amounts[1] / amounts[0] if amounts[0] else None
                    partial = truncated or any(side[metric].get("state") not in {"reported", "exact"} for side in resolved)
                    comparison = {"state": "partial" if partial else "reported", "delta": str(amounts[1] - amounts[0]),
                                  "unit": "tokens" if metric == "tokens" else "currency_major",
                                  "normalization": normalization,
                                  "currency": next(iter(currencies), None),
                                  "ratio": {"numerator": str(ratio.numerator), "denominator": str(ratio.denominator)} if ratio is not None else None}
                return _public_report({"schema": "open-clank.stats.v1", "dimension": dimension, "metric": metric,
                        "normalization": normalization, "sides": resolved, "comparison": comparison,
                        "scope": {"owner": owner, "timezone": scope.timezone, "period": scope.period,
                                  "start": scope.start_utc.isoformat() + "Z" if scope.start_utc else None,
                                  "end": scope.end_utc.isoformat() + "Z" if scope.end_utc else None,
                                  "resolution": scope.resolution, "filters": filters},
                        "coverage": {"state": comparison["state"], "truncated": truncated}}, owner=owner, db=db)
            finally: db.close()
        try:
            return await _run_bounded(run)
        except TimeoutError as exc:
            raise HTTPException(504, str(exc)) from exc
        except (StatsQueryError, PricingError) as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.get("/compare")
    async def compare_legacy() -> None:
        raise HTTPException(405, "comparison requires opaque POST handles")

    @router.post("/session-handle")
    async def session_handle(request: Request):
        """Resolve the in-memory current session into a no-store Stats handle.

        The canonical session id is accepted only in this bounded POST body;
        it is never placed in a Stats URL, response, or durable browser state.
        """
        owner = _owner(request)
        try:
            payload = await request.json()
        except Exception as exc:
            raise HTTPException(422, "session handle payload is invalid") from exc
        raw_id = payload.get("session_id") if isinstance(payload, dict) else None
        if not isinstance(raw_id, str) or not raw_id or len(raw_id) > 256 or "\x00" in raw_id:
            raise HTTPException(422, "session handle payload is invalid")

        def run(cancel_event, deadline):
            db = session_factory()
            raw = _install_progress_handler(db, cancel_event, deadline)
            try:
                found = db.query(DbSession.id).filter(
                    DbSession.id == raw_id,
                    DbSession.owner == owner,
                ).first()
                if not found:
                    raise HTTPException(404, "session is unavailable")
                return {"handle": identity_handle(owner, "session_id", raw_id)}
            finally:
                if raw is not None:
                    raw.set_progress_handler(None, 0)
                db.close()

        result = await _run_bounded(run)
        return JSONResponse(result, headers={"Cache-Control": "no-store"})

    @router.get("/quota")
    async def quota(request: Request, account_id: str | None = None, session_id: str | None = None,
                    period: str = "30d", timezone: str = "UTC"):
        try:
            owner = _owner(request)
            def run(cancel_event, deadline):
                db = session_factory()
                raw = _install_progress_handler(db, cancel_event, deadline)
                try:
                    requested_account_id = account_id
                    requested_session_id = session_id
                    if requested_account_id and not requested_account_id.startswith("account_"):
                        raise QuotaError("account_id must be an opaque identity handle")
                    if requested_session_id and not requested_session_id.startswith("session_"):
                        raise QuotaError("session_id must be an opaque identity handle")
                    if requested_session_id:
                        ids = [row[0] for row in db.query(DbSession.id).filter(DbSession.owner == owner).limit(10001).all()]
                        try:
                            requested_session_id = IdentityCatalog(owner, "session_id", ids).resolve(requested_session_id)
                        except Exception as exc:
                            raise QuotaError("requested session is unavailable") from exc
                    if requested_account_id:
                        from core.stats_models import StatsEvent
                        ids = [row[0] for row in db.query(StatsEvent.account_id).filter(
                            StatsEvent.owner == owner, StatsEvent.account_id.isnot(None)).distinct().limit(10001).all()]
                        try:
                            requested_account_id = IdentityCatalog(owner, "account_id", ids).resolve(requested_account_id)
                        except Exception as exc:
                            raise QuotaError("requested account is unavailable") from exc
                    report = quota_snapshot(db, owner=owner, account_id=requested_account_id, session_id=requested_session_id,
                                          period=period, timezone_name=timezone)
                    for observation in report.get("observations", []):
                        observation["provider_handle"] = identity_handle(owner, "provider_id", observation["provider_id"]) if observation.get("provider_id") else None
                        observation["account_handle"] = identity_handle(owner, "account_id", observation["account_id"]) if observation.get("account_id") is not None else None
                    return _public_report(report, owner=owner)
                except OperationalError as exc:
                    if cancel_event.is_set() or time.monotonic() >= deadline: raise TimeoutError("quota query deadline exceeded") from exc
                    raise
                finally:
                    if raw is not None: raw.set_progress_handler(None, 0)
                    db.close()
            return await _run_bounded(run)
        except TimeoutError as exc: raise HTTPException(504, str(exc)) from exc
        except (StatsQueryError, QuotaError) as exc: raise HTTPException(422, str(exc)) from exc

    return router
