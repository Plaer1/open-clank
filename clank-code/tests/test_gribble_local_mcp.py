"""Direct-local selection and phone transport boundaries."""
import base64
import os
import unittest

from fastapi import HTTPException
import test_browser_control_routes as fixture
from src.openclank.devices.delivery import validate_params, _validate_result
from src.openclank.devices.local_mcp import BINDING

PATH = "/api/browser-control/connection/device"


class LocalGribble(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        f = self.f = fixture.BrowserControlPublicRouteTests()
        await f.asyncSetUp()
        self.addAsyncCleanup(f.asyncTearDown)
        f.service.paired_targets = {}
        f.app.state.auth_manager.is_admin = lambda _: True
        f.app.state.capture_original_credential = lambda *_: lambda: True
        f.client.cookies.set("open_clank_session", "test")
        f.client.headers.update({"Origin":"http://127.0.0.1", "Sec-Fetch-Site":"same-origin"})

    async def test_remote_or_proxy_cannot_start_helper(self):
        for headers in ({"Origin":"https://ada.openclank.dev"}, {"Forwarded":"for=localhost"},
                        {"X-Forwarded-For":"127.0.0.1"}, {"Sec-Fetch-Site":"cross-site"}):
            response = await self.f.client.post(PATH, headers=headers, json=self.f._payload(binding=BINDING))
            self.assertEqual(response.status_code, 403)
        self.f.app.state.auth_manager.is_admin = lambda _: False
        self.assertEqual((await self.f.client.post(PATH, json=self.f._payload(binding=BINDING))).status_code, 403)

    @unittest.skipUnless(os.getenv("OPEN_CLANK_GRIBBLE_MCP"), "requires Gribble helper")
    async def test_helper_discovery_and_disconnect(self):
        f = self.f
        selected = await f.client.post(PATH, json=f._payload(binding=BINDING))
        self.assertEqual(selected.status_code, 200, selected.text)
        target, = f.service.paired_targets.values()
        self.assertIn("tabs.list", target.methods)
        self.assertFalse(any(k.startswith("alarms.") for k in target.methods))
        cleared = await f.client.post(PATH, json=f._payload(binding=None, client_generation=2))
        self.assertEqual(cleared.status_code, 200)
        self.assertFalse(f.service.paired_targets)
        with self.assertRaises(HTTPException):
            target.device(target.account)

    def test_binary_payload_and_name(self):
        data = base64.b64encode(bytes(range(256))*96).decode()
        args = dict(folder="root", name="test.bin", offset=0, data=data, final=True)
        validate_params("files.write", args)
        for name in ("../test", "a\\b", ".", ".."):
            with self.assertRaises(HTTPException):
                validate_params("files.write", dict(args, name=name))
        chunk = _validate_result("files.read", dict(file="test", offset=0), dict(data=data, eof=True))
        self.assertEqual(chunk["data"], data)
