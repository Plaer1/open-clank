import asyncio
import hashlib
import json
from types import SimpleNamespace

import pytest

from src.openclank import native_o08_turn


@pytest.mark.asyncio
async def test_native_memory_only_continues_with_host_result_and_current_memery_source():
    policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": None, "disabledTools": [], "hiddenTools": []}
    live = source_current = True
    calls = []

    async def fresh(_):
        return policy

    async def recheck():
        return source_current

    async def execute(arguments, identity, current, *, write_allowed):
        assert await current()
        assert write_allowed is False
        calls.append((arguments, identity))
        return "scoped Memery output", recheck

    turn = native_o08_turn.NativeO08Turn(session_id="ses_exact", root="root", revision=2, current=lambda: live,
        initial_policy=policy, resolve_policy=fresh, tool_limit=0, known_tools={"memory", "gcf_preview"})
    arguments = '{"query":"test memory"}'
    call = {**turn.identity, "toolName": "memory", "toolCallID": "call-memory"}
    arguments_digest = hashlib.sha256(arguments.encode()).hexdigest()
    receipt = (await turn.handle("admit", json.dumps({**call, "kind": "tool", "argumentsSHA256": arguments_digest})))["receiptID"]
    invoke = {**call, "receiptID": receipt, "arguments": arguments, "messageID": "assistant-message", "writeAllowed": False,
              "phase": "execute", "operationID": None}
    tool = SimpleNamespace(execute=execute)
    assert not (await turn.handle("memory", json.dumps({**invoke, "arguments": "{}"}), memory_tool=tool))["accepted"]
    assert not (await turn.handle("memory", json.dumps({**invoke, "actorID": "other"}), memory_tool=tool))["accepted"]
    outcome = await turn.handle("memory", json.dumps(invoke), memory_tool=tool)
    assert outcome == {"accepted": True, "output": "scoped Memery output"}
    assert calls == [({"query": "test memory"}, {**turn.identity,
        "toolCallID": "call-memory", "messageID": "assistant-message"})]
    assert not (await turn.handle("memory", json.dumps(invoke), memory_tool=tool))["accepted"]
    settlement = {**call, "receiptID": receipt, "status": "completed"}
    assert not (await turn.handle("settle", json.dumps({**settlement, "outputSHA256": "0" * 64})))["accepted"]
    digest = hashlib.sha256(outcome["output"].encode()).hexdigest()
    assert (await turn.handle("settle", json.dumps({**settlement, "outputSHA256": digest})))["accepted"]
    result = json.dumps([{"toolCallID": call["toolCallID"], "toolName": "memory", "receiptID": receipt, "outputSHA256": digest}])
    source_current = False
    assert not await turn.consume_results(result)
    source_current = True
    assert await turn.consume_results(result)
    source_current = False
    assert not await turn.catalog_current()

    gcf = {**turn.identity, "toolName": "gcf_preview", "toolCallID": "call-gcf", "argumentsSHA256": "a" * 64}
    gcf_receipt = (await turn.handle("admit", json.dumps({**gcf, "kind": "tool"})))["receiptID"]
    claim = {**gcf, "receiptID": gcf_receipt}
    assert not await turn.gcf_current(json.dumps({**claim, "argumentsSHA256": "b" * 64}))
    assert not await turn.gcf_current(json.dumps({**claim, "receiptID": receipt}))
    assert await turn.gcf_current(json.dumps(claim))
    live = False
    assert not await turn.gcf_current(json.dumps(claim))


@pytest.mark.asyncio
async def test_memory_save_requires_persisted_selector_and_exact_management_policy():
    policy = {"version": 1, "blockAllToolCalls": False, "allowedTools": ["recall_memory", "manage_memory"],
              "disabledTools": [], "hiddenTools": []}
    disabled = []

    async def fresh(_):
        return {**policy, "disabledTools": disabled}

    issue_count = 0
    operation_id = "m1op_" + "0" * 64

    async def execute(arguments, identity, current, *, write_allowed):
        nonlocal issue_count
        assert write_allowed and await current()
        issue_count += 1
        return '{"state":"pending"}', current

    tool = SimpleNamespace(operation_id=lambda *_: operation_id, execute=execute)
    turn = native_o08_turn.NativeO08Turn(session_id="ses_exact", root="root", revision=2, current=lambda: True,
        initial_policy=policy, resolve_policy=fresh, tool_limit=0, known_tools={"memory"})
    arguments = json.dumps({"operation": "save", "kind": "fact", "text": "A planted fact"})
    call = {**turn.identity, "toolName": "memory", "toolCallID": "call-save"}
    receipt = (await turn.handle("admit", json.dumps({
        **call, "kind": "tool", "argumentsSHA256": hashlib.sha256(arguments.encode()).hexdigest(),
    })))["receiptID"]
    invoke = {**call, "receiptID": receipt, "arguments": arguments, "messageID": "assistant-message", "writeAllowed": True}
    async def issue(phase, selector):
        return await turn.handle("memory", json.dumps({**invoke, "phase": phase, "operationID": selector}), memory_tool=tool)

    assert not (await issue("execute", operation_id))["accepted"]
    assert await issue("prepare", None) == {"accepted": True, "operationID": operation_id}
    assert not (await issue("execute", "m1op_" + "1" * 64))["accepted"]
    disabled.append("manage_memory")
    assert not (await issue("execute", operation_id))["accepted"]
    disabled.clear()
    assert (await issue("execute", operation_id))["accepted"]
    await asyncio.sleep(0)
    assert await turn.handle("status", json.dumps({**call, "receiptID": receipt})) == {
        "accepted": True, "output": '{"state":"pending"}',
    }
    assert not (await issue("execute", operation_id))["accepted"]
    assert issue_count == 1


@pytest.mark.asyncio
async def test_prepared_snapshot_returns_exact_owned_saved_bytes(monkeypatch, tmp_path):
    import base64

    from src import tool_utils
    from src.openclank.account_request_barrier import AccountRequestBarrier, UtilityLifetime
    from src.openclank.analysis_snapshot_contract import encode_manifest
    from src.openclank.analysis_snapshot_upload import create_snapshot_upload
    from src.openclank.prepared_discovery import PreparedUnavailable, read_prepared_snapshot
    from src.upload_handler import UploadHandler
    from test_analysis_profiles import RIZIN, _manifest

    owner, account, workspace = "owner", "acct-owner", "ws"
    barrier = AccountRequestBarrier(lambda _: False)
    admission = await barrier.acquire(owner)
    auth = SimpleNamespace(account_id=lambda name: account if name == owner else None,
        username_for_account_id=lambda subject: owner if subject == account else None)
    utility = UtilityLifetime(barrier, admission, owner, account, "root", "key", "hash", auth)
    await barrier.bind_utility(admission, utility)
    try:
        handler = UploadHandler(str(tmp_path), str(tmp_path / "uploads"))
        monkeypatch.setattr(tool_utils, "get_upload_handler", lambda: handler)
        manifest = _manifest(RIZIN)
        reference = create_snapshot_upload(handler, authority=utility, canonical_bytes=encode_manifest(manifest))
        dossier = {key: value for key, value in manifest["dossier"].items() if key != "result"}
        body = json.dumps({"version": "openclank.analysis-snapshot-memory.v1", "capture_origin": "verified_capture",
            "manifest": {"reference": reference}, "dossier": dossier})
        reference_id = {"owner": owner, "workspace_id": workspace, "block_id": "block", "revision": 3}
        item = {"selected": {"curated_id": "curated", "reference": reference_id}}
        receipt = {"binding": {"owner": owner, "workspace": workspace, "project": "", "curated_id": "curated",
            "block_id": "block", "revision": 3}, "prior_receipt_id": "native-receipt", "reviewer_account_id": account,
            "snapshot_copy": {"capture_origin": "verified_capture", "manifest": reference}}

        async def current():
            assert await barrier.is_live(owner, admission)

        async def native():
            return {"state": "ready", "item": item, "body": body}

        async def rpc(who, scope, request, deadline, *, read_ticket):
            assert (who, scope) == (owner, workspace) and request["curated_id"] == "curated"
            return receipt

        inputs = dict(item=item, offset=0, proof=None, account=account, provider=SimpleNamespace(_s07_owner_rpc=rpc),
            authority=utility, current=current, native=native)
        fragment = await read_prepared_snapshot(**inputs)
        assert fragment["fragment"].encode() == base64.b64decode(manifest["dossier"]["result"]["data"])
        assert fragment["complete"] and fragment["totalBytes"] == manifest["dossier"]["result"]["size_bytes"]
        receipt["binding"]["revision"] += 1
        with pytest.raises(PreparedUnavailable):
            await read_prepared_snapshot(**{**inputs, "proof": fragment["proof"]})
    finally:
        await barrier.release(admission)


@pytest.mark.asyncio
async def test_legacy_search_keeps_v16_and_checks_owner_workspace_and_privilege(monkeypatch, tmp_path):
    import sqlite3
    from pathlib import Path
    from core import models
    from src import ai_interaction
    from src.memery_provider import MemeryProvider
    from src.memery_database import prepare_memery_database
    from src.openclank import foreground_admission, native_memory_tool

    worker = Path(__file__).resolve().parents[1] / "native/memery/target/release/memery-worker"
    if not worker.is_file():
        pytest.skip("built v16 Memery worker required")
    path = str(tmp_path / "memery.sqlite")
    monkeypatch.setenv("OPEN_CLANK_MEMERY_WORKER", str(worker))
    monkeypatch.delenv("FM_DB_ID", raising=False)
    database_id = prepare_memery_database(path)
    with sqlite3.connect(path) as db:
        assert db.execute("PRAGMA user_version").fetchone() == (16,)
    provider = MemeryProvider(command=str(worker), broker_url="", host_worker=True,
        env={"FM_DB_PATH": path, "OPEN_CLANK_MEMERY_DB_PATH": path, "FM_DB_ID": database_id})
    auth = SimpleNamespace(account_id=lambda _: "account", username_for_account_id=lambda _: "alice",
                           get_privileges=lambda _: {"can_manage_memory": True})
    state = SimpleNamespace(memory_provider=provider, auth_manager=auth)
    session = SimpleNamespace(owner="alice", workspace_id="project", incognito=False, archived=False)
    manager = SimpleNamespace(lifecycle_context=state, get_session=lambda _: session)
    monkeypatch.setattr(models, "get_session_manager_instance", lambda: manager)
    monkeypatch.setattr(ai_interaction, "_memory_provider", provider)
    monkeypatch.setattr(native_memory_tool.STORE, "read_eligibility", lambda *a, **kw: {"read_allowed": True})
    monkeypatch.setattr(native_memory_tool, "owner_preferences", lambda _: {"memery_agent_search_enabled": True})
    proof = foreground_admission.NativeForegroundProof(foreground_admission._ISSUER, owner="alice",
        account_id="account", chat_id="chat", root_operation_id="root", auth=auth,
        barrier=SimpleNamespace(assert_live_admission=lambda *_: None), admission=object(), credential_current=lambda: True)
    tool = native_memory_tool.LegacyNativeMemoryTool(proof, owner="alice", chat="chat", root="root",
        workspace_id="project", enabled=True, write_current=lambda: False)
    try:
        for owner, marker in [("alice", "ochre"), ("bob", "azure")]:
            await provider.remember("Carillon fixture "+marker, owner=owner)
        identity = {"rootOperationID":"root","actorID":"main"}
        async def permitted():
            return True
        args = {"query": "Carillon"}
        output, verify = await tool.execute(args, identity, permitted, write_allowed=False)
        assert "ochre" in output and "azure" not in output and await verify()
        session.workspace_id = "changed"
        assert not await verify() and await tool.execute(args, identity, permitted, write_allowed=False) is None
        session.workspace_id = "project"
        auth.get_privileges = lambda _: {}
        assert not await verify()
        with sqlite3.connect(path) as db:
            assert db.execute("PRAGMA user_version").fetchone() == (16,)
    finally:
        await provider.shutdown()
