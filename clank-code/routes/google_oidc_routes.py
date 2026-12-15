"""Browser-only Google sign-in for explicitly linked Open Clank accounts."""
from __future__ import annotations

import asyncio
import hashlib
import logging
import secrets
import time

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from src.openclank.google_oidc import (
    CALLBACK_PATH, TRANSACTION_COOKIE, TRANSACTION_TTL, GoogleFlow, GoogleOIDC,
    GoogleOIDCError, GoogleSecondFactor, GoogleTransactions,
)
from src.rate_limiter import RateLimiter

SAFE_HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}


class _Start(BaseModel):
    model_config = ConfigDict(extra="forbid")
    remember: StrictBool = True


class _SecondFactor(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str = Field(max_length=16)


class _LocalProof(BaseModel):
    model_config = ConfigDict(extra="forbid")
    password: str = Field(max_length=1024)
    totp_code: str = Field(default="", max_length=16)


class _RedactGoogleCallback(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) == 5 and isinstance(args[2], str):
            path, separator, _query = args[2].partition("?")
            if separator and path == CALLBACK_PATH:
                record.args = (*args[:2], path, *args[3:])
        return True


def setup_google_oidc_routes(auth_manager, *, provider: GoogleOIDC | None, session_cookie: str, set_session_cookie):
    router = APIRouter(prefix="/google")
    flows = GoogleTransactions()
    limiter = RateLimiter(max_requests=40, window_seconds=60)
    if provider:
        access = logging.getLogger("uvicorn.access")
        if not any(isinstance(filter_, _RedactGoogleCallback) for filter_ in access.filters):
            access.addFilter(_RedactGoogleCallback())

    def require_provider(request: Request, *, post: bool = False) -> GoogleOIDC:
        if not provider or not auth_manager.is_configured or not provider.matches_origin(str(request.url)):
            raise HTTPException(404, "Google sign-in is unavailable")
        if post and not provider.matches_origin(request.headers.get("origin", "")):
            raise HTTPException(403, "Same-origin browser request required")
        return provider

    def require_rate(request: Request) -> None:
        if not limiter.check(request.client.host if request.client else "unknown"):
            raise HTTPException(429, "Too many Google sign-in requests")

    def browser_owner(request: Request) -> tuple[str, str, str]:
        token = request.cookies.get(session_cookie)
        owner = auth_manager.get_username_for_token(token)
        if not owner:
            raise HTTPException(401, "Browser session required")
        account = auth_manager.account_id(owner)
        if not account or request.headers.get("X-Openclank-Account") != account:
            raise HTTPException(409, "The active account changed")
        return owner, account, token

    def put_transaction(response: Response, value: GoogleFlow | GoogleSecondFactor) -> None:
        try:
            key = flows.put(value)
        except GoogleOIDCError:
            raise HTTPException(503, "Google sign-in is busy. Try again shortly.") from None
        response.set_cookie(TRANSACTION_COOKIE, key, secure=True, httponly=True,
                            samesite="lax", path="/", max_age=TRANSACTION_TTL)

    def clear_transaction(response: Response) -> None:
        response.delete_cookie(TRANSACTION_COOKIE, secure=True, httponly=True, samesite="lax", path="/")

    def redirect(target: str) -> RedirectResponse:
        return RedirectResponse(target, status_code=303, headers=SAFE_HEADERS)

    def begin(request: Request, flow: GoogleFlow, active: GoogleOIDC) -> JSONResponse:
        flows.discard(request.cookies.get(TRANSACTION_COOKIE))
        response = JSONResponse({"url": active.authorization_url(flow)}, headers=SAFE_HEADERS)
        put_transaction(response, flow)
        return response

    @router.post("/start")
    async def start(body: _Start, request: Request):
        active = require_provider(request, post=True)
        require_rate(request)
        if auth_manager.get_username_for_token(request.cookies.get(session_cookie)):
            raise HTTPException(409, "Sign out before starting another sign-in")
        return begin(request, GoogleFlow(remember=body.remember), active)

    @router.get("/callback")
    async def callback(request: Request):
        active = require_provider(request)
        if request.url.path != CALLBACK_PATH:
            raise HTTPException(404)
        key = request.cookies.get(TRANSACTION_COOKIE)
        flow = flows.get(key, GoogleFlow)
        state = request.query_params.getlist("state")
        if (not flow or len(state) != 1 or not state[0].isascii()
                or not secrets.compare_digest(state[0], flow.state)):
            return redirect("/login?google=failed")
        flows.discard(key)
        failed = redirect("/?settings=account&google_link=failed" if flow.account_id else "/login?google=failed")
        clear_transaction(failed)
        codes = request.query_params.getlist("code")
        if "error" in request.query_params or len(codes) != 1 or not 1 <= len(codes[0]) <= 2048:
            return failed
        browser_token = request.cookies.get(session_cookie)
        if flow.account_id:
            owner = auth_manager.get_username_for_token(browser_token)
            if not owner or auth_manager.account_id(owner) != flow.account_id or not secrets.compare_digest(
                hashlib.sha256(browser_token.encode()).digest(), flow.session_digest,
            ):
                return failed
        elif auth_manager.get_username_for_token(browser_token):
            clear = redirect("/")
            clear_transaction(clear)
            return clear
        try:
            subject = await active.verify_code(codes[0], flow)
        except GoogleOIDCError:
            return failed
        if time.monotonic() >= flow.deadline:
            return failed
        if flow.account_id:
            linked = await asyncio.to_thread(
                auth_manager.google_update_link, flow.account_id, browser_token, flow.link_proof, subject,
            )
            if not linked:
                return failed
            response = redirect("/?settings=account&google_link=ok")
        else:
            if auth_manager.get_username_for_token(browser_token):
                return failed
            outcome, value = await asyncio.to_thread(auth_manager.google_create_session, subject, "", flow.remember)
            if outcome == "unlinked":
                response = redirect("/login?google=unlinked")
            elif outcome == "totp_required" and value:
                response = redirect("/login?google=totp")
                put_transaction(response, GoogleSecondFactor(subject, value, flow.remember, time.monotonic() + TRANSACTION_TTL))
                return response
            elif outcome == "ok" and value:
                response = redirect("/")
                set_session_cookie(response, request, value, flow.remember, secure=True)
            else:
                return failed
        clear_transaction(response)
        return response

    @router.post("/finish")
    async def finish(body: _SecondFactor, request: Request):
        require_provider(request, post=True)
        require_rate(request)
        key = request.cookies.get(TRANSACTION_COOKIE)
        pending = flows.get(key, GoogleSecondFactor)
        if not pending or not body.code or auth_manager.get_username_for_token(request.cookies.get(session_cookie)):
            raise HTTPException(401, "Google sign-in expired. Start again.")
        pending.attempts += 1
        flows.discard(key)
        outcome, token = await asyncio.to_thread(
            auth_manager.google_create_session, pending.subject, body.code, pending.remember,
            expected_account=pending.account_id,
        )
        if outcome == "totp_invalid" and pending.attempts < 5:
            response = JSONResponse({"detail": "Invalid authenticator or backup code"}, status_code=401, headers=SAFE_HEADERS)
            put_transaction(response, pending)
            return response
        if outcome != "ok" or not token:
            response = JSONResponse({"detail": "Google sign-in expired. Start again."}, status_code=401, headers=SAFE_HEADERS)
        else:
            response = JSONResponse({"ok": True}, headers=SAFE_HEADERS)
            set_session_cookie(response, request, token, pending.remember, secure=True)
        clear_transaction(response)
        return response

    @router.get("/link")
    async def link_status(request: Request):
        require_provider(request)
        owner, _, _ = browser_owner(request)
        return JSONResponse({
            "linked": bool(auth_manager.users.get(owner, {}).get("google_oidc_subject")),
            "totp_enabled": auth_manager.totp_enabled(owner),
        }, headers=SAFE_HEADERS)

    @router.post("/link")
    async def link(body: _LocalProof, request: Request):
        active = require_provider(request, post=True)
        require_rate(request)
        owner, account, token = browser_owner(request)
        proof = await asyncio.to_thread(auth_manager.google_link_proof, owner, body.password, body.totp_code)
        if not proof:
            raise HTTPException(401, "Confirm your current password and authenticator code")
        if auth_manager.users.get(owner, {}).get("google_oidc_subject"):
            raise HTTPException(409, "Unlink the current Google identity first")
        return begin(request, GoogleFlow(account_id=account, session_digest=hashlib.sha256(token.encode()).digest(),
                                        link_proof=proof), active)

    @router.post("/unlink")
    async def unlink(body: _LocalProof, request: Request):
        require_provider(request, post=True)
        require_rate(request)
        owner, account, token = browser_owner(request)
        proof = await asyncio.to_thread(auth_manager.google_link_proof, owner, body.password, body.totp_code)
        if not proof:
            raise HTTPException(401, "Confirm your current password and authenticator code")
        if not await asyncio.to_thread(auth_manager.google_update_link, account, token, proof, None):
            raise HTTPException(409, "The active account changed")
        response = JSONResponse({"ok": True}, headers=SAFE_HEADERS)
        flows.discard(request.cookies.get(TRANSACTION_COOKIE))
        clear_transaction(response)
        return response

    return router
