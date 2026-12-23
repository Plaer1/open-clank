"""Authenticated TreeHouse API mounted inside Copal's existing route adapter."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Awaitable, Callable

from fastapi import APIRouter, HTTPException, Query, Request
from src.openclank.copal_treehouse_repository import TreeHouseRepository
from src.openclank.treehouse_achievements import TreeHouseAchievementEngine
from src.openclank.file_policy import FilePolicyRepository
from src.constants import DATA_DIR
from src.auth_helpers import require_user
from src.openclank.achievement_producers import reset_account_activity
from src.openclank.treehouse_topics import topic_catalogue


Call = Callable[[Request, str, dict[str, Any]], Awaitable[Any]]
Scope = Callable[[Request, str | None], dict[str, str]]
Publish = Callable[[dict[str, str], str, dict[str, Any]], None]


def setup_treehouse_routes(
    *,
    call: Call,
    scope_for: Scope,
    publish: Publish,
    policy_repository: FilePolicyRepository | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/treehouse", tags=["copal-treehouse"])
    def repository(request: Request) -> TreeHouseRepository:
        current = getattr(request.app.state, "treehouse_repository", None)
        if current is None:
            configured = os.environ.get("TREEHOUSE_REPOSITORY_PATH")
            path = Path(configured) if configured else Path(DATA_DIR) / "treehouse.sqlite3"
            current = TreeHouseRepository(path)
            request.app.state.treehouse_repository = current
        return current

    def account_scoped(request: Request, scope: dict[str, str]) -> bool:
        return bool(scope.get("account_id") and scope.get("account_id") != "local-installation")

    def account_scope(request: Request, scope: dict[str, str]) -> dict[str, str]:
        username = require_user(request)
        manager = getattr(request.app.state, "auth_manager", None)
        account_id = manager.account_id(username) if manager is not None and hasattr(manager, "account_id") else None
        if not account_id:
            raise HTTPException(409, detail={"code": "missing_account_identity", "message": "Authenticated account has no immutable TreeHouse identity"})
        return {**scope, "account_id": str(account_id)}

    @router.get("")
    async def topics(request: Request, workspace: str | None = None):
        scope = account_scope(request, scope_for(request, workspace))
        return {**topic_catalogue(), "accountId": scope["account_id"], "workspace": scope["workspace_id"]}

    def achievement_engine(request: Request) -> TreeHouseAchievementEngine:
        return TreeHouseAchievementEngine(repository(request))

    def _require_account(request: Request, scope: dict[str, str]) -> str:
        if not account_scoped(request, scope):
            raise HTTPException(401, detail={"code": "not_authenticated", "message": "Achievements require an authenticated account"})
        return str(scope["account_id"])

    @router.get("/stats")
    async def get_personal_stats(request: Request, workspace: str | None = None,
                                 before: int | None = Query(None, ge=1), limit: int = Query(30, ge=1, le=100)):
        scope = account_scope(request, scope_for(request, workspace))
        account_id = _require_account(request, scope)
        return repository(request).personal_stats(account_id, scope["workspace_id"], before=before, limit=limit)

    @router.get("/achievements")
    async def get_achievements(
        request: Request,
        workspace: str | None = None,
        admin: bool = Query(False),
    ):
        scope = account_scope(request, scope_for(request, workspace))
        account_id = _require_account(request, scope)
        engine = achievement_engine(request)
        presentation = engine.presentation(account_id, admin=admin)
        return {**presentation, "accountId": account_id, "workspace": scope["workspace_id"]}

    @router.post("/achievements/reset")
    async def reset_achievements(request: Request, workspace: str | None = None):
        scope = account_scope(request, scope_for(request, workspace))
        account_id = _require_account(request, scope)
        body = await request.json()
        if not isinstance(body, dict) or body.get("confirm") != "reset-achievements":
            raise HTTPException(400, detail={"code": "confirmation_required", "message": "Confirm achievement reset"})
        if body.get("accountId") and body["accountId"] != account_id:
            raise HTTPException(409, detail={"code": "stale_account", "message": "The signed-in account changed"})
        counts = reset_account_activity(account_id, repository=repository(request))
        return {"ok": True, "accountId": account_id, "cleared": counts}

    @router.post("/achievements/events")
    async def ingest_achievement_events(
        request: Request,
        workspace: str | None = None,
    ):
        """Ingest committed operation receipts and authenticated UI acks.

        Body: ``{"events": [...]}``.  Each event carries a stable
        ``source_event_id``, an ``event_family``, ``kind`` (R/U), ``result``,
        ``actor_kind``, ``occurred_at`` and minimal predicate ``facts``.
        Duplicate and out-of-order deliveries never double-award.
        """
        scope = account_scope(request, scope_for(request, workspace))
        account_id = _require_account(request, scope)
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, detail={"code": "invalid_json", "message": "Expected a JSON body"})
        if isinstance(body, dict) and body.get("accountId") and body["accountId"] != account_id:
            raise HTTPException(409, detail={"code": "stale_account", "message": "The signed-in account changed"})
        events = body.get("events") if isinstance(body, dict) else None
        if not isinstance(events, list) or not events:
            raise HTTPException(400, detail={"code": "missing_events", "message": "Expected a non-empty events list"})
        if len(events) > 200:
            raise HTTPException(413, detail={"code": "events_too_many", "message": "Ingest at most 200 events per request"})
        if any(not isinstance(event, dict) or not isinstance(event.get("facts", {}), dict) for event in events):
            raise HTTPException(400, "Invalid achievement receipt")
        if any((event.get("event_family") or event.get("eventFamily")) == "conversation.turn.completed" for event in events):
            raise HTTPException(403, "Chat milestones require a committed turn")
        result = achievement_engine(request).ingest(account_id, events, via="live")
        return {"ok": True, "accountId": account_id, **result}

    @router.get("/achievements/notifications")
    async def pending_achievement_notifications(
        request: Request,
        workspace: str | None = None,
        limit: int = Query(20, ge=1, le=50),
    ):
        scope = account_scope(request, scope_for(request, workspace))
        account_id = _require_account(request, scope)
        repo = repository(request)
        pending = repo.list_pending_notifications(account_id, limit=limit)
        items = []
        for row in pending:
            award = repo.get_achievement_award(account_id, str(row["achievement_id"]))
            evidence = (award or {}).get("evidence") or {}
            definition = None
            try:
                from src.openclank.treehouse_achievements import BY_ID
                definition = BY_ID.get(str(row["achievement_id"]))
            except Exception:
                definition = None
            items.append({
                "outboxId": row["outbox_id"],
                "achievementId": row["achievement_id"],
                "achievementKey": getattr(definition, "key", ""),
                "title": getattr(definition, "title", ""),
                "rarity": getattr(definition, "rarity", "normal"),
                "summary": getattr(definition, "summary", ""),
                "batchId": row.get("batch_id"),
                "state": row["state"],
                # S12 task-identity: when the award evidence names a task and
                # its durable session, the toast opens that ORIGINAL task chat.
                "taskId": evidence.get("taskId") or (award or {}).get("evidence", {}).get("taskId"),
                "sessionId": evidence.get("sessionId"),
                "earnedAt": (award or {}).get("earned_at"),
            })
        return {"notifications": items, "accountId": account_id}

    @router.post("/achievements/notifications/{outbox_id}/claim")
    async def claim_achievement_notification(outbox_id: str, request: Request, workspace: str | None = None):
        scope = account_scope(request, scope_for(request, workspace))
        account_id = _require_account(request, scope)
        return {"claimed": repository(request).claim_notification(account_id, outbox_id), "accountId": account_id}

    @router.post("/achievements/notifications/{outbox_id}/delivered")
    async def mark_achievement_notification_delivered(outbox_id: str, request: Request, workspace: str | None = None):
        scope = account_scope(request, scope_for(request, workspace))
        account_id = _require_account(request, scope)
        repo = repository(request)
        if repo.owns_notification(account_id, outbox_id):
            return {"ok": True, **repo.mark_notification_delivered(outbox_id)}
        raise HTTPException(404, detail={"code": "notification_not_found", "message": "No pending notification with that id"})

    @router.post("/achievements/notifications/{outbox_id}/failed")
    async def mark_achievement_notification_failed(outbox_id: str, request: Request, workspace: str | None = None):
        """Record a toast failure.  The durable award is never erased."""
        scope = account_scope(request, scope_for(request, workspace))
        account_id = _require_account(request, scope)
        repo = repository(request)
        if repo.owns_notification(account_id, outbox_id):
            return {"ok": True, **repo.mark_notification_failed(outbox_id)}
        raise HTTPException(404, detail={"code": "notification_not_found", "message": "No pending notification with that id"})

    return router
