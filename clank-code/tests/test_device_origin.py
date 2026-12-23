"""Pairing and device credentials stay at the exact Open Clank origin."""

import base64
import hashlib
from io import BytesIO
import json
import secrets
import tempfile
import unittest
from unittest.mock import patch
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from core.auth import AuthManager
from routes.device_routes import setup_device_routes
from src.openclank.devices.registry import DeviceRegistry
from src.openclank.request_auth import install_request_auth

ADA = "https://ada.openclank.dev"
OTHER = "https://another.openclank.dev"


def b64(value):
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


class DeviceOriginTest(unittest.TestCase):
    def setUp(self):
        profile = tempfile.TemporaryDirectory()
        self.addCleanup(profile.cleanup)
        self.registry = DeviceRegistry(Path(profile.name) / "devices.sqlite3")
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.public = b64(self.key.public_key().public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo))
        app = FastAPI()
        self.auth = app.state.auth_manager = AuthManager(str(Path(profile.name) / "auth.json"))
        self.auth._config["users"] = {name: {"account_id": "account-" + name} for name in ("alice", "bob")}
        self.auth.get_privileges = lambda _: {"can_use_browser": True}
        self.cookies = {name: "session=" + self.auth.create_session_trusted(name) for name in self.auth.users}

        install_request_auth(app, auth_manager=app.state.auth_manager, session_factory=None, api_token_model=None,
                             account_call_next=lambda request, call_next, owner: call_next(request),
                             trusted_loopback=lambda request: False, desktop_ready_path="/ready", session_cookie="session")
        app.include_router(setup_device_routes(
            registry=self.registry, auth_manager=app.state.auth_manager,
            account_request_barrier=SimpleNamespace(admitted=lambda _: nullcontext())))
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def web(self, operation, origin=ADA, **data):
        return self.client.post(origin + "/api/devices/" + operation, json=data,
                                headers={"Origin": origin, "Cookie": self.cookies["alice"]})

    def native(self, endpoint, origin=ADA, audience=None, **data):
        raw = json.dumps(data).encode()
        path = "/api/devices/v1/" + endpoint
        nonce = b64(secrets.token_bytes(16))
        now = str(self.registry.now())
        message = "\n".join(("gribble-v1", "POST", audience or origin, path, now, nonce,
                             hashlib.sha256(raw).hexdigest())).encode()
        return self.client.post(origin + path, content=raw, headers={
            "Content-Type": "application/json", "X-Gribble-Key": self.public, "X-Gribble-Time": now,
            "X-Gribble-Nonce": nonce,
            "X-Gribble-Signature": b64(self.key.sign(message, ec.ECDSA(hashes.SHA256()))),
        })

    def test_companion_presence_requires_both_approvals_and_tracks_signed_activity(self):
        now = self.registry.clock()
        self.registry.clock = lambda: now
        pair = self.web("pair/start").json()
        claim = self.native("claim", code=pair["code"], platform="android-companion", label="Phone").json()
        binding = claim["binding"]
        self.assertEqual(self.native("confirm", binding=binding, challenge=claim["challenge"]).status_code, 200)
        def hello():
            return self.native("hello", binding=binding, browser=False, alarms=False, policy=2, capabilities=[])
        self.assertEqual(hello().status_code, 409)
        self.assertEqual(self.web("list").json()["devices"], [])
        self.web("pair/confirm", id=pair["id"], challenge=claim["challenge"])
        session = hello().json()["session"]
        def online():
            return self.web("list").json()["devices"][0]["online"]
        self.assertTrue(online())
        now += 61
        self.assertFalse(online())
        self.assertEqual(self.native("capture", binding=binding, session=session, operation="stop", image="").status_code, 200)
        self.assertTrue(online())
        now += 900
        self.assertFalse(online())
        self.assertEqual(hello().status_code, 200)

    def test_expired_phone_only_pairing_cannot_upload(self):
        pair = self.web("pair/start").json()
        claim = self.native("claim", code=pair["code"], platform="android-companion", label="Phone").json()
        self.native("confirm", binding=claim["binding"], challenge=claim["challenge"])
        self.registry.clock = lambda: pair["expires"] / 1000 + 1
        response = self.native("hello", binding=claim["binding"], browser=False, alarms=False, policy=2, capabilities=[])
        self.assertEqual(response.status_code, 410)
        self.assertEqual(self.web("list").json()["devices"], [])

    def test_signed_companion_capture(self):
        pair = self.web("pair/start").json()
        claim = self.native("claim", code=pair["code"], platform="android-companion", label="Phone").json()
        binding = claim["binding"]
        self.native("confirm", binding=binding, challenge=claim["challenge"])
        self.web("pair/confirm", id=pair["id"], challenge=claim["challenge"])
        session = self.native("hello", binding=binding, browser=False, alarms=False,
                              policy=1, capabilities=[]).json()["session"]
        raw = BytesIO()
        Image.new("RGB", (32, 32), "white").save(raw, "JPEG")
        image = base64.b64encode(raw.getvalue()).decode()

        def upload(operation, data=image, token=None):
            return self.native("capture", binding=binding, session=token or session, operation=operation, image=data)

        def screen(owner="alice", origin=ADA, site="same-origin"):
            return self.client.get(f"{origin}/api/devices/{binding}/screen",
                                   headers={"Cookie": self.cookies[owner], "Sec-Fetch-Site": site})

        def redeem(ticket, owner="alice"):
            return self.client.post(ADA + "/api/devices/explain", json={"ticket": ticket},
                                    headers={"Cookie": self.cookies[owner], "Origin": ADA})

        self.assertEqual(upload("frame", token="wrong").status_code, 401)
        for bad in ("!bad", "YWJj", base64.b64encode(bytes(88 * 1024 + 1)).decode()):
            self.assertEqual(upload("frame", bad).status_code, 422)
        self.assertEqual(upload("frame").status_code, 200)
        self.assertEqual(screen().content, raw.getvalue())
        self.assertEqual(screen().headers["cache-control"], "no-store")
        self.assertEqual(screen("bob").status_code, 403)
        self.assertEqual(screen(origin=OTHER).status_code, 403)
        self.assertEqual(screen(site="cross-site").status_code, 403)
        self.assertEqual(self.client.get(f"{ADA}/api/devices/{binding}/screen",
                                         headers={"Sec-Fetch-Site": "same-origin"}).status_code, 401)
        for invalid in (" ", "a" * 2001):
            self.assertEqual(upload("selection", invalid).status_code, 422)
        with patch("src.openclank.devices.capture._ocr") as no_ocr:
            selected = upload("selection", "  A selected phrase  ").json()["path"].split("=")[1]
            self.assertEqual(redeem(selected, "bob").status_code, 403)
            self.assertEqual(redeem(selected).json(), {"text": "A selected phrase"})
            self.assertEqual(redeem(selected).status_code, 403)
            no_ocr.assert_not_called()
        path = upload("explain").json()["path"]
        self.assertRegex(path, r"^/#phone-explain=[A-Za-z0-9_-]{43}$")
        ticket = path.split("=")[1]
        old = session
        session = self.native("hello", binding=binding, browser=False, alarms=False,
                              policy=1, capabilities=[]).json()["session"]
        self.assertEqual(upload("frame", token=old).status_code, 401)
        self.assertEqual(screen().content, raw.getvalue())
        self.assertEqual(upload("stop", "").status_code, 200)
        self.assertEqual(screen().status_code, 204)
        with patch("src.openclank.devices.capture._ocr", return_value="hello") as ocr:
            self.assertEqual(redeem(ticket, "bob").status_code, 403)
            self.cookies["later"] = "session=" + self.auth.create_session_trusted("alice")
            self.assertEqual(redeem(ticket, "later").status_code, 403)
            self.assertEqual(redeem(ticket).json(), {"text": "hello"})
            self.assertEqual(redeem(ticket).status_code, 403)
            ocr.assert_called_once_with(raw.getvalue())
        self.assertEqual(upload("frame").status_code, 200)
        ticket = upload("explain").json()["path"].split("=")[1]
        now = self.registry.clock()
        self.registry.clock = lambda: now + 91
        self.assertEqual(screen().status_code, 204)
        self.assertEqual(redeem(ticket).status_code, 403)
        self.assertEqual(upload("frame").status_code, 200)
        ticket = upload("explain").json()["path"].split("=")[1]
        session = self.native("hello", binding=binding, browser=False, alarms=False,
                              policy=2, capabilities=[]).json()["session"]
        self.assertEqual(screen().status_code, 204)
        self.assertEqual(redeem(ticket).status_code, 403)
        self.web("revoke", binding=binding)
        self.assertEqual(screen().status_code, 403)

    def test_local_ocr_helpers_cleanup(self):
        from src.openclank.devices.capture import _ocr
        from src.openclank.devices.registry import DeviceError

        raw = BytesIO()
        Image.new("RGB", (16, 32), "white").save(raw, "JPEG")
        paths = []

        def read(path):
            paths.append(path)
            with Image.open(path) as image:
                self.assertEqual((image.format, image.size), ("PNG", (16, 32)))
            return {"boxes": [{"text": "line 1"}, {"text": "line 2"}]}

        for platform, helper in (("darwin", "_NativeDesktopHelpers"), ("win32", "_WindowsDesktopHelpers")):
            with self.subTest(platform=platform), patch("src.desktop_capture." + helper + ".ocr") as ocr, \
                    patch("src.openclank.devices.capture.sys.platform", platform):
                ocr.side_effect = read
                self.assertEqual(_ocr(raw.getvalue()), "line 1\nline 2")
                self.assertFalse(paths[-1].parent.exists())
                ocr.side_effect = OSError("missing helper")
                with self.assertRaises(DeviceError) as exc:
                    _ocr(raw.getvalue())
                self.assertEqual(exc.exception.status_code, 503)
                self.assertFalse(ocr.call_args.args[0].parent.exists())

    def test_exact_origin(self):
        for bad in ["http://ada.openclank.dev", "https://openclank.dev.example", "https://openclank.dev.",
                    "https://evilopenclank.dev", ADA + ":8443", "https://-bad.openclank.dev"]:
            with self.subTest(origin=bad):
                self.assertEqual(self.web("list", bad).status_code, 403)
        self.assertEqual(self.web("list", "https://one.two.openclank.dev").status_code, 200)
        self.assertEqual(self.client.post(ADA + "/api/devices/list", json={},
                                         headers={"Origin": OTHER, "Cookie": self.cookies["alice"]}).status_code, 403)

    def test_companion_code_and_account(self):
        pair = self.web("pair/start").json()
        params = dict(code=pair["code"], platform="android-companion", label="Open Clank Companion")
        self.assertEqual(self.native("claim", OTHER, **params).status_code, 403)
        claim = self.native("claim", **params).json()
        self.assertEqual(claim["account"], "alice")
        self.assertEqual(self.native("claim", **params).status_code, 403)
        device = dict(binding=claim["binding"], browser=False, alarms=False,
                      policy=2, capabilities=["phone.status"])
        self.assertEqual(self.native("confirm", binding=claim["binding"],
                                     challenge=claim["challenge"]).status_code, 200)
        self.assertEqual(self.native("hello", **device).status_code, 409)
        self.assertEqual(self.web("pair/confirm", id=pair["id"], challenge=claim["challenge"]).status_code, 200)
        session = self.native("hello", **device).json()["session"]
        from unittest.mock import patch
        with patch("routes.prefs_routes._load_for_user", return_value={
                "theme": {"name": "clanker-light", "colors": {"bg": "#123456", "private": "hidden"},
                          "background": {"pattern": "clanker-starfield", "url": "private"}},
                "other": "private"}) as prefs:
            body = dict(binding=claim["binding"], session=session)
            self.assertEqual(self.native("appearance", OTHER, **body).status_code, 403)
            self.assertEqual(self.native("appearance", **body).json(),
                             {"name": "clanker-light", "colors": {"bg": "#123456"}, "pattern": "clanker-starfield"})
            prefs.assert_called_once_with("alice")
        self.assertEqual(self.native("hello", **dict(device, browser=True, policy=3)).status_code, 422)
        self.assertEqual(self.web("revoke", binding=claim["binding"]).status_code, 200)
        self.assertEqual(self.native("hello", **device).status_code, 403)

    def test_sibling_cannot_use_binding(self):
        pair = self.web("pair/start").json()
        params = dict(code=pair["code"], platform="android", label="Fixture")
        self.assertEqual(self.native("claim", audience=OTHER, **params).status_code, 401)
        self.assertEqual(self.native("claim", OTHER, **params).status_code, 403)
        claim = self.native("claim", **params).json()
        binding = claim["binding"]
        challenge = claim["challenge"]
        for action in ("status", "cancel"):
            self.assertEqual(self.web("pair/" + action, OTHER, id=pair["id"]).status_code, 410)
        self.assertEqual(self.web("pair/confirm", OTHER, id=pair["id"], challenge=challenge).status_code, 410)
        self.assertEqual(self.web("pair/confirm", id=pair["id"], challenge=challenge).status_code, 200)
        self.assertEqual(self.native("confirm", OTHER, binding=binding, challenge=challenge).status_code, 403)
        self.assertEqual(self.native("confirm", binding=binding, challenge=challenge).status_code, 200)
        params = dict(binding=binding, browser=True, alarms=False, policy=1, capabilities=["tabs.list"])
        self.assertEqual(self.native("hello", OTHER, **params).status_code, 403)
        session = self.native("hello", **params).json()["session"]
        self.assertEqual(self.web("list", OTHER).json()["devices"], [])
        self.assertEqual(self.web("list").json()["devices"][0]["origin"], ADA)
        self.assertEqual(self.web("revoke", OTHER, binding=binding).status_code, 403)
        self.assertEqual(self.native("revoke", OTHER, binding=binding, session=session).status_code, 403)
        self.assertEqual(self.native("revoke", binding=binding, session=session).status_code, 200)
