"""Active chat and picker routes use only normalized provider authority."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import routes.chat_routes as chat_routes
from routes.provider_v1_routes import setup_provider_v1_routes
import routes.session_routes as session_routes
import src.openclank.chat_routing as normalized
import core.database as core_database
import core.session_manager as session_manager_module
from core.models import ChatMessage
from core.provider_models import (
    ProviderAccount,
    ProviderAccountEntitlement,
    ProviderBase,
    ProviderShareGrant,
)
from core.session_manager import SessionManager
from routes.chat_helpers import add_user_message
from src.openclank.acp_bridge import _message_root_operation_id, _turn_source_id
from src.openclank.provider_store import ProviderStore


@pytest.fixture()
def provider_topology(monkeypatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    ProviderBase.metadata.create_all(bind=engine)
    factory = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    store = ProviderStore(factory)

    own_connection = store.create_connection(
        owner="alice",
        connection_id="pcn_alice_api",
        family_id="openai",
        adapter_id="openai-responses",
        kind="official",
        billing_lane="metered_api",
        label="Alice API",
        normalized_url="https://api.example.test/v1?never-project=this",
        settings={"safe": True},
    )
    own_route = store.create_model_route(
        owner="alice",
        connection_id=own_connection.id,
        model_route_id="pmr_alice_chat",
        provider_model_id="gpt-test",
        display_name="GPT Test",
        operations=("chat.stream", "chat.complete"),
        capabilities={"tools": True},
    )

    source_connection = store.create_connection(
        owner="carol",
        connection_id="pcn_carol_subscription",
        family_id="openai",
        adapter_id="openai-responses",
        kind="subscription",
        billing_lane="subscription",
        label="Private source label",
        normalized_url="https://private-source.example.test/v1",
    )
    shared_route = store.create_model_route(
        owner="carol",
        connection_id=source_connection.id,
        model_route_id="pmr_carol_chat",
        provider_model_id="shared-gpt",
        display_name="Shared GPT",
        operations=("chat.stream", "chat.complete"),
        capabilities={"tools": False, "reasoning": True, "reasoning_effort": ["low", "none", "0"]},
    )
    grant = store.create_share_grant(
        owner="carol",
        recipient="alice",
        connection_id=source_connection.id,
        label="Team subscription",
        account_selector={"mode": "all_live_accounts"},
        model_selector={
            "mode": "explicit_models",
            "model_route_ids": [shared_route.id],
        },
        disclosure_fields=[],
        grant_id="psg_team",
    )
    with factory() as db:
        db.add_all(
            [
                ProviderAccount(
                    id="pac_alice_fixture",
                    connection_id=own_connection.id,
                    owner="alice",
                    label="Alice fixture account",
                    auth_method="api_key",
                    auth_class="metered",
                    sort_order=0,
                    enabled=True,
                    credential_envelope="fixture-envelope",
                    credential_fingerprint="a" * 64,
                    credential_version=1,
                    safe_identity={},
                ),
                ProviderAccount(
                    id="pac_carol_fixture",
                    connection_id=source_connection.id,
                    owner="carol",
                    label="Carol fixture account",
                    auth_method="oauth",
                    auth_class="subscription",
                    sort_order=0,
                    enabled=True,
                    credential_envelope="fixture-envelope",
                    credential_fingerprint="b" * 64,
                    credential_version=1,
                    safe_identity={},
                ),
            ]
        )
        db.add_all(
            [
                ProviderAccountEntitlement(
                    account_id="pac_alice_fixture",
                    model_route_id=own_route.id,
                    eligible=True,
                    evidence={"authority": "managed-engine", "fixture": True},
                ),
                ProviderAccountEntitlement(
                    account_id="pac_carol_fixture",
                    model_route_id=shared_route.id,
                    eligible=True,
                    evidence={"authority": "managed-engine", "fixture": True},
                ),
            ]
        )
        db.commit()
    # Simulate an active pre-simplification row that never received explicit
    # recipient acceptance.  Active legacy grants must project immediately.
    with factory() as db:
        db.query(ProviderShareGrant).filter(
            ProviderShareGrant.id == grant.id,
        ).update({ProviderShareGrant.accepted_revision: None})
        db.commit()
    grant = store.get_share_grant(owner="carol", grant_id=grant.id)
    assert grant.accepted_revision is None

    monkeypatch.setattr(normalized, "ProviderStore", lambda: store)
    monkeypatch.setattr(normalized, "SessionLocal", factory)
    yield SimpleNamespace(
        store=store,
        own_connection=own_connection,
        own_route=own_route,
        shared_connection=source_connection,
        shared_route=shared_route,
        grant_id=grant.id,
    )
    engine.dispose()


def _endpoint(router, path: str, method: str = "GET"):
    pending = list(reversed(router.routes))
    while pending:
        route = pending.pop(0)
        if getattr(route, "path", None) == path and method in route.methods:
            return route.endpoint
        included = getattr(route, "original_router", None)
        if included is not None:
            pending[:0] = reversed(included.routes)
    raise LookupError(f"No {method} route for {path}")


def _request(owner: str = "alice"):
    return SimpleNamespace(
        state=SimpleNamespace(current_user=owner, api_token=False, authenticated=True),
        app=SimpleNamespace(
            state=SimpleNamespace(
                auth_manager=SimpleNamespace(
                    is_configured=True,
                    users={owner: {}},
                    get_privileges=lambda _owner: {"block_all_models": False},
                    is_admin=lambda _owner: False,
                ),
                mimo_supervisor=None,
            ),
        ),
    )


@pytest.mark.parametrize(
    ("declared", "expected"),
    [({}, None), ({"tool_call": True}, True), ({"tool_call": False}, False), ({"tool_call": "true"}, None)],
)
def test_local_model_tool_capability_matches_native_admission(provider_topology, declared, expected):
    from src.openclank.native_managed_provider import supports_foreground_route

    store = provider_topology.store
    connection = store.create_connection(
        owner="alice", connection_id="pcn_local_test", family_id="openai-compatible",
        adapter_id="openai-chat", kind="local", billing_lane="local", label="Local",
        normalized_url="http://127.0.0.1:1234/v1",
    )
    model = store.create_model_route(
        owner="alice", connection_id=connection.id, model_route_id="pmr_local_test",
        provider_model_id="local-model", display_name="Local model", operations=("chat.stream",),
        capabilities=declared,
    )
    session = SimpleNamespace(owner="alice", endpoint_id=connection.id, model=model.provider_model_id)
    target = chat_routes._resolved_session_target(session, lifecycle="persistent")
    route = normalized.resolve_chat_route(owner="alice", model_route_id=model.id)
    assert target.capabilities["tools"] is expected
    assert supports_foreground_route(route)
    assert supports_foreground_route(route, tools=True) is (expected is True)


def test_exact_own_and_shared_routes_resolve_to_connection_qualified_runtime_ids(
    provider_topology,
):
    own = normalized.resolve_chat_route(
        owner="alice",
        endpoint_id=provider_topology.own_connection.id,
        model_id=provider_topology.own_route.provider_model_id,
    )
    assert own.model_route_id == provider_topology.own_route.id
    assert own.runtime_model == "pcn_alice_api/gpt-test"
    assert own.provider_grant_id is None

    shared = normalized.resolve_chat_route(
        owner="alice",
        endpoint_id=f"share:{provider_topology.grant_id}",
        model_id=provider_topology.shared_route.provider_model_id,
    )
    assert shared.runtime_model == "pcn_carol_subscription/shared-gpt"
    assert shared.provider_grant_id == provider_topology.grant_id
    assert shared.disclosed_owner == "carol"

    # Pre-app migration removes legacy endpoint selectors. A canonical shared
    # session can still recover the one active grant from its stable route.
    migrated = normalized.resolve_chat_route(
        owner="alice",
        model_route_id=provider_topology.shared_route.id,
        model_id=provider_topology.shared_route.provider_model_id,
    )
    assert migrated.provider_grant_id == provider_topology.grant_id


def test_api_models_is_secret_free_normalized_projection(provider_topology):
    router = setup_provider_v1_routes(provider_topology.store, object())
    result = asyncio.run(_endpoint(router, "/api/models")(_request()))

    by_endpoint = {item["endpoint_id"]: item for item in result["items"]}
    assert set(by_endpoint) == {
        "pcn_alice_api",
        f"share:{provider_topology.grant_id}",
    }
    own = by_endpoint["pcn_alice_api"]
    assert own["url"] == normalized.MANAGED_ENGINE_PUBLIC_URL
    assert own["models"] == ["gpt-test"]
    assert own["catalog"][0]["provider_model_route_id"] == "pmr_alice_chat"
    assert own["catalog"][0]["option_route_id"] == provider_topology.own_route.id
    shared = by_endpoint[f"share:{provider_topology.grant_id}"]
    assert shared["shared"] is True
    assert shared["endpoint_name"] == "Team subscription · shared by carol"
    assert shared["endpoint_kind"] == "shared"
    assert shared["shared_by"] == "carol"
    assert shared["billing_lane"] == shared["category"] == "subscription"
    assert own["billing_lane"] == "metered_api"
    assert own["category"] == "api"
    assert "family_id" not in shared
    assert "provider_model_route_id" not in shared["catalog"][0]
    shared_option_route_id = shared["catalog"][0]["option_route_id"]
    assert shared_option_route_id.startswith("pmro_")
    assert provider_topology.shared_route.id not in shared_option_route_id
    assert shared["catalog"][0]["catalog_revision"] == provider_topology.shared_route.catalog_revision
    assert shared["catalog"][0]["capabilities"]["request_options"][0]["values"] == ["low", "none", "0"]

    wire = json.dumps(result, sort_keys=True)
    assert "private-source.example.test" not in wire
    assert "Private source label" not in wire
    assert provider_topology.shared_connection.id not in wire
    assert provider_topology.shared_route.id not in wire
    assert shared_option_route_id in wire
    assert "credential" not in wire.casefold()
    assert "mimo:" not in wire
    assert "ody-" not in wire

    restricted = _request()
    restricted.app.state.auth_manager.get_privileges = lambda _owner: {
        "allowed_models_restricted": True,
        "allowed_models": [provider_topology.shared_route.id],
    }
    restricted_result = asyncio.run(_endpoint(router, "/api/models")(restricted))
    assert [item["endpoint_id"] for item in restricted_result["items"]] == [
        f"share:{provider_topology.grant_id}"
    ]
    assert provider_topology.shared_route.id not in json.dumps(restricted_result)


def test_revoked_share_leaves_catalog_and_cannot_resolve(provider_topology):
    grant = provider_topology.store.get_share_grant(
        owner="carol",
        grant_id=provider_topology.grant_id,
    )
    provider_topology.store.revoke_share_grant(
        owner="carol",
        grant_id=grant.id,
        expected_revision=grant.revision,
    )

    own, shared = normalized.list_chat_routes(
        "alice",
        provider_store=provider_topology.store,
    )
    assert [route.model_route_id for route in own] == [provider_topology.own_route.id]
    assert shared == []
    with pytest.raises(normalized.ChatRouteUnavailable):
        normalized.resolve_chat_route(
            owner="alice",
            endpoint_id=f"share:{provider_topology.grant_id}",
            model_id=provider_topology.shared_route.provider_model_id,
            provider_store=provider_topology.store,
        )


def test_default_chat_uses_normalized_route_binding(provider_topology):
    provider_topology.store.put_route_binding(
        owner="alice",
        purpose="chat",
        model_route_ids=[provider_topology.own_route.id],
        expected_revision=0,
    )
    router = setup_provider_v1_routes(provider_topology.store, object())

    result = _endpoint(router, "/api/default-chat")(_request())

    assert result == {
        "endpoint_id": provider_topology.own_connection.id,
        "endpoint_url": normalized.MANAGED_ENGINE_PUBLIC_URL,
        "model": provider_topology.own_route.provider_model_id,
    }


def test_session_target_and_reconciliation_preserve_route_and_grant(
    monkeypatch,
    provider_topology,
):
    sess = SimpleNamespace(
        id="session-1",
        owner="alice",
        model="old-model",
        endpoint_url="https://legacy.invalid/v1",
        endpoint_id="legacy-endpoint",
        provider_model_route_id=None,
        headers={"Authorization": "must-be-erased"},
    )
    persisted = SimpleNamespace(
        model=sess.model,
        endpoint_url=sess.endpoint_url,
        endpoint_id=sess.endpoint_id,
        provider_model_route_id=None,
        headers=dict(sess.headers),
        updated_at=None,
    )

    class Query:
        def filter(self, *_args):
            return self

        def first(self):
            return persisted

    class Db:
        def query(self, _model):
            return Query()

        def commit(self):
            pass

        def close(self):
            pass

    monkeypatch.setattr(chat_routes, "SessionLocal", Db)
    changed = chat_routes._reconcile_selected_route_from_request(
        _request(),
        sess,
        sess.id,
        {
            "selected_model": "shared-gpt",
            "selected_endpoint_id": f"share:{provider_topology.grant_id}",
            "selected_endpoint_url": normalized.MANAGED_ENGINE_PUBLIC_URL,
        },
        owner="alice",
    )
    assert changed is True
    assert persisted.provider_model_route_id == provider_topology.shared_route.id
    assert persisted.headers == {}
    assert sess.provider_grant_id == provider_topology.grant_id

    target = chat_routes._resolved_session_target(sess, lifecycle="persistent")
    assert target.transport == "acp"
    assert target.model_id == "pcn_carol_subscription/shared-gpt"
    assert target.endpoint_id == target.provider_id == "pcn_carol_subscription"
    assert target.headers == {}


@pytest.mark.parametrize("posted", [
    {},
    {"selected_model": "gpt-test"},
    {"selected_endpoint_id": "pcn_alice_api"},
    {"selected_model_route_id": "pmr_alice_chat"},
    {"selected_model": "gpt-test", "selected_endpoint_id": "pcn_alice_api"},
])
def test_ordinary_send_and_matching_partial_keep_stable_route(monkeypatch, provider_topology, posted):
    sess = SimpleNamespace(owner="alice", model="gpt-test", endpoint_id="pcn_alice_api",
        provider_model_route_id="pmr_alice_chat", endpoint_url=normalized.MANAGED_ENGINE_PUBLIC_URL, headers={})
    before = vars(sess).copy()
    monkeypatch.setattr(chat_routes, "SessionLocal", lambda: pytest.fail("continuation must not write"))
    assert chat_routes._reconcile_selected_route_from_request(_request(), sess, "chat", posted, owner="alice") is False
    assert all(getattr(sess, key) == value for key, value in before.items())


@pytest.mark.parametrize("posted", [
    {"selected_model": "other-model"},
    {"selected_endpoint_id": "pcn_other"},
    {"selected_model_route_id": "pmr_other"},
    {"selected_endpoint_url": "https://untrusted.test"},
])
def test_incomplete_conflicting_selection_never_guesses(monkeypatch, provider_topology, posted):
    sess = SimpleNamespace(owner="alice", model="gpt-test", endpoint_id="pcn_alice_api",
        provider_model_route_id="pmr_alice_chat", endpoint_url=normalized.MANAGED_ENGINE_PUBLIC_URL, headers={})
    before = vars(sess).copy()
    monkeypatch.setattr(chat_routes, "SessionLocal", lambda: pytest.fail("rejected selection must not write"))
    with pytest.raises(HTTPException) as error:
        chat_routes._reconcile_selected_route_from_request(_request(), sess, "chat", posted, owner="alice")
    assert error.value.status_code == 400
    assert error.value.detail["code"] in {"selection_incomplete", "selection_invalid"}
    assert vars(sess) == before


@pytest.mark.parametrize("failure", ["deleted", "forbidden", "revoked"])
def test_partial_continuation_reauthorizes_route(provider_topology, failure):
    shared = failure == "revoked"
    sess = SimpleNamespace(owner="alice", model="shared-gpt" if shared else "gpt-test",
        endpoint_id=f"share:{provider_topology.grant_id}" if shared else "pcn_alice_api",
        provider_model_route_id="pmr_carol_chat" if shared else "pmr_alice_chat",
        endpoint_url=normalized.MANAGED_ENGINE_PUBLIC_URL, headers={})
    if failure == "deleted":
        from core.provider_models import ProviderModelRoute
        with normalized.SessionLocal() as db:
            db.query(ProviderModelRoute).filter(ProviderModelRoute.id == "pmr_alice_chat").delete()
            db.commit()
    elif failure == "revoked":
        grant = provider_topology.store.get_share_grant(owner="carol", grant_id=provider_topology.grant_id)
        provider_topology.store.revoke_share_grant(owner="carol", grant_id=provider_topology.grant_id, expected_revision=grant.revision)
    with pytest.raises(HTTPException) as error:
        chat_routes._reconcile_selected_route_from_request(_request(), sess, "chat",
            {"selected_model": sess.model}, owner="bob" if failure == "forbidden" else "alice")
    assert error.value.status_code == 400
    assert error.value.detail["code"] == "selection_invalid"


def test_replacement_persistence_failure_does_not_publish(monkeypatch, provider_topology):
    sess = SimpleNamespace(owner="alice", model="gpt-test", endpoint_id="pcn_alice_api",
        provider_model_route_id="pmr_alice_chat", endpoint_url=normalized.MANAGED_ENGINE_PUBLIC_URL, headers={})
    before = vars(sess).copy()
    class Db:
        def query(self, *_args): return self
        def filter(self, *_args): return self
        def first(self): return SimpleNamespace()
        def commit(self): raise RuntimeError("synthetic persistence failure")
        def close(self): pass
    monkeypatch.setattr(chat_routes, "SessionLocal", Db)
    with pytest.raises(RuntimeError, match="persistence failure"):
        chat_routes._reconcile_selected_route_from_request(_request(), sess, "chat", {
            "selected_model": "shared-gpt", "selected_endpoint_id": f"share:{provider_topology.grant_id}",
        }, owner="alice")
    assert vars(sess) == before


@pytest.mark.parametrize("ephemeral", [True, False])
def test_route_replacement_on_owned_incognito_ghost_or_deleted_persistent_chat(monkeypatch, provider_topology, ephemeral):
    sess = SimpleNamespace(owner="alice", incognito=ephemeral, model="gpt-test", endpoint_id="pcn_alice_api",
        provider_model_route_id="pmr_alice_chat", endpoint_url=normalized.MANAGED_ENGINE_PUBLIC_URL, headers={})
    request = _request()
    request.app.state.session_manager = SimpleNamespace(sessions={"chat": sess})
    class Db:
        def query(self, *_args): return self
        def filter(self, *_args): return self
        def first(self): return None
        def close(self): pass
    monkeypatch.setattr(chat_routes, "SessionLocal", Db)
    def replace():
        return chat_routes._reconcile_selected_route_from_request(request, sess, "chat", {
            "selected_model": "shared-gpt", "selected_endpoint_id": f"share:{provider_topology.grant_id}",
        }, owner="alice")
    if ephemeral:
        assert replace() is True
        assert sess.provider_model_route_id == "pmr_carol_chat"
    else:
        with pytest.raises(HTTPException) as error:
            replace()
        assert error.value.status_code == 404
        assert sess.provider_model_route_id == "pmr_alice_chat"


def test_root_operation_identity_is_persisted_and_forwarded():
    captured = []
    sess = SimpleNamespace(add_message=captured.append)
    handler = SimpleNamespace(update_session_name_if_needed=lambda *_args: None)
    preprocessed = SimpleNamespace(
        attachment_meta=[],
        user_content="hello",
        text_for_context="hello",
    )
    root_id = "root_0123456789abcdef0123456789abcdef"

    add_user_message(
        sess,
        handler,
        preprocessed,
        root_operation_id=root_id,
    )
    messages = [{
        "role": captured[0].role,
        "content": captured[0].content,
        "metadata": captured[0].metadata,
    }]
    envelope = chat_routes._turn_envelope(
        session_id="session-1",
        owner="alice",
        workspace="/tmp/workspace",
        authority_workspace_id="workspace-a",
        model="gpt-test",
        mode="agent",
        incognito=False,
        root_operation_id=root_id,
        provider_grant_id="psg_team",
    )

    assert captured[0].metadata["root_operation_id"] == root_id
    assert captured[0].persistence_id == root_id
    assert _message_root_operation_id(messages) == root_id
    assert _turn_source_id(messages) == root_id
    assert envelope["root_operation_id"] == root_id
    assert envelope["provider_grant_id"] == "psg_team"
    assert envelope["workspace"] == "/tmp/workspace"
    assert envelope["authority_workspace_id"] == "workspace-a"


def test_browser_marker_is_optional_scoped_and_never_a_root():
    marker = "12345678-1234-4234-8234-123456789abc"
    request = SimpleNamespace(state=SimpleNamespace(authenticated=True), headers={})
    assert chat_routes._browser_turn_marker(request) is None
    request.headers["X-Client-Turn-ID"] = "root_abcdef0123456789abcdef0123456789"
    with pytest.raises(HTTPException) as invalid:
        chat_routes._browser_turn_marker(request)
    assert invalid.value.status_code == 400
    request.headers["X-Client-Turn-ID"] = marker
    assert chat_routes._browser_turn_marker(request) == marker
    request.state.api_token = True
    with pytest.raises(HTTPException) as forbidden:
        chat_routes._browser_turn_marker(request)
    assert forbidden.value.status_code == 403
    request.state.api_token = False
    request.state.internal_tool_authenticated = True
    with pytest.raises(HTTPException) as internal:
        chat_routes._browser_turn_marker(request)
    assert internal.value.status_code == 403

    captured = []
    root = "root_abcdef0123456789abcdef0123456789"
    add_user_message(
        SimpleNamespace(add_message=captured.append),
        SimpleNamespace(update_session_name_if_needed=lambda *_: None),
        SimpleNamespace(attachment_meta=[], user_content="same text", text_for_context="same text"),
        root_operation_id=root, client_turn_id=marker,
    )
    assert captured[0].persistence_id == root
    assert captured[0].metadata == {"root_operation_id": root, "client_turn_id": marker}


@pytest.mark.asyncio
async def test_correlated_turn_recovery_is_scoped_to_message_and_run(monkeypatch):
    marker = "12345678-1234-4234-8234-123456789abc"
    other_marker = "12345678-1234-4234-8234-123456789abd"
    root = "root_abcdef0123456789abcdef0123456789"
    engine = create_engine("sqlite://")
    core_database.Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine)
    monkeypatch.setattr(chat_routes, "SessionLocal", factory)
    with factory() as db:
        for sid, owner in (("one", "alice"), ("two", "alice"), ("three", "bob")):
            db.add(core_database.Session(id=sid, name=sid, owner=owner,
                                         endpoint_url=normalized.MANAGED_ENGINE_PUBLIC_URL, model="test"))
        db.flush()
        for row_id, metadata in ((root, {"client_turn_id": marker, "root_operation_id": root}),
                                 ("import-copy", {"client_turn_id": other_marker, "root_operation_id": root}),
                                 ("old", {})):
            db.add(core_database.ChatMessage(id=row_id, session_id="one", role="user", content="same text",
                                             meta_data=json.dumps(metadata)))
        db.commit()

    status = chat_routes._correlated_turn_status
    for sid, owner, lookup in (("two", "alice", marker), ("three", "bob", marker),
                               ("one", "bob", marker), ("one", "alice", other_marker)):
        with pytest.raises(HTTPException) as absent:
            status(sid, owner, lookup)
        assert absent.value.status_code == 404
    saved = {"status": "saved", "client_turn_id": marker, "message_id": root}
    assert status("one", "alice", marker) == saved

    release = asyncio.Event()
    async def stream():
        await release.wait()
        yield "data: [DONE]\n\n"

    run = chat_routes.agent_runs.start("one", stream(), owner="alice", client_turn_id=marker)
    try:
        assert status("one", "alice", marker) == {"status": "streaming", "run_id": run.run_id, "client_turn_id": marker}
        release.set()
        await run.task
        assert status("one", "alice", marker)["status"] == "done"
        replacement = chat_routes.agent_runs.start("one", stream(), owner="alice", client_turn_id=other_marker)
        await replacement.task
        assert status("one", "alice", marker) == saved
        duplicate = "root_" + "f" * 32
        with factory() as db:
            db.add(core_database.ChatMessage(id=duplicate, session_id="one", role="user", content="same text",
                meta_data=json.dumps({"client_turn_id": marker, "root_operation_id": duplicate})))
            db.commit()
        with pytest.raises(HTTPException) as ambiguous:
            status("one", "alice", marker)
        assert ambiguous.value.status_code == 409
    finally:
        release.set()
        await chat_routes.agent_runs.shutdown()
        engine.dispose()


def test_root_operation_identity_is_the_durable_user_message_id(monkeypatch, tmp_path):
    import src.openclank.conversation_archive as archive_module
    archive = archive_module.ConversationArchive(str(tmp_path / "archive.db"), owner_resolver=lambda owner: owner if owner == "alice" else None)
    monkeypatch.setattr(archive_module, "_ARCHIVE", archive)
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    core_database.Base.metadata.create_all(bind=engine)
    factory = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    session_id = "session-root-id"
    root_id = "root_abcdef0123456789abcdef0123456789"
    with factory() as db:
        db.add(core_database.Session(
            id=session_id,
            name="Root identity",
            endpoint_url=normalized.MANAGED_ENGINE_PUBLIC_URL,
            model="gpt-test",
            owner="alice",
        ))
        db.commit()

    manager = object.__new__(SessionManager)
    manager.sessions = {}
    manager.upload_handler = None
    monkeypatch.setattr(session_manager_module, "SessionLocal", factory)
    message = ChatMessage(
        "user",
        "hello",
        metadata={"root_operation_id": root_id},
        persistence_id=root_id,
    )

    assert manager._persist_message(session_id, message) is True
    with factory() as db:
        row = db.get(core_database.ChatMessage, root_id)
        assert row is not None
        assert json.loads(row.meta_data)["root_operation_id"] == root_id
    assert message.metadata["_db_id"] == root_id

    monkeypatch.setattr("src.agent_actor_accounting.SessionLocal", factory)
    from src.agent_actor_accounting import begin_agent_turn

    assert begin_agent_turn(root_id, "engine-session") is True
    engine.dispose()


@pytest.mark.asyncio
async def test_session_create_persists_stable_route_and_rejects_inline_key(
    monkeypatch,
    provider_topology,
):
    created = {}

    class Manager:
        sessions = {}

        def create_session(self, **kwargs):
            created.update(kwargs)
            return SimpleNamespace(
                id=kwargs["session_id"],
                name=kwargs["name"],
                model=kwargs["model"],
                endpoint_url=kwargs["endpoint_url"],
                endpoint_id=kwargs["endpoint_id"],
                provider_model_route_id=kwargs["provider_model_route_id"],
                headers={},
            )

    monkeypatch.setattr(session_routes, "effective_user", lambda _request: "alice")
    monkeypatch.setattr("src.event_bus.fire_event", lambda *_args, **_kwargs: None)
    router = session_routes.setup_session_routes(Manager(), {})
    create = _endpoint(router, "/api/session", "POST")
    with monkeypatch.context() as scoped:
        scoped.setattr(session_routes, "allowed_model_ids", lambda *_: set())
        params = dict(name="Blank", endpoint_url="", model="", rag=None, response_style="normal",
                      skip_validation="true", incognito=None, api_key="", endpoint_id="")
        await create(_request(), **params)
        assert created["model"] == "" and not created["provider_model_route_id"]
        params.update(endpoint_id="pcn_alice_api", model="gpt-test",
                      endpoint_url=normalized.MANAGED_ENGINE_PUBLIC_URL)
        with pytest.raises(HTTPException) as denied:
            await create(_request(), **params)
        assert denied.value.status_code == 403

    response = await create(
        _request(),
        name="Normalized",
        endpoint_url=normalized.MANAGED_ENGINE_PUBLIC_URL,
        model="gpt-test",
        rag=None, response_style="normal",
        skip_validation=None,
        incognito=None,
        api_key="",
        endpoint_id="pcn_alice_api",
    )
    assert response.endpoint_url == normalized.MANAGED_ENGINE_PUBLIC_URL
    assert created["provider_model_route_id"] == provider_topology.own_route.id
    assert created["endpoint_id"] == provider_topology.own_connection.id

    with pytest.raises(HTTPException) as exc:
        await create(
            _request(),
            name="Bad key",
            endpoint_url=normalized.MANAGED_ENGINE_PUBLIC_URL,
            model="gpt-test",
            rag=None, response_style="normal",
            skip_validation=None,
            incognito=None,
            api_key="do-not-accept",
            endpoint_id="pcn_alice_api",
        )
    assert exc.value.status_code == 400
    assert "Providers interface" in str(exc.value.detail)

    with pytest.raises(HTTPException) as legacy_exc:
        await create(
            _request(),
            name="Retired endpoint",
            endpoint_url="https://legacy.invalid/v1",
            model="gpt-test",
            rag=None, response_style="normal",
            skip_validation=None,
            incognito=None,
            api_key="",
            endpoint_id="ody-retired",
        )
    assert legacy_exc.value.status_code == 400
    assert "provider" in str(legacy_exc.value.detail).casefold()


@pytest.mark.asyncio
async def test_session_patch_replaces_route_atomically_with_empty_headers(
    monkeypatch,
    provider_topology,
):
    active = SimpleNamespace(
        id="session-2",
        owner="alice",
        name="Existing",
        model="old",
        endpoint_url="old",
        endpoint_id="old",
        provider_model_route_id="old-route",
        headers={"Authorization": "old"},
    )
    persisted = SimpleNamespace(
        model="old",
        endpoint_url="old",
        endpoint_id="old",
        provider_model_route_id="old-route",
        headers={"Authorization": "old"},
        updated_at=None,
        folder=None,
    )

    class Manager:
        def get_session(self, _sid):
            return active

    class Query:
        def filter(self, *_args):
            return self

        def first(self):
            return persisted

    class Db:
        def query(self, _model):
            return Query()

        def commit(self):
            pass

        def close(self):
            pass

    async def no_prepare(*_args, **_kwargs):
        return None

    monkeypatch.setattr(session_routes, "effective_user", lambda _request: "alice")
    monkeypatch.setattr(session_routes, "_verify_session_owner", lambda *_args: None)
    monkeypatch.setattr(session_routes, "_prepare_context_mutation", no_prepare)
    monkeypatch.setattr(session_routes, "SessionLocal", Db)
    router = session_routes.setup_session_routes(Manager(), {})
    patch = _endpoint(router, "/api/session/{sid}", "PATCH")
    result = await patch(
        _request(),
        "session-2",
        name=None,
        folder=None,
        model="gpt-test",
        endpoint_url=normalized.MANAGED_ENGINE_PUBLIC_URL,
        endpoint_id="pcn_alice_api",
    )
    assert result["endpoint_id"] == "pcn_alice_api"
    assert persisted.provider_model_route_id == "pmr_alice_chat"
    assert persisted.headers == {}
    assert active.provider_model_route_id == "pmr_alice_chat"
    assert active.headers == {}


@pytest.mark.asyncio
async def test_browser_post_reserves_once_and_refuses_redelivery_after_a_failed_start(tmp_path, monkeypatch):
    from fastapi import FastAPI
    import httpx

    db_url = f"sqlite:///{tmp_path / 'app.db'}"
    engine = create_engine(db_url)
    core_database.Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine)
    monkeypatch.setattr(chat_routes, "SessionLocal", factory)
    monkeypatch.setattr(session_routes, "SessionLocal", factory)
    with factory.begin() as db:
        db.add(core_database.Session(id="test-chat", name="test", owner="alice", model="fixture",
                                     endpoint_url=normalized.MANAGED_ENGINE_PUBLIC_URL))

    entered = asyncio.Event()
    release = asyncio.Event()
    calls = []

    async def simulate_unavailable_resource(*args, **kwargs):
        calls.append(1)
        entered.set()
        await release.wait()
        raise HTTPException(503, "Fixture resource unavailable")

    monkeypatch.setattr(chat_routes, "_revalidate_active_copal_context", simulate_unavailable_resource)
    monkeypatch.setattr(chat_routes, "_server_approved_plan", lambda *_: "")
    monkeypatch.setattr(chat_routes.agent_runs, "_accepting_runs", True)
    app = FastAPI()
    @app.middleware("http")
    async def browser_owner(request, next_handler):
        request.state.current_user = "alice"
        request.state.authenticated = True
        return await next_handler(request)
    manager = SimpleNamespace(get_session=lambda _: SimpleNamespace(incognito=False))
    app.include_router(chat_routes.setup_chat_routes(manager, None, None, None, None, None))
    headers = {"X-Client-Turn-ID": "12345678-1234-4234-8234-123456789abc"}
    fields = {"session": "test-chat", "message": "hello", "workspace_id": ""}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://fixture") as client:
        # Reject the first reservation before it can commit. Downstream admission
        # must never run and a later retry must still be able to claim the marker.
        with engine.begin() as db:
            db.exec_driver_sql("CREATE TRIGGER break_claim BEFORE INSERT ON browser_turn_receipts "
                               "BEGIN SELECT RAISE(ABORT, 'fixture storage failure'); END")
        unavailable = await client.post("/api/chat_stream", data=fields, headers=headers)
        assert unavailable.status_code == 503 and unavailable.json()["detail"]["code"] == "turn_receipt_unavailable"
        assert calls == []
        with engine.begin() as db:
            assert not db.exec_driver_sql("SELECT root_id FROM browser_turn_receipts").fetchall()
            db.exec_driver_sql("DROP TRIGGER break_claim")

        first = asyncio.create_task(client.post("/api/chat_stream", data=fields, headers=headers))
        try:
            await asyncio.wait_for(entered.wait(), 3)
            duplicate = await client.post("/api/chat_stream", data=fields, headers=headers)
            assert duplicate.status_code == 409
            assert duplicate.json()["detail"]["status"] == "preparing"
        finally:
            release.set()
            original = await first
        assert original.status_code == 503
        # New connection pool and a cold worker retaining no producer or request.
        engine.dispose()
        monkeypatch.setattr(chat_routes, "_preparing_browser_roots", set())
        again = await client.post("/api/chat_stream", data=fields, headers=headers)
        assert again.status_code == 409
        assert again.json()["detail"]["status"] == "interrupted"
        assert again.json()["detail"]["root_id"] == duplicate.json()["detail"]["root_id"]
        mismatch = await client.post("/api/chat_stream", data={**fields, "message": "other"}, headers=headers)
        assert mismatch.json()["detail"]["code"] == "turn_marker_conflict"
        assert calls == [1]


def test_browser_receipt_upgrade_and_concurrent_claim(tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from starlette.datastructures import FormData
    from scripts.prepare_browser_turn_receipts import prepare
    import sqlite3

    path = tmp_path / "app.db"
    backup = tmp_path / "backup.db"
    engine = create_engine(f"sqlite:///{path}")
    core_database.Base.metadata.create_all(bind=engine)
    with engine.begin() as db:
        db.exec_driver_sql("DROP TABLE browser_turn_receipts")
    prepare(path, backup)
    with sqlite3.connect(backup) as snapshot:
        assert not snapshot.execute("SELECT 1 FROM sqlite_master WHERE name='browser_turn_receipts'").fetchone()
    factory = sessionmaker(bind=engine)
    monkeypatch.setattr(core_database, "SessionLocal", factory)
    monkeypatch.setattr(chat_routes, "SessionLocal", factory)
    with factory.begin() as db:
        for sid, owner in (("alpha", "alice"), ("beta", "bob")):
            db.add(core_database.Session(id=sid, name=sid, owner=owner, endpoint_url="fixture", model="test"))
    marker = "12345678-1234-4234-8234-123456789abc"
    form = FormData([("message", "hello")])
    start = Barrier(2)
    def claim():
        start.wait(timeout=3)
        try:
            return chat_routes._claim_browser_turn("alpha", "alice", marker, {}, form)
        except HTTPException as exc:
            assert exc.status_code == 409
            return None
    with ThreadPoolExecutor(max_workers=2) as pool:
        winners = [root for root in pool.map(lambda _: claim(), range(2)) if root]
    assert len(winners) == 1
    root = winners[0]
    chat_routes._preparing_browser_roots.discard(root)
    with factory.begin() as db:
        for role, ident in (("user", root), ("assistant", "reply")):
            db.add(core_database.ChatMessage(id=ident, session_id="alpha", role=role, content="fixture",
                meta_data=json.dumps({"client_turn_id": marker, "root_operation_id": root})))
    with pytest.raises(HTTPException) as saved:
        chat_routes._claim_browser_turn("alpha", "alice", marker, {}, form)
    assert saved.value.detail["message_id"] == root and saved.value.detail["status"] == "saved"
    for session, owner, token in (("alpha", "alice", marker[:-1]+"d"), ("beta", "bob", marker)):
        new_root = chat_routes._claim_browser_turn(session, owner, token, {}, form)
        assert new_root != root
        chat_routes._preparing_browser_roots.discard(new_root)
    with pytest.raises(HTTPException) as foreign:
        chat_routes._claim_browser_turn("beta", "alice", marker[:-1]+"d", {}, form)
    assert foreign.value.status_code == 404
    engine.dispose()


def test_codex_discovery_tools_admission_matches_runtime():
    from src.openclank.native_managed_provider import _stored_model_tools, supports_foreground_route
    route = SimpleNamespace(family_id="openai", provider_id="openai", adapter_id="openai-responses",
                            connection_kind="subscription", billing_lane="subscription",
                            operations=("chat.stream",))
    for catalog, flags, expected in [
        ("codex-account-models", {"subscription": True}, True),
        ("codex-account-models", {"subscription": True, "tool_call": False}, False),
        ("other", {"subscription": True}, False),
        ("other", {"tool_call": True}, True),
    ]:
        route.catalog_source, route.capabilities = catalog, flags
        stored = SimpleNamespace(provenance={"catalog": catalog}, capabilities=flags)
        assert supports_foreground_route(route, tools=True) is expected
        assert _stored_model_tools(stored, route, {"adapter_id": route.adapter_id}) is expected
