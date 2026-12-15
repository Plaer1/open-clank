from types import SimpleNamespace

import pytest

from src.openclank.agent_supervisor_factory import AgentSupervisorConfigurationError
from src.openclank.native_agent_startup import _native_models
from src.openclank.rust_supervisor_adapter import RustSupervisorAdapter


def test_only_managed_startup_can_discover_models_without_static_map(monkeypatch):
    monkeypatch.delenv("OPEN_CLANK_AGENT_NATIVE_TEXT_MODELS", raising=False)
    assert _native_models(managed=True) == {}
    with pytest.raises(AgentSupervisorConfigurationError):
        _native_models()
    monkeypatch.setenv("OPEN_CLANK_AGENT_NATIVE_TEXT_MODELS", "[]")
    with pytest.raises(AgentSupervisorConfigurationError):
        _native_models(managed=True)


def test_managed_roster_follows_owner_projection_and_revocation(monkeypatch):
    accounts = {"a": {"one": ["first"]}, "b": {"two": ["second"]}}

    def snapshot(owner):
        return SimpleNamespace(providers={
            provider: {"models": {
                **{model: {"options": {"_openclankOperations": ["chat.stream"]}} for model in models},
                "embedding": {"options": {"_openclankOperations": ["embed"]}},
            }} for provider, models in accounts[owner].items()
        })

    monkeypatch.setattr("src.openclank.mimo_projection.build_projection_snapshot", snapshot)
    adapter = RustSupervisorAdapter("/tmp/unused.sock", "test", native_managed_provider=True,
                                    native_owner_identity=lambda name: (name, 1) if name in accounts else None)
    assert [r["modelId"] for r in adapter.available_models("a")] == ["one/first"]
    assert [r["modelId"] for r in adapter.available_models("b")] == ["two/second"]
    assert adapter.available_models("unknown") == []
    accounts["a"].clear()
    assert adapter.available_models("a") == []
