"""Normalized provider rows are the sole, secret-free worker catalog."""

from __future__ import annotations

import json
from copy import deepcopy
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import core.database as core_database
from core.provider_models import (
    ProviderAccount,
    ProviderAccountEntitlement,
    ProviderBase,
    ProviderConnection,
    ProviderModelRoute,
    ProviderRouteBinding,
    ProviderShareGrant,
)
from src.openclank.mimo_projection import (
    ProjectionConfigurationError,
    build_projection_snapshot,
    build_shared_projection_snapshot,
    reconcile_projection,
    safe_additive_delta,
)


@pytest.fixture()
def normalized_db(monkeypatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    ProviderBase.metadata.create_all(bind=engine)
    factory = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    monkeypatch.setattr(core_database, "SessionLocal", factory)
    yield factory
    engine.dispose()


def _connection(
    db,
    connection_id: str,
    *,
    owner: str = "alice",
    family: str = "openai",
    adapter: str = "openai-responses",
    lane: str = "metered_api",
    kind: str = "official",
    url: str | None = None,
    settings: dict | None = None,
) -> ProviderConnection:
    row = ProviderConnection(
        id=connection_id,
        owner=owner,
        family_id=family,
        adapter_id=adapter,
        kind=kind,
        billing_lane=lane,
        label=f"Connection {connection_id}",
        normalized_url=url,
        settings=settings or {},
        enabled=True,
    )
    db.add(row)
    db.flush()
    db.add(
        ProviderAccount(
            id=f"pac_fixture_{connection_id}",
            connection_id=connection_id,
            owner=owner,
            label="Fixture account",
            auth_method="api_key",
            auth_class="metered",
            sort_order=0,
            enabled=True,
            credential_envelope="fixture-envelope",
            credential_fingerprint="a" * 64,
            credential_version=1,
            safe_identity={},
        )
    )
    db.flush()
    return row


def _route(
    db,
    connection: ProviderConnection,
    route_id: str,
    model_id: str,
    *,
    operations: list[str] | None = None,
    capabilities: dict | None = None,
) -> ProviderModelRoute:
    row = ProviderModelRoute(
        id=route_id,
        connection_id=connection.id,
        owner=connection.owner,
        provider_model_id=model_id,
        display_name=f"Model {model_id}",
        operations=operations or ["chat.stream", "chat.complete"],
        capabilities=capabilities or {},
        visibility="visible",
        provenance={},
        enabled=True,
    )
    db.add(row)
    db.flush()
    db.add(
        ProviderAccountEntitlement(
            account_id=f"pac_fixture_{connection.id}",
            model_route_id=route_id,
            eligible=True,
            evidence={"authority": "managed-engine", "fixture": True},
        )
    )
    db.flush()
    return row


def test_projection_uses_normalized_connection_ids_and_never_credentials(normalized_db):
    with normalized_db() as db:
        connection = _connection(
            db,
            "pcn_openai_api",
            owner="local-installation",
            family="openai-compatible",
            adapter="openai-responses",
            lane="custom",
            kind="custom_gateway",
            url="https://gateway.example.test/v1/",
            settings={
                "timeout": 12_000,
                "api_key": "must-not-project",
                "headers": {
                    "Authorization": "Bearer must-not-project",
                    "X-Safe": "catalog-only",
                },
            },
        )
        _route(
            db,
            connection,
            "pmr_chat",
            "gpt-test",
            capabilities={"reasoning": True, "attachment": True},
        )
        db.add(
            ProviderAccount(
                id="pac_secret",
                connection_id=connection.id,
                owner=connection.owner,
                label="Account",
                auth_method="api_key",
                auth_class="metered",
                sort_order=0,
                enabled=True,
                credential_envelope="encrypted-secret-envelope",
                credential_fingerprint="f" * 64,
                credential_version=1,
                safe_identity={},
            )
        )
        db.commit()

    snapshot = build_projection_snapshot("")
    assert snapshot.owner == "local-installation"
    assert set(snapshot.providers) == {"pcn_openai_api"}
    assert all(not provider_id.startswith("ody-") for provider_id in snapshot.providers)
    provider = snapshot.providers["pcn_openai_api"]
    assert provider["npm"] == "@ai-sdk/openai-compatible"
    assert provider["api"] == "https://gateway.example.test/v1"
    assert provider["options"]["baseURL"] == provider["api"]
    assert provider["options"]["_openclankAdapterID"] == "openai-responses"
    assert provider["options"]["timeout"] == 12_000
    assert provider["models"]["gpt-test"]["options"] == {
        "_openclankConnectionID": "pcn_openai_api",
        "_openclankModelRouteID": "pmr_chat",
        "_openclankFamilyID": "openai-compatible",
        "_openclankAdapterID": "openai-responses",
        "_openclankBillingLane": "custom",
        "_openclankOperations": ["chat.complete", "chat.stream"],
        "_openclankCatalogRevision": 1,
    }
    assert provider["models"]["gpt-test"]["reasoning"] is True
    assert snapshot.source_connections == {"pcn_openai_api": "pcn_openai_api"}
    assert snapshot.credential_digests == {}
    assert snapshot.credentials == {}
    assert snapshot.native_auth_digest is None
    wire = json.dumps(snapshot.providers, sort_keys=True)
    assert "must-not-project" not in wire
    assert "encrypted-secret-envelope" not in wire


def test_projection_uses_only_explicit_copilot_and_codex_efforts_as_engine_variants(normalized_db):
    with normalized_db() as db:
        connection = _connection(
            db,
            "pcn_copilot_reasoning",
            family="github-copilot",
            adapter="copilot-chat",
            lane="subscription",
            kind="subscription",
            url="https://api.githubcopilot.com",
        )
        _route(
            db,
            connection,
            "pmr_copilot_explicit",
            "copilot-explicit",
            capabilities={"reasoning": True, "reasoning_effort": ["low", "none", "0"]},
        )
        _route(
            db,
            connection,
            "pmr_copilot_unknown",
            "copilot-unknown",
            capabilities={"reasoning": True},
        )
        codex = _connection(
            db,
            "pcn_codex_reasoning",
            family="openai",
            adapter="openai-responses",
            lane="metered_api",
            kind="official",
            url="https://api.openai.com/v1",
        )
        _route(
            db,
            codex,
            "pmr_codex_terra",
            "gpt-6.1-terra",
            capabilities={
                "reasoning": True,
                "reasoning_effort": ["low", "medium", "high", "none"],
                "reasoning_default_effort": "medium",
            },
        )
        _route(
            db,
            codex,
            "pmr_codex_unknown",
            "codex-unknown",
            capabilities={"reasoning": True},
        )
        db.commit()

    snapshot = build_projection_snapshot("alice")
    models = snapshot.providers["pcn_copilot_reasoning"]["models"]
    assert models["copilot-explicit"]["variants"] == {
        "low": {"reasoningEffort": "low"},
        "none": {"reasoningEffort": "none"},
        "0": {"reasoningEffort": "0"},
    }
    assert "variants" not in models["copilot-unknown"]
    codex_models = snapshot.providers["pcn_codex_reasoning"]["models"]
    assert codex_models["gpt-6.1-terra"]["variants"] == {
        "low": {"reasoningEffort": "low"},
        "medium": {"reasoningEffort": "medium"},
        "high": {"reasoningEffort": "high"},
        "none": {"reasoningEffort": "none"},
    }
    assert "variants" not in codex_models["codex-unknown"]


def test_recipient_projection_contains_only_active_granted_topology(normalized_db, monkeypatch):
    from routes import prefs_routes
    from src.openclank.provider_store import received_model_slot_id

    views = {"alice": {}, "bob": {}}
    monkeypatch.setattr(prefs_routes, "_load_for_user", lambda owner: views[owner])
    with normalized_db() as db:
        connection = _connection(
            db,
            "pcn_shared",
            owner="bob",
            family="deepseek",
            adapter="openai-chat",
            lane="metered_api",
        )
        connection.label = "Bob private endpoint label"
        route_a = _route(db, connection, "pmr_shared_a", "deepseek-a")
        _route(db, connection, "pmr_shared_b", "deepseek-b")
        db.add(
            ProviderShareGrant(
                id="psg_shared",
                owner="bob",
                recipient="alice",
                connection_id=connection.id,
                billing_lane=connection.billing_lane,
                label="private share label",
                account_selector={"mode": "all_live_accounts"},
                model_selector={
                    "mode": "explicit_models",
                    "model_route_ids": [route_a.id],
                },
                disclosure_fields=[],
                state="active",
                revision=1,
                accepted_revision=None,
            )
        )
        db.commit()

    active = build_projection_snapshot("alice")
    assert set(active.providers) == {"pcn_shared"}
    assert set(active.providers["pcn_shared"]["models"]) == {"deepseek-a"}
    assert active.providers["pcn_shared"]["name"] == "Shared deepseek"
    assert active.small_model is None
    wire = json.dumps(active.providers, sort_keys=True)
    assert "Bob private endpoint label" not in wire
    assert "private share label" not in wire
    assert "credential" not in wire.lower()

    views["alice"][prefs_routes.RECEIVED_MODEL_OPT_OUTS_KEY] = [
        received_model_slot_id("psg_shared", "pmr_shared_a"),
    ]
    opted_out = build_projection_snapshot("alice")
    assert opted_out.providers == {}
    assert opted_out.fingerprint != active.fingerprint
    views["alice"].clear()
    assert build_projection_snapshot("alice").fingerprint == active.fingerprint

    with normalized_db() as db:
        grant = db.get(ProviderShareGrant, "psg_shared")
        grant.state = "revoked"
        db.commit()

    revoked = build_projection_snapshot("alice")
    assert revoked.providers == {}
    assert revoked.fingerprint != active.fingerprint


@pytest.mark.parametrize(
    ("family", "adapter", "expected_npm"),
    [
        ("anthropic", "anthropic-messages", "@ai-sdk/anthropic"),
        ("openai", "openai-responses", "@ai-sdk/openai"),
        ("openai", "openai-chat", "@ai-sdk/openai"),
        ("openrouter", "openai-chat", "@openrouter/ai-sdk-provider"),
        ("openai-compatible", "openai-chat", "@ai-sdk/openai-compatible"),
        ("openai-compatible", "openai-responses", "@ai-sdk/openai-compatible"),
        ("deepseek", "openai-chat", "@ai-sdk/openai-compatible"),
        ("github-copilot", "copilot-chat", "@ai-sdk/github-copilot"),
        ("xiaomi", "mimo-native", "@ai-sdk/openai-compatible"),
        ("google", "google-generative-ai", "@ai-sdk/google"),
        ("google", "google-vertex", "@ai-sdk/google-vertex"),
        ("xai", "xai-responses", "@ai-sdk/xai"),
        ("ollama", "ollama", "@ai-sdk/openai-compatible"),
        ("groq", "models-dev-openai-compatible", "@ai-sdk/openai-compatible"),
        ("fireworks-ai", "models-dev-anthropic", "@ai-sdk/anthropic"),
    ],
)
def test_adapter_metadata_matches_managed_engine(
    normalized_db,
    family,
    adapter,
    expected_npm,
):
    with normalized_db() as db:
        connection = _connection(
            db,
            "pcn_adapter",
            family=family,
            adapter=adapter,
            lane="local" if family == "ollama" else "metered_api",
            kind="local" if family == "ollama" else "official",
            url="http://127.0.0.1:11434/api" if family == "ollama" else "https://provider.example.test/v1",
        )
        _route(db, connection, "pmr_adapter", "model-a")
        db.commit()

    provider = build_projection_snapshot("alice").providers["pcn_adapter"]
    assert provider["npm"] == expected_npm
    assert provider["models"]["model-a"]["provider"]["npm"] == expected_npm
    if family == "ollama":
        assert provider["api"] == "http://127.0.0.1:11434/v1"


@pytest.mark.parametrize("lane, url, expected_pin", [
    ("subscription", None, None),
    ("subscription", "https://token-plan-ams.xiaomimimo.com/v1", "https://token-plan-ams.xiaomimimo.com/v1"),
    ("subscription", "https://api.xiaomimimo.com/v1", "https://api.xiaomimimo.com/v1"),
    ("metered_api", None, "https://api.xiaomimimo.com/v1"),
])
def test_xiaomi_projection_distinguishes_connection_pin_from_catalog_default(normalized_db, lane, url, expected_pin):
    with normalized_db() as db:
        connection = _connection(db, "pcn_mimo", family="xiaomi", adapter="mimo-native",
                                 lane=lane, kind="subscription" if lane == "subscription" else "official", url=url)
        _route(db, connection, "pmr_flash", "mimo-v2.6-flash")
        db.commit()
    provider = build_projection_snapshot("alice").providers["pcn_mimo"]
    assert provider["options"].get("baseURL") == expected_pin
    assert provider["models"]["mimo-v2.6-flash"]["provider"]["api"] == (url or "https://api.xiaomimimo.com/v1")


def test_grok_subscription_projection_uses_only_the_cli_proxy_and_chat_adapter(normalized_db):
    with normalized_db() as db:
        connection = _connection(
            db,
            "pcn_grok",
            family="grok",
            adapter="grok-cli-chat",
            lane="subscription",
            kind="subscription",
            url="https://cli-chat-proxy.grok.com/v1",
        )
        account = db.get(ProviderAccount, "pac_fixture_pcn_grok")
        account.auth_method = "oauth"
        account.auth_class = "subscription"
        _route(db, connection, "pmr_grok", "account-discovered-model")
        db.commit()

    provider = build_projection_snapshot("alice").providers["pcn_grok"]
    model = provider["models"]["account-discovered-model"]
    assert provider["api"] == "https://cli-chat-proxy.grok.com/v1"
    assert provider["npm"] == "@ai-sdk/openai-compatible"
    assert model["provider"]["npm"] == "@ai-sdk/openai-compatible"
    assert model["provider"]["api"] == "https://cli-chat-proxy.grok.com/v1"
    assert model["options"]["_openclankFamilyID"] == "grok"
    assert model["options"]["_openclankBillingLane"] == "subscription"


@pytest.mark.parametrize(
    (
        "family",
        "adapter",
        "kind",
        "lane",
        "url",
        "runtime_family",
        "runtime_adapter",
        "runtime_api",
    ),
    [
        (
            "compatible",
            "openai-compatible",
            "custom_gateway",
            "metered_api",
            "https://api.deepseek.com/v1",
            "openai-compatible",
            "openai-chat",
            "https://api.deepseek.com/v1",
        ),
        (
            "openai",
            "openai",
            "subscription",
            "subscription",
            None,
            "openai",
            "openai-responses",
            "https://chatgpt.com/backend-api/codex",
        ),
        (
            "deepseek",
            "deepseek",
            "official_api",
            "metered_api",
            None,
            "deepseek",
            "openai-chat",
            "https://api.deepseek.com",
        ),
    ],
)
def test_pre_release_migration_aliases_project_canonical_engine_metadata(
    normalized_db,
    family,
    adapter,
    kind,
    lane,
    url,
    runtime_family,
    runtime_adapter,
    runtime_api,
):
    with normalized_db() as db:
        connection = _connection(
            db,
            "pcn_migrated_alias",
            family=family,
            adapter=adapter,
            kind=kind,
            lane=lane,
            url=url,
        )
        _route(db, connection, "pmr_migrated_alias", "legacy-model")
        db.commit()

    provider = build_projection_snapshot("alice").providers["pcn_migrated_alias"]
    expected_npm = "@ai-sdk/openai-compatible" if runtime_family in {
        "deepseek",
        "openai-compatible",
    } else "@ai-sdk/openai"
    assert provider["npm"] == expected_npm
    assert provider["api"] == runtime_api
    assert provider["options"]["_openclankFamilyID"] == runtime_family
    assert provider["options"]["_openclankAdapterID"] == runtime_adapter
    model_options = provider["models"]["legacy-model"]["options"]
    assert model_options["_openclankFamilyID"] == runtime_family
    assert model_options["_openclankAdapterID"] == runtime_adapter


def test_utility_binding_pins_small_model_and_non_model_routes_do_not_leak(normalized_db):
    with normalized_db() as db:
        first = _connection(
            db,
            "pcn_a",
            family="openai",
            adapter="openai-responses",
        )
        second = _connection(
            db,
            "pcn_b",
            family="anthropic",
            adapter="anthropic-messages",
        )
        first_route = _route(db, first, "pmr_a", "gpt-a")
        second_route = _route(db, second, "pmr_b", "claude-b")
        local = _connection(
            db,
            "pcn_local_executor",
            family="local-executor",
            adapter="openclank-local-executor",
            lane="local",
            kind="local",
        )
        _route(
            db,
            local,
            "pmr_image",
            "diffusion-local",
            operations=["image.generate"],
        )
        db.add_all(
            [
                ProviderRouteBinding(
                    id="prb_chat",
                    owner="alice",
                    purpose="chat",
                    ordinal=0,
                    model_route_id=first_route.id,
                    enabled=True,
                ),
                ProviderRouteBinding(
                    id="prb_utility",
                    owner="alice",
                    purpose="utility",
                    ordinal=0,
                    model_route_id=second_route.id,
                    enabled=True,
                ),
                ProviderRouteBinding(
                    id="prb_memory",
                    owner="alice",
                    purpose="memory",
                    ordinal=0,
                    model_route_id=first_route.id,
                    enabled=True,
                ),
            ]
        )
        db.commit()

    snapshot = build_projection_snapshot("ALICE")
    assert snapshot.small_model == "pcn_b/claude-b"
    assert set(snapshot.providers) == {"pcn_a", "pcn_b"}
    assert "pcn_local_executor" not in snapshot.providers


def test_remote_non_chat_modalities_are_present_for_typed_engine_operations(normalized_db):
    with normalized_db() as db:
        connection = _connection(db, "pcn_modalities")
        _route(
            db,
            connection,
            "pmr_image",
            "image-test",
            operations=["image.generate", "image.edit"],
        )
        _route(
            db,
            connection,
            "pmr_speech",
            "speech-test",
            operations=["audio.synthesize", "audio.transcribe"],
        )
        _route(
            db,
            connection,
            "pmr_embed",
            "embed-test",
            operations=["embeddings.create"],
        )
        db.commit()

    snapshot = build_projection_snapshot("alice")
    assert set(snapshot.providers["pcn_modalities"]["models"]) == {
        "embed-test",
        "image-test",
        "speech-test",
    }
    assert snapshot.small_model is None


def test_projection_generation_is_deterministic_without_projection_state(normalized_db):
    with normalized_db() as db:
        connection = _connection(db, "pcn_generation")
        _route(db, connection, "pmr_generation", "gpt-a")
        db.commit()

    first = build_projection_snapshot("alice")
    second = build_projection_snapshot("alice")
    first_state = reconcile_projection(first, materializing=True)
    second_state = reconcile_projection(second, materializing=True)
    assert first.fingerprint == second.fingerprint
    assert first_state == second_state
    assert first_state["generation"] > 0
    assert first_state["desired_fingerprint"] == first.fingerprint[:12]

    with normalized_db() as db:
        route = db.get(ProviderModelRoute, "pmr_generation")
        route.display_name = "Renamed model"
        route.revision += 1
        db.commit()
    changed = build_projection_snapshot("alice")
    assert changed.fingerprint != first.fingerprint
    assert reconcile_projection(changed, materializing=True)["generation"] != first_state["generation"]
    assert safe_additive_delta(first, changed) is False


def test_agent_settings_only_delta_is_safe_for_warm_generation_drain(normalized_db):
    with normalized_db() as db:
        connection = _connection(db, "pcn_settings_delta")
        _route(db, connection, "pmr_settings_delta", "gpt-a")
        db.commit()
    first = build_projection_snapshot("alice")
    changed = deepcopy(first)
    changed.providers["pcn_settings_delta"]["options"]["_openclankAgentSettings"] = {
        "compaction": {"tail_turns": 0},
    }
    assert safe_additive_delta(first, changed) is True


def test_provider_or_model_revocation_is_never_safe_additive(normalized_db):
    with normalized_db() as db:
        connection = _connection(db, "pcn_revocation_delta")
        _route(db, connection, "pmr_revocation_delta", "gpt-a")
        db.commit()
    first = build_projection_snapshot("alice")
    provider_removed = deepcopy(first)
    provider_removed.providers.pop("pcn_revocation_delta", None)
    assert safe_additive_delta(first, provider_removed) is False

    model_removed = deepcopy(first)
    model_removed.providers["pcn_revocation_delta"]["models"] = {}
    assert safe_additive_delta(first, model_removed) is False


def test_unsupported_chat_adapter_fails_closed_but_modality_only_route_does_not(normalized_db):
    with normalized_db() as db:
        bad = _connection(
            db,
            "pcn_bad",
            family="local-executor",
            adapter="openclank-local-executor",
            lane="local",
            kind="local",
        )
        _route(db, bad, "pmr_bad", "invalid-chat")
        db.commit()
    with pytest.raises(ProjectionConfigurationError, match="unsupported managed adapter"):
        build_projection_snapshot("alice")

    with normalized_db() as db:
        route = db.get(ProviderModelRoute, "pmr_bad")
        route.operations = ["image.generate"]
        db.commit()
    snapshot = build_projection_snapshot("alice")
    assert snapshot.providers == {}
    assert snapshot.small_model is None


def test_legacy_shared_projection_is_secret_free_and_cannot_run(normalized_db):
    access = SimpleNamespace(
        actor_owner="alice",
        credential_owner="bob",
        share_id="legacy-share",
        revision=3,
        model_id="openai/gpt-secret",
    )
    snapshot = build_shared_projection_snapshot(access)
    assert snapshot.owner == "alice"
    assert snapshot.providers == {}
    assert snapshot.credentials == {}
    assert snapshot.credential_digests == {}
    assert snapshot.run_closure("openai", "gpt-secret") is None


def test_profile_only_delta_drains_but_cannot_claim_same_admitted_route(normalized_db, monkeypatch):
    import routes.prefs_routes as prefs
    saved = {"snapshot": False}
    monkeypatch.setattr(prefs, "_load_for_user", lambda owner: {"agent_settings": saved})
    with normalized_db() as db:
        connection = _connection(db, "pcn_profile_delta")
        _route(db, connection, "pmr_profile_delta", "gpt-a")
        db.commit()
    first = build_projection_snapshot("alice")
    saved["workflow"] = {"maxDepth": 3}
    new = build_projection_snapshot("alice")
    # Legacy Git snapshot preferences never enter the managed worker profile.
    assert new.profile_settings == {"workflow": {"maxDepth": 3}}
    assert first.fingerprint != new.fingerprint
    assert safe_additive_delta(first, new) is True
    assert first.run_closure("pcn_profile_delta", "gpt-a") != new.run_closure("pcn_profile_delta", "gpt-a")


def test_named_profiles_only_explicit_routes_select_another_model(normalized_db, monkeypatch):
    import routes.prefs_routes as prefs
    import src.openclank.chat_routing as routing
    selected = []
    def resolve(*, owner, model_route_id):
        assert owner == "alice"
        selected.append(model_route_id)
        return SimpleNamespace(connection_id="pcn_named", provider_model_id={"pmr_main": "main", "pmr_helper": "helper"}[model_route_id])
    monkeypatch.setattr(routing, "resolve_chat_route", resolve)
    monkeypatch.setattr(prefs, "_load_for_user", lambda owner: {"agent_settings": {"agent": {"inherit": {"mode": "subagent"}, "explicit": {"model_route_id": "pmr_helper"}, "grouped": {"model_group": "workers"}}, "default_agent": "build", "model_groups": {"workers": {"default_model_route_id": "pmr_main", "model_route_ids": ["pmr_helper"]}}}})
    with normalized_db() as db:
        connection = _connection(db, "pcn_named")
        _route(db, connection, "pmr_main", "main")
        _route(db, connection, "pmr_helper", "helper")
        db.commit()
    snapshot = build_projection_snapshot("alice")
    assert snapshot.profile_settings["agent"]["inherit"] == {"mode": "subagent"}
    assert snapshot.profile_settings["agent"]["explicit"] == {"model": "pcn_named/helper"}
    assert snapshot.profile_settings["agent"]["grouped"] == {"model": "workers"}
    assert snapshot.profile_settings["model_groups"]["workers"] == {"default": "pcn_named/main", "models": ["pcn_named/helper"]}
    assert selected == ["pmr_helper", "pmr_main", "pmr_helper"]
    assert snapshot.run_closure("pcn_named", "main") is not None


def test_explicit_vision_binding_uses_existing_owner_and_fingerprints_projection(normalized_db):
    with normalized_db() as db:
        connection = _connection(db, "pcn_vision")
        _route(db, connection, "pmr_vision", "vision", operations=["chat.stream", "vision.describe"], capabilities={"modalities": {"input": ["text", "image"], "output": ["text"]}})
        db.commit()
    before = build_projection_snapshot("alice")
    assert before.small_model is None and "vision_model" not in before.profile_settings
    with normalized_db() as db:
        db.add(ProviderRouteBinding(id="binding_vision", owner="alice", purpose="vision", model_route_id="pmr_vision", ordinal=0, enabled=True))
        db.commit()
    after = build_projection_snapshot("alice")
    assert after.profile_settings["vision_model"] == "pcn_vision/vision"
    assert after.small_model is None and before.fingerprint != after.fingerprint
    assert before.run_closure("pcn_vision", "vision") != after.run_closure("pcn_vision", "vision")


def test_opencode_projection_selects_the_account_endpoint_and_native_api_per_model(normalized_db):
    protocols = {
        "openai-responses": ("gpt-6-luna", "@ai-sdk/openai", "https://opencode.ai/inference/openai/v1"),
        "anthropic-messages": ("claude-haiku-5-5", "@ai-sdk/anthropic", "https://opencode.ai/inference/anthropic/v1"),
        "openai-chat": ("glm-5.3", "@ai-sdk/openai-compatible", "https://opencode.ai/inference/openai/v1"),
        "google-generative-ai": ("gemini-4-argon", "@ai-sdk/google", "https://opencode.ai/inference/google/v1beta"),
    }
    with normalized_db() as db:
        connection = _connection(
            db,
            "pcn_opencode_console",
            family="opencode-console",
            adapter="opencode-native",
            lane="metered_api",
            url="https://opencode.ai/inference",
        )
        for index, (protocol, (model_id, npm, api)) in enumerate(protocols.items()):
            _route(
                db,
                connection,
                f"pmr_opencode_{index}",
                model_id,
                capabilities={"apiProtocol": protocol},
            )
        db.commit()

    provider = build_projection_snapshot("alice").providers["pcn_opencode_console"]
    assert "baseURL" not in provider["options"]
    for protocol, (model_id, npm, api) in protocols.items():
        model = provider["models"][model_id]
        assert model["provider"] == {"npm": npm, "api": api}
        assert model["options"]["_openclankApiProtocol"] == protocol


def test_opencode_go_projection_keeps_subscription_endpoint(normalized_db):
    with normalized_db() as db:
        connection = _connection(
            db,
            "pcn_opencode_go",
            family="opencode-go",
            adapter="opencode-native",
            lane="subscription",
            kind="subscription",
            url="https://opencode.ai/inference/go",
        )
        _route(
            db,
            connection,
            "pmr_opencode_go",
            "gpt-6-luna",
            capabilities={"apiProtocol": "openai-responses"},
        )
        db.commit()

    provider = build_projection_snapshot("alice").providers["pcn_opencode_go"]
    model = provider["models"]["gpt-6-luna"]
    assert "baseURL" not in provider["options"]
    assert model["provider"] == {
        "npm": "@ai-sdk/openai",
        "api": "https://opencode.ai/inference/go/openai/v1",
    }


def test_deepgram_projection_has_pinned_endpoint_and_no_secrets(normalized_db):
    with normalized_db() as db:
        connection = _connection(db, "pcn_deepgram", family="deepgram", adapter="deepgram-listen")
        _route(db, connection, "pmr_nova3", "nova-3", operations=["audio.transcribe"])
        db.commit()
        snapshot = build_projection_snapshot("alice")
        projected = snapshot.providers["pcn_deepgram"]
        assert projected["api"] == "https://api.deepgram.com"
        assert projected["npm"] == "@openclank/deepgram"
        assert projected["models"]["nova-3"]["options"]["_openclankOperations"] == ["audio.transcribe"]
        assert not snapshot.credentials and "credential_envelope" not in json.dumps(projected)
        connection.normalized_url = "https://other.example"
        db.commit()
        with pytest.raises(ProjectionConfigurationError, match="Deepgram"):
            build_projection_snapshot("alice")
