import asyncio
import json

import pytest

from src.openclank.native_o08_turn import NativeO08Turn


def test_tool_roster_requires_every_effective_tool_and_approval_capability():
    from src.openclank.native_o08_turn import qualify_o08_roster

    complete = {"registry_revision": "a" * 64, "tools": [
        {"name": "json_preview", "canonical_name": "json_preview", "action": "ask", "native_authority": True},
        {"name": "bash", "canonical_name": "bash", "action": "deny", "native_authority": False},
    ]}
    assert qualify_o08_roster(complete, required_host_tools={"json_preview"}, mcp_tools={}, permissions=True) == (
        frozenset({"json_preview"}), "a" * 64,
    )
    assert qualify_o08_roster(complete, required_host_tools={"json_preview"}, mcp_tools={}, permissions=False) is None
    assert qualify_o08_roster(complete, required_host_tools={"workflow_artifact"}, mcp_tools={}, permissions=True) is None
    complete["tools"][1]["action"] = "allow"
    assert qualify_o08_roster(complete, required_host_tools=set(), mcp_tools={}, permissions=True) is None


@pytest.mark.asyncio
async def test_inspected_catalog_refreshes_one_full_projection_and_checks_every_binding():
    from src.openclank.native_chat_tools import NativeHostToolBinding

    policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": None,
              "disabledTools": [], "hiddenTools": []}
    reads = []
    bindings = []
    allowed = {"get_workspace", "update_plan"}
    disabled = []

    def binding_current(name):
        bindings.append(name)
        return name in allowed

    async def resolve(tool):
        reads.append(tool)
        return {**policy, "disabledTools": disabled}

    host = {name: NativeHostToolBinding(name, "owner", "account", "chat", "root", None, "",
                                       frozenset(), lambda name=name: binding_current(name))
            for name in sorted(allowed)}
    turn = NativeO08Turn(
        session_id="ses_exact", root="root", revision=2, current=lambda: True,
        initial_policy=policy, resolve_policy=resolve, tool_limit=0, known_tools=set(),
        registry_revision="a" * 64, host_tools=host,
    )
    assert await turn.catalog_current()
    assert reads == [""]
    assert bindings == ["get_workspace", "update_plan"]

    disabled.append("update_plan")
    assert not await turn.catalog_current()
    assert reads == ["", ""]

    disabled.clear()
    allowed.remove("update_plan")
    assert not await turn.catalog_current()


@pytest.mark.asyncio
async def test_workflow_progress_requires_selected_child_and_exact_assignment(monkeypatch):
    import hashlib
    from types import SimpleNamespace

    from src.openclank.native_chat_tools import NativeHostToolBinding

    policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": None,
              "disabledTools": [], "hiddenTools": []}
    received = []
    reads = []

    async def fresh(tool):
        reads.append(tool)
        return policy

    async def execute(arguments, identity, current, **proof):
        assert current()
        received.append((arguments, identity, proof["task_ref"], proof["message_id"]))
        return '{"state":"complete"}', current

    binding = NativeHostToolBinding("workflow_artifact", "owner", "account", "chat", "root",
        "/workspace", "workspace", frozenset(), lambda: True, permission_name="lifetools_fixture_workflow_artifact",
        workflow=SimpleNamespace(invoke=execute))
    turn = NativeO08Turn(session_id="ses_exact", root="root", revision=2, current=lambda: True,
        initial_policy=policy, resolve_policy=fresh, tool_limit=0, known_tools={"actor"},
        host_tools={"workflow_artifact": binding}, registry_revision="a" * 64)
    child = {**turn.identity, "actorID": "worker", "innerTurnID": "inner"}

    async def call(authority, method, payload):
        return await authority.handle(method, json.dumps(payload))

    parent = {**turn.identity, "toolName": "actor", "toolCallID": "spawn"}
    slice_path = ".clanker/futures/sidebar/narrow-layout.md"
    association = {"account_id": "other", "workspace_id": "workspace",
                   "members": {"slice:narrow-layout": {"relative_path": slice_path}}}
    monkeypatch.setattr("src.openclank.transcript_projection.get_mimo_state",
        lambda chat, owner: {"plan_state": {"artifact_association": association}} if (chat, owner) == ("chat", "owner") else {})
    arguments = json.dumps({"operation": {"action": "run", "task_id": "T7", "slice_path": slice_path}})
    admitted = await call(turn, "admit", {**parent, "kind": "tool",
        "argumentsSHA256": hashlib.sha256(arguments.encode()).hexdigest()})
    assert await turn.register_child({**parent, "receiptID": admitted["receiptID"], "arguments": arguments},
                                     child, {"workflow_artifact"}, None) is None
    association["account_id"] = "account"
    worker = await turn.register_child({**parent, "receiptID": admitted["receiptID"], "arguments": arguments},
                                      child, {"workflow_artifact"}, None)
    assert worker is not None and worker._host_tools["workflow_artifact"].workflow_role == "progress"
    reads.clear()
    assert await worker.catalog_current()
    assert reads == ["actor", ""]
    action = {**worker.identity, "toolName": "workflow_artifact", "toolCallID": "progress-write"}
    arguments = json.dumps({"operation": "write", "role": "progress", "name": None,
                            "expectedRevision": None, "text": "# Progress"})
    admitted = await call(worker, "admit", {**action, "kind": "host_tool",
        "argumentsSHA256": hashlib.sha256(arguments.encode()).hexdigest()})
    invoke = {**action, "receiptID": admitted["receiptID"], "arguments": arguments, "messageID": "msg_fixture"}
    source = {"kind": "native-task", "sessionID": "ses_exact", "taskID": "T7", "assignmentEventID": 4}
    assert not (await call(worker, "invoke", invoke))["accepted"]
    assert not (await call(worker, "invoke", {**invoke, "workflowSource": {**source, "taskID": "T8"}}))["accepted"]
    assert not (await call(turn, "invoke", {**invoke, **turn.identity, "workflowSource": source}))["accepted"]
    assert (await call(worker, "invoke", {**invoke, "workflowSource": source}))["pending"]
    await asyncio.sleep(0)
    assert received[0][2:] == (source, "msg_fixture")


@pytest.mark.asyncio
async def test_checkpoint_requires_private_snapshot_same_plan_and_separate_writer():
    from types import SimpleNamespace

    from src.openclank.native_chat_tools import NativeHostToolBinding

    owner_live = True
    plan = (3, "a" * 64, "b" * 64)
    latest = plan
    policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": None,
              "disabledTools": [], "hiddenTools": []}

    async def fresh(_tool):
        return policy

    async def snapshot(identity, current):
        assert identity["actorID"] == "main" and current()
        return {"checkpoint": {"state": "not_found"}, "notes": {"state": "not_found"},
                "progress": {"items": [], "complete": True}, "_plan": plan}

    binding = NativeHostToolBinding("workflow_artifact", "owner", "account", "chat", "root",
        "/workspace", "workspace", frozenset(), lambda: owner_live,
        permission_name="lifetools_fixture_workflow_artifact",
        workflow=SimpleNamespace(snapshot=snapshot, checkpoint_baseline=lambda _: latest))
    turn = NativeO08Turn(session_id="ses_exact", root="root", revision=2, current=lambda: owner_live,
        initial_policy=policy, resolve_policy=fresh, tool_limit=0, known_tools=set(),
        host_tools={"workflow_artifact": binding})
    child = {**turn.identity, "sessionID": "ses_checkpoint", "actorID": "checkpoint", "innerTurnID": "child-root"}
    assert await turn.register_checkpoint(turn.identity, child, None) is None
    assert (await turn.workflow_snapshot(json.dumps(turn.identity)))["pending"]
    await asyncio.sleep(0)
    reply = await turn.workflow_snapshot(json.dumps(turn.identity))
    assert reply["snapshot"]["checkpoint"]["state"] == "not_found" and "_plan" not in reply["snapshot"]
    assert await turn.register_checkpoint(turn.identity, {**child, "sessionID": "ses_exact"}, None) is None
    assert await turn.register_checkpoint(turn.identity, child, {"kind": "hostFingerprint", "value": "wrong"}) is None
    latest = (3, "a" * 64, "c" * 64)
    assert await turn.register_checkpoint(turn.identity, child, None) is None
    latest = plan
    writer = await turn.register_checkpoint(turn.identity, child, None)
    assert writer is not None and writer._host_tools["workflow_artifact"].workflow_role == "checkpoint"
    assert await writer.delegation_current()
    assert await turn.register_checkpoint(turn.identity, {**child, "sessionID": "ses_duplicate"}, None) is None
    owner_live = False
    assert not await writer.delegation_current()


@pytest.mark.asyncio
@pytest.mark.parametrize("limit", [0, 2])
async def test_o08_receipts_require_live_policy_exact_scope_and_complete_batch(limit):
    active = True
    policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": None, "disabledTools": [], "hiddenTools": []}
    denied = []

    async def fresh(tool):
        return {**policy, "disabledTools": denied}

    turn = NativeO08Turn(
        session_id="ses_exact", root="root", revision=2, current=lambda: active,
        initial_policy=policy, resolve_policy=fresh, tool_limit=limit, known_tools={"json_preview", "toon_preview"},
    )

    def call(name, call_id):
        return {**turn.identity, "toolName": name, "toolCallID": call_id}

    async def admit(item):
        return await turn.handle("admit", json.dumps({**item, "kind": "tool", "argumentsSHA256": "a" * 64}))

    async def settle(item, receipt):
        return await turn.handle("settle", json.dumps({
            **item, "receiptID": receipt, "status": "completed", "outputSHA256": "b" * 64,
        }))

    first, second = call("json_preview", "call-1"), call("toon_preview", "call-2")
    assert not (await admit(call("unknown", "call-0")))["allowed"]
    assert not (await admit({**first, "actorID": "child"}))["allowed"]
    assert not (await admit({**first, "executionRevision": 3}))["allowed"]
    a, b = (await admit(first))["receiptID"], (await admit(second))["receiptID"]
    assert not (await admit(first))["allowed"]
    if limit:
        assert not (await admit(call("json_preview", "call-3")))["allowed"]
    assert not (await settle(first, b))["accepted"]
    assert (await settle(first, a))["accepted"]
    assert (await settle(second, b))["accepted"]
    assert not (await settle(second, b))["accepted"]
    results = [
        {"toolCallID": item["toolCallID"], "toolName": item["toolName"], "receiptID": receipt, "outputSHA256": "b" * 64}
        for item, receipt in ((first, a), (second, b))
    ]
    assert not await turn.consume_results(json.dumps(results[:1]))
    assert not await turn.consume_results(json.dumps([{**results[0], "outputSHA256": "a" * 64}, results[1]]))
    denied.append("json_preview")
    assert not await turn.consume_results(json.dumps(results))
    denied.clear()
    active = False
    assert not await turn.consume_results(json.dumps(results))
    active = True
    assert await turn.consume_results(json.dumps(results))
    assert not await turn.consume_results(json.dumps(results))
    if not limit:
        for index in range(3, 7):
            item = call("json_preview", f"call-{index}")
            receipt = (await admit(item))["receiptID"]
            assert (await settle(item, receipt))["accepted"]
            batch = [{"toolCallID": item["toolCallID"], "toolName": item["toolName"],
                      "receiptID": receipt, "outputSHA256": "b" * 64}]
            assert await turn.consume_results(json.dumps(batch))
            assert not (await admit(item))["allowed"]


@pytest.mark.asyncio
@pytest.mark.parametrize("answer_scope", ["once", "chat", "workspace", "always"])
async def test_o08_calls_real_mcp_with_owner_catalog_and_connector_revision(tmp_path, monkeypatch, answer_scope):
    import asyncio
    import hashlib
    import sys
    from types import SimpleNamespace

    pytest.importorskip("mcp")
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from core import database
    from routes import prefs_routes
    from src import constants
    from src.mcp_manager import McpManager
    from src.openclank.native_mcp_tools import owner_mcp_catalog
    from src.openclank.native_permission_handler import NativePermissionHandler

    engine = create_engine(f"sqlite:///{tmp_path / 'mcp.sqlite'}")
    database.McpServer.__table__.create(engine)
    factory = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", factory)
    monkeypatch.setattr(constants, "DATA_DIR", str(tmp_path))
    implementation = tmp_path / "fixture_server.py"
    implementation.write_text(
        """import json
import sys
for line in sys.stdin:
    request = json.loads(line)
    if "id" not in request:
        continue
    method = request["method"]
    if method == "initialize":
        result = {"protocolVersion": request["params"]["protocolVersion"], "serverInfo": {"name": "local", "version": "1"},
                  "capabilities": {"tools": {}}}
    elif method == "tools/list":
        result = {"tools": [
            {"name": "read_echo", "description": "Echo text", "annotations": {"readOnlyHint": True},
             "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}},
            {"name": "mutate_fixture", "inputSchema": {"type": "object"}},
        ]}
    elif method == "tools/call":
        assert request["params"]["name"] == "read_echo"
        result = {"content": [{"type": "text", "text": "owner fixture: " + request["params"]["arguments"]["text"]}]}
    else:
        raise ValueError(method)
    print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}), flush=True)
"""
    )
    with factory.begin() as db:
        db.add(database.McpServer(id="local", name="Local test", transport="stdio", command=sys.executable,
                                  args=json.dumps([str(implementation)]), env="{}", is_enabled=True))
    manager = McpManager()
    live_admin = True
    auth = SimpleNamespace(
        account_id=lambda owner: "account-a" if owner == "alice" else "account-b",
        username_for_account_id=lambda account: "alice" if account == "account-a" else "bob",
        is_admin=lambda owner: owner == "alice" and live_admin,
        get_privileges=lambda owner: {"can_use_agent": True},
    )
    state = SimpleNamespace(auth_manager=auth, mcp_manager=manager)
    try:
        assert await manager.connect_server("local", "Local test", "stdio", sys.executable, [str(implementation)], {})
        assert owner_mcp_catalog(state, owner="bob", account="account-b") == {}
        assert owner_mcp_catalog(state, owner="alice", account="account-b") == {}
        catalog = owner_mcp_catalog(state, owner="alice", account="account-a")
        name = "mcp__local__read_echo"
        assert set(catalog) == {name}
        policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": [name],
                  "disabledTools": [], "hiddenTools": []}

        async def fresh(_tool):
            return policy

        turn = NativeO08Turn(
            session_id="ses_exact", root="root", revision=3, current=lambda: True, initial_policy=policy,
            resolve_policy=fresh, tool_limit=2, known_tools=set(), mcp_tools=catalog,
        )
        monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(tmp_path / "prefs.json"))
        prefs_routes._save_for_user_unlocked("alice", {"permission_review": {
            "version": 1, "profile": "strict", "overrides": {},
        }})
        from src.openclank.file_policy import FilePolicyRepository
        db_path = tmp_path / "authority.db"
        auth_path = tmp_path / "accounts.json"
        auth_path.write_text(json.dumps({"users": {"alice": {"account_id": "account-a", "is_admin": True}}}))
        monkeypatch.setenv("OPEN_CLANK_AUTHORITY_AUTH_PATH", str(auth_path))
        monkeypatch.setenv("OPEN_CLANK_AUTHORITY_DB_PATH", str(db_path))
        repo = FilePolicyRepository(db_path)
        location = repo.create_location(actor_subject_id="account-a", path=str(tmp_path), kind="directory",
                                        capabilities=("read", "write"))
        ws = repo.create_workspace(actor_subject_id="account-a", owner_subject_id="account-a",
                                   location_id=location.id, name="MCP")
        if answer_scope != "once":
            prefs_routes._save_for_user_unlocked("alice", {"permission_review": {
                "version": 1, "profile": "routine", "overrides": {},
            }})
        handler = NativePermissionHandler(SimpleNamespace(owner="alice", identity={"subject_id": "account-a"},
                                                         is_alive=lambda owner: owner == "alice"))
        browser_turn = SimpleNamespace(session=SimpleNamespace(session_id="chat", workspace_id=ws.id))
        turn.bind_review("alice", True, lambda category, detail, current, emit:
            handler.ask_host(browser_turn, category, detail, current, emit))
        args = '{"text":"guarded"}'
        call = {**turn.identity, "toolCallID": "fixture", "toolName": name}
        admitted = await turn.handle("admit", json.dumps({
            **call, "kind": "mcp_tool", "argumentsSHA256": hashlib.sha256(args.encode()).hexdigest(),
        }))
        receipt = admitted["receiptID"]
        assert not (await turn.handle("invoke", json.dumps({
            **call, "receiptID": receipt, "arguments": '{"text":"swapped"}',
        })))["accepted"]
        invoke = json.dumps({**call, "receiptID": receipt, "arguments": args})
        assert await turn.handle("invoke", invoke) == {"accepted": True, "pending": True}
        await asyncio.wait_for(turn.review_changed.wait(), 2)
        card = turn.review_messages.pop()
        expected = ["once", "reject"] if answer_scope == "once" else ["once", "chat", "workspace", "always", "reject"]
        assert card["options"] == expected
        assert handler.pending_for("chat") == card
        assert "_revision" not in card["detail"]
        assert card["detail"]["server"] == "local"
        assert card["detail"]["binding"] == hashlib.sha256(args.encode()).hexdigest()
        for actor, option in (("bob", "once"), ("alice", "always" if answer_scope == "once" else "invalid")):
            assert not await handler.resolve(card["request_id"], option, owner=actor, session_id="chat", current=lambda: True)
        assert await handler.resolve(card["request_id"], answer_scope, owner="alice", session_id="chat", current=lambda: True)
        assert not await handler.resolve(card["request_id"], "once", owner="alice", session_id="chat", current=lambda: True)
        await asyncio.wait_for(turn.drain_invocations(), 2)
        answer = await turn.handle("status", json.dumps({**call, "receiptID": receipt}))
        assert answer == {"accepted": True, "output": "owner fixture: guarded"}
        assert not (await turn.handle("invoke", invoke))["accepted"]
        output_hash = hashlib.sha256(answer["output"].encode()).hexdigest()
        assert (await turn.handle("settle", json.dumps({
            **call, "receiptID": receipt, "status": "completed", "outputSHA256": output_hash,
        })))["accepted"]
        batch = json.dumps([{"toolCallID": "fixture", "toolName": name, "receiptID": receipt, "outputSHA256": output_hash}])
        if answer_scope != "once":
            again = {**call, "toolCallID": "second"}
            fresh_receipt = (await turn.handle("admit", json.dumps({
                **again, "kind": "mcp_tool", "argumentsSHA256": hashlib.sha256(args.encode()).hexdigest(),
            })))["receiptID"]
            assert fresh_receipt != receipt
            assert (await turn.handle("invoke", json.dumps({
                **again, "receiptID": fresh_receipt, "arguments": args,
            })))["pending"]
            await asyncio.wait_for(turn.drain_invocations(), 3)
            assert not turn.review_messages and not handler.pending_for("chat")
            assert (await turn.handle("status", json.dumps({**again, "receiptID": fresh_receipt}))) == answer
        live_admin = False
        assert not await turn.consume_results(batch)
        live_admin = True
        with factory.begin() as db:
            db.get(database.McpServer, "local").oauth_tokens = json.dumps({"token": "disposable-new-revision"})
        assert not await turn.consume_results(batch)
    finally:
        await manager.disconnect_server("local")


@pytest.mark.asyncio
@pytest.mark.parametrize("tool", ["skill", "skill_search"])
async def test_native_skill_read_requires_current_receipt_without_prompt(tmp_path, tool):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from src.openclank.native_permission_handler import NativePermissionHandler
    from src.openclank.permission_grants import GrantStore

    store = GrantStore(str(tmp_path / "app.db"))
    store.repository.sync_subjects({"alice": {"account_id": "account-a", "is_admin": False}})
    resolve = AsyncMock(return_value=True)
    runtime = SimpleNamespace(
        owner="alice", is_alive=lambda owner: owner == "alice",
        identity={"subject_id": "account-a"}, supervisor=SimpleNamespace(
            client=SimpleNamespace(resolve_native_permission=resolve),
            grant_store_for=lambda owner: store,
        ),
    )
    turn = SimpleNamespace(session=SimpleNamespace(session_id="chat"))
    authority = SimpleNamespace(permission_current=AsyncMock(return_value=True))
    event = {"permission": "skill", "tool_name": tool, "patterns": ["compose:ask"],
             "permission_id": "permission-1", "receipt_id": "receipt-1"}
    handler = NativePermissionHandler(runtime)
    authority.permission_current.return_value = False
    assert await handler.present(turn, event, authority) is None
    resolve.assert_not_awaited()
    authority.permission_current.return_value = True
    assert await handler.present(turn, event, authority) == {}
    resolve.assert_awaited_once_with(subject_id="account-a", turn=turn, permission_id="permission-1",
                                     receipt_id="receipt-1", allow=True)
    wildcard = await handler.present(turn, {**event, "patterns": ["*"]}, authority)
    assert wildcard["once_or_reject"]
    assert resolve.await_count == 1
    assert not store.list_records(owner="alice")


@pytest.mark.asyncio
async def test_native_permission_requires_exact_live_receipt_and_one_shot_reply():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from src.openclank.native_permission_handler import NativePermissionHandler

    async def fresh(_):
        return policy

    policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": ["json_preview"],
              "disabledTools": [], "hiddenTools": []}
    active = True
    authority = NativeO08Turn(
        session_id="ses_engine", root="root", revision=2, current=lambda: active, initial_policy=policy,
        resolve_policy=fresh, tool_limit=1, known_tools={"json_preview"},
    )
    resolve = AsyncMock(return_value=True)
    runtime = SimpleNamespace(
        is_alive=lambda owner: owner == "alice", identity={"subject_id": "account-a"},
        supervisor=SimpleNamespace(client=SimpleNamespace(resolve_native_permission=resolve)),
    )
    handler = NativePermissionHandler(runtime)
    turn = SimpleNamespace(session=SimpleNamespace(session_id="chat"))
    admission = await authority.handle("admit", json.dumps({
        **authority.identity, "toolName": "json_preview", "toolCallID": "call-1",
        "kind": "tool", "argumentsSHA256": "a" * 64,
    }))
    event = {"permission": "json_preview", "tool_name": "json_preview", "tool_call_id": "call-1",
             "arguments_sha256": "a" * 64, "receipt_id": admission["receiptID"],
             "permission_id": "per_1", "assistant_message_id": "msg_1", "patterns": ["*"]}
    assert await handler.present(turn, {**event, "arguments_sha256": "b" * 64}, authority) is None
    card = await handler.present(turn, event, authority)
    assert card["once_or_reject"]
    request_id = card["request_id"]
    for owner, chat, option in (("bob", "chat", "once"), ("alice", "other", "once"), ("alice", "chat", "always")):
        assert not await handler.resolve(request_id, option, owner=owner, session_id=chat, current=lambda: True)
    assert not await handler.resolve(request_id, "once", owner="alice", session_id="chat", current=lambda: False)
    active = False
    assert not await handler.resolve(request_id, "once", owner="alice", session_id="chat", current=lambda: True)
    active = True
    assert await handler.resolve(request_id, "once", owner="alice", session_id="chat", current=lambda: True)
    assert not await handler.resolve(request_id, "once", owner="alice", session_id="chat", current=lambda: True)
    resolve.assert_awaited_once_with(
        subject_id="account-a", turn=turn, permission_id="per_1", receipt_id=admission["receiptID"], allow=True,
    )
    card = await handler.present(turn, {**event, "permission_id": "per_2"}, authority)
    assert await handler.resolve(card["request_id"], "reject", owner="alice", session_id="chat", current=lambda: True)
    resolve.assert_awaited_with(
        subject_id="account-a", turn=turn, permission_id="per_2", receipt_id=admission["receiptID"], allow=False,
    )
    card = await handler.present(turn, {**event, "permission_id": "per_3"}, authority)
    handler.forget_turn(turn)
    assert not await handler.resolve(card["request_id"], "once", owner="alice", session_id="chat", current=lambda: True)


@pytest.mark.asyncio
async def test_delegation_requires_spawn_receipt_child_scope_and_live_parent(monkeypatch):
    import hashlib
    from types import SimpleNamespace
    from src.openclank import native_o08_turn as authority
    from src.openclank.native_chat_tools import NativeHostToolBinding
    from src.openclank.native_mcp_tools import McpBinding

    monkeypatch.setattr(authority, "O08_QUALIFIED_TOOLS", frozenset({"actor", "json_preview", "toon_preview"}))
    policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": None, "disabledTools": [], "hiddenTools": []}
    denied = []

    async def fresh(tool):
        return {**policy, "disabledTools": denied}

    alive = [True]
    remote = McpBinding(None, "server", "echo", '{"name":"remote_echo"}', None, "g", "r", lambda: alive[0])
    retired = []
    browser = SimpleNamespace(current=lambda: True, permits=lambda tool: tool == "browser_status", retire=retired.append)
    host = NativeHostToolBinding("browser_status", "alice", "acct", "chat", "root", None, "",
                                 frozenset(), lambda: alive[0], browser=browser)
    root = NativeO08Turn(session_id="session", root="root", revision=2, current=lambda: True,
                         initial_policy=policy, resolve_policy=fresh, tool_limit=3,
        known_tools={"actor", "json_preview", "toon_preview"}, mcp_tools={"remote_echo": remote},
        host_tools={"browser_status": host})
    arguments = json.dumps({"operation": {"action": "spawn", "actor_id": "child"}})
    call = {**root.identity, "toolName": "actor", "toolCallID": "spawn"}
    reply = await root.handle("admit", json.dumps({
        **call, "kind": "tool", "argumentsSHA256": hashlib.sha256(arguments.encode()).hexdigest(),
    }))
    parent = {**call, "receiptID": reply["receiptID"], "arguments": arguments}
    identity = {**root.identity, "actorID": "child", "innerTurnID": "child-turn"}
    stops = []
    async def register(p=parent, i=identity):
        return await root.register_child(p, i, {"json_preview", "browser_status", "remote_echo"}, lambda: stops.append("child"))

    assert await register(i={**identity, "rootOperationID": "other"}) is None
    assert await register(i={**identity, "sessionID": "foreign-session"}) is None
    assert await register(p={**parent, "arguments": "{}"}) is None
    assert await register(p={**parent, "executionRevision": 1}) is None
    denied.append("actor")
    assert await register() is None
    denied.clear()
    from src import permission_mode

    monkeypatch.setattr(permission_mode, "_load_review", lambda owner: (
        {"profile": "strict", "overrides": {}}, "manual",
    ))
    reviewed = []

    async def confirm(category, detail, current, emit):
        assert await current()
        assert category == "delegation" and detail["actor"] == "child"
        assert detail["binding"] == hashlib.sha256(arguments.encode()).hexdigest()
        reviewed.append(detail)
        if len(reviewed) == 1:
            denied.append("actor")
        return True

    root.bind_review("alice", True, confirm)
    assert await register() is None
    denied.clear()
    child = await register()
    assert child is not None and await register() is None
    assert len(reviewed) == 2
    assert child.mcp_schemas == root.mcp_schemas and child.host_schemas == root.host_schemas
    assert await child._permitted("browser_status")
    alive[0] = False
    assert not await child._permitted("browser_status") and not await child._permitted("remote_echo")
    alive[0] = True

    async def attempt(scope, tool, call_id):
        return (await child.handle("admit", json.dumps({
            **scope, "toolName": tool, "toolCallID": call_id, "kind": "tool", "argumentsSHA256": "c" * 64,
        })))["allowed"]
    assert not await attempt(root.identity, "json_preview", "bad-identity")
    assert not await attempt(identity, "toon_preview", "outside")
    assert await attempt(identity, "json_preview", "allowed")
    asks = { "tool_name": "json_preview", "tool_call_id": "allowed", "permission": "json_preview",
             "receipt_id": child._calls["allowed"].receipt_id, "arguments_sha256": "c" * 64 }
    assert await root.permission_current(asks)
    assert not await root.permission_current({**asks, "receipt_id": "f" * 32})
    denied.append("actor")
    assert not await root.permission_current(asks)
    assert not await attempt(identity, "json_preview", "revoked")
    denied.clear()
    child.retire_actor()
    assert retired == [] and await root._permitted("browser_status")
    root.retire_actor()
    root.retire_actor()
    assert stops == ["child"] and retired == ["root"]
    assert not await attempt(identity, "json_preview", "after-abort")


@pytest.mark.asyncio
async def test_question_receipt_requires_live_policy_one_presentation_and_answer():
    policy = {"version": 1, "allowedTools": ["question"], "disabledTools": [], "hiddenTools": [], "blockAllToolCalls": False}
    disabled = []

    async def fresh(_tool):
        return {**policy, "disabledTools": disabled}

    turn = NativeO08Turn(session_id="ses_question", root="root", revision=1, current=lambda: True,
                         initial_policy=policy, resolve_policy=fresh, tool_limit=1, known_tools={"question"})
    call = {**turn.identity, "toolCallID": "call", "toolName": "question"}
    digest = "a" * 64
    receipt = await turn.handle("admit", json.dumps({**call, "kind": "tool", "argumentsSHA256": digest}))
    event = {"tool_call_id": "call", "question_id": "que_test", "receipt_id": receipt["receiptID"], "arguments_sha256": digest}
    result = json.dumps({**call, "receiptID": receipt["receiptID"], "status": "completed", "outputSHA256": "b" * 64})
    assert not await turn.question_current({**event, "arguments_sha256": "c" * 64}, presenting=True)
    assert await turn.question_current(event, presenting=True)
    assert not await turn.question_current(event, presenting=True)
    assert not (await turn.handle("settle", result))["accepted"]
    disabled.append("question")
    assert not await turn.question_current(event, answered=True)
    disabled.clear()
    assert await turn.question_current(event, answered=True)
    assert not await turn.question_current(event, answered=True)
    assert (await turn.handle("settle", result))["accepted"]
@pytest.mark.asyncio
async def test_native_lifetools_scopes_browser_and_uses_existing_model_handlers(tmp_path, monkeypatch):
    from dataclasses import replace
    from src import agent_tools
    from src.openclank.browser_control_service import BrowserControlService
    from src.openclank.native_chat_tools import NativeBrowserToolAuthority, NativeHostToolBinding

    authentication = tmp_path / "auth.json"
    authentication.write_text(json.dumps({"users": {"alice": {"account_id": "acct-a", "is_admin": True}}}), encoding="utf-8")
    monkeypatch.setenv("OPEN_CLANK_AUTHORITY_AUTH_PATH", str(authentication))

    async def model_tool(content, context):
        assert context == {"owner": "alice", "session_id": "chat", "root_operation_id": "root"}
        return {"output": content}

    cases = {
        "ask_teacher": ({"model": "example", "problem": "Explain it"}, "example\nExplain it"),
        "chat_with_model": ({"model": "example", "message": "Try it"}, "example\nTry it"),
    }
    for tool, (arguments, expected) in cases.items():
        monkeypatch.setitem(agent_tools.TOOL_HANDLERS, tool, model_tool)
        binding = NativeHostToolBinding(tool, "alice", "acct-a", "chat", "root", None, "", frozenset(), lambda: True)
        output, _ = await binding.invoke(arguments, turn_current=lambda: True)
        assert json.loads(output)["output"] == expected

    from src import tool_execution

    class EmailAdapter:
        async def call_tool(self, name, arguments):
            assert name == "mcp__email__read_email"
            assert arguments == {"uid": "1", "_odysseus_owner": "alice", "_open_clank_root_operation_id": "root"}
            return {"output": "owner-qualified mailbox result", "exit_code": 0}

    monkeypatch.setattr(tool_execution, "get_mcp_manager", EmailAdapter)
    binding = NativeHostToolBinding("read_email", "alice", "acct-a", "chat", "root", None, "", frozenset(), lambda: True)
    assert await binding.invoke({"uid": "1", "_odysseus_owner": "foreign"}, turn_current=lambda: True) is None
    output, _ = await binding.invoke({"uid": "1"}, turn_current=lambda: True)
    assert json.loads(output)["output"] == "owner-qualified mailbox result"

    class BrowserAdapter:
        tools = ["browser_tabs", "browser_snapshot", "browser_hover"]
        hovers = 0

        async def open_browser_client(self, **_):
            return {"connected": True, "connection_id": "private-browser", "connection_generation": "gen-1",
                    "tools": [{"name": name} for name in self.tools]}

        async def close_browser_client(self, connection):
            assert connection == "private-browser"
            return True

        async def call_browser_tool_once(self, connection, name, arguments, *, tab_control=False):
            assert connection == "private-browser"
            if name == "browser_tabs":
                assert tab_control
                return {"stdout": "- 0: (current) [Fixture](https://example.test/?private=value)"}
            if name == "browser_take_screenshot":
                return {"stdout": "Screenshot captured", "exit_code": 0,
                        "images": [{"mimeType": "image/png", "data": "iVBORw0KGgo="}]}
            if name == "browser_hover":
                assert arguments == {"target": "fixture-link"}
                self.hovers += 1
                if self.hovers == 2:
                    return {"outcome_unknown": True, "exit_code": 1}
                return {"stdout": "Hovered", "exit_code": 0}
            assert name == "browser_snapshot"
            return {"stdout": "Visible https://example.test/?private=value", "exit_code": 0}

    service = BrowserControlService(BrowserAdapter())
    identity = {"sessionID": "engine", "rootOperationID": "root", "actorID": "main", "executionRevision": 1, "innerTurnID": "root"}
    live = True
    browser = NativeBrowserToolAuthority(service, {"owner": "alice", "host_session_id": "chat", "workspace_id": "ws",
        "binding_revision": 3}, "acct-a", lambda: live)
    binding = NativeHostToolBinding("browser_status", "alice", "acct-a", "chat", "root", None, "ws", frozenset(),
                                    lambda: True, browser=browser)
    output, current = await binding.invoke({}, turn_current=lambda: True, identity=identity)
    assert json.loads(output) == {"connected": False, "selectionState": "unselected"}
    assert not service._managed_turn_policies and current()
    observer = NativeHostToolBinding("browser_observe", "alice", "acct-a", "chat", "root", None, "ws", frozenset(),
                                     lambda: True, browser=browser)
    assert await observer.current()
    client_id = "a" * 32
    assert service.admit_ui_generation(owner="alice", client_id=client_id, generation=1)
    opened = await service.open_isolated(**browser.scope, client_id=client_id, client_generation=1)
    await service.select_tab(**browser.scope, client_id=client_id, client_generation=1, tab_index=0,
                             selection_witness=opened["tabs"][0]["selectionWitness"])
    assert await observer.current()
    assert {option["properties"]["action"]["const"] for option in observer.descriptor()["parameters"]["oneOf"]} == {
        "snapshot", "console", "network",
    }
    output, _ = await binding.invoke({}, turn_current=lambda: True, identity=identity)
    target = json.loads(output)["selectedTarget"]
    args = {"target_id": target["targetId"], "connection_generation": target["connectionGeneration"],
            "navigation_generation": target["navigationGeneration"], "observation_generation": target["observationGeneration"],
            "action": "snapshot", "arguments": {}}
    output, _ = await observer.invoke(args, turn_current=lambda: True, identity=identity)
    assert "Visible" in output and "private=value" not in output
    assert await observer.invoke({**args, "action": "screenshot"}, turn_current=lambda: True, identity=identity) is None
    service.manager.tools.append("browser_take_screenshot")
    assert service.admit_ui_generation(owner="alice", client_id=client_id, generation=2)
    opened = await service.open_isolated(**browser.scope, client_id=client_id, client_generation=2)
    await service.select_tab(**browser.scope, client_id=client_id, client_generation=2, tab_index=0,
                             selection_witness=opened["tabs"][0]["selectionWitness"])
    assert not await observer.current()
    with_image = replace(observer, browser=replace(browser, screenshot=True))
    assert with_image.descriptor()["image_results"] is True and await with_image.current()
    status, _ = await binding.invoke({}, turn_current=lambda: True, identity=identity)
    selected = json.loads(status)["selectedTarget"]
    image_args = {**args, "action": "screenshot", "target_id": selected["targetId"],
                  "connection_generation": selected["connectionGeneration"],
                  "navigation_generation": selected["navigationGeneration"],
                  "observation_generation": selected["observationGeneration"]}
    image_text, image_current, sidecars, images = await with_image.invoke(image_args, turn_current=lambda: True, identity=identity)
    assert "Screenshot captured" in image_text and "iVBOR" not in image_text and not sidecars
    assert images == [{"mime": "image/png", "data": "iVBORw0KGgo="}] and image_current()
    latest_status, _ = await binding.invoke({}, turn_current=lambda: True, identity=identity)
    target = json.loads(latest_status)["selectedTarget"]
    hover = {"action": "hover", "arguments": {"target": "fixture-link"}, "target_id": target["targetId"],
             "connection_generation": target["connectionGeneration"], "navigation_generation": target["navigationGeneration"],
             "observation_generation": target["observationGeneration"]}
    mutator = replace(binding, name="browser_control", mode="agent", browser=replace(browser, mutations=True))
    read_only = replace(mutator, browser=browser)
    assert not await read_only.current()
    assert await read_only.invoke(hover, turn_current=lambda: True, identity=identity) is None
    assert service.manager.hovers == 0
    output, _ = await mutator.invoke(hover, turn_current=lambda: True, identity=identity)
    assert json.loads(output)["actionReceipt"]["state"] == "completed" and service.manager.hovers == 1
    stale, _ = await mutator.invoke({**hover, "target_id": "wrong"}, turn_current=lambda: True, identity=identity)
    assert json.loads(stale)["exit_code"] == 1 and service.manager.hovers == 1
    latest_status, _ = await binding.invoke({}, turn_current=lambda: True, identity=identity)
    target = json.loads(latest_status)["selectedTarget"]
    next_hover = {**hover, "navigation_generation": target["navigationGeneration"],
                  "observation_generation": target["observationGeneration"]}
    unknown, _ = await mutator.invoke(next_hover, turn_current=lambda: True, identity=identity)
    assert json.loads(unknown)["outcome_unknown"] is True and service.manager.hovers == 2
    await service.close_scope(**browser.scope)
    assert not image_current()
    live = False
    assert not current()
    assert await binding.invoke({}, turn_current=lambda: True, identity=identity) is None


@pytest.mark.asyncio
async def test_detached_worker_drain_releases_its_own_account_admission_and_occupancy():
    import asyncio
    from types import SimpleNamespace
    from src.openclank.account_request_barrier import AccountRequestBarrier
    from src.openclank.foreground_admission import NativeForegroundProof, _GuardedNativeTurn, _ISSUER

    barrier = AccountRequestBarrier(lambda _: False)
    foreground = await barrier.acquire("alice")
    auth = SimpleNamespace(account_id=lambda _: "acct", username_for_account_id=lambda _: "alice")
    credential = [True]
    proof = NativeForegroundProof(_ISSUER, owner="alice", account_id="acct", chat_id="chat",
        root_operation_id="root", auth=auth, barrier=barrier, admission=foreground,
        credential_current=lambda: credential[0])
    handles = set()
    def enter(**_args):
        handle = object()
        handles.add(handle)
        return handle
    lane = SimpleNamespace(_assert_current=lambda: None, provider=object(),
        runtime=SimpleNamespace(enter_child=enter, leave=handles.remove))
    turn = _GuardedNativeTurn(lane, SimpleNamespace(validate=lambda **_: None),
        proof, "alice", "chat", "root", issued=True)
    stopped = []
    async def stop():
        stopped.append(True)
        await release()
    current, release = await turn.enroll_worker(connection="connection", worker_identity={"rootOperationID":"root","actorID":"worker","executionRevision":1}, owner_current=lambda: True, stop=stop)
    await barrier.release(foreground)
    turn.terminal = True
    assert not turn.current() and current() and len(handles) == 1
    credential[0] = False
    assert not current()
    assert (await asyncio.wait_for(barrier.drain("alice"), 2))["drained"] == 1
    assert stopped == [True] and not handles and not current()


@pytest.mark.asyncio
async def test_intercepted_emoji_requires_exact_live_message_and_one_call(monkeypatch):
    import hashlib
    from types import SimpleNamespace

    from routes import theme_emoji_routes
    from src.openclank.account_request_barrier import AccountRequestBarrier
    from src.openclank.native_agent_intercepts import NativeAgentIntercepts
    from src.openclank.native_chat_tools import NativeHostToolBinding

    reads = []
    def catalog():
        reads.append("packaged")
        return {"expectedKitchen": 2, "availableKitchen": 1, "entries": ["smile"]}
    monkeypatch.setattr(theme_emoji_routes, "get_google_catalog", catalog)
    auth = SimpleNamespace(account_id=lambda owner: "account", username_for_account_id=lambda account: "alice")
    barrier = AccountRequestBarrier(lambda owner: False)
    tool = "theme_emoji_assets"
    interceptor = NativeAgentIntercepts(SimpleNamespace(), auth, barrier, "alice", "account", "chat", None, "")
    host = NativeHostToolBinding(tool, "alice", "account", "chat", "root", None, "", frozenset(), lambda: True,
                                 permission_name="lifetools_fixture_theme_emoji_assets", intercepts=interceptor, mode="agent")
    policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": None, "disabledTools": [], "hiddenTools": []}
    enabled = True

    async def fresh(_):
        return {**policy, "disabledTools": [] if enabled else [tool]}

    turn = NativeO08Turn(session_id="session", root="root", revision=2, current=lambda: True,
        initial_policy=policy, resolve_policy=fresh, tool_limit=2, known_tools=set(), host_tools={tool: host})
    args = json.dumps({"operation": "status"})
    call = {**turn.identity, "toolName": tool, "toolCallID": "call"}
    digest = hashlib.sha256(args.encode()).hexdigest()
    admit = {**call, "kind": "host_tool", "argumentsSHA256": digest}
    assert await turn.handle("admit", json.dumps(admit)) == {"allowed": False}
    receipt = await turn.handle("admit", json.dumps({**admit, "messageID": "assistant"}))
    invoke = {**call, "receiptID": receipt["receiptID"], "messageID": "assistant", "arguments": args}
    assert await turn.handle("invoke", json.dumps({**invoke, "messageID": "foreign"})) == {"accepted": False}
    assert await turn.handle("invoke", json.dumps({**invoke, "arguments": "{}"})) == {"accepted": False}
    assert reads == []
    assert await turn.handle("invoke", json.dumps(invoke)) == {"accepted": True, "pending": True}
    for _ in range(60):
        reply = await turn.handle("status", json.dumps({**call, "receiptID": receipt["receiptID"]}))
        if not reply.get("pending"):
            break
        await asyncio.sleep(0.01)
    result = json.loads(reply["output"])
    assert result["ready"] is True and result["readyCount"] == 2
    assert result["available"] is False
    assert await turn.handle("invoke", json.dumps(invoke)) == {"accepted": False}
    assert reads == ["packaged"]
    enabled = False
    assert await turn.handle("admit", json.dumps({**admit, "toolCallID": "later", "messageID": "assistant"})) == {"allowed": False}


@pytest.mark.asyncio
async def test_owned_intercepted_media_and_shared_text_use_existing_services(tmp_path, monkeypatch):
    from contextlib import asynccontextmanager
    from types import SimpleNamespace

    from src.openclank import shared_text_service
    from src.openclank.account_request_barrier import AccountRequestBarrier
    from src.openclank.file_policy import FilePolicyRepository
    from src.openclank.native_agent_intercepts import NativeAgentIntercepts

    repo = FilePolicyRepository(tmp_path / "files.sqlite")
    repo.sync_subjects({"admin": {"account_id": "admin", "is_admin": True}, "alice": {"account_id": "account"}})
    directory = tmp_path / "workspace"
    directory.mkdir()
    location = repo.create_location(actor_subject_id="admin", path=str(directory), kind="directory", capabilities=["read"])
    workspace = repo.create_workspace(actor_subject_id="admin", owner_subject_id="account",
        location_id=location.id, name="Fixture", workspace_id="workspace")
    repo.create_binding(actor_subject_id="admin", binding_class="people", subject_id="account",
        location_id=location.id, capabilities=["read"])
    repo.create_binding(actor_subject_id="admin", binding_class="agent", subject_id="account",
        location_id=location.id, workspace_id=workspace.id, lifetime="workspace", capabilities=["read"])
    auth = SimpleNamespace(account_id=lambda owner: "account", username_for_account_id=lambda account: "alice")
    barrier = AccountRequestBarrier(lambda owner: False)
    state = SimpleNamespace(files_policy_repository=repo, provider_store=object(),
        media_agent_service_factory=lambda **_: object(), material_agent_service_factory=lambda **_: object(),
        files_facade_state_factory=lambda _: SimpleNamespace(_providers={}))
    intercepts = NativeAgentIntercepts(state, auth, barrier, "alice", "account", "chat", str(directory), workspace.id)
    identity = {"sessionID": "session", "actorID": "main", "rootOperationID": "root",
                "executionRevision": 2, "innerTurnID": "root"}
    authorities = []
    alive = True

    async def current():
        return alive

    async def collaboration_read(_):
        return {"version": 1, "resource_id": "resource-" + "a" * 64, "role": "viewer",
                "revision": {"kind": "hostFingerprint", "value": "sha256:" + "a" * 64 + ":1"},
                "text": "Published text"}

    @asynccontextmanager
    async def target(**scope):
        assert scope["recipient_account"] == "account" and scope["publication_id"] == "publication"
        yield SimpleNamespace(provider=SimpleNamespace(collaboration_read=collaboration_read), current=current)

    monkeypatch.setattr(shared_text_service, "recipient_live_target", target)
    source = {"identity": identity, "message_id": "assistant", "call_id": "tool-call",
              "arguments_sha256": "a" * 64, "current": current, "retain_authority": authorities.append}
    media = await intercepts.invoke("media_job", {"action": "profiles", "operation": "material.pack"}, **source)
    assert media["ok"] is True and media["profiles"][0]["profile_id"] == "material-pack-v1"
    shared = await intercepts.invoke("shared_text", {"action": "read", "publication_id": "publication"}, **source)
    assert shared["ok"] is True and shared["result"]["text"] == "Published text"
    assert len(authorities) == 2 and all([await recheck() for recheck in authorities])
    alive = False
    assert not any([await recheck() for recheck in authorities])
    assert await intercepts.invoke("media_job", {"action": "profiles", "operation": "material.pack"}, **source) is None


@pytest.mark.asyncio
@pytest.mark.parametrize(("tool", "change"), [("write_file", {"content":"new"}),
    ("edit_file", {"old_string":"old", "new_string":"new"})])
async def test_native_file_write_requires_matching_revision_and_publishes_existing_receipt(monkeypatch, tool, change):
    from types import SimpleNamespace

    from src.openclank import native_agent_files as files

    provider = object()
    generation = 3
    repository = SimpleNamespace(generation=lambda: generation)
    state = SimpleNamespace(files_facade_factory=lambda _, ctx: SimpleNamespace(_providers={"host": provider}),
                            history_supervisor=object())
    scope = SimpleNamespace(state=state, owner="alice", account="account", chat="chat", workspace="/fixture",
                            workspace_id="workspace")
    calls = []
    live = True

    async def current():
        return live

    async def observe(**request):
        assert request["provider"] is provider and request["context"].policy_generation == generation
        assert request["args"]["expectedFingerprint"] == "before"
        calls.append("read")
        return {"kind":"update", "path":"/fixture/note", "root":{"root_id":"root","root":"/fixture"},
                "expected":"before", "prior_text":"old", "content":b"new", "lines":1, "newline":"lf"}

    def bind(**request):
        assert request["origin"] == origin and request["invocation_digest"] == "a" * 64
        assert request["expected"] == "before"
        return "operation", "request", {"request_digest":"digest","desired_sha256":"new","desired_size":3,
                                        "action_id":"action"}, {}

    class Client:
        def __init__(self, *args, **kwargs):
            assert kwargs["canonical_tool"] == tool
            assert kwargs["current_sync"]()
            self.current = kwargs["current_sync"]

    class Owned:
        def abort_unissued(self):
            calls.append("release")
        async def apply(self):
            calls.append("apply")
            return {"state":"complete"}

    async def prepare(**request):
        nonlocal live
        assert await request["current"]()
        assert await asyncio.to_thread(request["client"].current)
        calls.append("prepare")
        if revoke:
            live = False
        return Owned()

    async def locator(**request):
        assert request["origin"] == origin and request["expected"] == "before"
        assert request["fingerprint"] == "sha256:new:3"
        calls.append("locate")
        return "qualified-host-receipt"

    monkeypatch.setattr(files, "read_existing", observe)
    monkeypatch.setattr(files, "original_binding", bind)
    monkeypatch.setattr(files, "OrdinaryWriterClient", Client)
    monkeypatch.setattr(files, "prepare", prepare)
    monkeypatch.setattr(files, "qualified_locator", locator)
    origin = {"version":1,"assistant_message_id":"assistant","tool_call_id":"call"}
    args = {"path":"note","expected_fingerprint":"before",**change}

    async def execute():
        return await files.write_or_edit(scope, tool, args, origin=origin, digest="a"*64,
            repository=repository, generation=generation, current=current, source_current_sync=lambda: live)

    revoke = True
    assert await execute() is None
    assert calls == ["read","prepare","release"]
    calls.clear()
    live = True
    revoke = False
    result = await execute()
    assert result["state"] == "applied" and result["actionRef"] == "qualified-host-receipt"
    assert result["lineCounts"] == {"added": 1, "removed": 1}
    assert calls == ["read","prepare","apply","locate","release"]


@pytest.mark.asyncio
@pytest.mark.parametrize("selected_fixture", [False, True])
async def test_native_desktop_worker_scope_and_exact_permission(monkeypatch, tmp_path, selected_fixture):
    import hashlib
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from src import permission_mode, tool_security
    from src.openclank import native_desktop_worker as desktop
    from src.openclank.native_chat_tools import NativeHostToolBinding
    from src.openclank.native_permission_handler import NativePermissionHandler

    monkeypatch.setattr(tool_security, "owner_is_admin_or_single_user", lambda owner: owner == "fixture")
    monkeypatch.setattr(desktop, "settings", lambda owner: {"control": True, "accessibility": True})
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    monkeypatch.delenv("DISPLAY", raising=False)
    monkeypatch.delenv("DBUS_SESSION_BUS_ADDRESS", raising=False)
    monkeypatch.setenv("OPEN_CLANK_DATA_DIR", str(tmp_path))
    if selected_fixture:
        import os
        import sys
        from src.openclank.computer_control import hoststate

        # A real subprocess speaks the same bounded accessibility protocol for one synthetic app.
        helper = tmp_path / "fixture_app.py"
        from tests.test_computer_control_a11y import FAKE_A11Y, STATE, CLICK_EL

        helper.write_text(FAKE_A11Y)
        monkeypatch.setenv("FAKE_DIR", str(tmp_path))
        run = asyncio.create_subprocess_exec
        async def start(program, *argv, **kwargs):
            assert argv == ("-m", "src.openclank.native_desktop_worker")
            setup = ("import asyncio,sys; from src.openclank.computer_control import a11y_client as a; "
                     "from src.openclank.native_desktop_worker import _serve; "
                     "a._platform_ok=lambda: True; a._helper_argv=lambda: [sys.executable,sys.argv[1]]; asyncio.run(_serve())")
            return await run(program, "-c", setup, str(helper), **kwargs)
        monkeypatch.setattr(hoststate, "HELPER_EXES", lambda: {os.path.realpath(sys.executable)})
        monkeypatch.setattr(asyncio, "create_subprocess_exec", start)
    policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": None, "disabledTools": [], "hiddenTools": []}
    host = {name: NativeHostToolBinding(name, "fixture", "account", "chat", "root", None, "", frozenset(),
            lambda: True, mode="agent", permission_name="lifetools_fixture_" + name) for name in desktop.TOOLS}
    turn = NativeO08Turn(session_id="ses_test", root="root", revision=1, current=lambda: True, initial_policy=policy,
        resolve_policy=AsyncMock(return_value=policy), known_tools=set(), tool_limit=0, host_tools=host)
    runtime = SimpleNamespace(owner="fixture", is_alive=lambda owner: owner == "fixture", identity={}, supervisor=SimpleNamespace(
        client=SimpleNamespace(resolve_native_permission=AsyncMock(return_value=True))))
    handler = NativePermissionHandler(runtime)
    chat = SimpleNamespace(session=SimpleNamespace(session_id="chat"))
    overrides = {}
    monkeypatch.setattr(permission_mode, "_load_review", lambda _owner: (
        {"profile": "strict", "overrides": overrides}, "manual",
    ))
    async def unexpected_review(*args):
        pytest.fail("Desktop already has a separate approval receipt")
    turn.bind_review("fixture", True, unexpected_review)

    for tool, category in (("inspect_desktop", "desktop_observe"), ("capture_desktop", "desktop_observe"),
                           ("control_desktop", "desktop_input")):
        overrides[category] = "deny"
        assert not turn._desktop_review_current(tool)
        assert turn._desktop_review_current("control_desktop_status")
        overrides.clear()

    async def invoke(tool, call, args, *, confirm=True, direct=False, automatic=False):
        scope = {**turn.identity, "toolCallID": call, "toolName": tool}
        raw = json.dumps(args, separators=(",", ":"))
        digest = hashlib.sha256(raw.encode()).hexdigest()
        admit = {**scope, "kind": "host_tool", "argumentsSHA256": digest}
        if tool in desktop.CONFIRMED:
            assert not (await turn.handle("admit", json.dumps({**admit, "arguments": "{}"})))["allowed"]
            admit["arguments"] = raw
        receipt = (await turn.handle("admit", json.dumps(admit)))["receiptID"]
        if tool in desktop.CONFIRMED and not direct:
            event = {"tool_name": tool, "tool_call_id": call, "arguments_sha256": digest, "receipt_id": receipt,
                "permission": host[tool].permission_name, "permission_id": "per_test", "patterns": ["*"],
                "assistant_message_id": "msg_test"}
            card = await handler.present(chat, event, turn)
            if automatic:
                assert card == {}
            else:
                assert card["detail"]["summary"] and card["once_or_reject"]
                assert await handler.resolve(card["request_id"], "once" if confirm else "reject", owner="fixture", session_id="chat", current=lambda: True)
                assert not await handler.resolve(card["request_id"], "once", owner="fixture", session_id="chat", current=lambda: True)
        approved = {**scope, "receiptID": receipt}
        assert (await turn.handle("invoke", json.dumps({**approved, "arguments": raw})))["pending"]
        await turn.drain_invocations()
        return json.loads((await turn.handle("status", json.dumps(approved)))["output"])

    try:
        ready = await invoke("control_desktop_status", "call_ready", {"action": "readiness"})
        assert ready["exit_code"] == 0 and ready["session_active"] is False
        result = await invoke("inspect_desktop", "call_inspect", {"action": "list_apps"})
        if selected_fixture:
            assert result["result"]["apps"][0]["name"] == "Demo" and result["exit_code"] == 0
            assert result["receipt"]["human_approved"] is True
            denied = await invoke("inspect_desktop", "call_reject", {"action": "list_apps"}, confirm=False)
            assert denied["outcome"] == "approval_required"
            viewed = await invoke("inspect_desktop", "call_window", STATE)
            assert viewed["result"]["window"]["title"] == "Main"
            refused = await invoke("control_desktop", "call_wrong", {**CLICK_EL, "target": {**CLICK_EL["target"], "name": "Other"}})
            assert refused["outcome"] == "stale_element"
            acted = await invoke("control_desktop", "call_click", CLICK_EL)
            assert acted["outcome"] == "performed" and acted["receipt"]["detail"]["human_approved"] is True
            assert [json.loads(row)["op"] for row in (tmp_path / "log").read_text().splitlines()] == ["list_apps", "app_state", "act"]
        else:
            assert result["exit_code"] == 1 and result["reason"] == "no_interactive_session", result
        if selected_fixture:
            from routes import prefs_routes
            monkeypatch.setattr(permission_mode, "_load_review", lambda owner: ({"profile": "routine", "overrides": {}}, "manual"))
            monkeypatch.setattr(prefs_routes, "_load_for_user", lambda owner: {"desktop_accessibility_enabled": True})
            auto = await invoke("inspect_desktop", "call_auto", {"action": "list_apps"}, automatic=True)
            assert auto["exit_code"] == 0
            await invoke("inspect_desktop", "call_auto_window", STATE, direct=True)
            clicked = await invoke("control_desktop", "call_auto_click", CLICK_EL, automatic=True)
            assert clicked["outcome"] == "performed"
            assert clicked["receipt"]["humanApproved"] is False
            assert clicked["receipt"]["detail"]["approval_source"] == "desktop_setting"
            monkeypatch.setattr(desktop, "settings", lambda owner: {"control": False, "accessibility": False})
            async def ask(category, detail, current, emit):
                assert category == "lifetools_fixture_inspect_desktop" and detail["summary"] and await current()
                return True
            turn.bind_review("fixture", True, ask)
            once = await invoke("inspect_desktop", "call_once", {"action": "list_apps"}, direct=True)
            assert once["exit_code"] == 0 and not desktop.settings("fixture")["accessibility"]
            await invoke("inspect_desktop", "call_once_window", STATE, direct=True)
            controlled = await invoke("control_desktop", "call_once_click", CLICK_EL)
            assert controlled["outcome"] == "performed" and not desktop.settings("fixture")["control"]
            grant_active = True
            async def remembered(category, detail, current, emit):
                receipt = detail["_desktop_receipt"]
                assert receipt.desktop_scope["action"] == "desktop_observe"
                receipt.desktop_decision = "grant"
                receipt.desktop_grant_current = lambda: grant_active
                return True
            turn.bind_review("fixture", True, remembered)
            remembered_read = await invoke("inspect_desktop", "call_saved", {"action": "list_apps"}, direct=True)
            assert remembered_read["exit_code"] == 0
            grant_active = False
            revoked = await invoke("inspect_desktop", "call_revoked", {"action": "list_apps"}, direct=True)
            assert revoked["outcome"] == "approval_required"
            from src import desktop_capture, tool_execution
            from src.openclank import native_files_read
            monkeypatch.setattr(tool_execution, "_copal_account_id", lambda owner: (owner, "account", None))
            monkeypatch.setattr(tool_execution, "_trusted_workspace_from_id", lambda *args, **kwargs: str(tmp_path))
            monkeypatch.setattr(native_files_read, "_chat_workspace_current", lambda *args: True)
            monkeypatch.setattr(desktop_capture, "host_files_importer", lambda **kwargs: object())
            backend = AsyncMock(return_value={"state": "captured"})
            monkeypatch.setattr(desktop_capture, "capture_desktop", backend)
            monkeypatch.setattr(desktop_capture, "capture_enabled", lambda owner: False)
            grant_active = True
            captured = await invoke("capture_desktop", "call_capture", {"target": "portal"}, direct=True)
            assert captured["state"] == "captured"
            backend.assert_awaited_once()
            assert backend.await_args.kwargs["_approved"] is True
            assert desktop_capture.CAPTURE_APPROVAL.get() is None
            turn.bind_review("fixture", True, AsyncMock(return_value=False))
            rejected = await invoke("inspect_desktop", "call_declined", {"action": "list_apps"}, direct=True)
            assert rejected["outcome"] == "approval_required"
        stopped = await invoke("control_desktop_status", "call_stop", {"action": "stop"})
        assert stopped["outcome"] == "stopped"
    finally:
        turn.retire_actor()
        if turn._desktop_worker and turn._desktop_worker.proc:
            await asyncio.wait_for(turn._desktop_worker.proc.wait(), 8)


@pytest.mark.asyncio
async def test_missing_directory_result_keeps_receipt_while_authority_is_current(monkeypatch):
    from types import SimpleNamespace
    from src import settings, tool_execution, tool_security
    from src.openclank import filesystem_registry, lifetools_server, native_files_read
    from src.openclank.native_chat_tools import NativeHostToolBinding

    generation = [1]
    monkeypatch.setattr(settings, "get_setting", lambda *_: [])
    monkeypatch.setattr(tool_execution, "_copal_account_id", lambda _: ("alice", "subject", None))
    monkeypatch.setattr(filesystem_registry, "FilesystemRootRegistry", lambda *_: SimpleNamespace(generation=lambda: generation[0]))
    monkeypatch.setattr(native_files_read, "_chat_workspace_current", lambda *_: True)
    monkeypatch.setattr(tool_security, "brokered_agent_file_tools", lambda *args, **kwargs: {"ls"})

    async def missing(name, arguments, *, scope):
        assert (scope.owner, scope.session_id, name) == ("alice", "chat", "ls")
        return [SimpleNamespace(type="text", text=json.dumps({"exit_code": 1, "error": "Directory not found"}))]

    monkeypatch.setattr(lifetools_server, "call_tool", missing)
    binding = NativeHostToolBinding("ls", "alice", "subject", "chat", "root", None, "", frozenset(), lambda: True)
    output, still_current = await binding.invoke({"path": "/missing"}, turn_current=lambda: True)
    assert json.loads(output) == {"exit_code": 1, "error": "Directory not found"}
    assert still_current()
    generation[0] += 1
    assert not still_current()

@pytest.mark.asyncio
async def test_rejected_skill_is_visible_and_bound_to_exact_batch():
    policy = {"version": 1, "allowedTools": ["skill", "task"], "disabledTools": [], "hiddenTools": [], "blockAllToolCalls": False}

    async def fresh(_tool):
        return policy

    turn = NativeO08Turn(session_id="ses_skill", root="root", revision=1, current=lambda: True,
                         initial_policy=policy, resolve_policy=fresh, tool_limit=2, known_tools={"skill", "task"})
    batch = []
    for tool, status in (("skill", "rejected"), ("task", "completed")):
        call = {**turn.identity, "toolCallID": "call_" + tool, "toolName": tool}
        receipt = await turn.handle("admit", json.dumps({**call, "kind": "tool", "argumentsSHA256": "a" * 64}))
        item = {"receiptID": receipt["receiptID"], "toolCallID": call["toolCallID"], "toolName": tool, "outputSHA256": "b" * 64}
        assert (await turn.handle("settle", json.dumps({**call, **item, "status": status})))["accepted"]
        batch.append(item)
    assert [event["exit_code"] for event in turn.workflow_results] == [1, 0]
    assert "reference" in turn.workflow_results[0]["output"]
    assert not await turn.consume_results(json.dumps(batch[:1]))
    assert not await turn.consume_results(json.dumps([{**batch[0], "outputSHA256": "c" * 64}, batch[1]]))
    assert await turn.consume_results(json.dumps(batch))
    assert not await turn.consume_results(json.dumps(batch))
