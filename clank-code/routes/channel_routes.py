"""Owner-only settings API for chat channels. Secrets are write-only: no response ever contains one."""
from __future__ import annotations
from typing import Callable, Literal, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import OperationalError

from src.openclank.channels.store import REQUIRED

SECRET_KEYS = {"telegram": {"token"}, "matrix": {"access_token"}, "discord": {"token"}, "feishu": {"app_secret"}, "wecom": {"bot_secret"}}
_ROUTE = {"endpoint_id", "model"}      # the provider route chat sessions are created with
SETTING_KEYS = {"telegram": {"attachments_in"} | _ROUTE, "matrix": {"homeserver", "attachments_in"} | _ROUTE, "discord": {"attachments_in"} | _ROUTE,
                "feishu": {"app_id", "domain", "attachments_in"} | _ROUTE, "wecom": {"bot_id", "attachments_in"} | _ROUTE}
CHANNELS = tuple(REQUIRED)


class ConfigBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: Optional[bool] = None
    secrets: dict[str, str] = Field(default_factory=dict, max_length=4)
    settings: dict[str, str] = Field(default_factory=dict, max_length=4)


class PairingBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["approve", "dismiss"]
    code: str = Field(min_length=4, max_length=16)


class AllowBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["sender", "group"]
    id: str = Field(min_length=1, max_length=256)
    allowed: bool


class ApproveInChatBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sender: Optional[str] = Field(default=None, max_length=256)


class ContextSubscriptionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    task: str = Field(min_length=1, max_length=192)
    binding: str = Field(min_length=1, max_length=128)
    follow: bool


class GlobalBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


def setup_channel_routes(store, runner, *, require_user: Callable | None = None, load_settings: Callable | None = None,
                         save_settings: Callable | None = None, provision: Callable | None = None, invalidate: Callable | None = None,
                         journal=None, account_id: Callable | None = None) -> APIRouter:
    if require_user is None:
        from src.auth_helpers import require_user as _require_user
        require_user = _require_user
    if load_settings is None or save_settings is None:
        from src.settings import load_settings as _load, save_settings as _save
        load_settings, save_settings = load_settings or _load, save_settings or _save
    if provision is None:
        from src.openclank.channels.channel_token import provision as _provision
        provision = _provision
    router = APIRouter(prefix="/api/channels", tags=["channels"])

    def owner(request: Request) -> str:
        user = require_user(request)               # browser session only: API tokens are refused here
        account = account_id(user) if account_id is not None else None
        if account_id is not None and not account:
            raise HTTPException(403, "A current Open Clank account is required")
        try:
            store.set_owner(user, account)
        except PermissionError:
            raise HTTPException(403, "Channels belong to another account") from None
        return user

    def known(name: str) -> str:
        if name not in CHANNELS:
            raise HTTPException(404, "Unknown channel")
        return name

    def view() -> dict:
        return {"global_enabled": bool(load_settings().get("channels_enabled")), "running": runner.running(),
                "channels": {n: store.public_status(n) for n in CHANNELS}}

    def context_account(request):
        user = owner(request)
        account = account_id(user) if account_id is not None else None
        if not journal or not account:
            raise HTTPException(503, "Channel storage is unavailable")
        return user, account

    def source_current(row):
        channel = row["channel"]
        return (load_settings().get("channels_enabled") is True and store.enabled(channel)
                and store.installation(channel) == row["installation"] and store.binding(row["binding"]) == row["session_id"]
                and row["sender"] in store.senders(channel)
                and channel in ("telegram", "discord", "feishu", "wecom")
                and (not row["topic"] or channel == "telegram"))

    def private_source(row):
        return {"binding": row["binding"], "name": row["name"], "channel": row["channel"],
                "topic": row["topic"] or None, "audience": "paired direct conversation"}

    def context_catalog(user, account):
        try:
            sources, tasks, subscriptions = journal.context_catalog(user, account)
        except OperationalError as exc:
            raise HTTPException(503, "Prepare channel storage on a stopped database copy") from exc
        return [row for row in sources if source_current(row)], [row for row in tasks if not store.is_bound(row["id"])], subscriptions

    @router.get("/receipts")
    async def get_receipts(request: Request):
        user, account = context_account(request)
        try:
            return journal.summary(user, account)
        except OperationalError as exc:
            raise HTTPException(503, "Prepare channel storage on a stopped database copy") from exc

    @router.post("/receipts/{root}/withdraw")
    async def withdraw_receipt(request: Request, root: str):
        user, account = context_account(request)
        if not journal.withdraw(user, account, root):
            raise HTTPException(409, "No reply needs review for this receipt")
        return {"ok": True}

    @router.get("/context")
    async def context(request: Request):
        user, account = context_account(request)
        sources, tasks, subscriptions = context_catalog(user, account)
        return {"sources": [private_source(row) for row in sources], "tasks": tasks, "subscriptions": subscriptions}

    @router.post("/context/subscription")
    async def set_context(request: Request, body: ContextSubscriptionBody):
        user, account = context_account(request)
        source_id = None
        if body.follow:
            sources, tasks, _ = context_catalog(user, account)
            source_id = next((row["session_id"] for row in sources if row["binding"] == body.binding), None)
            if not source_id or not any(row["id"] == body.task for row in tasks):
                raise HTTPException(403, "This context source or audience is unavailable")
        try:
            updated = journal.set_subscription(user, account, body.task, body.binding, source_id)
        except OperationalError as exc:
            raise HTTPException(503, "Prepare channel storage on a stopped database copy") from exc
        if not updated:
            raise HTTPException(409, "This context subscription is unavailable")
        return {"ok": True}

    @router.get("/context/{task}")
    async def read_context(request: Request, task: str):
        user, account = context_account(request)
        if store.is_bound(task):
            raise HTTPException(403, "Context is available only in a private Open Clank conversation")
        try:
            rows = journal.read_context(user, account, task)
        except OperationalError as exc:
            raise HTTPException(503, "Prepare channel storage on a stopped database copy") from exc
        return {"messages": [{**private_source(row), "body": row["body"]} for row in rows if source_current(row)]}

    @router.get("")
    async def get_channels(request: Request):
        pinned = store.owner_account()
        owner(request)
        if not pinned and store.owner_account():
            await runner.reload()
        return view()

    @router.post("/global")
    async def set_global(request: Request, body: GlobalBody):
        user = owner(request)
        settings = load_settings(); settings["channels_enabled"] = body.enabled; save_settings(settings)
        if body.enabled and not store.token():
            store.set_token(provision(user, invalidate))
        await runner.reload()
        return view()

    @router.post("/{name}/config")
    async def configure(request: Request, name: str, body: ConfigBody):
        user = owner(request); known(name)
        if set(body.secrets) - SECRET_KEYS[name] or set(body.settings) - SETTING_KEYS[name]:
            raise HTTPException(422, "Unknown field")
        if body.settings.get("domain", "feishu") not in ("feishu", "lark"):
            raise HTTPException(422, "domain must be feishu or lark")
        for key, value in body.secrets.items():
            store.set_secret(name, key, value.strip())
        for key, value in body.settings.items():
            store.set_setting(name, key, value.strip())
        if body.enabled is not None:
            store.set_enabled(name, body.enabled)
            if body.enabled and not store.token():
                store.set_token(provision(user, invalidate))
        await runner.reload()
        return view()

    @router.post("/{name}/pairing")
    async def pairing(request: Request, name: str, body: PairingBody):
        owner(request); known(name)
        sender = store.resolve_pending(name, body.code, body.action == "approve")
        if sender is None:
            raise HTTPException(404, "No such pending request")
        return view()

    @router.post("/{name}/allow")
    async def allow(request: Request, name: str, body: AllowBody):
        user = owner(request); known(name)
        store.allow(name, body.kind, body.id, body.allowed)
        account = account_id(user) if account_id is not None else None
        if not body.allowed and journal is not None and account:
            try:
                journal.revoke(user, account, name, kind=body.kind, ident=body.id)
            except OperationalError:
                pass  # A database that has not been prepared has no queue.
        return view()

    @router.post("/{name}/approve-in-chat")
    async def approve_in_chat(request: Request, name: str, body: ApproveInChatBody):
        owner(request); known(name)
        if body.sender is not None and body.sender not in store.senders(name):
            raise HTTPException(422, "Only a paired identity can be allowed to approve")
        store.set_approve_in_chat(name, body.sender)
        return view()

    return router
