"""Identity metaplan Slice 03 — the synced editable default persona.

Rulings under test (2026-07-16):
- R10: the default persona is real — factory name "Odysseus" + an editable
  prompt; chat turns without an explicit persona speak as it.
- R13: ONE state across the three stores — preset record, assistant
  CrewMember row, reminder default voice — synced in both directions.
- R15: background/utility voices resolve the default persona; mechanical
  task framing stays separate from the voice.
"""

import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

from src import default_persona
from src.default_persona import (
    FACTORY_NAME,
    FACTORY_PROMPT,
    get_default_persona,
    purge_default_persona_owner,
    rename_default_persona_owner,
    reset_default_persona,
    set_default_persona,
    sync_from_assistant,
)
from src.preset_manager import PresetManager
from routes.preset_routes import setup_preset_routes


@pytest.fixture
def manager(tmp_path, monkeypatch):
    mgr = PresetManager(str(tmp_path))
    monkeypatch.setattr(default_persona, "_preset_manager", mgr)
    # Keep the DB out of unit scope; the push seam is covered separately.
    pushed = []
    monkeypatch.setattr(
        default_persona, "_push_to_assistant", lambda owner, record: pushed.append((owner, record))
    )
    mgr._pushed = pushed
    return mgr


def test_factory_default_when_never_edited(manager):
    record = get_default_persona("alice")
    assert record["name"] == FACTORY_NAME == "clank"
    assert record["system_prompt"] == FACTORY_PROMPT
    assert record["is_factory"] is True


def test_set_roundtrip_and_owner_isolation(manager):
    set_default_persona("alice", name="Nyx", system_prompt="Speak in riddles.")
    alice = get_default_persona("alice")
    bob = get_default_persona("bob")
    assert alice["name"] == "Nyx"
    assert alice["system_prompt"] == "Speak in riddles."
    assert alice["is_factory"] is False
    assert bob["name"] == FACTORY_NAME
    assert bob["is_factory"] is True


def test_set_persists_through_reload(manager, tmp_path):
    set_default_persona("alice", name="Nyx", system_prompt="Speak in riddles.")
    reloaded = PresetManager(str(tmp_path))
    record = get_default_persona("alice", preset_manager=reloaded)
    assert record["name"] == "Nyx"


def test_edit_pushes_to_assistant_store(manager):
    set_default_persona("alice", name="Nyx", system_prompt="Speak in riddles.")
    assert manager._pushed == [("alice", {"name": "Nyx", "system_prompt": "Speak in riddles."})]


def test_assistant_edit_syncs_back_without_push_loop(manager):
    sync_from_assistant("alice", name="Muse", personality="Sing, goddess.")
    record = get_default_persona("alice")
    assert record["name"] == "Muse"
    assert record["system_prompt"] == "Sing, goddess."
    assert manager._pushed == []  # source of the edit — no push back


def test_reset_restores_factory_and_syncs(manager):
    set_default_persona("alice", name="Nyx", system_prompt="Speak in riddles.")
    reset = reset_default_persona("alice")
    record = get_default_persona("alice")
    assert record == reset and record["is_factory"] is True
    assert default_persona._get_default_persona_with_origin("alice")[1] is not None
    assert record["name"] == FACTORY_NAME
    assert record["system_prompt"] == FACTORY_PROMPT
    assert manager._pushed[-1] == (
        "alice",
        {"name": FACTORY_NAME, "system_prompt": FACTORY_PROMPT},
    )


def test_partial_update_keeps_other_field(manager):
    set_default_persona("alice", name="Nyx", system_prompt="Speak in riddles.")
    set_default_persona("alice", system_prompt="Speak plainly.")
    record = get_default_persona("alice")
    assert record["name"] == "Nyx"
    assert record["system_prompt"] == "Speak plainly."


def test_default_persona_owner_rename_and_purge_are_isolated(manager):
    set_default_persona("alice", name="Nyx", system_prompt="Speak in riddles.")
    set_default_persona("bob", name="Bobbot", system_prompt="Speak plainly.")

    assert rename_default_persona_owner("ALICE", "alice2") is True
    assert get_default_persona("alice")["is_factory"] is True
    assert get_default_persona("alice2")["name"] == "Nyx"
    assert get_default_persona("bob")["name"] == "Bobbot"

    assert purge_default_persona_owner("ALICE2") is True
    assert get_default_persona("alice2")["is_factory"] is True
    assert get_default_persona("bob")["name"] == "Bobbot"


def test_default_persona_rename_refuses_destination_state(manager):
    set_default_persona("alice", name="Nyx", system_prompt="Speak in riddles.")
    set_default_persona("bob", name="Bobbot", system_prompt="Speak plainly.")

    with pytest.raises(ValueError, match="target persona owner"):
        rename_default_persona_owner("alice", "bob")

    assert get_default_persona("alice")["name"] == "Nyx"
    assert get_default_persona("bob")["name"] == "Bobbot"


def test_chat_turn_without_persona_speaks_as_default(manager):
    from src.chat_handler import ChatHandler

    set_default_persona("alice", name="Nyx", system_prompt="Speak in riddles.")
    handler = ChatHandler.__new__(ChatHandler)
    handler.preset_manager = manager
    temp, tokens, prompt, character = handler.validate_and_extract_preset(None, owner="alice")
    assert character == "Nyx"
    assert prompt == "Your name is Nyx. Speak in riddles."


def test_chat_turn_with_explicit_preset_keeps_that_persona(manager):
    from src.chat_handler import ChatHandler

    set_default_persona("alice", name="Nyx", system_prompt="Speak in riddles.")
    handler = ChatHandler.__new__(ChatHandler)
    handler.preset_manager = manager
    _, _, prompt, character = handler.validate_and_extract_preset("reason", owner="alice")
    assert character == ""
    assert "systematic reasoning assistant" in prompt
    assert "Nyx" not in prompt


def test_reminder_default_voice_is_default_persona(manager):
    from src.reminder_personas import synthesis_system_prompt

    set_default_persona("alice", name="Nyx", system_prompt="Speak in riddles.")
    prompt = synthesis_system_prompt("", owner="alice")
    assert prompt.startswith("You are Nyx. Speak in riddles.")
    assert "one-line reminder" in prompt


def test_reminder_novelty_persona_keeps_its_own_voice(manager):
    from src.reminder_personas import PERSONAS, synthesis_system_prompt

    set_default_persona("alice", name="Nyx", system_prompt="Speak in riddles.")
    prompt = synthesis_system_prompt("spark", owner="alice")
    assert prompt.startswith(PERSONAS["spark"])
    assert "Nyx" not in prompt


def test_assistant_prompt_composes_voice_plus_mechanical_framing():
    from src.task_scheduler import ASSISTANT_TASK_FRAMING, _compose_assistant_prompt

    composed = _compose_assistant_prompt("Speak in riddles.")
    assert composed.startswith("Speak in riddles.")
    assert composed.endswith(ASSISTANT_TASK_FRAMING)


def test_assistant_prompt_passes_legacy_blob_through_unchanged():
    from src.task_scheduler import _compose_assistant_prompt

    legacy = "You are the assistant.\n\nCORE RULE: use tools.\n\nEMAIL HANDLING: etc."
    assert _compose_assistant_prompt(legacy) == legacy


def test_assistant_prompt_empty_voice_falls_back_to_framing_only():
    from src.task_scheduler import ASSISTANT_TASK_FRAMING, _compose_assistant_prompt

    assert _compose_assistant_prompt("") == ASSISTANT_TASK_FRAMING


def _default_persona_endpoint():
    router = setup_preset_routes(MagicMock())
    return next(route.endpoint for route in router.routes if route.path == "/api/presets/default-persona")


def _persona_request(**state):
    auth_manager = SimpleNamespace(is_configured=True, users={"alice": {}})
    return SimpleNamespace(
        state=SimpleNamespace(**state),
        app=SimpleNamespace(state=SimpleNamespace(auth_manager=auth_manager)),
        client=SimpleNamespace(host="203.0.113.10"),
    )


def test_default_persona_route_requires_a_verified_browser_even_with_legacy_env(monkeypatch):
    monkeypatch.setenv("AUTH_ENABLED", "false")
    monkeypatch.setattr(
        default_persona,
        "get_default_persona",
        lambda owner, preset_manager=None: {"owner": owner},
    )

    with pytest.raises(HTTPException) as raised:
        asyncio.run(_default_persona_endpoint()(_persona_request()))
    assert raised.value.status_code == 401
    verified = _persona_request(authenticated=True, current_user="alice")
    assert asyncio.run(_default_persona_endpoint()(verified)) == {"owner": "alice"}


def test_default_persona_route_keeps_configured_auth_fail_closed(monkeypatch):
    monkeypatch.setenv("AUTH_ENABLED", "true")

    with pytest.raises(HTTPException) as raised:
        asyncio.run(_default_persona_endpoint()(_persona_request()))

    assert raised.value.status_code == 401

def test_review_rejects_stale_persona_and_preserves_saved_state(manager, monkeypatch):
    before = default_persona.factory_default()
    set_default_persona("alice", system_prompt="Be direct.", expected=before, preset_manager=manager, sync_assistant=False)
    with pytest.raises(default_persona.PersonaConflict):
        set_default_persona("alice", system_prompt="Stale draft.", expected=before, preset_manager=manager)
    monkeypatch.setattr(manager, "save", lambda data: False)
    with pytest.raises(OSError):
        set_default_persona("alice", system_prompt="Failed write.", preset_manager=manager)
    assert get_default_persona("alice", preset_manager=manager)["system_prompt"] == "Be direct."
    endpoint = next(r.endpoint for r in setup_preset_routes(manager).routes if r.path == "/api/presets")
    assert "default_personas" not in asyncio.run(endpoint())


def test_upgrade_keeps_authored_legacy_persona_fields(manager):
    legacy_name = default_persona.LEGACY_FACTORY_NAME
    legacy_prompt = default_persona.LEGACY_FACTORY_PROMPT
    defaults = {**manager.presets, "default_personas": {
        "prompt-only": {"system_prompt": legacy_prompt},
        "name-only": {"name": legacy_name},
        "legacy-edited": {"name": legacy_name, "system_prompt": "Use examples."},
        "explicit-original": {"name": legacy_name, "system_prompt": legacy_prompt},
    }}
    assert manager.save(defaults)
    assert get_default_persona("prompt-only") == {
        "name": FACTORY_NAME, "system_prompt": legacy_prompt, "is_factory": False,
    }
    assert get_default_persona("name-only") == {
        "name": legacy_name, "system_prompt": FACTORY_PROMPT, "is_factory": False,
    }
    assert get_default_persona("legacy-edited")["system_prompt"] == "Use examples."
    legacy_crew = SimpleNamespace(is_default_assistant=True, owner="new-owner",
                                  name=legacy_name, personality=legacy_prompt)
    assert default_persona.inherits_legacy_assistant_voice(legacy_crew)
    legacy_crew.owner = "explicit-original"
    assert not default_persona.inherits_legacy_assistant_voice(legacy_crew)
    legacy_crew.owner = "new-owner"
    legacy_crew.personality = "Edited before the persona record existed."
    assert not default_persona.inherits_legacy_assistant_voice(legacy_crew)


def test_custom_legacy_tuning_and_injects_are_preserved(manager):
    legacy = {"name": "Custom", "system_prompt": default_persona.LEGACY_FACTORY_PROMPT,
              "temperature": 0.3, "max_tokens": 2000, "inject_suffix": "Use citations."}
    assert manager.save({**manager.presets, "custom": legacy})
    assert manager.load()["custom"] == legacy


def test_factory_research_and_reminder_voice(manager):
    from src.deep_research import DeepResearcher
    from src.reminder_personas import synthesis_system_prompt

    researcher = DeepResearcher.__new__(DeepResearcher)
    researcher.owner = "alice"
    expected = f"You are clank. {FACTORY_PROMPT}"
    assert researcher._persona_voice_message() == [{"role": "system", "content": expected}]
    assert synthesis_system_prompt("", owner="alice").startswith(expected)


def test_scheduler_upgrades_only_inherited_assistant_voice(manager, tmp_path, monkeypatch):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from core import database
    from src.task_scheduler import TaskScheduler

    engine = create_engine(f"sqlite:///{tmp_path / 'crew.db'}")
    database.Session.__table__.create(engine)
    database.CrewMember.__table__.create(engine)
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    legacy_name = default_persona.LEGACY_FACTORY_NAME
    legacy_prompt = default_persona.LEGACY_FACTORY_PROMPT
    with sessions.begin() as db:
        db.add(database.CrewMember(id="alice", name=legacy_name, owner="alice",
                                   personality=legacy_prompt, is_default_assistant=True, greeting="Keep greeting"))
        db.add(database.CrewMember(id="bob", name=legacy_name, owner="bob",
                                   personality="Custom assistant instructions", is_default_assistant=True))
    scheduler = SimpleNamespace(_skip_owner_maintenance=lambda _owner: False)
    for owner in ("alice", "bob"):
        asyncio.run(TaskScheduler.ensure_assistant_defaults(scheduler, owner))
    with sessions() as db:
        alice, bob = db.get(database.CrewMember, "alice"), db.get(database.CrewMember, "bob")
        assert (alice.name, alice.personality, alice.greeting) == (FACTORY_NAME, FACTORY_PROMPT, "Keep greeting")
        assert (bob.name, bob.personality) == (legacy_name, "Custom assistant instructions")
