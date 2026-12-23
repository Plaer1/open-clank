"""UnifiedPush interoperability and lifecycle, entirely offline."""

import base64
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric import ec

from src.openclank.devices import wake
from src.openclank.devices.delivery import Delivery
from src.openclank.devices.proof import decode
from src.openclank.devices.registry import DeviceError, DeviceRegistry

# RFC 8291 §5 public example, unrelated to any actual subscription.
ORIGIN = "https://push.example.net"
SUBSCRIPTION = dict(endpoint=ORIGIN + "/push/test",
                    p256dh="BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
                    auth="BTBZMqHH6r4Tts7J_aSIgg")


class WakeTests(unittest.TestCase):
    def test_rfc8291_section5(self):
        sender = ec.derive_private_key(int.from_bytes(decode("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), "big"),
                                       ec.SECP256R1())
        _, key, auth = wake.UnifiedPush(ORIGIN).subscription(**SUBSCRIPTION)
        self.assertEqual(wake._HINT, b"wake")
        with patch.object(wake.ec, "generate_private_key", return_value=sender), \
                patch.object(wake.os, "urandom", return_value=decode("DGv6ra1nlYgDCS1FRnbzlw")), \
                patch.object(wake, "_HINT", b"When I grow up, I want to be a watermelon"):
            payload = wake._encrypt(key, auth)
        self.assertEqual(base64.urlsafe_b64encode(payload).decode().rstrip("="),
                         "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml"
                         "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT"
                         "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN")

    def test_rejects_unsafe_origins_and_dns(self):
        push = wake.UnifiedPush(ORIGIN)
        for suffix in (".bad/path", ":9000/path", "@other/path", "//other", "/x#foo", "/x\n"):
            with self.assertRaises(ValueError):
                push.subscription(**dict(SUBSCRIPTION, endpoint=ORIGIN + suffix))
        with patch.object(wake.socket, "getaddrinfo", return_value=[(0, 0, 0, "", ("127.0.0.1", 443))]), \
                patch.object(wake.socket, "create_connection") as connect, self.assertRaises(ValueError):
            push._post(*push.subscription(**SUBSCRIPTION), lambda: True)
        connect.assert_not_called()

    def _pair(self, platform="android"):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        registry = DeviceRegistry(Path(directory.name) / "registry.db")
        push = wake.UnifiedPush(ORIGIN)
        delivery = Delivery(registry, wake=push)
        pair = registry.start("alice", "account")
        claim = registry.claim("dGVzdA", pair["code"], "Gribble", platform)
        binding = claim["binding"]
        registry.confirm("dGVzdA", binding, claim["challenge"])
        registry.pairing("account", pair["id"], challenge=claim["challenge"])
        registry.hello("dGVzdA", binding, 1, True, False, ["tabs.list"])
        return registry, delivery, push, binding

    def test_alarm_only_pull_leaves_browser_requests_and_cancellations_for_foreground(self):
        registry, delivery, _, binding = self._pair()
        with self.assertRaises(DeviceError):
            delivery.pull(registry.get_binding(binding), alarms_only=True)
        registry.hello("dGVzdA", binding, 2, True, True, ["tabs.list", "alarms.list"])
        device = registry.get_binding(binding)
        args = dict(binding=binding, account="account")
        for method in ("tabs.list", "alarms.list"):
            request = method.split(".")[0]
            for request_id in (request, request + "-cancel"):
                delivery.enqueue(**args, policy=2, method=method, request_id=request_id, params={})
            delivery.cancel(**args, request_id=request + "-cancel")
        for value in ("true", 1, None):
            with self.assertRaises(DeviceError):
                delivery.pull(device, alarms_only=value)
        reply = delivery.pull(device, alarms_only=True)
        self.assertEqual([r["id"] for r in reply["requests"]], ["alarms"])
        self.assertEqual(reply["cancelled"], ["alarms-cancel"])
        self.assertEqual(delivery.pull(device, alarms_only=True)["requests"], [])
        foreground = delivery.pull(device)
        self.assertEqual([r["id"] for r in foreground["requests"]], ["tabs"])
        self.assertIn("tabs-cancel", foreground["cancelled"])
        registry, delivery, _, binding = self._pair("desktop")
        with self.assertRaises(DeviceError):
            delivery.pull(registry.get_binding(binding), alarms_only=True)

    def test_only_granted_alarms_wake_and_invalidation_erases_endpoint(self):
        registry, delivery, push, binding = self._pair()
        with self.assertRaises(DeviceError):
            delivery.register_wake(registry.get_binding(binding), SUBSCRIPTION)
        registry.hello("dGVzdA", binding, 2, True, True, ["tabs.list", "alarms.list"])
        device = registry.get_binding(binding)
        delivery.register_wake(device, SUBSCRIPTION)
        args = dict(binding=binding, account="account", params={}, policy=2)
        with patch.object(push, "submit") as submit:
            delivery.enqueue(**args, method="tabs.list", request_id="browser")
            submit.assert_not_called()
            delivery.enqueue(**args, method="alarms.list", request_id="alarm")
            delivery.enqueue(**args, method="alarms.list", request_id="alarm2")
            submit.assert_called_once()
            _, current, expired = submit.call_args.args
            self.assertTrue(current())
            delivery.register_wake(device, {"endpoint": ""})
            self.assertFalse(current())
            delivery.register_wake(device, dict(SUBSCRIPTION, endpoint=ORIGIN + "/new"))
            expired()
        with registry.connect() as db:
            self.assertEqual(db.execute("SELECT endpoint FROM alarm_wake").fetchone()[0], ORIGIN + "/new")
        registry.hello("dGVzdA", binding, 3, True, False, ["tabs.list"])
        with registry.connect() as db:
            self.assertIsNone(db.execute("SELECT 1 FROM alarm_wake").fetchone())
