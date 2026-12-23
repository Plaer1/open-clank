"""Regression checks for requests racing a disconnect, Stop or policy change."""

import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from src.openclank.devices.delivery import Delivery
from src.openclank.devices.registry import DeviceError, DeviceRegistry


class DeliveryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.clock = 1800000000
        self.registry = DeviceRegistry(Path(directory.name) / "registry.db", clock=lambda: self.clock)
        self.delivery = Delivery(self.registry)
        pair = self.registry.start("alice", "account")
        claim = self.registry.claim("dGVzdA", pair["code"], "Gribble", "android")
        self.binding = claim["binding"]
        self.registry.confirm("dGVzdA", self.binding, claim["challenge"])
        self.registry.pairing("account", pair["id"], challenge=claim["challenge"])
        self.registry.hello("dGVzdA", self.binding, 1, True, False, ["page.click"])
        self.device = self.registry.get_binding(self.binding)
        self.identity = dict(binding=self.binding, account="account", request_id="click-1")
        self.command = dict(**self.identity, policy=1, method="page.click",
                            params={"tab": "t1", "document": "d2", "element": "e3"})

    async def test_concurrent_pull_and_lost_response_do_not_repeat_a_click(self):
        self.delivery.enqueue(**self.command)
        pulls = await asyncio.gather(*(asyncio.to_thread(self.delivery.pull, self.device) for _ in range(4)))
        self.assertEqual(sum(len(record["requests"]) for record in pulls), 1)
        restarted = Delivery(self.registry)
        self.assertEqual(restarted.enqueue(**self.command)["state"], "accepted")
        self.assertFalse(restarted.pull(self.device)["requests"])
        self.clock += 121
        self.assertEqual(restarted.status(**self.identity)["state"], "unknown_outcome")
        with self.assertRaises(DeviceError):
            restarted.result(self.device, {"id": "click-1", "state": "succeeded", "result": {"ok": True}})

    async def test_stop_after_admission_removes_pending_work(self):
        waiter = asyncio.create_task(self.delivery.invoke(**self.command, current=lambda: True))
        await asyncio.wait_for(self.delivery.events(self.device, 0), 5)
        waiter.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await waiter
        self.assertFalse(self.delivery.pull(self.device)["requests"])
        self.assertEqual(self.delivery.status(**self.identity)["state"], "cancelled")

    def test_policy_loss_invalidates_queued_work_even_after_reenable(self):
        self.delivery.enqueue(**self.command)
        self.registry.hello("dGVzdA", self.binding, 2, False, False, ["page.click"])
        self.registry.hello("dGVzdA", self.binding, 3, True, False, ["page.click"])
        with self.assertRaises(DeviceError):
            self.delivery.pull(self.device)
        renewed = self.registry.get_binding(self.binding)
        self.assertFalse(self.delivery.pull(renewed)["requests"])
        with self.assertRaises(DeviceError):
            self.delivery.enqueue(**dict(self.command, policy=3))

    def test_sweep_erases_payload_and_preserves_terminal_identity(self):
        self.delivery.enqueue(**self.command)
        self.delivery.pull(self.device)
        self.delivery.result(self.device, {"id": "click-1", "state": "succeeded", "result": {"ok": True}})
        self.clock += 121
        self.delivery.sweep()
        with self.registry.connect() as db:
            row = db.execute("SELECT * FROM delivery WHERE id='click-1'").fetchone()
            self.assertIsNone(row["reply"])
            self.assertIsNone(row["params"])
        prior = self.delivery.enqueue(**self.command)
        self.assertEqual(prior["state"], "expired")
        self.assertFalse(prior["error"]["retryable"])
        self.assertFalse(self.delivery.pull(self.device)["requests"])
