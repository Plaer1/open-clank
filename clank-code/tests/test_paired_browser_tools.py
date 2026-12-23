"""Paired tool discovery, authority and target selection. No browser or live device."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

import httpx

import test_browser_control_routes as local
from src.openclank.devices.adapter import PairedTools, Selection, capture_selection
from src.openclank.devices.registry import DeviceRegistry
from src.openclank.native_chat_tools import NativeHostToolBinding, NATIVE_O08_LIFETOOLS

ORIGIN = "https://openclank.dev"
PATH = "/api/browser-control/connection/device"
TAB = dict(tab="T", document="D", title="Docs", url="https://example.org/", capabilities=["page.inspect"])


class DeviceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.device = dict(browser=True, alarms=False, platform="android", name="Gribble",
                           capabilities=["tabs.list", "page.inspect", "page.type", "tabs.close", "alarms.create"],
                           policy=3)
        self.registry = self.enterContext(patch("src.openclank.devices.registry.configured_registry")).return_value
        self.registry.get_binding.return_value = self.device
        self.invoke = AsyncMock(return_value={"state": "succeeded", "result": {"tabs": [TAB]}})
        self.enterContext(patch("src.openclank.devices.delivery.configured_delivery",
                                return_value=SimpleNamespace(invoke=self.invoke)))
        self.selection = Selection("phone", "", 3, "Gribble", ORIGIN, TAB)
        self.tools = PairedTools("account-a", self.selection, lambda _name: True)

    def binding(self, name):
        return NativeHostToolBinding(name, "alice", "account-a", "chat-1", "root", None, "",
                                     frozenset(), lambda: True, paired=self.tools,
                                     mode="agent", permission_name="lifetools_" + name)

    async def call(self, method, observe=False, **params):
        binding = self.binding("browser_observe" if observe else "browser_control")
        output, current = await binding.invoke({"method": method, "params": params},
                                               turn_current=lambda: True, identity={"toolCallID": method})
        self.assertTrue(current())
        return json.loads(output)

    async def test_provider_projection_keeps_each_method_and_checks_exact_wire_fields(self):
        from jsonschema import Draft7Validator

        observe = self.binding("browser_observe").descriptor()
        self.assertIn("page.inspect {tab, document, cursor?}", observe["description"])
        self.assertNotIn("oneOf", observe["parameters"])
        self.assertEqual(observe["parameters"]["properties"]["method"]["enum"], ["page.inspect", "tabs.list"])
        control = self.binding("browser_control").descriptor()["parameters"]
        self.assertEqual(set(control["properties"]["params"]["properties"]), {"tab", "document", "element", "text"})
        self.assertTrue(Draft7Validator(control).is_valid({"method": "tabs.close", "params": {"tab": "T"}}))
        for method, read, params in [
            ("tabs.list", True, {"tab": "T"}),
            ("page.inspect", True, {"tab": "T"}),
            ("page.type", False, {"tab": "T", "document": "D", "text": "abc"}),
            ("tabs.close", False, {"tab": "T", "text": "unused"}),
            ("tabs.close", False, {"tab": "T", "unknown": True}),
            ("alarms.create", False, {}),
        ]:
            self.assertIn("error", await self.call(method, read, **params))
        self.invoke.assert_not_called()

    async def test_tab_capability_document_and_closure(self):
        self.assertNotIn("browser_control", NATIVE_O08_LIFETOOLS)
        self.assertNotIn("alarms.create", json.dumps(self.binding("browser_control").descriptor()))
        self.assertEqual((await self.call("page.type", tab="T", document="D", element="E", text="x"))["code"], "unsupported")
        self.assertEqual((await self.call("page.inspect", True, tab="T", document="old"))["code"], "stale_target")
        self.assertEqual((await self.call("tabs.close", True, tab="T"))["code"], "invalid_request")
        self.invoke.assert_not_called()
        self.invoke.return_value = {"state": "succeeded", "result": {"ok": True}}
        self.assertTrue((await self.call("tabs.close", tab="T"))["ok"])
        self.assertEqual((await self.call("page.inspect", True, tab="T", document="D"))["code"], "stale_target")
        self.invoke.assert_awaited_once()

    async def test_alarm_grant_stable_call_id_and_policy_loss(self):
        self.device.update(alarms=True, browser=False)
        self.tools = PairedTools("account-a", self.selection, lambda _name: True)
        self.assertFalse(self.tools.available("browser_observe"))
        self.invoke.return_value = {"state": "unknown_outcome"}
        for _ in range(2):
            result = await self.call("alarms.create", time="07:00", days=[], label="Test")
            self.assertEqual(result["code"], "unknown_outcome")
        a, b = self.invoke.await_args_list
        self.assertEqual(a.kwargs["request_id"], b.kwargs["request_id"])
        self.device.update(policy=4)
        self.assertFalse(a.kwargs["current"]())
        self.assertFalse(await self.binding("browser_control").current())

    async def test_native_turn_dispatch_and_retirement(self):
        from src.openclank.native_o08_turn import NativeO08Turn

        policy = dict(version=1, blockAllToolCalls=False, allowedTools=None, disabledTools=[], hiddenTools=[])
        name = "browser_observe"
        turn = NativeO08Turn(session_id="ses_chat", root="root", revision=1, current=lambda: True,
                             initial_policy=policy, resolve_policy=AsyncMock(return_value=policy),
                             tool_limit=0, known_tools=set(), host_tools={name: self.binding(name)})
        call = {**turn.identity, "toolName": name, "toolCallID": "list"}
        args = json.dumps({"method": "tabs.list", "params": {}})
        admission = await turn.handle("admit", json.dumps({**call, "kind": "host_tool",
                                      "argumentsSHA256": hashlib.sha256(args.encode()).hexdigest()}))
        call.update(receiptID=admission["receiptID"])
        pending = await turn.handle("invoke", json.dumps({**call, "arguments": args}))
        self.assertTrue(pending["pending"])
        await turn.drain_invocations()
        result = await turn.handle("status", json.dumps(call))
        self.assertEqual(json.loads(result["output"]), {"tabs": [TAB]})
        self.assertEqual(self.invoke.await_args.kwargs["origin"], ORIGIN)
        turn.retire_actor()
        self.assertFalse(self.invoke.await_args.kwargs["current"]())

    async def test_discovery_requires_explicit_choice_and_live_signed_in_account(self):
        from starlette.requests import Request
        from src.openclank.devices.adapter import selection_key

        db = DeviceRegistry(Path(self.enterContext(TemporaryDirectory())) / "devices.db")
        self.enterContext(patch("src.openclank.devices.registry.configured_registry", return_value=db))
        self.enterContext(patch("src.openclank.native_files_read._chat_workspace_current", return_value=True))
        self.enterContext(patch("src.settings.get_setting", return_value=[]))
        service = SimpleNamespace(paired_targets={})
        state = SimpleNamespace(auth_manager=local._Auth(), browser_control_service=service, device_registry=db,
                                capture_original_credential=lambda *_: lambda: True)
        request = Request(dict(type="http", app=SimpleNamespace(state=state), path="/api/chat", method="POST",
                               scheme="https", headers=[(b"host", b"openclank.dev"), (b"origin", ORIGIN.encode()),
                                                        (b"cookie", b"open_clank_session=login")],
                               state={"authenticated": True}))

        def capture():
            return capture_selection(request, service, "alice", "account-a", "chat-1", "", lambda: True)

        async def status():
            self.tools = capture()
            binding = self.binding("browser_status")
            output, live = await binding.invoke({"phone": True}, turn_current=lambda: True, identity={"toolCallID": "check"})
            self.assertTrue(live())
            return json.loads(output)

        self.assertIn("Pair a device", (await status())["next"])
        browser = AsyncMock()
        self.tools.browser_status = browser
        await self.binding("browser_status").invoke({}, turn_current=lambda: True,
                                                    identity={"toolCallID": "check", "actorID": "main"})
        self.assertEqual(browser.invoke.await_args.kwargs["identity"], {"actorID": "main"})
        browser.reset_mock()
        await self.binding("browser_status").invoke({"phone": True}, turn_current=lambda: True,
                                                    identity={"toolCallID": "check"})
        browser.invoke.assert_not_called()
        pair = db.start("alice", "account-a")
        claim = db.claim("dGVzdA", pair["code"], "Phone", "android-companion")
        binding = claim["binding"]
        db.confirm("dGVzdA", binding, claim["challenge"])
        pending = await status()
        self.assertEqual(pending["awaitingConfirmation"], ["website"])
        self.assertNotIn(claim["challenge"], json.dumps(pending))
        self.assertFalse(db.pending_companion("bob", "account-b", ORIGIN))
        self.assertFalse(db.pending_companion("alice", "account-a", "https://ada.openclank.dev"))
        db.pairing("account-a", pair["id"], challenge=claim["challenge"])
        self.assertEqual((await status())["phones"], [{"name": "Phone", "online": False, "enabledMethods": []}])
        db.hello("dGVzdA", binding, 2, False, True, ["alarms.create", "files.list"])
        report = await status()
        self.assertEqual(report["phones"][0]["enabledMethods"], ["alarms.create"])
        self.assertIn("Choose a device", report["next"])
        self.assertNotIn(binding, json.dumps(report))
        self.assertFalse(self.tools.permits("browser_control"))
        self.assertFalse(service.paired_targets)
        key = selection_key(request, "account-a", "chat-1")
        service.paired_targets[key] = Selection(binding, "", 2, "Phone", ORIGIN)
        self.assertFalse(self.tools.permits("browser_status"))
        self.assertTrue(capture().permits("browser_control"))
        db.revoke(binding, account="account-a")
        stale = await status()
        self.assertTrue(stale["stale"])
        self.assertEqual(stale["total"], 0)
        self.assertFalse(self.tools.permits("browser_control"))
        request.state.api_token = True
        service.paired_targets.clear()
        self.assertIsNone(capture())
        self.invoke.assert_not_called()

    async def test_folderless_agent_roster_discovery(self):
        from routes.orchestration_routes import capture_guarded_o08_policy
        from starlette.requests import Request

        async def roster(chat, focus, model, policy, **kwargs):
            self.assertEqual(kwargs["mode"], "agent")
            return {"registry_revision": "a" * 64, "tools": [
                dict(name=k, canonical_name="browser_status", action="allow", native_authority=True)
                for k, v in policy.items() if v and k.startswith("lifetools_") and k.endswith("_browser_status")
            ]}

        runtime = SimpleNamespace(identity={"subject_id": "account-a"}, managed_o08_tools=True,
                                  managed_o08_modes=True, managed_o08_host_tools=True, managed_o08_permissions=True,
                                  managed_o08_lifetools_permissions=True, read_tool_roster=roster)
        supervisor = SimpleNamespace(backend_name="rust", for_owner=AsyncMock(return_value=runtime))
        auth = local._Auth()
        auth.username_for_account_id = lambda _: "alice"
        auth.get_privileges = lambda _: dict(can_use_agent=True, can_use_browser=True)
        state = SimpleNamespace(auth_manager=auth, mimo_supervisor=supervisor, device_registry=self.registry,
                                browser_control_service=SimpleNamespace(paired_targets={}),
                                capture_original_credential=lambda *_: lambda: True)
        request = Request(dict(type="http", app=SimpleNamespace(state=state), path="/api/chat", method="POST",
                               scheme="https", headers=[(b"host", b"openclank.dev"), (b"origin", ORIGIN.encode()),
                                                        (b"cookie", b"open_clank_session=login")],
                               state={"authenticated": True}))
        session = self.enterContext(patch("core.database.SessionLocal"))
        session.return_value.__enter__.return_value.query.return_value.filter.return_value.first.return_value = (
            "alice", "", False)
        ceiling = dict(version=1, blockAllToolCalls=False, allowedTools=None, disabledTools=["web_search"], hiddenTools=[])
        self.enterContext(patch("routes.orchestration_routes.effective_receipt_policy_ceiling", return_value=ceiling))
        self.enterContext(patch("src.openclank.native_files_read._chat_workspace_current", return_value=True))
        self.enterContext(patch("src.settings.get_setting", return_value=[]))
        self.enterContext(patch("src.tool_security.blocked_tools_for_owner", return_value=set()))
        self.enterContext(patch("src.tool_security.brokered_agent_file_tools", return_value=set()))
        self.enterContext(patch("src.openclank.lifetools_catalog.lifetool_functions", return_value=[]))
        self.enterContext(patch("src.openclank.native_chat_tools.chat_tool_schemas", return_value=[]))
        policy = await capture_guarded_o08_policy(
            request, None, owner="alice", chat="chat-1", root="root", account="account-a", workspace_id="",
            value={"turnPolicy": {"mode": "agent", "incognito": False}}, tool_limit=10,
            workspace=None, model="deepseek", copal_workspace="default")
        self.assertEqual(set(policy.host_tools), {"browser_status"})
        self.assertIn("Companion", policy.host_tools["browser_status"].descriptor()["description"])

    async def test_choose_restore_and_clear(self):
        fixture = local.BrowserControlPublicRouteTests()
        await fixture.asyncSetUp()
        self.addAsyncCleanup(fixture.asyncTearDown)
        fixture.service.paired_targets = {}
        fixture.app.state.capture_original_credential = lambda *_: lambda: True
        payload = fixture._payload(binding="phone", tab="T")
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=fixture.app), base_url=ORIGIN,
                                     cookies={"open_clank_session": "login"}) as client:
            self.assertEqual((await client.post(PATH, json=payload)).status_code, 403)
            client.headers["Origin"] = ORIGIN
            selected = await client.post(PATH, json=payload)
            self.assertEqual(selected.status_code, 200, selected.text)
            self.assertEqual(selected.json()["device"]["title"], "Docs")
            self.assertEqual(self.invoke.await_args.kwargs["method"], "tabs.list")
            self.registry.get_binding.assert_called_with("phone", account="account-a", origin=ORIGIN)
            path = PATH + "?session_id=chat-1"
            self.assertEqual((await client.get(path)).json(), selected.json())
            sibling = "https://ada.openclank.dev"
            other = await client.get(sibling + path, headers={"Origin": sibling})
            self.assertEqual(other.json(), {"device": None})
            self.assertEqual((await client.post(sibling + PATH, json=payload)).status_code, 403)
            from starlette.requests import Request
            fixture.app.state.browser_control_service = fixture.service
            request = Request(dict(type="http", app=fixture.app, path="/api/chat", method="POST",
                                   scheme="https", headers=[(k.lower(), v) for k, v in selected.request.headers.raw],
                                   state={"authenticated": True}))
            with patch("src.openclank.native_files_read._chat_workspace_current", return_value=True), \
                 patch("src.settings.get_setting", return_value=[]):
                tools = capture_selection(request, fixture.service, "alice", "account-a",
                                          "chat-1", "workspace-1", lambda: True)
                self.assertTrue(tools.permits("browser_control"))
                self.registry.get_binding.assert_called_with("phone", account="account-a", origin=ORIGIN)
            self.assertIsNone((await client.get(path, headers={"Cookie": "open_clank_session=other"})).json()["device"])
            self.device.update(policy=4)
            self.assertTrue((await client.get(path)).json()["device"]["stale"])
            clear = await client.post(PATH, json=fixture._payload(client_generation=2, binding=None))
            self.assertEqual(clear.json(), {"device": None})
            self.assertFalse(fixture.service.paired_targets)
            payload.update(client_generation=3)
            self.assertEqual((await client.post(PATH, json=payload)).status_code, 200)
            fixture.app.state.auth_manager.get_privileges = lambda _: {"can_use_browser": False}
            self.assertEqual((await client.get(path)).status_code, 403)
            self.assertFalse(fixture.service.paired_targets)
