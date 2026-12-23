"""Android companion grants through paired selection and delivery."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from src.openclank.devices import adapter, delivery, registry
from src.openclank.devices.proof import ORIGIN


class CompanionTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.registry = registry.DeviceRegistry(Path(directory) / "devices.sqlite3")
        self.delivery = delivery.Delivery(self.registry)
        self.enterContext(patch.object(registry, "configured_registry", return_value=self.registry))
        pair = self.registry.start("alice", "account")
        claim = self.registry.claim("dGVzdA", pair["code"], "Phone", "android-companion")
        self.binding = claim["binding"]
        self.registry.confirm("dGVzdA", self.binding, claim["challenge"])
        self.registry.pairing("account", pair["id"], challenge=claim["challenge"])
        self.identity = dict(account="account", binding=self.binding)

    def test_explicit_grants_only(self):
        device = self.registry.get_binding(self.binding)
        self.assertFalse(device["browser"] or device["alarms"] or device["capabilities"])
        for browser, alarms, caps in [(True, False, []), (False, True, []),
                                      (False, False, ["tabs.list"]), (False, False, ["alarms.list"])]:
            with self.assertRaises(registry.DeviceError):
                self.registry.hello("dGVzdA", self.binding, 2, browser, alarms, caps)
        self.registry.hello("dGVzdA", self.binding, 1, False, False, ["phone.status"])
        with self.assertRaises(registry.DeviceError):
            self.delivery.enqueue(**self.identity, policy=1, request_id="timer", method="timer.open",
                                  params={"seconds": 1})
        self.delivery.enqueue(**self.identity, policy=1, request_id="status", method="phone.status", params={})
        device = self.registry.get_binding(self.binding)
        self.assertEqual(self.delivery.pull(device)["requests"][0]["method"], "phone.status")
        result = {"battery": -1, "charging": False}
        self.delivery.result(device, {"id": "status", "state": "succeeded", "result": result})
        self.assertEqual(self.delivery.status(**self.identity, request_id="status")["result"], result)

    async def test_selection_without_tabs_and_separate_files(self):
        self.registry.hello("dGVzdA", self.binding, 1, False, False, sorted(registry.COMPANION_METHODS))
        selection = await adapter.select_device(**self.identity, origin=ORIGIN, workspace="", tab=None,
                                                listing=False, current=lambda: True)
        tools = adapter.PairedTools("account", selection, lambda name: True)
        self.assertEqual(tools.methods, {"settings.open", "terminal.open", "timer.open", "phone.status",
                                         "linux.open", "phone.diagnostics"})
        self.assertEqual(tools.descriptor("browser_observe")["parameters"]["properties"]["method"]["enum"],
                         ["phone.diagnostics", "phone.status"])
        self.assertIn("linux.open", tools.descriptor("browser_control")["parameters"]["properties"]["method"]["enum"])
        self.delivery.enqueue(**self.identity, policy=1, request_id="list", method="files.list",
                              params={"folder": "root"})
        self.registry.hello("dGVzdA", self.binding, 2, False, False, [])
        self.assertFalse(tools.permits("browser_control"))
        self.assertFalse(self.delivery.pull(self.registry.get_binding(self.binding))["requests"])

    async def test_alarm_grant_selection_delivery_and_revocation(self):
        alarms = {m for m in delivery.COMMAND_SCHEMAS if m.startswith("alarms.")}
        with self.assertRaises(registry.DeviceError):
            self.registry.hello("dGVzdA", self.binding, 1, False, True, sorted(alarms))
        self.registry.hello("dGVzdA", self.binding, 2, False, True, sorted(alarms))
        selection = await adapter.select_device(**self.identity, origin=ORIGIN, workspace="", tab=None,
                                                listing=False, current=lambda: True)
        tools = adapter.PairedTools("account", selection, lambda name: True)
        reads = {"alarms.list", "alarms.get"}
        for tool, expected in [("browser_observe", reads), ("browser_control", alarms - reads)]:
            methods = tools.descriptor(tool)["parameters"]["properties"]["method"]["enum"]
            self.assertEqual(set(methods), expected)
        device = self.registry.get_binding(self.binding)
        self.assertFalse(device["browser"])
        fields = dict(label="Morning", time="07:00", days=[1, 3])
        alarm = dict(alarm="a1", revision=1, enabled=True, scheduled=True, **fields)
        self.delivery.enqueue(**self.identity, policy=2, request_id="create", method="alarms.create", params=fields)
        self.assertEqual(self.delivery.pull(device, alarms_only=True)["requests"][0]["params"], fields)
        self.delivery.result(device, {"id": "create", "state": "succeeded", "result": alarm})
        self.assertEqual(self.delivery.status(**self.identity, request_id="create")["result"], alarm)
        self.delivery.enqueue(**self.identity, policy=2, request_id="delete", method="alarms.delete",
                              params={"alarm": "a1", "revision": 1})
        self.registry.hello("dGVzdA", self.binding, 3, False, False, [])
        self.assertFalse(tools.permits("browser_control"))
        current = self.registry.get_binding(self.binding)
        self.assertFalse(self.delivery.pull(current)["requests"])
        with self.assertRaises(registry.DeviceError):
            self.delivery.enqueue(**self.identity, policy=3, request_id="read", method="alarms.list", params={})

    def test_phone_reports_and_linux_are_separate_companion_grants(self):
        self.registry.hello("dGVzdA", self.binding, 1, False, False, ["phone.diagnostics"])
        with self.assertRaises(registry.DeviceError):
            self.delivery.enqueue(**self.identity, policy=1, request_id="linux", method="linux.open", params={})
        for method in ("phone.diagnostics", "linux.open"):
            with self.assertRaises(registry.DeviceError):
                self.delivery._check_grant(dict(platform="android", browser=True, policy=1,
                                                capabilities=[method]), 1, method)
        for report in ("disk", "uptime", "memory"):
            delivery.validate_params("phone.diagnostics", {"report": report})
        for params in ({}, {"report": "su"}, {"report": "disk", "args": ["-h"]}):
            with self.assertRaises(registry.DeviceError):
                delivery.validate_params("phone.diagnostics", params)
        with self.assertRaises(registry.DeviceError):
            delivery.validate_params("linux.open", {"command": "id"})
        delivery._validate_result("linux.open", {}, {"ok": True})
        for tool in ("busybox", "toybox"):
            delivery._validate_result("phone.diagnostics", {"report": "disk"}, dict(tool=tool, output="x" * 4096))
        for tool, output in [("su", "text"), ("toybox", "x" * 4097)]:
            with self.assertRaises(registry.DeviceError):
                delivery._validate_result("phone.diagnostics", {"report": "disk"}, dict(tool=tool, output=output))

    def test_wire_types_and_bounds(self):
        for value in (1, 86400):
            delivery.validate_params("timer.open", {"seconds": value})
        for value in (0, 86401, True, 1.0):
            with self.assertRaises(registry.DeviceError):
                delivery.validate_params("timer.open", {"seconds": value})
        for battery, charging in [(-2, True), (101, False), (1.0, True), (50, 0)]:
            with self.assertRaises(registry.DeviceError):
                delivery._validate_result("phone.status", {}, dict(battery=battery, charging=charging))
        with self.assertRaises(registry.DeviceError):
            delivery._validate_result("timer.open", {"seconds": 1}, {"ok": False})
