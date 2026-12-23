"""A controller pairs to one browser and never inherits its device credentials."""

import base64
import hashlib
import json
import secrets
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from fastapi.testclient import TestClient

from routes.device_controllers import setup_device_controller_routes
from src.openclank.devices.delivery import Delivery
from src.openclank.devices.registry import DeviceRegistry


def encode(value):
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


def public(key):
    return encode(key.public_key().public_bytes(serialization.Encoding.DER,
                                                serialization.PublicFormat.SubjectPublicKeyInfo))


class ControllerTest(unittest.TestCase):
    def setUp(self):
        profile = tempfile.TemporaryDirectory()
        self.addCleanup(profile.cleanup)
        self.registry = DeviceRegistry(Path(profile.name) / "devices.sqlite3")
        self.delivery = Delivery(self.registry)
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.device_key = ec.generate_private_key(ec.SECP256R1())
        self.user = "alice"
        pair = self.registry.start("alice", "alice")
        device = self.registry.claim(public(self.device_key), pair["code"], "Phone", "android")
        self.binding = device["binding"]
        self.registry.confirm(public(self.device_key), self.binding, device["challenge"])
        self.registry.pairing("alice", pair["id"], challenge=device["challenge"])
        self.phone = self.registry.hello(public(self.device_key), self.binding, 2, True, True, ["tabs.list", "alarms.list"])
        app = FastAPI()
        app.state.auth_manager = SimpleNamespace(
            users={"alice": {}, "bob": {}}, account_id=lambda name: name, get_privileges=lambda _: {"can_use_browser": True},
            is_account_lifecycle_fenced=lambda _: False,
        )
        self.registry.auth_manager = app.state.auth_manager

        @app.middleware("http")
        async def account(request, call_next):
            request.state.authenticated = True
            request.state.current_user = self.user
            return await call_next(request)

        app.include_router(setup_device_controller_routes(
            registry=self.registry, delivery=self.delivery, auth_manager=app.state.auth_manager,
            account_request_barrier=SimpleNamespace(admitted=lambda _: nullcontext()),
        ))
        self.client = TestClient(app, base_url="https://openclank.dev")
        self.addCleanup(self.client.close)

    def web(self, operation, **data):
        return self.client.post("/api/devices/controllers/" + operation, json=dict(binding=self.binding, **data),
                                headers={"Origin": "https://openclank.dev"})

    def native(self, operation, *, origin="https://openclank.dev", **data):
        raw = json.dumps(data).encode()
        path = "/api/devices/v1/controller/" + operation
        nonce = encode(secrets.token_bytes(16))
        now = str(self.registry.now())
        message = "\n".join(("gribble-v1", "POST", origin, path, now, nonce,
                             hashlib.sha256(raw).hexdigest())).encode()
        return self.client.post(origin + path, content=raw, headers={
            "Content-Type": "application/json", "X-Gribble-Key": public(self.key),
            "X-Gribble-Time": now, "X-Gribble-Nonce": nonce,
            "X-Gribble-Signature": encode(self.key.sign(message, ec.ECDSA(hashes.SHA256()))),
        })

    def pair(self):
        start = self.web("start").json()
        claim = self.native("claim", code=start["code"], label="Test").json()
        controller = start["controller"]
        self.assertEqual(self.native("hello", controller=controller).status_code, 409)
        approval = dict(controller=controller, challenge=claim["challenge"])
        self.assertEqual(self.native("confirm", **approval).status_code, 200)
        self.assertEqual(self.native("hello", controller=controller).status_code, 409)
        self.assertEqual(self.web("approve", **approval).status_code, 200)
        self.assertEqual(self.native("hello", controller=controller).status_code, 409)
        credentials = dict(binding=self.binding, session=self.phone["session"])
        self.assertEqual(self.native("approve", **credentials, **approval, allow=True).status_code, 403)
        controller_key, self.key = self.key, self.device_key
        pending = self.native("pending", **credentials).json()["controllers"]
        self.assertEqual(pending[0]["controller"], controller)
        self.assertEqual(self.native("approve", **credentials, **approval, allow=True).status_code, 200)
        self.key = controller_key
        session = self.native("hello", controller=controller).json()
        self.assertEqual(session["capabilities"], ["tabs.list"])
        return dict(controller=controller, session=session["session"])

    def test_identity_and_revoke(self):
        self.user = "bob"
        self.assertEqual(self.web("start").status_code, 403)
        self.user = "alice"
        key = self.key
        self.key = self.device_key
        self.assertEqual(self.native("claim", code=self.web("start").json()["code"], label="x").status_code, 403)
        self.key = key
        first = self.pair()
        second = self.pair()
        self.assertEqual(self.native("send", **first, method="alarms.list", params={}, id="x", policy=2).status_code, 403)
        self.assertEqual(self.native("send", **first, method="tabs.list", params={}, id="x", policy=2).json()["state"], "queued")
        self.assertNotEqual(self.native("status", **second, id="x").status_code, 200)
        self.assertEqual(self.web("revoke", controller=first["controller"]).status_code, 200)
        self.assertEqual(self.native("status", **first, id="x").status_code, 403)
        phone = self.registry.get_binding(self.binding)
        self.assertEqual(self.delivery.pull(phone)["requests"], [])

    def test_rotation_and_grant(self):
        identity = self.pair()
        renewed = self.native("hello", controller=identity["controller"]).json()
        self.assertEqual(self.native("send", **identity, id="a", policy=2, method="tabs.list", params={}).status_code, 401)
        identity["session"] = renewed["session"]
        self.registry.hello(public(self.device_key), self.binding, 3, False, True, ["tabs.list", "alarms.list"])
        self.assertEqual(self.native("send", **identity, id="b", policy=3, method="tabs.list", params={}).status_code, 403)

    def test_result_recovery_and_origin_isolation(self):
        identity = self.pair()
        payload = dict(**identity, method="tabs.list", params={}, id="request_1", policy=2)
        self.assertEqual(self.native("send", origin="https://ada.openclank.dev", **payload).status_code, 403)
        self.assertEqual(self.native("send", **payload).json()["state"], "queued")
        phone = self.registry.get_binding(self.binding)
        command, = self.delivery.pull(phone)["requests"]
        self.assertEqual(self.native("send", **payload).json()["state"], "accepted")
        self.assertFalse(self.delivery.pull(phone)["requests"])
        self.delivery.result(phone, {"id": command["id"], "state": "succeeded", "result": {"tabs": []}})
        result = self.native("status", **identity, id="request_1").json()
        self.assertEqual(result["result"], {"tabs": []})
        self.assertEqual(result["id"], "request_1")
        self.registry.revoke(self.binding, account="alice")
        self.assertEqual(self.native("status", **identity, id="request_1").status_code, 403)

    def test_local_denial_is_final(self):
        invitation = self.web("start").json()
        claim = self.native("claim", code=invitation["code"], label="Reader").json()
        approval = {"controller": invitation["controller"], "challenge": claim["challenge"]}
        self.assertEqual(self.web("approve", **approval).status_code, 200)
        self.assertEqual(self.native("confirm", **approval).status_code, 200)
        self.key = self.device_key
        credentials = dict(binding=self.binding, session=self.phone["session"])
        self.assertEqual(self.native("approve", **credentials, **approval, allow=False).status_code, 200)
        self.assertEqual(self.native("approve", **credentials, **approval, allow=True).status_code, 403)
        self.assertEqual(self.web("list").json()["controllers"], [])
