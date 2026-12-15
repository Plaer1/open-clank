"""Optional Google OpenID Connect client and short-lived browser transactions."""
from __future__ import annotations

from dataclasses import dataclass, field
import asyncio
import base64
import hashlib
import os
import re
import secrets
import time
from urllib.parse import urlencode, urlsplit

import httpx

AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
CALLBACK_PATH = "/api/auth/google/callback"
TRANSACTION_COOKIE = "__Host-open_clank_google"
TRANSACTION_TTL = 300
MAX_PENDING = 512


@dataclass(frozen=True)
class GoogleOIDC:
    client_id: str
    client_secret: str = field(repr=False)
    redirect_uri: str

    @classmethod
    def from_environment(cls) -> GoogleOIDC | None:
        client_id = os.getenv("OPEN_CLANK_GOOGLE_OIDC_CLIENT_ID", "").strip()
        secret = os.getenv("OPEN_CLANK_GOOGLE_OIDC_CLIENT_SECRET", "").strip()
        redirect_uri = os.getenv("OPEN_CLANK_GOOGLE_OIDC_REDIRECT_URI", "").strip()
        if not (client_id and secret and redirect_uri):
            return None
        if os.getenv("SECURE_COOKIES", "true").strip().lower() not in {"", "true"}:
            return None
        try:
            redirect = urlsplit(redirect_uri)
            redirect.port  # Reject malformed ports.
        except ValueError:
            return None
        if (redirect.scheme != "https" or not redirect.hostname or redirect.username is not None
                or redirect.path != CALLBACK_PATH or redirect.query or redirect.fragment):
            return None
        return cls(client_id, secret, redirect_uri)

    def matches_origin(self, url: str) -> bool:
        try:
            registered, requested = urlsplit(self.redirect_uri), urlsplit(url)
            return (requested.scheme, requested.hostname, requested.port or 443) == (
                "https", registered.hostname, registered.port or 443
            )
        except ValueError:
            return False

    def authorization_url(self, flow: GoogleFlow) -> str:
        challenge = base64.urlsafe_b64encode(hashlib.sha256(flow.verifier.encode()).digest()).rstrip(b"=").decode("ascii")
        return AUTHORIZE_URL + "?" + urlencode({
            "client_id": self.client_id,
            "redirect_uri": self.redirect_uri,
            "response_type": "code",
            "scope": "openid",
            "state": flow.state,
            "nonce": flow.nonce,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "prompt": "select_account",
        })

    async def verify_code(self, code: str, flow: GoogleFlow) -> str:
        import jwt

        try:
            async with asyncio.timeout(12), httpx.AsyncClient(timeout=8, follow_redirects=False, trust_env=False) as client:
                response = await client.post(TOKEN_URL, data={
                    "grant_type": "authorization_code",
                    "code": code,
                    "redirect_uri": self.redirect_uri,
                    "client_id": self.client_id,
                    "client_secret": self.client_secret,
                    "code_verifier": flow.verifier,
                })
                response.raise_for_status()
                token = response.json()["id_token"]
                if not isinstance(token, str) or len(token) > 16384:
                    raise ValueError("invalid ID token")
                header = jwt.get_unverified_header(token)
                if header.get("alg") != "RS256" or not isinstance(header.get("kid"), str):
                    raise ValueError("invalid Google signing key")
                response = await client.get(JWKS_URL)
                response.raise_for_status()
                keys = [key for key in response.json()["keys"] if key.get("kid") == header["kid"]
                        and key.get("kty") == "RSA" and key.get("alg", "RS256") == "RS256"
                        and key.get("use", "sig") == "sig"]
                if len(keys) != 1:
                    raise ValueError("unknown Google signing key")
                claims = jwt.decode(
                    token, jwt.PyJWK.from_dict(keys[0], algorithm="RS256").key,
                    algorithms=["RS256"], audience=self.client_id,
                    issuer=("https://accounts.google.com", "accounts.google.com"),
                    options={"require": ["exp", "iat", "iss", "aud", "sub", "nonce"], "strict_aud": True,
                             "enforce_minimum_key_length": True},
                )
                nonce, subject = claims["nonce"], claims["sub"]
                if (not isinstance(nonce, str) or not nonce.isascii()
                        or not secrets.compare_digest(nonce, flow.nonce)
                        or claims.get("azp", self.client_id) != self.client_id
                        or type(claims["iat"]) is not int or type(claims["exp"]) is not int
                        or not re.fullmatch(r"[!-~]{1,255}", subject)):
                    raise ValueError("invalid Google identity claims")
                return subject
        except (httpx.HTTPError, jwt.PyJWTError, TimeoutError, TypeError, ValueError, KeyError, AttributeError, OverflowError):
            raise GoogleOIDCError from None


class GoogleOIDCError(Exception):
    """Provider errors have one local, browser-safe description."""


@dataclass(frozen=True)
class GoogleFlow:
    state: str = field(default_factory=lambda: secrets.token_urlsafe(32))
    nonce: str = field(default_factory=lambda: secrets.token_urlsafe(32))
    verifier: str = field(default_factory=lambda: secrets.token_urlsafe(48))
    deadline: float = field(default_factory=lambda: time.monotonic() + TRANSACTION_TTL)
    remember: bool = False
    account_id: str | None = None
    session_digest: bytes | None = field(default=None, repr=False)
    link_proof: bytes | None = field(default=None, repr=False)


@dataclass
class GoogleSecondFactor:
    subject: str
    account_id: str
    remember: bool
    deadline: float
    attempts: int = 0


class GoogleTransactions:
    """Single-use, expiring transactions stay off cookies and out of storage."""

    def __init__(self):
        self._pending: dict[str, GoogleFlow | GoogleSecondFactor] = {}

    def put(self, value: GoogleFlow | GoogleSecondFactor) -> str:
        self._pending = {key: row for key, row in self._pending.items() if row.deadline > time.monotonic()}
        if len(self._pending) >= MAX_PENDING:
            raise GoogleOIDCError
        key = secrets.token_urlsafe(32)
        self._pending[key] = value
        return key

    def get(self, key: str | None, expected):
        value = self._pending.get(key or "")
        if not isinstance(value, expected) or value.deadline <= time.monotonic():
            return None
        return value

    def discard(self, key: str | None) -> None:
        self._pending.pop(key or "", None)
