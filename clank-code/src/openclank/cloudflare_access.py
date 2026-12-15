"""Optional Cloudflare Access verification at the origin boundary."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
import os
import re
import time
from collections.abc import Callable

import httpx
import jwt
from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send


_ASSERTION = "cf-access-jwt-assertion"
_TEAM_ISSUER = re.compile(r"https://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com")
_KEY_TTL = 300
_KEY_RETRY = 30
_MAX_KEY_BYTES = 64 * 1024


@dataclass(frozen=True)
class CloudflareAccess:
    issuer: str
    audience: str

    @classmethod
    def from_environment(cls) -> CloudflareAccess | None:
        issuer = os.getenv("OPEN_CLANK_CLOUDFLARE_ACCESS_ISSUER", "").strip()
        audience = os.getenv("OPEN_CLANK_CLOUDFLARE_ACCESS_AUDIENCE", "").strip()
        if not issuer and not audience:
            return None
        if not _TEAM_ISSUER.fullmatch(issuer) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", audience):
            raise ValueError("Cloudflare Access requires a valid team issuer URL and application audience")
        return cls(issuer, audience)


class CloudflareAccessMiddleware:
    def __init__(self, app: ASGIApp, *, access: CloudflareAccess, private_request: Callable[[Scope], bool]):
        self.app = app
        self.access = access
        self.private_request = private_request
        self.keys: dict[str, jwt.PyJWK] = {}
        self.keys_expire = 0.0
        self.retry_at = 0.0
        self.key_lock = asyncio.Lock()

    async def _fetch_keys(self) -> dict[str, jwt.PyJWK]:
        url = self.access.issuer + "/cdn-cgi/access/certs"
        body = bytearray()
        async with asyncio.timeout(5), httpx.AsyncClient(follow_redirects=False, trust_env=False) as client:
            async with client.stream("GET", url, headers={"Accept-Encoding": "identity"}) as reply:
                reply.raise_for_status()
                async for chunk in reply.aiter_raw(chunk_size=8192):
                    body.extend(chunk)
                    if len(body) > _MAX_KEY_BYTES:
                        raise ValueError("Cloudflare Access key response exceeds limit")

        keys = {}
        for key in json.loads(body)["keys"]:
            if key.get("kty") != "RSA" or key.get("alg", "RS256") != "RS256" or key.get("use", "sig") != "sig":
                continue
            kid = key["kid"]
            if not isinstance(kid, str) or not kid or kid in keys:
                raise ValueError("Invalid Cloudflare Access signing keys")
            keys[kid] = jwt.PyJWK.from_dict(key, algorithm="RS256")
        return keys

    def _cached_key(self, kid: str) -> jwt.PyJWK | None:
        return self.keys.get(kid) if time.monotonic() < self.keys_expire else None

    async def _signing_key(self, kid: str) -> jwt.PyJWK | None:
        key = self._cached_key(kid)
        if key is not None:
            return key
        async with self.key_lock:
            key = self._cached_key(kid)
            now = time.monotonic()
            if key is not None or now < self.retry_at:
                return key
            # Unknown kids may trigger rotation, at most once per cooldown.
            self.retry_at = now + _KEY_RETRY
            self.keys = await self._fetch_keys()
            self.keys_expire = time.monotonic() + _KEY_TTL
            return self.keys.get(kid)

    async def _verified(self, token: str) -> bool:
        if not token or len(token) > 16384 or not token.isascii():
            return False
        try:
            header = jwt.get_unverified_header(token)
            kid = header.get("kid")
            if header.get("alg") != "RS256" or not isinstance(kid, str) or not 1 <= len(kid) <= 128:
                return False
            key = await self._signing_key(kid)
            if key is None:
                return False
            claims = jwt.decode(
                token, key.key, algorithms=["RS256"], audience=self.access.audience, issuer=self.access.issuer,
                options={"require": ["exp", "iss", "aud", "type"], "enforce_minimum_key_length": True},
            )
            return claims["type"] == "app" and all(
                type(claims[claim]) is int for claim in ("exp", "iat", "nbf") if claim in claims
            )
        except (jwt.PyJWTError, httpx.HTTPError, TimeoutError, ValueError, TypeError, AttributeError, KeyError, OverflowError):
            return False

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in {"http", "websocket"} or self.private_request(scope):
            await self.app(scope, receive, send)
            return
        assertions = Headers(scope=scope).getlist(_ASSERTION)
        if len(assertions) == 1 and await self._verified(assertions[0]):
            await self.app(scope, receive, send)
        elif scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
        else:
            await JSONResponse(
                {"detail": "Cloudflare Access authorization required"}, status_code=403,
                headers={"Cache-Control": "no-store"},
            )(scope, receive, send)
