import json
import time

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI, Request, WebSocket
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from src.openclank.cloudflare_access import CloudflareAccess, CloudflareAccessMiddleware


ISSUER = "https://test-team.cloudflareaccess.com"
AUDIENCE = "application-audience"
HEADER = "Cf-Access-Jwt-Assertion"


def test_setup_requires_complete_fixed_issuer(monkeypatch):
    issuer = "OPEN_CLANK_CLOUDFLARE_ACCESS_ISSUER"
    audience = "OPEN_CLANK_CLOUDFLARE_ACCESS_AUDIENCE"
    monkeypatch.delenv(issuer, raising=False)
    monkeypatch.delenv(audience, raising=False)
    assert CloudflareAccess.from_environment() is None
    monkeypatch.setenv(audience, AUDIENCE)
    with pytest.raises(ValueError, match="Cloudflare Access"):
        CloudflareAccess.from_environment()
    for bad in ("http://test-team.cloudflareaccess.com", ISSUER + "/", ISSUER + ".example.org", ISSUER + ":443"):
        monkeypatch.setenv(issuer, bad)
        with pytest.raises(ValueError, match="Cloudflare Access"):
            CloudflareAccess.from_environment()
    monkeypatch.setenv(issuer, ISSUER)
    assert CloudflareAccess.from_environment() == CloudflareAccess(ISSUER, AUDIENCE)


@pytest.fixture(scope="module")
def signers():
    return {name: rsa.generate_private_key(public_exponent=65537, key_size=2048) for name in ("first", "rotated")}


def make_token(key, kid="first", **overrides):
    claims = {"iss": ISSUER, "aud": [AUDIENCE], "exp": int(time.time()) + 60, "type": "app"}
    claims.update(overrides)
    return jwt.encode(claims, key, algorithm="RS256", headers={"kid": kid})


def test_access_guards_http_and_websocket_without_making_local_account(monkeypatch, signers):
    keys = {"first": jwt.PyJWK.from_dict(jwt.algorithms.RSAAlgorithm.to_jwk(signers["first"].public_key(), as_dict=True))}

    async def fetch(_):
        return keys

    monkeypatch.setattr(CloudflareAccessMiddleware, "_fetch_keys", fetch)
    app = FastAPI()
    app.add_middleware(CloudflareAccessMiddleware, access=CloudflareAccess(ISSUER, AUDIENCE), private_request=lambda _: False)

    @app.get("/api/health")
    @app.get("/api/auth/google/callback")
    def downstream(request: Request):
        return {"local_account": getattr(request.state, "current_user", None)}

    @app.websocket("/ws")
    async def websocket(socket: WebSocket):
        await socket.accept()
        await socket.send_text("ok")
        await socket.close()

    signed = make_token(signers["first"], email="owner@example.com")
    with TestClient(app) as client:
        assert client.get("/api/health", headers={"Cf-Access-Authenticated-User-Email": "owner@example.com"}).status_code == 403
        assert client.get("/api/auth/google/callback").status_code == 403
        for claim in (
            {"aud": ["other-application"]}, {"iss": "https://other.cloudflareaccess.com"},
            {"exp": int(time.time()) - 60}, {"nbf": int(time.time()) + 60}, {"type": "org"},
            {"exp": str(int(time.time()) + 60)},
        ):
            invalid = make_token(signers["first"], **claim)
            assert client.get("/api/health", headers={HEADER: invalid}).status_code == 403
        forged = make_token(signers["rotated"])
        assert client.get("/api/health", headers={HEADER: forged}).status_code == 403
        assert client.get("/api/health", headers=[(HEADER, signed), (HEADER, signed)]).status_code == 403
        assert client.get("/api/health", headers={HEADER: signed}).json() == {"local_account": None}
        assert client.get("/api/auth/google/callback", headers={HEADER: signed}).status_code == 200
        with pytest.raises(WebSocketDisconnect) as error, client.websocket_connect("/ws", headers={HEADER: forged}):
            pass
        assert error.value.code == 1008
        with client.websocket_connect("/ws", headers={HEADER: signed}) as websocket_session:
            assert websocket_session.receive_text() == "ok"


@pytest.mark.asyncio
async def test_key_fetch_is_pinned_bounded_and_rotates(monkeypatch, signers):
    requests = []
    published = "first"
    oversized = False
    redirect = False

    def respond(request):
        requests.append(str(request.url))
        if redirect:
            return httpx.Response(302, headers={"Location": "https://example.com/other-keys"})
        if oversized:
            return httpx.Response(200, stream=httpx.ByteStream(b"x" * (64 * 1024 + 1)))
        key = jwt.algorithms.RSAAlgorithm.to_jwk(signers[published].public_key(), as_dict=True)
        key["kid"] = published
        return httpx.Response(200, stream=httpx.ByteStream(json.dumps({"keys": [key]}).encode()))

    real_client = httpx.AsyncClient

    def client(**options):
        assert options == {"follow_redirects": False, "trust_env": False}
        return real_client(**options, transport=httpx.MockTransport(respond))

    monkeypatch.setattr(httpx, "AsyncClient", client)
    middleware = CloudflareAccessMiddleware(None, access=CloudflareAccess(ISSUER, AUDIENCE), private_request=lambda _: False)
    assert await middleware._verified(make_token(signers["first"]))
    assert not await middleware._verified(make_token(signers["rotated"], kid="rotated"))
    assert len(requests) == 1
    published = "rotated"
    middleware.retry_at = 0
    assert await middleware._verified(make_token(signers["rotated"], kid="rotated"))
    assert not await middleware._verified(make_token(signers["first"]))
    middleware.keys_expire = middleware.retry_at = 0
    oversized = True
    assert not await middleware._verified(make_token(signers["rotated"], kid="rotated"))
    middleware.retry_at = 0
    redirect = True
    assert not await middleware._verified(make_token(signers["rotated"], kid="rotated"))
    assert requests == [ISSUER + "/cdn-cgi/access/certs"] * 4
