from __future__ import annotations

import asyncio
import base64
import copy
from dataclasses import replace
from datetime import datetime, timezone
import hashlib
import json
import time

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from core.operation_models import OperationBase
from core.provider_models import ProviderBase
from src import secret_storage
from src.openclank.artifacts import ArtifactStore
from src.openclank.local_executor import (
    ExecutorOutput,
    LocalExecutorBroker,
)
from src.openclank.operation_journal import OperationJournalStore
from src.openclank.provider_callbacks import (
    MANAGED_CALLBACK_METHODS,
    ManagedProviderCallbackError,
    ManagedProviderCallbacks,
    ManagedProviderRouteError,
)
from src.openclank.generated.managed_provider_contract import SESSION_METHODS
from src.openclank.provider_store import ProviderConflict, ProviderNotFound, ProviderStore
from src.openclank.mimo_supervisor import _managed_search_delegate
from src.openclank.operation_router import ManagedOperationRouter


@pytest.fixture()
def managed_callbacks(monkeypatch, tmp_path):
    monkeypatch.setattr(secret_storage, "_KEY_PATH", tmp_path / ".app_key")
    monkeypatch.setattr(secret_storage, "_fernet", None)
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    ProviderBase.metadata.create_all(bind=engine)
    OperationBase.metadata.create_all(bind=engine)
    factory = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    store = ProviderStore(factory, clock=lambda: datetime(2026, 8, 9, 12, 0, 0))
    connection = store.create_connection(
        owner="alice",
        connection_id="openai-api",
        family_id="openai",
        adapter_id="openai-responses",
        kind="official",
        billing_lane="metered_api",
        label="OpenAI API",
    )
    account = store.create_account(
        owner="alice",
        connection_id=connection.id,
        account_id="account-a",
        label="Account A",
        auth_method="api_key",
        auth_class="metered",
        credentials={"type": "api", "key": "secret-a"},
    )
    route = store.create_model_route(
        owner="alice",
        connection_id=connection.id,
        model_route_id="route-gpt-test",
        provider_model_id="gpt-test",
        display_name="GPT Test",
    )
    store.set_entitlement(
        owner="alice",
        account_id=account.id,
        model_route_id=route.id,
        eligible=True,
    )
    callbacks = ManagedProviderCallbacks(
        owner="Alice",
        holder_id="worker-generation-1",
        store=store,
        session_factory=factory,
        operation_journal=OperationJournalStore(factory),
        artifact_store=ArtifactStore(tmp_path / "model-artifacts", session_factory=factory),
    )
    yield callbacks, store, factory, callbacks._artifact_store
    engine.dispose()


def _admit_auxiliary(callbacks, *, root, connection, route, operation="chat.complete"):
    row, _ = callbacks._operation_journal.begin(
        owner=callbacks.owner,
        root_operation_id=root,
        operation=operation,
        idempotency_key=f"test-operation-{root}",
        request={"kind": "test", "root": root},
        connection_id=connection.id,
        billing_lane=connection.billing_lane,
        model_route_id=route.id,
    )
    return row.id


def test_driver_lease_shares_actor_binding_checks_and_defers_disclosure(managed_callbacks, monkeypatch):
    existing, store, factory, artifacts = managed_callbacks
    callbacks = ManagedProviderCallbacks(
        owner=existing.owner, holder_id="pwg_" + "a" * 32, store=store,
        session_factory=factory, artifact_store=artifacts,
    )
    identity = {"session_id": "engine-session", "root_operation_id": "root", "actor_id": "main", "execution_revision": 1}
    binding = store.bind_account(
        owner=callbacks.owner, scope_kind="actor_execution", **identity,
        connection_id="openai-api", model_route_id="route-gpt-test", model_id="gpt-test",
    )
    exact = {**identity, "binding_id": binding.binding_id,
             "binding_revision": binding.binding_revision, "credential_revision": binding.credential_version}

    def current(**request):
        assert request == identity
        return {"owner": callbacks.owner, "sessionID": request["session_id"], "rootOperationID": request["root_operation_id"],
                "actorID": request["actor_id"], "executionRevision": request["execution_revision"],
                "effectiveModel": {"providerID": "openai-api", "modelID": "gpt-test"}}

    async def scenario():
        with pytest.raises(ManagedProviderCallbackError, match="execution authority is unavailable"):
            await callbacks.issue_driver_credential_lease(**exact)
        callbacks.set_actor_execution_context_resolver(current)
        with pytest.raises(ManagedProviderCallbackError, match="exact owned actor binding"):
            await callbacks.issue_driver_credential_lease(**{**exact, "execution_revision": 2})
        with monkeypatch.context() as patch:
            def reject_early_unseal(*args, **kwargs):
                pytest.fail("issuance accessed the plaintext credential")
            patch.setattr("src.openclank.provider_store.unseal_credential", reject_early_unseal)
            token = await callbacks.issue_driver_credential_lease(**exact)
            stale_token = await callbacks.issue_driver_credential_lease(**exact)
            revoked_token = await callbacks.issue_driver_credential_lease(**exact)

        scope = {"owner": callbacks.owner, "holder_id": callbacks.holder_id}
        with pytest.raises(ProviderNotFound):
            store.consume_credential_lease(lease_id=token, **{**scope, "holder_id": "pwg_" + "b" * 32})
        grant = store.consume_credential_lease(lease_id=token, **scope)
        assert grant.credentials == {"type": "api", "key": "secret-a"}
        with pytest.raises(ProviderNotFound):
            store.consume_credential_lease(lease_id=token, **scope)
        store.commit_account_binding(owner=callbacks.owner, binding_id=binding.binding_id, expected_revision=binding.binding_revision)
        with pytest.raises(ProviderConflict, match="driver credential binding revision changed"):
            store.consume_credential_lease(lease_id=stale_token, **scope)
        callbacks.close_provider_generation()
        with pytest.raises(ProviderNotFound):
            store.consume_credential_lease(lease_id=revoked_token, **scope)

    asyncio.run(scenario())


@pytest.mark.asyncio
@pytest.mark.parametrize("lane", ["owned-api", "owned-api-question", "owned-api-file", "owned-api-host", "shared-anthropic", "token-plan", "token-plan-regional"])
async def test_native_dispatch_redeems_only_live_projection(managed_callbacks, monkeypatch, lane):
    from core.provider_models import ProviderCredentialLease
    from src.openclank import mimo_projection
    from src.openclank.driver_credential_callback import CredentialCallbackRequest
    from src.openclank.native_managed_provider import NativeManagedProvider
    from src.openclank.provider_store import AccountSelector, ModelSelector, ShareDenied

    existing, store, factory, artifacts = managed_callbacks
    monkeypatch.setattr(mimo_projection.core_database, "SessionLocal", factory)
    callbacks = ManagedProviderCallbacks(
        owner=existing.owner, holder_id="pwg_" + "b" * 32, store=store,
        session_factory=factory, artifact_store=artifacts,
    )
    runtime = NativeManagedProvider(owner=callbacks.owner, subject_id="subject", callbacks=callbacks)
    shared = lane == "shared-anthropic"
    subscription = lane in {"token-plan", "token-plan-regional"}
    question = lane == "owned-api-question"
    file_read = lane == "owned-api-file"
    host_tools = lane == "owned-api-host"
    endpoint = "https://token-plan-ams.xiaomimimo.com/v1" if subscription else "https://fixture.invalid/v1"
    family, adapter = {
        "owned-api": ("openai-compatible", "openai-chat"),
        "owned-api-question": ("openai-compatible", "openai-chat"),
        "owned-api-file": ("openai-compatible", "openai-chat"),
        "owned-api-host": ("openai-compatible", "openai-chat"),
        "shared-anthropic": ("anthropic", "anthropic-messages"),
        "token-plan": ("xiaomi", "mimo-native"),
        "token-plan-regional": ("xiaomi", "mimo-native"),
    }[lane]
    source_owner = "grant-owner" if shared else callbacks.owner
    connection = store.create_connection(
        owner=source_owner, connection_id="native-fixture", family_id=family,
        adapter_id=adapter, billing_lane="subscription" if subscription else "metered_api",
        kind="subscription" if subscription else "official", label="Fixture",
        normalized_url=None if lane == "token-plan-regional" else endpoint,
        settings={"model_refresh_mode": "manual", "model_refresh_interval": None,
                  "model_refresh_timeout": 30} if lane == "owned-api-host" else {},
    )
    account = store.create_account(
        owner=source_owner, connection_id=connection.id, account_id="fixture-key",
        auth_method="api_key", auth_class="subscription" if subscription else "metered", label="Fixture",
        credentials={"type": "api", "key": "disposable-value", **({"metadata": {"base_url": endpoint}} if subscription else {})},
    )
    route = store.create_model_route(
        owner=source_owner, connection_id=connection.id, provider_model_id="fixture-model",
        capabilities={"limit": {"context": 4096, "output": 1024}, "tool_call": question or file_read or host_tools},
    )
    store.set_entitlement(owner=source_owner, account_id=account.id, model_route_id=route.id, eligible=True)
    share = store.create_share_grant(
        owner=source_owner, recipient=callbacks.owner, connection_id=connection.id,
        account_selector=AccountSelector.explicit([account.id]), model_selector=ModelSelector.explicit([route.id]),
    ) if shared else None

    invoked = []
    policy = {"current": True}

    async def invoke(name, args):
        invoked.append((name, args))
        return "fixture output", lambda: policy["current"]

    async def prepare(root):
        return await runtime.prepare(
            session_id="chat", engine_session_id="ses_fixture", root_operation_id=root,
            execution_revision=2, runtime_model=f"{connection.id}/fixture-model", live=lambda: True,
            grant_id=share.id if share else None, manual_question=question,
            workspace_read=file_read,
            max_tool_calls=3 if file_read else 0,
            **({"host_tools": [{"name": "ls"}], "invoke_chat_tool": invoke,
                "tool_policy_current": lambda: policy["current"]} if host_tools else {}),
        )

    def ingress(entry, subject="subject", digest=None):
        return CredentialCallbackRequest(
            request_id="a" * 32, lease_id=entry.ingress_id, owner_subject_id=subject,
            runtime_id="runtime", runtime_epoch="b" * 32, runtime_generation=1,
            driver_pid=1, driver_start_token="test", operation="provider.http", request_sha256="c" * 64,
            ingress_sha256=digest if digest is not None else entry.wire_sha256(),
        )

    prepared = await prepare("root-1")
    assert prepared.to_wire()["endpoint"] == endpoint
    assert prepared.to_wire().get("billing_lane") == ("subscription" if subscription else None)
    assert prepared.to_wire()["execution_revision"] == 2
    with pytest.raises(ManagedProviderCallbackError, match="dispatch is unproved"):
        await runtime.commit(prepared)
    with pytest.raises(ManagedProviderCallbackError, match="ingress is unavailable"):
        await runtime.redeem(ingress(prepared, "foreign"))
    with pytest.raises(ManagedProviderCallbackError, match="ingress is unavailable"):
        await runtime.redeem(ingress(prepared, digest="d" * 64))
    grant = await runtime.redeem(ingress(prepared))
    assert grant.lease_id == prepared.ingress_id
    assert grant.credentials.get("type") == "api"
    with pytest.raises(ManagedProviderCallbackError, match="ingress is unavailable"):
        await runtime.redeem(ingress(prepared))
    await runtime.commit(prepared)
    if question:
        continuation = replace(ingress(prepared), operation="provider.http.question_continue", tool_result_id="que_fixture")
        assert prepared.to_wire()["question_continuation"] is True
        with pytest.raises(ManagedProviderCallbackError, match="question continuation is unavailable"):
            await runtime.redeem(continuation)
        assert runtime.arm_question(prepared, "que_fixture")
        assert not runtime.arm_question(prepared, "que_extra")
        assert runtime.approve_question("wrong-chat", "root-1", "que_fixture") is None
        assert runtime.approve_question("chat", "wrong-root", "que_fixture") is None
        assert runtime.approve_question("chat", "root-1", "que_extra") is None
        assert runtime.approve_question("chat", "root-1", "que_fixture") is prepared
        assert (await runtime.redeem(continuation)).credentials.get("type") == "api"
        with pytest.raises(ManagedProviderCallbackError, match="question continuation is unavailable"):
            await runtime.redeem(continuation)
        with factory() as db:
            assert db.query(ProviderCredentialLease).count() == 0
    if file_read:
        file_continue = replace(ingress(prepared), operation="provider.http.file_read_continue", tool_result_id="1" * 32)
        assert prepared.to_wire()["file_read_continuation"] is True
        assert prepared.to_wire()["tool_step_limit"] == 3
        with pytest.raises(ManagedProviderCallbackError, match="continuation is unavailable"):
            await runtime.redeem(file_continue)
        workspace = {"authorized": True}
        assert runtime.authorize_file_read(prepared, "1" * 32, lambda: workspace["authorized"])
        assert not runtime.authorize_file_read(prepared, "2" * 32, lambda: True)
        with pytest.raises(ManagedProviderCallbackError, match="continuation is unavailable"):
            await runtime.redeem(replace(file_continue, operation="provider.http.question_continue"))
        assert (await runtime.redeem(file_continue)).credentials["type"] == "api"
        assert runtime.authorize_file_read(prepared, "2" * 32, lambda: True)
        with pytest.raises(ManagedProviderCallbackError, match="continuation is unavailable"):
            await runtime.redeem(file_continue)
        assert (await runtime.redeem(replace(file_continue, tool_result_id="2" * 32))).credentials["type"] == "api"
        assert runtime.authorize_file_read(prepared, "3" * 32, lambda: True)
        workspace["authorized"] = False
        with pytest.raises(ManagedProviderCallbackError, match="Files authority changed"):
            await runtime.redeem(replace(file_continue, tool_result_id="3" * 32))
        with factory() as db:
            assert db.query(ProviderCredentialLease).count() == 0
    if host_tools:
        invocation = replace(ingress(prepared), operation="tool.chat.invoke", tool_name="ls",
                             tool_arguments='{"path":"."}', tool_result_id="a" * 32)
        continuation = replace(ingress(prepared), operation="provider.http.host_tool_continue", tool_result_id="a" * 32)
        with pytest.raises(ManagedProviderCallbackError, match="continuation is unavailable"):
            await runtime.redeem(continuation)
        with pytest.raises(ManagedProviderCallbackError, match="tool is unavailable"):
            await runtime.redeem(replace(invocation, tool_name="shell"))
        assert (await runtime.redeem(invocation)).credentials == {"tool_output": "fixture output"}
        assert invoked == [("ls", {"path": "."})]
        with pytest.raises(ManagedProviderCallbackError, match="tool is unavailable"):
            await runtime.redeem(invocation)
        assert (await runtime.redeem(continuation)).credentials["type"] == "api"
        with pytest.raises(ManagedProviderCallbackError, match="tool is unavailable"):
            await runtime.redeem(invocation)
        second = replace(invocation, tool_result_id="b" * 32)
        assert (await runtime.redeem(second)).credentials == {"tool_output": "fixture output"}
        policy["current"] = False
        with pytest.raises(ManagedProviderCallbackError, match="policy changed"):
            await runtime.redeem(replace(continuation, tool_result_id="b" * 32))
        with pytest.raises(ManagedProviderCallbackError, match="policy changed"):
            await runtime.redeem(replace(invocation, tool_result_id="c" * 32))
        policy["current"] = True
    runtime.fence("chat", "root-1")
    with pytest.raises(ManagedProviderCallbackError, match="ingress is unavailable"):
        await runtime.redeem(ingress(prepared))
    await runtime.commit(prepared)
    assert not runtime.authorize_file_read(prepared, "3" * 32, lambda: True)
    await runtime.retire("chat", "root-1")

    if host_tools:
        from src.openclank import native_o08_turn as authority

        monkeypatch.setattr(authority, "O08_QUALIFIED_TOOLS", frozenset({"json_preview", "actor"}))
        scope = {"version": 1, "blockAllToolCalls": False, "allowedTools": None, "disabledTools": [], "hiddenTools": []}

        async def fresh(tool):
            return scope
        turn = authority.NativeO08Turn(session_id="ses_fixture", root="delegation", revision=3,
                                       initial_policy=scope, resolve_policy=fresh, current=lambda: True,
                                       tool_limit=3, known_tools={"json_preview", "actor"})
        parent = await runtime.prepare(session_id="chat", engine_session_id="ses_fixture", root_operation_id="delegation",
                                       execution_revision=3, runtime_model=f"{connection.id}/fixture-model",
                                       live=lambda: True, o08_turn=turn)
        await runtime.redeem(ingress(parent))

        async def callback(method, payload):
            reply = await runtime.redeem(replace(ingress(parent), operation="tool.chat.o08", o08_method=method,
                                                 o08_payload=json.dumps(payload)))
            return reply.credentials
        args = json.dumps({"operation": {"action": "run"}})
        parent_call = {**turn.identity, "toolCallID": "call", "toolName": "actor"}
        receipt = await callback("admit", {**parent_call, "kind": "tool",
                                           "argumentsSHA256": hashlib.sha256(args.encode()).hexdigest()})
        child_id = {**turn.identity, "actorID": "worker", "innerTurnID": "worker-turn", "executionRevision": 1}
        register = {"parentCall": {**parent_call, "arguments": args, "receiptID": receipt["receiptID"]},
                    "child": child_id, "tools": ["json_preview"], "effectiveModel": parent.runtime_model}
        child_wire = (await callback("actor_register", register))["ingress"]
        assert child_wire["actor_id"] == "worker" and child_wire["binding_id"] != parent.binding.binding_id
        child = runtime._pending[child_wire["ingress_id"]]
        assert (await runtime.redeem(ingress(child))).credentials["type"] == "api"
        await runtime.commit(child)
        retire = {"childIngressID": child.ingress_id, "child": child_id}
        assert not (await callback("actor_retire", {**retire, "child": turn.identity}))["accepted"]
        assert (await callback("actor_retire", retire))["accepted"]
        assert not (await callback("actor_retire", retire))["accepted"]
        with pytest.raises(ManagedProviderCallbackError, match="ingress is unavailable"):
            await runtime.redeem(ingress(child))
        released = []
        async def enroll(child_turn, connection_id):
            assert connection_id == parent.binding.connection_id
            async def release():
                released.append(child_turn.identity)
            return lambda: True, release
        parent.enroll_worker = enroll
        args = json.dumps({"operation": {"action": "spawn"}})
        parent_call = {**turn.identity, "toolCallID": "detach", "toolName": "actor"}
        receipt = await callback("admit", {**parent_call, "kind": "tool",
            "argumentsSHA256": hashlib.sha256(args.encode()).hexdigest()})
        child_id = {**child_id, "actorID": "detached"}
        wire = (await callback("actor_register", {**register, "child": child_id,
            "parentCall": {**parent_call, "arguments": args, "receiptID": receipt["receiptID"]}}))["ingress"]
        detached = runtime._pending[wire["ingress_id"]]
        await runtime.retire("chat", "delegation", keep_detached=True)
        assert parent.ingress_id not in runtime._pending
        assert (await runtime.redeem(ingress(detached))).credentials["type"] == "api"
        await runtime.commit(detached)
        end = replace(ingress(detached), operation="tool.chat.o08", o08_method="actor_retire",
            o08_payload=json.dumps({"child": child_id, "childIngressID": detached.ingress_id}))
        assert (await runtime.redeem(end)).credentials["accepted"]
        assert released == [child_id] and detached.ingress_id not in runtime._pending
        await runtime.retire("chat", "delegation")

    if file_read:
        lost_grant = await prepare("file-grant-revoked")
        await runtime.redeem(ingress(lost_grant))
        await runtime.commit(lost_grant)
        assert runtime.authorize_file_read(lost_grant, "4" * 32, lambda: False)
        with pytest.raises(ManagedProviderCallbackError, match="Files authority changed"):
            await runtime.redeem(replace(ingress(lost_grant), operation="provider.http.file_read_continue", tool_result_id="4" * 32))
        with factory() as db:
            assert db.query(ProviderCredentialLease).count() == 0
        await runtime.retire("chat", "file-grant-revoked")

    retired = await prepare("root-2")
    await runtime.retire("chat", "root-2")
    with pytest.raises(ManagedProviderCallbackError, match="ingress is unavailable"):
        await runtime.redeem(ingress(retired))

    drifted = await prepare("root-3")
    current_connection = store.get_connection(owner=source_owner, connection_id=connection.id)
    store.update_connection(owner=source_owner, connection_id=connection.id,
                            expected_revision=current_connection.revision,
                            normalized_url="https://token-plan-sgp.xiaomimimo.com/v1" if subscription else "https://next.invalid/v1")
    with pytest.raises(ManagedProviderCallbackError, match="projection changed"):
        await runtime.redeem(ingress(drifted))
    await runtime.retire("chat", "root-3")

    retiring = await prepare("root-4")
    issued = asyncio.Event()
    resume = asyncio.Event()
    issue = callbacks.issue_driver_credential_lease

    async def hold_after_issue(**request):
        token = await issue(**request)
        issued.set()
        await resume.wait()
        return token

    monkeypatch.setattr(callbacks, "issue_driver_credential_lease", hold_after_issue)
    task = asyncio.create_task(runtime.redeem(ingress(retiring)))
    await asyncio.wait_for(issued.wait(), timeout=3)
    await runtime.retire("chat", "root-4")
    resume.set()
    with pytest.raises(ManagedProviderCallbackError, match="ingress was retired"):
        await task
    with factory() as db:
        assert db.query(ProviderCredentialLease).count() == 0

    if share is not None:
        delivered = await prepare("root-5")
        await runtime.redeem(ingress(delivered))
        store.revoke_share_grant(owner=source_owner, grant_id=share.id, expected_revision=share.revision)
        with pytest.raises(ManagedProviderCallbackError, match="grant changed"):
            await runtime.commit(delivered)
        await runtime.retire("chat", "root-5")
        with pytest.raises((ManagedProviderCallbackError, ShareDenied)):
            await prepare("root-6")
    if subscription:
        monkeypatch.setattr(callbacks, "issue_driver_credential_lease", issue)
        mismatched = await prepare("root-5")
        with pytest.raises(ManagedProviderCallbackError, match="credential endpoint changed"):
            await runtime.redeem(ingress(mismatched))

    await runtime.close()


@pytest.mark.asyncio
async def test_native_codex_refresh_dispatch_and_revocation(managed_callbacks, monkeypatch):
    from core.provider_models import ProviderAccountHealth, ProviderOperationBinding, ProviderRefreshLease
    from src.openclank import mimo_projection
    from src.openclank.driver_credential_callback import CredentialCallbackRequest
    from src.openclank.native_managed_provider import NativeManagedProvider
    from src.openclank.provider_store import ProviderStoreError

    existing, store, factory, artifacts = managed_callbacks
    monkeypatch.setattr(mimo_projection.core_database, "SessionLocal", factory)
    callbacks = ManagedProviderCallbacks(owner=existing.owner, holder_id="pwg_" + "d" * 32,
        store=store, session_factory=factory, artifact_store=artifacts)
    runtime = NativeManagedProvider(owner=callbacks.owner, subject_id="subject", callbacks=callbacks)
    connection = store.create_connection(owner=callbacks.owner, connection_id="codex-fixture", family_id="openai",
        adapter_id="openai-responses", billing_lane="subscription", kind="subscription", label="Fixture")
    old = {"type": "oauth", "access": "fixture-access", "refresh": "fixture-refresh", "expires": 0, "accountId": "fixture"}
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    fresh = {**old, "access": "rotated-access", "refresh": "rotated-refresh", "expires": now_ms + 300_000}
    account = store.create_account(owner=callbacks.owner, connection_id=connection.id, account_id="codex-account",
        auth_method="oauth", auth_class="subscription", label="Fixture", credentials=old)
    route = store.create_model_route(owner=callbacks.owner, connection_id=connection.id, provider_model_id="fixture-model",
        capabilities={"tool_call": True, "limit": {"context": 4096, "output": 1024}})
    store.set_entitlement(owner=callbacks.owner, account_id=account.id, model_route_id=route.id, eligible=True)
    live = True

    async def prepare(root, revision, turn=None):
        return await runtime.prepare(session_id="chat", engine_session_id="ses_fixture", root_operation_id=root,
            execution_revision=revision, runtime_model="codex-fixture/fixture-model", live=lambda: live, o08_turn=turn)

    async def call(entry, operation, **fields):
        request = CredentialCallbackRequest(request_id="a" * 32, lease_id=entry.ingress_id, owner_subject_id="subject",
            runtime_id="runtime", runtime_epoch="b" * 32, runtime_generation=1, driver_pid=1, driver_start_token="test",
            operation=f"provider.oauth.{operation}", request_sha256="c" * 64, ingress_sha256=entry.wire_sha256())
        return (await runtime.redeem(replace(request, **fields))).credentials

    entry = await prepare("root-1", 1)
    assert entry.to_wire()["oauth_method"] == "openai.chatgpt_subscription"
    assert (await call(entry, "begin"))["credential_revision"] == 1
    with pytest.raises(ProviderStoreError):
        await call(entry, "dispatch", credential_revision=1)
    await runtime.retire("chat", "root-1")

    entry = await prepare("root-2", 2)
    await call(entry, "begin")
    lease = await call(entry, "refresh.acquire", credential_revision=1)
    fields = {"refresh_lease_id": lease["refresh_lease_id"], "credential_revision": 1}
    assert (await call(entry, "refresh.renew", **fields))["refresh_lease_id"] == lease["refresh_lease_id"]
    with pytest.raises(ManagedProviderCallbackError):
        await call(entry, "refresh.commit", **fields, refresh_credential={**fresh, "accountId": "other"})
    assert (await call(entry, "refresh.commit", **fields, refresh_credential=fresh))["credential_revision"] == 2
    with pytest.raises(ManagedProviderCallbackError):
        await call(entry, "dispatch", credential_revision=1)
    assert (await call(entry, "dispatch", credential_revision=2))["admitted"] is True
    with pytest.raises(ManagedProviderCallbackError):
        await call(entry, "dispatch", credential_revision=2)
    await runtime.commit(entry)
    await runtime.retire("chat", "root-2")

    from src.openclank import native_o08_turn as authority
    monkeypatch.setattr(authority, "O08_QUALIFIED_TOOLS", frozenset({"actor", "json_preview"}))
    policy = dict(version=1, blockAllToolCalls=False, allowedTools=None, disabledTools=[], hiddenTools=[])
    async def current_policy(_tool):
        return policy
    turn = authority.NativeO08Turn(session_id="ses_fixture", root="delegated", revision=4,
        current=lambda: live, initial_policy=policy, resolve_policy=current_policy, tool_limit=3,
        known_tools={"actor", "json_preview"})
    parent = await prepare("delegated", 4, turn)
    await call(parent, "begin")
    await call(parent, "dispatch", credential_revision=2)
    args = json.dumps({"operation": {"action": "run", "actor_id": "worker"}})
    operation = {**turn.identity, "toolName": "actor", "toolCallID": "spawn"}
    receipt = await turn.handle("admit", json.dumps({**operation, "kind": "tool",
        "argumentsSHA256": hashlib.sha256(args.encode()).hexdigest()}))
    child = await runtime.prepare_child(parent, {**operation, "arguments": args, "receiptID": receipt["receiptID"]},
        {**turn.identity, "actorID": "worker", "innerTurnID": "worker-turn", "executionRevision": 1},
        allowed_tools={"json_preview"}, cancel=None)
    assert child.binding.binding_id != parent.binding.binding_id
    with factory() as db:
        persisted = db.get(ProviderOperationBinding, child.binding.binding_id)
        assert store._native_oauth_actor(persisted)
        assert not ProviderStore(factory)._native_oauth_actor(persisted)
    assert (await call(child, "begin"))["credential_revision"] == 2
    assert (await call(child, "dispatch", credential_revision=2))["admitted"]
    await runtime.commit(child)
    runtime.fence("chat", "delegated")
    with factory() as db:
        assert not store._native_oauth_actor(db.get(ProviderOperationBinding, child.binding.binding_id))
    await runtime.retire("chat", "delegated")
    entry = await prepare("root-3", 3)
    await call(entry, "begin")
    lease = await call(entry, "refresh.acquire", credential_revision=2)
    conn = store.get_connection(owner=callbacks.owner, connection_id=connection.id)
    store.update_connection(owner=callbacks.owner, connection_id=connection.id, expected_revision=conn.revision, enabled=False)
    with pytest.raises(ProviderStoreError):
        await call(entry, "refresh.commit", refresh_lease_id=lease["refresh_lease_id"], credential_revision=2,
                   refresh_credential={**fresh, "access": "newer-access"})
    live = False
    with pytest.raises(ManagedProviderCallbackError):
        await call(entry, "dispatch", credential_revision=2)
    await runtime.retire("chat", "root-3")
    assert store.set_account_health(owner=callbacks.owner, account_id=account.id, state="healthy").state == "reauth_required"
    with factory() as db:
        assert db.query(ProviderRefreshLease).count() == 0
        assert db.get(ProviderAccountHealth, account.id).state == "reauth_required"
        committed = db.query(ProviderOperationBinding).filter_by(root_operation_id="root-2").one()
        assert (committed.state, committed.credential_revision) == ("committed", 2)
    await runtime.close()


@pytest.mark.asyncio
async def test_private_preflight_binding_rejects_changed_generation(managed_callbacks, monkeypatch):
    callbacks, _store, _factory, _artifacts = managed_callbacks
    async def inline(fn, *args, **kwargs):
        return fn(*args, **kwargs)
    monkeypatch.setattr(asyncio, "to_thread", inline)
    generation = {"value": "a" * 64}
    callbacks.set_actor_execution_context_resolver(lambda **identity: {
        "owner": "alice", "holderID": callbacks.holder_id, "stableChatID": "ghost",
        "rootSessionID": "native", "rootOperationID": identity["root_operation_id"],
        "sessionID": identity["session_id"], "actorID": identity["actor_id"], "parentActorID": None,
        "executionRevision": identity["execution_revision"], "lineage": [],
        "effectiveModel": {"providerID": "openai-api", "modelID": "gpt-test"},
        "authority": {"kind": "private", "generation": generation["value"]},
    })
    preflight = await callbacks.dispatch("_openclank/provider-store/v1/actor-route/preflight", {
        "sessionID": "native", "rootOperationID": "root-private", "actorID": "main", "expectedExecutionRevision": 0,
        "model": {"providerID": "openai-api", "modelID": "gpt-test"}, "modelSource": "inherited"})
    bind = {"rootOperationID": "root-private", "scopeKind": "actor_execution", "sessionID": "native", "actorID": "main",
        "executionRevision": 1, "bootstrap": preflight["bootstrap"], "modelRouteID": "route-gpt-test", "connectionID": "openai-api",
        "providerID": "openai", "billingLane": "metered_api", "modelID": "gpt-test"}
    generation["value"] = "b" * 64
    with pytest.raises(ManagedProviderCallbackError, match="bootstrap authority changed"):
        await callbacks.dispatch("_openclank/provider-store/v1/account/bind", bind)
    generation["value"] = "a" * 64
    selected = await callbacks.dispatch("_openclank/provider-store/v1/account/bind", bind)
    generation["value"] = "b" * 64
    with pytest.raises(ManagedProviderCallbackError, match="private authority changed"):
        await callbacks.dispatch("_openclank/provider-store/v1/credential/lease", {"bindingID": selected["bindingID"],
            "expectedBindingRevision": selected["bindingRevision"], "expectedCredentialRevision": 1})


@pytest.mark.asyncio
async def test_owner_bound_callbacks_bind_lease_and_refresh_with_cas(managed_callbacks):
    callbacks, store, _factory, _artifacts = managed_callbacks
    context = await callbacks.resolve_route_context("openai-api/gpt-test")
    assert context.connection_id == "openai-api"
    assert context.provider_id == "openai"
    callbacks.set_actor_execution_context_resolver(
        lambda **identity: {
            "owner": "alice",
            "holderID": callbacks.holder_id,
            "stableChatID": "host-chat",
            "rootSessionID": "engine-session",
            "mapRevision": 1,
            "mappingRevision": 1,
            "workspaceRevision": 1,
            "rootOperationID": identity["root_operation_id"],
            "sessionID": identity["session_id"],
            "actorID": identity["actor_id"],
            "parentActorID": None,
            "effectiveModel": {"providerID": "openai-api", "modelID": "gpt-test"},
            "executionRevision": identity["execution_revision"],
            "lineage": [],
        }
    )

    preflight = await callbacks.dispatch(
        "_openclank/provider-store/v1/actor-route/preflight",
        {"sessionID": "engine-session", "rootOperationID": "root-1", "actorID": "main",
         "expectedExecutionRevision": 0, "model": {"providerID": "openai-api", "modelID": "gpt-test"},
         "modelSource": "inherited"},
    )
    assert preflight["bootstrap"]["modelRouteID"] == "route-gpt-test"
    binding = await callbacks.dispatch(
        "_openclank/provider-store/v1/account/bind",
        {
            "rootOperationID": "root-1",
            "scopeKind": "actor_execution",
            "sessionID": "engine-session",
            "actorID": "main",
            "executionRevision": 1,
            "bootstrap": preflight["bootstrap"],
            "modelRouteID": "route-gpt-test",
            "connectionID": context.connection_id,
            "providerID": context.provider_id,
            "billingLane": context.billing_lane,
            "modelID": context.model_id,
            "inheritedAccountID": "account-a",
        },
    )
    assert binding["accountID"] == "account-a"

    leased = await callbacks.dispatch(
        "_openclank/provider-store/v1/credential/lease",
        {
            "bindingID": binding["bindingID"],
            "expectedBindingRevision": binding["bindingRevision"],
            "expectedCredentialRevision": 1,
        },
    )
    assert leased["credential"] == {"type": "api", "key": "secret-a"}

    refresh = await callbacks.dispatch(
        "_openclank/provider-store/v1/refresh/acquire",
        {
            "connectionID": "openai-api",
            "accountID": "account-a",
            "expectedRevision": 1,
        },
    )
    committed = await callbacks.dispatch(
        "_openclank/provider-store/v1/refresh/commit",
        {
            "leaseID": refresh["leaseID"],
            "connectionID": "openai-api",
            "accountID": "account-a",
            "expectedRevision": 1,
            "credential": {"type": "api", "key": "secret-b"},
        },
    )
    assert committed["credentialRevision"] == 2
    assert store.credential_access(owner="alice", account_id="account-a").credentials == {
        "type": "api",
        "key": "secret-b",
    }


@pytest.mark.asyncio
async def test_callback_schema_rejects_child_owner_and_never_echoes_secret(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks
    secret = "must-not-appear-in-errors"
    with pytest.raises(ManagedProviderCallbackError) as caught:
        await callbacks.dispatch(
            "_openclank/provider-store/v1/credential/replace",
            {
                "owner": "mallory",
                "connectionID": "openai-api",
                "accountID": "account-a",
                "expectedRevision": 1,
                "credential": {"type": "api", "key": secret},
            },
        )
    assert secret not in str(caught.value)
    assert "mallory" not in str(caught.value)


@pytest.mark.asyncio
async def test_route_resolution_fails_closed_when_family_is_ambiguous(managed_callbacks):
    callbacks, store, _factory, _artifacts = managed_callbacks
    second = store.create_connection(
        owner="alice",
        connection_id="openai-proxy",
        family_id="openai",
        adapter_id="openai-compatible",
        kind="proxy",
        billing_lane="custom",
        label="Proxy",
    )
    store.create_model_route(
        owner="alice",
        connection_id=second.id,
        provider_model_id="gpt-test",
        display_name="GPT Test",
    )
    with pytest.raises(ManagedProviderRouteError, match="one enabled connection"):
        await callbacks.resolve_route_context("openai/gpt-test")
    exact = await callbacks.resolve_route_context("openai-proxy/gpt-test")
    assert exact.connection_id == "openai-proxy"


@pytest.mark.asyncio
async def test_route_wire_carries_real_share_revision_and_omits_direct_owner_revision(managed_callbacks):
    callbacks, store, factory, artifacts = managed_callbacks
    grant = store.create_share_grant(
        owner="alice",
        recipient="bob",
        connection_id="openai-api",
        account_selector={"mode": "all_live_accounts"},
        model_selector={"mode": "explicit_models", "model_route_ids": ["route-gpt-test"]},
        grant_id="grant-revision-test",
    )
    recipient = ManagedProviderCallbacks(
        owner="bob",
        holder_id="worker-generation-bob",
        store=store,
        session_factory=factory,
        operation_journal=OperationJournalStore(factory),
        artifact_store=artifacts,
    )
    shared = await recipient.resolve_route_context(
        "openai-api/gpt-test", grant_id=grant.id
    )
    assert shared.grant_revision == grant.revision == 1
    assert shared.to_wire(root_operation_id="root-grant")["grantRevision"] == 1

    direct = await callbacks.resolve_route_context("openai-api/gpt-test")
    assert direct.grant_id is None
    assert direct.grant_revision is None
    assert "grantRevision" not in direct.to_wire(root_operation_id="root-direct")


@pytest.mark.asyncio
async def test_keyless_local_connection_binds_without_an_account_or_credential_lease(
    managed_callbacks,
):
    callbacks, store, _factory, _artifacts = managed_callbacks
    connection = store.create_connection(
        owner="alice",
        connection_id="ollama-local",
        family_id="ollama",
        adapter_id="ollama",
        kind="local_server",
        billing_lane="local",
        label="Local Ollama",
        normalized_url="http://127.0.0.1:11434",
    )
    store.create_model_route(
        owner="alice",
        connection_id=connection.id,
        model_route_id="route-qwen-local",
        provider_model_id="qwen-local",
        display_name="Qwen Local",
    )

    binding = await callbacks.dispatch(
        "_openclank/provider-store/v1/account/bind",
        {
            "rootOperationID": "root-local-1",
            "modelRouteID": "route-qwen-local",
            "scopeKind": "auxiliary_operation",
            "operationID": _admit_auxiliary(
                callbacks, root="root-local-1", connection=connection,
                route=store.get_model_route(owner="alice", model_route_id="route-qwen-local"),
            ),
            "connectionID": connection.id,
            "providerID": "ollama",
            "billingLane": "local",
            "modelID": "qwen-local",
        },
    )
    assert binding["credentialRequired"] is False
    assert binding["source"] == "keyless"
    assert "accountID" not in binding
    assert "credentialRevision" not in binding

    sticky = await callbacks.dispatch(
        "_openclank/provider-store/v1/account/bind",
        {
            "rootOperationID": "root-local-1",
            "modelRouteID": "route-qwen-local",
            "scopeKind": "auxiliary_operation",
            "operationID": _admit_auxiliary(
                callbacks, root="root-local-1", connection=connection,
                route=store.get_model_route(owner="alice", model_route_id="route-qwen-local"),
            ),
            "connectionID": connection.id,
            "providerID": "ollama",
            "billingLane": "local",
            "modelID": "qwen-local",
        },
    )
    assert sticky["bindingID"] == binding["bindingID"]


@pytest.mark.asyncio
async def test_nonlocal_connection_never_becomes_keyless(managed_callbacks):
    callbacks, store, _factory, _artifacts = managed_callbacks
    connection = store.create_connection(
        owner="alice",
        connection_id="uncredentialed-proxy",
        family_id="compatible",
        adapter_id="openai-compatible",
        kind="custom_gateway",
        billing_lane="custom",
        label="Uncredentialed Proxy",
    )
    store.create_model_route(
        owner="alice",
        connection_id=connection.id,
        model_route_id="route-proxy",
        provider_model_id="proxy-model",
        display_name="Proxy Model",
    )
    with pytest.raises(ManagedProviderCallbackError, match="no eligible account"):
        await callbacks.dispatch(
            "_openclank/provider-store/v1/account/bind",
            {
                "rootOperationID": "root-proxy-1",
                "modelRouteID": "route-proxy",
                "scopeKind": "auxiliary_operation",
                "operationID": _admit_auxiliary(
                    callbacks, root="root-proxy-1", connection=connection,
                    route=store.get_model_route(owner="alice", model_route_id="route-proxy"),
                ),
                "connectionID": connection.id,
                "providerID": "compatible",
                "billingLane": "custom",
                "modelID": "proxy-model",
            },
        )


def test_register_exposes_only_pinned_managed_callbacks(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks

    class FakeClient:
        def __init__(self):
            self.handlers = {}

        def register_callback(self, method, handler):
            self.handlers[method] = handler

    client = FakeClient()
    callbacks.register(client)
    assert tuple(client.handlers) == MANAGED_CALLBACK_METHODS


@pytest.mark.asyncio
async def test_operation_journal_begin_replay_and_cas_are_owner_bound(
    managed_callbacks,
):
    callbacks, _store, factory, artifacts = managed_callbacks
    request = {
        "action": "begin",
        "rootOperationID": "root-image-1",
        "operation": "image.generate",
        "idempotencyKey": "idempotency-key-image-0001",
        "request": {"promptHash": "a" * 64},
        "connectionID": "openai-api",
        "billingLane": "metered_api",
        "modelRouteID": "route-gpt-test",
    }
    begun = await callbacks.dispatch(
        "_openclank/operations/v1/journal/cas",
        request,
    )
    assert begun["state"] == "pending"
    assert begun["replayed"] is False
    replay = await callbacks.dispatch(
        "_openclank/operations/v1/journal/cas",
        request,
    )
    assert replay["operationID"] == begun["operationID"]
    assert replay["replayed"] is True

    updated = await callbacks.dispatch(
        "_openclank/operations/v1/journal/cas",
        {
            "action": "cas",
            "operationID": begun["operationID"],
            "expectedRevision": begun["revision"],
            "state": "running",
            "selectedAccountID": "account-a",
            "attempt": {"accountSlot": "A", "outcome": "started"},
        },
    )
    assert updated["selectedAccountID"] == "account-a"
    assert updated["attempts"] == [{"accountSlot": "A", "outcome": "started"}]
    assert updated["revision"] == begun["revision"] + 1

    other = ManagedProviderCallbacks(
        owner="bob",
        holder_id="worker-generation-bob",
        store=ProviderStore(factory),
        session_factory=factory,
        operation_journal=OperationJournalStore(factory),
        artifact_store=artifacts,
    )
    with pytest.raises(ManagedProviderCallbackError, match="not found"):
        await other.dispatch(
            "_openclank/operations/v1/journal/cas",
            {
                "action": "cas",
                "operationID": begun["operationID"],
                "expectedRevision": updated["revision"],
                "state": "complete",
            },
        )


@pytest.mark.asyncio
async def test_artifact_callbacks_hash_chunks_and_enforce_owner(managed_callbacks):
    callbacks, _store, factory, artifacts = managed_callbacks
    pieces = [b"managed ", b"artifact"]
    payload = b"".join(pieces)
    written = await callbacks.dispatch(
        "_openclank/operations/v1/artifact/write",
        {
            "action": "put",
            "mediaType": "text/plain",
            "contentSHA256": hashlib.sha256(payload).hexdigest(),
            "sizeBytes": len(payload),
            "chunks": [
                {
                    "index": index,
                    "dataBase64": base64.b64encode(piece).decode("ascii"),
                    "sha256": hashlib.sha256(piece).hexdigest(),
                }
                for index, piece in enumerate(pieces)
            ],
        },
    )
    assert written["contentSHA256"] == hashlib.sha256(payload).hexdigest()
    assert written["state"] == "staged"

    partial = await callbacks.dispatch(
        "_openclank/operations/v1/artifact/read",
        {"artifactID": written["artifactID"], "offset": 3, "limit": 7},
    )
    selected = payload[3:10]
    assert base64.b64decode(partial["dataBase64"]) == selected
    assert partial["chunkSHA256"] == hashlib.sha256(selected).hexdigest()
    assert partial["eof"] is False

    acknowledged = await callbacks.dispatch(
        "_openclank/operations/v1/artifact/write",
        {"action": "acknowledge", "artifactID": written["artifactID"]},
    )
    assert acknowledged["state"] == "acknowledged"

    other = ManagedProviderCallbacks(
        owner="bob",
        holder_id="worker-generation-bob",
        store=ProviderStore(factory),
        session_factory=factory,
        operation_journal=OperationJournalStore(factory),
        artifact_store=artifacts,
    )
    with pytest.raises(ManagedProviderCallbackError, match="not found"):
        await other.dispatch(
            "_openclank/operations/v1/artifact/read",
            {"artifactID": written["artifactID"], "offset": 0, "limit": 32},
        )

    with pytest.raises(ManagedProviderCallbackError, match="content hash"):
        await callbacks.dispatch(
            "_openclank/operations/v1/artifact/write",
            {
                "action": "put",
                "mediaType": "text/plain",
                "contentSHA256": hashlib.sha256(b"wrong").hexdigest(),
                "sizeBytes": len(payload),
                "chunks": [
                    {
                        "index": 0,
                        "dataBase64": base64.b64encode(payload).decode("ascii"),
                        "sha256": hashlib.sha256(payload).hexdigest(),
                    }
                ],
            },
        )


@pytest.mark.asyncio
async def test_local_executor_callback_is_injected_or_fails_closed(managed_callbacks):
    callbacks, store, factory, artifacts = managed_callbacks
    connection = store.create_connection(
        owner="alice",
        connection_id="local-executors",
        family_id="openclank-local",
        adapter_id="host-executor",
        kind="local_executor",
        billing_lane="local",
        label="Local Executors",
    )
    store.create_model_route(
        owner="alice",
        connection_id=connection.id,
        model_route_id="route-local-upscaler",
        provider_model_id="local-upscaler-v1",
        display_name="Local Upscaler",
        operations=["image.upscale"],
    )
    binding = await callbacks.dispatch(
        "_openclank/provider-store/v1/account/bind",
        {
            "rootOperationID": "root-local-upscale",
            "modelRouteID": "route-local-upscaler",
            "scopeKind": "auxiliary_operation",
            "operationID": _admit_auxiliary(
                callbacks, root="root-local-upscale", connection=connection,
                route=store.get_model_route(owner="alice", model_route_id="route-local-upscaler"),
                operation="image.upscale",
            ),
            "connectionID": connection.id,
            "providerID": "openclank-local",
            "billingLane": "local",
            "modelID": "local-upscaler-v1",
        },
    )
    assert binding["credentialRequired"] is False
    assert binding["source"] == "keyless"

    method = "_openclank/operations/v1/executor/invoke"
    request = {
        "executorID": "registered-upscaler",
        "operation": "image.upscale",
        "artifactIDs": [],
        "options": {"scale": 2},
    }
    with pytest.raises(ManagedProviderCallbackError, match="unavailable"):
        await callbacks.dispatch(method, request)

    broker = LocalExecutorBroker(artifacts)
    broker.register(
        executor_id="registered-upscaler",
        model_id="local-upscaler-v1",
        operations={"image.upscale"},
        handler=lambda operation, inputs, options: ExecutorOutput(
            data=f"{operation}:{options['scale']}:{len(inputs)}".encode(),
            media_type="text/plain",
        ),
    )
    injected = ManagedProviderCallbacks(
        owner="alice",
        holder_id="worker-generation-2",
        store=store,
        session_factory=factory,
        operation_journal=OperationJournalStore(factory),
        artifact_store=artifacts,
        executor_broker=broker,
    )
    result = await injected.dispatch(method, request)
    assert result["state"] == "staged"
    assert b"".join(
        artifacts.read_chunks(owner="alice", artifact_id=result["artifactID"])
    ) == b"image.upscale:2:0"


def test_managed_supervisor_does_not_seed_auth_file_or_provider_secret_fd(monkeypatch):
    import inspect

    from src.openclank.mimo_supervisor import MimoSupervisor, _mimo_child_environment

    for name in (
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "OPENCLANK_AUTH_CONTENT",
        "OPENCLANK_PROVIDER_AUTH_FD",
    ):
        monkeypatch.setenv(name, "must-not-cross-worker-boundary")
    spawn_source = inspect.getsource(MimoSupervisor._spawn_and_init)
    assert "OPENCLANK_PROVIDER_AUTH_FD" not in spawn_source
    assert "_reconcile_auth_store()" not in spawn_source
    assert "ManagedProviderCallbacks(" in spawn_source
    assert "artifact_store=artifact_store" in spawn_source
    assert "executor_broker=self._local_executor_broker" in spawn_source
    assert "self._managed_callbacks.register(self._client)" in spawn_source
    child_env = _mimo_child_environment()
    for name in (
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "OPENCLANK_AUTH_CONTENT",
        "OPENCLANK_PROVIDER_AUTH_FD",
    ):
        assert name not in child_env


def test_session_cwd_is_a_separate_engine_to_host_callback_family(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks

    class Client:
        def __init__(self):
            self.methods = []

        def register_callback(self, method, handler):
            self.methods.append((method, handler))

    client = Client()
    callbacks.register(client)
    names = {method for method, _handler in client.methods}
    assert "_openclank/session/v1/cwd/change" in SESSION_METHODS
    assert "_openclank/session/v1/cwd/change" not in names
    assert len(names) == len(client.methods)


@pytest.mark.asyncio
async def test_callback_journal_terminal_winner_is_first_writer(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks
    begin = await callbacks.dispatch(
        "_openclank/operations/v1/journal/cas",
        {
            "action": "begin", "rootOperationID": "callback-race",
            "operation": "web.search", "idempotencyKey": "callback-race-key-0001",
            "request": {"operation": "web.search", "input": {"query": "x"}, "routes": [], "artifactInputs": [], "options": {}},
            "connectionID": "openai-api", "billingLane": "metered_api", "modelRouteID": "route-gpt-test",
        },
    )
    complete = await callbacks.dispatch(
        "_openclank/operations/v1/journal/cas",
        {"action": "cas", "operationID": begin["operationID"], "expectedRevision": begin["revision"], "state": "complete", "commitReason": "provider_result"},
    )
    assert complete["state"] == "complete" and complete["committed"] is True
    with pytest.raises(ManagedProviderCallbackError):
        await callbacks.dispatch(
            "_openclank/operations/v1/journal/cas",
            {"action": "cas", "operationID": begin["operationID"], "expectedRevision": complete["revision"], "state": "cancelled"},
        )
    replay = await callbacks.dispatch(
        "_openclank/operations/v1/journal/cas",
        {
            "action": "begin", "rootOperationID": "callback-race",
            "operation": "web.search", "idempotencyKey": "callback-race-key-0001",
            "request": {"operation": "web.search", "input": {"query": "x"}, "routes": [], "artifactInputs": [], "options": {}},
            "connectionID": "openai-api", "billingLane": "metered_api", "modelRouteID": "route-gpt-test",
        },
    )
    assert replay["replayed"] is True and replay["state"] == "complete" and replay["revision"] == complete["revision"]


def _search_envelope(action="dispatch", **extra):
    options = {
        "executorID": "openclank.search.v1",
        "contractVersion": 1,
        "action": action,
        "claims": {
            "sessionID": "engine-a",
            "correlationID": "tool-search-1",
            "rootOperationID": "parent-root-1",
            "idempotencyKey": "search-idempotency-1",
        },
    }
    if action == "dispatch":
        options["input"] = {
            "query": "open clank",
            "count": 5,
            "intent": "web",
            "extraction": "text",
            "deadlineAt": (time.time() + 30) * 1000,
        }
    options.update(extra)
    return {
        "executorID": "openclank.search.v1",
        "operation": "web.search",
        "artifactIDs": [],
        "options": options,
    }


@pytest.mark.asyncio
async def test_search_callback_binds_context_and_replays_terminal(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks
    callbacks.set_search_context_resolver(
        lambda session, root: {
            "owner": "alice", "holderID": "worker-generation-1",
            "sessionID": session, "rootOperationID": root, "caller": "chat",
        }
    )
    calls = []

    async def delegate(**kwargs):
        calls.append(kwargs)
        if kwargs["action"] == "dispatch":
            return {
                "kind": "managed_request",
                "prepared": {"opaque": "host-only"},
                "preparedRequest": {"rootOperationID": kwargs["child_root_operation_id"],
                    "idempotencyKey": kwargs["child_idempotency_key"], "operation": "web.search",
                    "routes": [{"connectionID": "openai-api", "providerID": "openai", "billingLane": "metered_api",
                                "modelRouteID": "route-gpt-test", "modelID": "gpt-test"}],
                    "input": {"query": "open clank", "count": 5},
                    "artifactInputs": [], "options": {"deadlineMs": 30000}},
            }
        return {"kind": "finalized", "terminal": kwargs["terminal"]}

    callbacks.set_search_delegate(delegate)
    dispatched = await callbacks.dispatch(
        "_openclank/operations/v1/executor/invoke", _search_envelope()
    )
    assert dispatched["mediaType"] == "application/json"
    payload = json.loads(b"".join(callbacks._artifact_store.read_chunks(owner="alice", artifact_id=dispatched["artifactID"])))
    assert payload["kind"] == "managed_request" and "request" in payload and "preparedRequest" not in payload
    assert len(calls) == 1 and calls[0]["child_root_operation_id"] != "parent-root-1"
    handoff_id = next(iter(callbacks._search_handoffs))
    terminal = {
        "operationID": "search-operation-1", "rootOperationID": calls[0]["child_root_operation_id"],
        "operation": "web.search", "modelRouteID": "route-gpt-test", "connectionID": "openai-api",
        "billingLane": "metered_api", "state": "complete", "committed": True,
        "output": {"results": []}, "artifacts": [], "replayed": False,
    }
    finalized = await callbacks.dispatch(
        "_openclank/operations/v1/executor/invoke",
        _search_envelope("finalize", handoffID=handoff_id, terminal=terminal),
    )
    replayed = await callbacks.dispatch(
        "_openclank/operations/v1/executor/invoke",
        _search_envelope("finalize", handoffID=handoff_id, terminal=terminal),
    )
    assert finalized["mediaType"] == replayed["mediaType"] == "application/json"
    assert len(calls) == 2
    conflicting = {**terminal, "operationID": "different-operation"}
    with pytest.raises(ManagedProviderCallbackError, match="conflicting"):
        await callbacks.dispatch(
            "_openclank/operations/v1/executor/invoke",
            _search_envelope("finalize", handoffID=handoff_id, terminal=conflicting),
        )


@pytest.mark.asyncio
async def test_search_callback_rejects_foreign_generation_and_conflicting_terminal(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks
    callbacks.set_search_context_resolver(lambda _session, _root: {
        "owner": "alice", "holderID": "stale-generation", "sessionID": "engine-a",
        "rootOperationID": "parent-root-1", "caller": "chat",
    })
    callbacks.set_search_delegate(lambda **_kwargs: {"kind": "external_result", "response": {"status": "complete"}})
    with pytest.raises(ManagedProviderCallbackError, match="generation"):
        await callbacks.dispatch("_openclank/operations/v1/executor/invoke", _search_envelope())


@pytest.mark.asyncio
async def test_search_callback_expired_deadline_does_not_dispatch(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks
    callbacks.set_search_context_resolver(lambda session, root: {
        "owner": "alice", "holderID": "worker-generation-1", "sessionID": session,
        "rootOperationID": root, "caller": "chat",
    })
    calls = []
    callbacks.set_search_delegate(lambda **kwargs: calls.append(kwargs))
    request = _search_envelope()
    request["options"]["input"]["deadlineAt"] = (time.time() - 1) * 1000
    with pytest.raises(ManagedProviderCallbackError, match="deadline"):
        await callbacks.dispatch("_openclank/operations/v1/executor/invoke", request)
    assert calls == []


@pytest.mark.asyncio
async def test_search_callback_duplicate_dispatch_reserves_once(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks
    callbacks.set_search_context_resolver(lambda session, root: {
        "owner": "alice", "holderID": "worker-generation-1", "sessionID": session,
        "rootOperationID": root, "caller": "chat",
    })
    started = asyncio.Event()
    release = asyncio.Event()
    calls = []

    async def delegate(**kwargs):
        calls.append(kwargs)
        started.set()
        await release.wait()
        return {"kind": "external_result", "response": {
            "schema_version": 1, "query": "open clank", "caller": "chat", "mode": "results",
            "selected_provider": "brave", "actual_provider": "brave", "account_scope": "deployment-service",
            "account_id": "", "status": "complete", "sources": [{"url": "https://example.test/a", "title": "A", "snippet": "s"}],
            "total": 1, "cache": {"hit": False}, "elapsed_ms": 1, "warnings": [],
            "search_queries": [], "support_links": [], "web_search_usage": {},
        }}

    callbacks.set_search_delegate(delegate)
    original = _search_envelope()
    first = asyncio.create_task(callbacks.dispatch("_openclank/operations/v1/executor/invoke", original))
    await started.wait()
    duplicate = copy.deepcopy(original)
    # Retry carries the exact original normalized input, including deadline.
    second = asyncio.create_task(callbacks.dispatch("_openclank/operations/v1/executor/invoke", duplicate))
    await asyncio.sleep(0)
    release.set()
    first_result, second_result = await asyncio.gather(first, second)
    assert len(calls) == 1
    assert first_result["artifactID"] == second_result["artifactID"]
    payload = json.loads(b"".join(callbacks._artifact_store.read_chunks(owner="alice", artifact_id=first_result["artifactID"])))
    assert payload["kind"] == "external_result"
    assert payload["response"]["sources"][0]["url"] == "https://example.test/a"


@pytest.mark.asyncio
async def test_search_callback_cancel_receipt_cannot_be_overwritten(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks
    callbacks.set_search_context_resolver(lambda session, root: {
        "owner": "alice", "holderID": "worker-generation-1", "sessionID": session,
        "rootOperationID": root, "caller": "chat",
    })

    async def delegate(**kwargs):
        if kwargs["action"] == "dispatch":
            return {"kind": "managed_request", "prepared": {"opaque": True}, "preparedRequest": {
                "rootOperationID": kwargs["child_root_operation_id"], "idempotencyKey": kwargs["child_idempotency_key"],
                "operation": "web.search", "routes": [{"connectionID": "openai-api", "providerID": "openai", "billingLane": "metered_api", "modelRouteID": "route-gpt-test", "modelID": "gpt-test"}],
                "input": {"query": "open clank", "count": 5}, "artifactInputs": [], "options": {"deadlineMs": 30000},
            }}
        if kwargs["action"] == "cancel":
            return {"kind": "cancelled", "reason": "aborted"}
        raise AssertionError("finalize must not run after cancellation")

    callbacks.set_search_delegate(delegate)
    await callbacks.dispatch("_openclank/operations/v1/executor/invoke", _search_envelope())
    handoff_id = next(iter(callbacks._search_handoffs))
    cancel = await callbacks.dispatch("_openclank/operations/v1/executor/invoke", _search_envelope("cancel", handoffID=handoff_id, reason="aborted"))
    duplicate = await callbacks.dispatch("_openclank/operations/v1/executor/invoke", _search_envelope("cancel", handoffID=handoff_id, reason="aborted"))
    assert cancel["artifactID"] == duplicate["artifactID"]
    terminal = {
        "operationID": "search-operation-cancel-late", "rootOperationID": "search-child", "operation": "web.search",
        "modelRouteID": "route-gpt-test", "connectionID": "openai-api", "billingLane": "metered_api",
        "state": "complete", "committed": True, "output": {"results": []}, "artifacts": [], "replayed": False,
    }
    with pytest.raises(ManagedProviderCallbackError, match="conflicting"):
        await callbacks.dispatch("_openclank/operations/v1/executor/invoke", _search_envelope("finalize", handoffID=handoff_id, terminal=terminal))


@pytest.mark.asyncio
async def test_search_callback_delegate_failure_is_tombstoned(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks
    callbacks.set_search_context_resolver(lambda session, root: {
        "owner": "alice", "holderID": "worker-generation-1", "sessionID": session,
        "rootOperationID": root, "caller": "chat",
    })
    calls = []

    async def delegate(**_kwargs):
        calls.append(True)
        raise RuntimeError("synthetic host failure")

    callbacks.set_search_delegate(delegate)
    request = _search_envelope()
    with pytest.raises(ManagedProviderCallbackError):
        await callbacks.dispatch("_openclank/operations/v1/executor/invoke", request)
    with pytest.raises(ManagedProviderCallbackError):
        await callbacks.dispatch("_openclank/operations/v1/executor/invoke", copy.deepcopy(request))
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_search_callback_uses_real_service_for_external_and_managed_routes(
    managed_callbacks, monkeypatch
):
    callbacks, store, factory, artifacts = managed_callbacks
    callbacks.set_search_context_resolver(lambda session, root: {
        "owner": "alice", "holderID": "worker-generation-1", "sessionID": session,
        "rootOperationID": root, "caller": "chat",
    })
    from services.search import service as search_service

    monkeypatch.setattr(search_service, "_get_search_settings", lambda: {
        "search_provider": "brave", "brave_api_key": "fixture-key", "search_result_count": 5,
    })
    monkeypatch.setattr(search_service, "_call_provider", lambda *_args: [{
        "url": "https://example.test/brave", "title": "Brave fixture", "snippet": "ok",
    }])
    callbacks.set_search_delegate(_managed_search_delegate)
    external = await callbacks.dispatch(
        "_openclank/operations/v1/executor/invoke", _search_envelope()
    )
    external_payload = json.loads(b"".join(callbacks._artifact_store.read_chunks(
        owner="alice", artifact_id=external["artifactID"]
    )))
    assert external_payload["kind"] == "external_result"
    assert external_payload["response"]["sources"][0]["url"] == "https://example.test/brave"

    connection = store.create_connection(
        owner="alice", connection_id="mimo-search", family_id="xiaomi",
        adapter_id="xiaomi-managed", kind="official", billing_lane="subscription",
        label="MiMo Search",
    )
    route = store.create_model_route(
        owner="alice", connection_id=connection.id, model_route_id="route-mimo-search",
        provider_model_id="mimo-v2.6-flash", display_name="MiMo Search",
        operations=("web.search",),
    )
    store.put_route_binding(owner="alice", purpose="search", model_route_ids=(route.id,), expected_revision=0)
    router = ManagedOperationRouter(session_factory=factory, artifact_store=artifacts)
    from src.openclank import operation_router
    monkeypatch.setattr(operation_router, "get_operation_router", lambda: router)
    managed_request = copy.deepcopy(_search_envelope())
    managed_request["options"]["claims"].update({
        "correlationID": "tool-search-mimo", "idempotencyKey": "search-idempotency-mimo",
    })
    managed_request["options"]["input"]["query"] = "managed MiMo"
    monkeypatch.setattr(search_service, "_get_search_settings", lambda: {
        "search_provider": "mimo", "search_result_count": 5,
    })
    managed = await callbacks.dispatch(
        "_openclank/operations/v1/executor/invoke", managed_request
    )
    managed_payload = json.loads(b"".join(callbacks._artifact_store.read_chunks(
        owner="alice", artifact_id=managed["artifactID"]
    )))
    assert managed_payload["kind"] == "managed_request"
    assert managed_payload["request"]["operation"] == "web.search"
    assert managed_payload["request"]["routes"][0]["modelRouteID"] == route.id


@pytest.mark.asyncio
async def test_search_callback_expiry_retires_identity_and_reuses_capacity(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks
    callbacks._max_search_handoffs = 1
    callbacks.set_search_context_resolver(lambda session, root: {
        "owner": "alice", "holderID": "worker-generation-1", "sessionID": session,
        "rootOperationID": root, "caller": "chat",
    })
    calls = []

    async def delegate(**kwargs):
        calls.append(kwargs)
        return {"kind": "external_result", "response": {
            "schema_version": 1, "query": "open clank", "caller": "chat", "mode": "results",
            "selected_provider": "brave", "actual_provider": "brave", "account_scope": "deployment-service",
            "account_id": "", "status": "complete", "sources": [{"url": "https://example.test/a", "title": "A", "snippet": "s"}],
            "total": 1, "cache": {"hit": False}, "elapsed_ms": 1, "warnings": [],
            "search_queries": [], "support_links": [], "web_search_usage": {},
        }}

    callbacks.set_search_delegate(delegate)
    first = await callbacks.dispatch("_openclank/operations/v1/executor/invoke", _search_envelope())
    handoff_id = next(iter(callbacks._search_handoffs))
    callbacks._expire_search_handoff(handoff_id)
    with pytest.raises(ManagedProviderCallbackError, match="expired"):
        await callbacks.dispatch("_openclank/operations/v1/executor/invoke", _search_envelope())
    callbacks.retire_search_turn("engine-a", "parent-root-1")
    assert callbacks._search_dispatch_turns == {}
    second_request = _search_envelope()
    second_request["options"]["claims"].update({
        "correlationID": "tool-search-2", "idempotencyKey": "search-idempotency-2",
    })
    second = await callbacks.dispatch("_openclank/operations/v1/executor/invoke", second_request)
    assert first["artifactID"] and second["artifactID"]
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_search_callback_cancel_aborts_slow_external_delegate(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks
    callbacks.set_search_context_resolver(lambda session, root: {
        "owner": "alice", "holderID": "worker-generation-1", "sessionID": session,
        "rootOperationID": root, "caller": "chat",
    })
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def delegate(**kwargs):
        if kwargs["action"] == "dispatch":
            started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                cancelled.set()
                raise
        return {"kind": "cancelled", "reason": "aborted"}

    callbacks.set_search_delegate(delegate)
    request = _search_envelope()
    dispatch = asyncio.create_task(callbacks.dispatch(
        "_openclank/operations/v1/executor/invoke", request
    ))
    await started.wait()
    cancel = await callbacks.dispatch(
        "_openclank/operations/v1/executor/invoke",
        _search_envelope("cancel", reason="aborted"),
    )
    completed = await dispatch
    assert cancelled.is_set()
    assert cancel["artifactID"] == completed["artifactID"]


@pytest.mark.asyncio
async def test_search_callback_outer_cancellation_aborts_delegate_without_hanging(managed_callbacks):
    callbacks, _store, _factory, _artifacts = managed_callbacks
    callbacks.set_search_context_resolver(lambda session, root: {
        "owner": "alice", "holderID": "worker-generation-1", "sessionID": session,
        "rootOperationID": root, "caller": "chat",
    })
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def delegate(**kwargs):
        if kwargs["action"] == "dispatch":
            started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                cancelled.set()
                raise
        raise AssertionError("outer cancellation must not invoke host cancel")

    callbacks.set_search_delegate(delegate)
    dispatch = asyncio.create_task(callbacks.dispatch(
        "_openclank/operations/v1/executor/invoke", _search_envelope()
    ))
    await started.wait()
    dispatch.cancel()
    with pytest.raises(asyncio.CancelledError):
        await dispatch
    assert cancelled.is_set()


@pytest.mark.asyncio
@pytest.mark.parametrize("family,adapter,keyed", [
    ("ollama", "ollama", False), ("openai-compatible", "openai-chat", True),
])
async def test_native_local_chat_rechecks_owner_binding(managed_callbacks, monkeypatch, family, adapter, keyed):
    from src.openclank import mimo_projection
    from src.openclank.driver_credential_callback import CredentialCallbackRequest
    from src.openclank.native_managed_provider import NativeManagedProvider

    existing, store, factory, artifacts = managed_callbacks
    monkeypatch.setattr(mimo_projection.core_database, "SessionLocal", factory)
    callbacks = ManagedProviderCallbacks(owner=existing.owner, holder_id="pwg_" + "d" * 32,
        store=store, session_factory=factory, artifact_store=artifacts)
    runtime = NativeManagedProvider(owner=callbacks.owner, subject_id="subject", callbacks=callbacks)
    endpoint = "http://127.0.0.1:11434/v1"
    connection = store.create_connection(owner=existing.owner, family_id=family, adapter_id=adapter,
        kind="local_server", billing_lane="local", normalized_url=endpoint, label="Local")
    route = store.create_model_route(owner=existing.owner, connection_id=connection.id,
        provider_model_id="local-model", capabilities={"limit": {"context": 4096, "output": 512}} if keyed else {})
    if keyed:
        account = store.create_account(owner=existing.owner, connection_id=connection.id,
            auth_method="api_key", auth_class="local", label="Local", credentials={"type": "api", "key": "fixture"})
        store.set_entitlement(owner=existing.owner, account_id=account.id, model_route_id=route.id, eligible=True)
    try:
        turn = await runtime.prepare(session_id="chat", engine_session_id="engine",
            root_operation_id="root-local", execution_revision=1, runtime_model=f"{connection.id}/local-model", live=lambda: True)
        projection = turn.to_wire()
        assert projection["endpoint"] == endpoint and projection["billing_lane"] == "local"
        assert ("account_id" in projection) == keyed
        request = CredentialCallbackRequest(request_id="a" * 32, lease_id=turn.ingress_id, owner_subject_id="subject",
            runtime_id="runtime", runtime_epoch="b" * 32, runtime_generation=1, driver_pid=1, driver_start_token="test",
            operation="provider.http", request_sha256="c" * 64, ingress_sha256=turn.wire_sha256())
        assert (await runtime.redeem(request)).credentials == ({"type": "api", "key": "fixture"} if keyed else {"type": "keyless"})
        await runtime.commit(turn)
        with pytest.raises(ManagedProviderCallbackError):
            await runtime.redeem(request)
    finally:
        await runtime.close()
