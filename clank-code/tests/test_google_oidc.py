from __future__ import annotations

import json
import time
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI
import httpx
import jwt
import pyotp
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from core.auth import AuthManager
from routes.auth_routes import SESSION_COOKIE, setup_auth_routes
from src.openclank import google_oidc
from src.openclank.request_auth import install_request_auth

ORIGIN = "https://clank.example"
CALLBACK = google_oidc.CALLBACK_PATH
PASSWORD = "Disposable-OpenClank-Password"


@pytest.fixture
def auth_app(tmp_path, monkeypatch):
    monkeypatch.setenv("OPEN_CLANK_GOOGLE_OIDC_CLIENT_ID", "example-client")
    monkeypatch.setenv("OPEN_CLANK_GOOGLE_OIDC_CLIENT_SECRET", "fixture-secret")
    monkeypatch.setenv("OPEN_CLANK_GOOGLE_OIDC_REDIRECT_URI", ORIGIN + CALLBACK)
    monkeypatch.delenv("SECURE_COOKIES", raising=False)
    auth = AuthManager(str(tmp_path / "auth.json"))
    assert auth.setup("alice", PASSWORD)
    assert auth.create_user("bob", PASSWORD)
    app = FastAPI()
    app.include_router(setup_auth_routes(auth))

    async def owner_guard(request, call_next, owner):
        assert owner in ("alice", "bob")
        return await call_next(request)

    install_request_auth(app, auth_manager=auth, session_factory=None, api_token_model=None,
                         account_call_next=owner_guard, trusted_loopback=lambda _: False,
                         desktop_ready_path="/test/ready", session_cookie=SESSION_COOKIE)
    return auth, app


def callback_params(response):
    assert response.status_code == 200, response.text
    location = urlsplit(response.json()["url"])
    assert location.hostname == "accounts.google.com"
    params = parse_qs(location.query)
    assert params["scope"] == ["openid"]
    assert params["redirect_uri"] == [ORIGIN + CALLBACK]
    assert params["code_challenge_method"] == ["S256"]
    assert len(params["code_challenge"][0]) == 43
    assert len(params["nonce"][0]) == 43
    return {"state": params["state"][0], "code": "fixture-code"}


@pytest.mark.asyncio
async def test_explicit_link_sign_in_second_factor_and_unlink(auth_app, monkeypatch):
    auth, app = auth_app
    exchanges = []

    async def verify(_, code, flow):
        exchanges.append((code, flow))
        return "immutable-google-sub"

    monkeypatch.setattr(google_oidc.GoogleOIDC, "verify_code", verify)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN,
                                 headers={"Origin": ORIGIN}) as browser:
        assert (await browser.get("/api/auth/status")).json()["google_login_available"]
        attempt = await browser.post("/api/auth/google/start", json={"remember": False})
        params = callback_params(attempt)
        assert "Secure" in attempt.headers["set-cookie"] and "HttpOnly" in attempt.headers["set-cookie"]
        assert (await browser.get(CALLBACK, params={**params, "state": "incorrect"})).headers["location"] == "/login?google=failed"
        assert exchanges == []
        assert (await browser.get(CALLBACK, params=params)).headers["location"] == "/login?google=unlinked"
        assert len(exchanges) == 1 and SESSION_COOKIE not in browser.cookies
        assert (await browser.get(CALLBACK, params=params)).headers["location"] == "/login?google=failed"
        assert len(exchanges) == 1

        login = await browser.post("/api/auth/login", json={"username": "alice", "password": PASSWORD})
        assert login.status_code == 200
        account_headers = {"X-Openclank-Account": auth.account_id("alice")}
        missing_account = await browser.post("/api/auth/google/link", json={"password": PASSWORD})
        assert missing_account.status_code == 409
        foreign_origin = await browser.post("/api/auth/google/link", headers={**account_headers, "Origin": "https://foreign.example"},
                                            json={"password": PASSWORD})
        assert foreign_origin.status_code == 403
        bad_password = await browser.post("/api/auth/google/link", headers=account_headers, json={"password": "incorrect"})
        assert bad_password.status_code == 401
        secret = auth.totp_generate_secret("alice")
        code = pyotp.TOTP(secret).now()
        assert auth.totp_confirm_enable("alice", code)
        no_totp = await browser.post("/api/auth/google/link", headers=account_headers, json={"password": PASSWORD})
        assert no_totp.status_code == 401
        link = await browser.post("/api/auth/google/link", headers=account_headers,
                                  json={"password": PASSWORD, "totp_code": code})
        assert (await browser.get(CALLBACK, params=callback_params(link))).headers["location"] == "/?settings=account&google_link=ok"
        assert (await browser.get("/api/auth/google/link", headers=account_headers)).json() == {"linked": True, "totp_enabled": True}
        assert AuthManager(auth.auth_path).users["alice"]["google_oidc_subject"] == "immutable-google-sub"

        old_cookie = browser.cookies.get(SESSION_COOKIE)
        await browser.post("/api/auth/logout")
        assert not auth.validate_token(old_cookie)
        params = callback_params(await browser.post("/api/auth/google/start", json={"remember": False}))
        assert (await browser.get(CALLBACK, params=params)).headers["location"] == "/login?google=totp"
        assert SESSION_COOKIE not in browser.cookies
        assert (await browser.post("/api/auth/google/finish", json={"code": "invalid"})).status_code == 401
        backup_code, unlink_code, local_code = auth.users["alice"]["totp_backup_codes"][:3]
        finish = await browser.post("/api/auth/google/finish", json={"code": backup_code})
        assert finish.status_code == 200
        cookie = next(value for value in finish.headers.get_list("set-cookie") if value.startswith(SESSION_COOKIE))
        assert "Secure" in cookie and "HttpOnly" in cookie and "Max-Age" not in cookie
        assert (await browser.get("/api/auth/status")).json()["account_id"] == auth.account_id("alice")
        assert backup_code not in AuthManager(auth.auth_path).users["alice"]["totp_backup_codes"]
        await browser.post("/api/auth/logout")
        params = callback_params(await browser.post("/api/auth/google/start", json={}))
        assert (await browser.get(CALLBACK, params=params)).headers["location"] == "/login?google=totp"
        assert (await browser.post("/api/auth/google/finish", json={"code": backup_code})).status_code == 401
        assert (await browser.post("/api/auth/google/finish", json={"code": pyotp.TOTP(secret).now()})).status_code == 200
        revoke = await browser.post("/api/auth/google/unlink", headers=account_headers,
                                    json={"password": PASSWORD, "totp_code": unlink_code})
        assert revoke.status_code == 200
        assert "google_oidc_subject" not in auth.users["alice"]
        assert unlink_code not in auth.users["alice"]["totp_backup_codes"]
        await browser.post("/api/auth/logout")
        credentials = {"username": "alice", "password": PASSWORD}
        assert (await browser.post("/api/auth/login", json=credentials)).json()["requires_totp"]
        assert (await browser.post("/api/auth/login", json={**credentials, "totp_code": local_code})).json()["ok"]


@pytest.mark.asyncio
async def test_link_binds_browser_and_provider_subject_uniquely(auth_app, monkeypatch):
    auth, app = auth_app
    async def verify(*_):
        return "same-google-sub"
    monkeypatch.setattr(google_oidc.GoogleOIDC, "verify_code", verify)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN,
                                 headers={"Origin": ORIGIN}) as browser:
        alice = auth.create_session_trusted("alice")
        bob = auth.create_session_trusted("bob")

        browser.cookies.set(SESSION_COOKIE, alice, domain="clank.example")
        link = await browser.post("/api/auth/google/link", headers={"X-Openclank-Account": auth.account_id("alice")},
                                  json={"password": PASSWORD})
        pending_cookie = browser.cookies.get(google_oidc.TRANSACTION_COOKIE)
        cross_browser = await browser.get(CALLBACK, params=callback_params(link),
                                          headers={"Cookie": f"{SESSION_COOKIE}={bob}; {google_oidc.TRANSACTION_COOKIE}={pending_cookie}"})
        assert cross_browser.headers["location"].endswith("google_link=failed")
        assert "google_oidc_subject" not in auth.users["alice"]

        proof = auth.google_link_proof("alice", PASSWORD, "")
        assert auth.google_update_link(auth.account_id("alice"), alice, proof, "same-google-sub")
        browser.cookies.set(SESSION_COOKIE, bob, domain="clank.example")
        link = await browser.post("/api/auth/google/link", headers={"X-Openclank-Account": auth.account_id("bob")},
                                  json={"password": PASSWORD})
        assert (await browser.get(CALLBACK, params=callback_params(link))).headers["location"].endswith("google_link=failed")
        assert "google_oidc_subject" not in auth.users["bob"]


@pytest.mark.asyncio
async def test_provider_signature_and_claim_verification(monkeypatch):
    provider = google_oidc.GoogleOIDC("client", "fixture-secret", ORIGIN + CALLBACK)
    transaction = google_oidc.GoogleFlow()
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    wrong_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    jwk.update(kid="key", use="sig", alg="RS256")
    now = int(time.time())
    claims = {"iss": "https://accounts.google.com", "aud": "client", "sub": "google-sub",
              "exp": now + 60, "iat": now, "nonce": transaction.nonce}
    issued = ""

    async def remote(request):
        if str(request.url) == google_oidc.TOKEN_URL:
            submitted = parse_qs(request.content.decode())
            assert submitted["grant_type"] == ["authorization_code"]
            assert submitted["code_verifier"] == [transaction.verifier]
            assert submitted["redirect_uri"] == [ORIGIN + CALLBACK]
            return httpx.Response(200, json={"id_token": issued})
        assert str(request.url) == google_oidc.JWKS_URL
        return httpx.Response(200, json={"keys": [jwk]})

    async_client = httpx.AsyncClient
    monkeypatch.setattr(google_oidc.httpx, "AsyncClient",
                        lambda **kwargs: async_client(transport=httpx.MockTransport(remote), **kwargs))
    issued = jwt.encode(claims, key, algorithm="RS256", headers={"kid": "key"})
    assert await provider.verify_code("code", transaction) == "google-sub"
    cases = [
        ({"iss": "https://wrong.example"}, key),
        ({"aud": "wrong"}, key),
        ({"exp": now - 1}, key),
        ({"iat": now + 100}, key),
        ({"nonce": "wrong"}, key),
        ({"azp": "wrong"}, key),
        ({}, wrong_key),
    ]
    for override, signer in cases:
        issued = jwt.encode({**claims, **override}, signer, algorithm="RS256", headers={"kid": "key"})
        with pytest.raises(google_oidc.GoogleOIDCError):
            await provider.verify_code("code", transaction)


@pytest.mark.asyncio
async def test_wrong_origin_disabled_and_before_setup(auth_app, monkeypatch, tmp_path):
    auth, app = auth_app
    transport = httpx.ASGITransport(app=app)
    for origin in ("https://other.example", "http://clank.example"):
        async with httpx.AsyncClient(transport=transport, base_url=origin) as browser:
            assert "google_login_available" not in (await browser.get("/api/auth/status")).json()
            assert (await browser.post("/api/auth/google/start", json={})).status_code == 404
    monkeypatch.setenv("SECURE_COOKIES", "false")
    assert google_oidc.GoogleOIDC.from_environment() is None
    monkeypatch.delenv("SECURE_COOKIES", raising=False)
    boot = FastAPI()
    boot.include_router(setup_auth_routes(AuthManager(str(tmp_path / "fresh.json"))))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=boot), base_url=ORIGIN) as browser:
        assert "google_login_available" not in (await browser.get("/api/auth/status")).json()
        assert (await browser.post("/api/auth/google/start", json={})).status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize(("google_enabled", "edge_enabled"), [(False, False), (True, False), (False, True), (True, True)])
async def test_native_and_edge_modes_preserve_local_authority(auth_app, monkeypatch, google_enabled, edge_enabled):
    from src.openclank.cloudflare_access import CloudflareAccess, CloudflareAccessMiddleware

    auth, _ = auth_app
    if not google_enabled:
        monkeypatch.delenv("OPEN_CLANK_GOOGLE_OIDC_CLIENT_ID")
    alice = auth.create_session_trusted("alice")
    proof = auth.google_link_proof("alice", PASSWORD, "")
    assert auth.google_update_link(auth.account_id("alice"), alice, proof, "mode-fixture-sub")
    auth.revoke_token(alice)

    async def verify(*_):
        return "mode-fixture-sub"
    monkeypatch.setattr(google_oidc.GoogleOIDC, "verify_code", verify)
    app = FastAPI()
    app.include_router(setup_auth_routes(auth))
    signed_access = {}
    if edge_enabled:
        edge = CloudflareAccess("https://fixture.cloudflareaccess.com", "fixture-audience")
        edge_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        signing_key = jwt.PyJWK.from_dict(json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(edge_key.public_key())), algorithm="RS256")

        async def keys(_):
            return {"edge-fixture": signing_key}
        monkeypatch.setattr(CloudflareAccessMiddleware, "_fetch_keys", keys)
        app.add_middleware(CloudflareAccessMiddleware, access=edge, private_request=lambda _: False)
        signed_access["cf-access-jwt-assertion"] = jwt.encode({
            "iss": edge.issuer, "aud": edge.audience, "type": "app", "exp": int(time.time()) + 60,
        }, edge_key, algorithm="RS256", headers={"kid": "edge-fixture"})

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN,
                                 headers={"Origin": ORIGIN}) as browser:
        if edge_enabled:
            assert (await browser.get("/api/auth/status")).status_code == 403
        status = await browser.get("/api/auth/status", headers=signed_access)
        assert status.status_code == 200
        assert not status.json()["authenticated"]
        assert bool(status.json().get("google_login_available")) is google_enabled
        assert SESSION_COOKIE not in browser.cookies

        start = await browser.post("/api/auth/google/start", json={}, headers=signed_access)
        if google_enabled:
            params = callback_params(start)
            if edge_enabled:
                assert (await browser.get(CALLBACK, params=params)).status_code == 403
            callback = await browser.get(CALLBACK, params=params, headers=signed_access)
            assert callback.headers["location"] == "/"
            assert (await browser.get("/api/auth/status", headers=signed_access)).json()["username"] == "alice"
            await browser.post("/api/auth/logout", headers=signed_access)
        else:
            assert start.status_code == 404

        assert (await browser.post("/api/auth/login", json={"username": "bob", "password": PASSWORD},
                                   headers=signed_access)).status_code == 200
        assert (await browser.get("/api/auth/status", headers=signed_access)).json()["username"] == "bob"
