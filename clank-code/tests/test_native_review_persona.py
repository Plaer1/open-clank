"""Capture synthetic prompts at the Rust native provider packet boundary."""
import hashlib
import json
from uuid import uuid4

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from core import database
from routes import chat_routes
from routes.chat_helpers import extract_preset, session_persona_override
from src.chat_handler import ChatHandler
from src import default_persona
from src.openclank import vibe_check
from src.openclank.generated.openclank_agent_supervisor_v1_pb2 import OwnerRef, RuntimeBinding
from src.openclank.response_style import MODES, style_instruction
from src.openclank.rust_supervisor_adapter import RustSupervisorAdapter, _NativeRuntime
from src.preset_manager import PresetManager


@pytest.mark.asyncio
@pytest.mark.parametrize(("style", "review"), [(mode, False) for mode in MODES] + [("brief", True)])
async def test_native_factory_persona_and_review_at_provider_packet(tmp_path, monkeypatch, style, review):
    engine = create_engine(f"sqlite:///{tmp_path / 'host.db'}")
    database.Session.__table__.create(engine)
    database.ChatMessage.__table__.create(engine)
    factory = sessionmaker(bind=engine)
    monkeypatch.setattr(database, "SessionLocal", factory)
    monkeypatch.setattr(chat_routes, "SessionLocal", factory)
    chat, root, owner, account = "test-chat", "test-root", "alice", "test-account"
    user_text = "/vibe-check retry behavior" if review else "Synthetic question"
    with factory.begin() as db:
        db.add(database.Session(id=chat, name=chat, owner=owner, endpoint_url="", model="fixture"))
        db.add(database.ChatMessage(id=root, session_id=chat, role="user", content=user_text))

    presets = PresetManager(str(tmp_path))
    monkeypatch.setattr(default_persona, "_preset_manager", presets)
    handler = ChatHandler.__new__(ChatHandler)
    handler.preset_manager = presets
    preset = session_persona_override(chat, extract_preset(handler, None, owner=owner))
    identity = dict(owner=owner, account_id=account, chat_id=chat, root_operation_id=root)
    endpoint = chat_routes._turn_envelope(
        session_id=chat, owner=owner, workspace=str(tmp_path), model="model", mode="chat",
        incognito=False, allowed_tools=[], preset=preset, memory_read_allowed=False,
        no_memory=review, _factory_account_id=account, root_operation_id=root,
    )
    base = f"Your name is clank. {default_persona.FACTORY_PROMPT}"
    assert preset.character_name == "clank" and endpoint["system_prompt"] == base
    if review:
        turn = vibe_check.prepare(
            chat=chat, owner=owner, account=account, workspace="", root=root,
            text=user_text, prefs={"vibe_check_enabled": True}, current=lambda: True,
        )
        assert turn.active
        vibe_check.apply_guidance(endpoint, turn)
        assert endpoint["allowed_tools"] == [] and endpoint["interaction_policy"] == "guide_only"
        expected = base + "\n\n" + turn.prompt
    else:
        proof = endpoint["_private_factory_persona"]
        commitment = default_persona.read_factory_envelope(proof, **identity)
        assert commitment["textSHA256"] == hashlib.sha256(base.encode()).hexdigest()
        assert default_persona.verify_factory_envelope(proof, **identity, system_prompt=base)
        assert not default_persona.verify_factory_envelope(proof, **identity, system_prompt=base + " ")
        expected = base
    if style != "normal":
        expected += "\n\n" + style_instruction(style)
    style_turn = default_persona.capture_style_turn(**identity, mode=style, revision=2)
    endpoint["_private_style_turn"] = style_turn
    if not review and style != "normal":
        styled = default_persona.bind_factory_style_envelope(proof, style_turn, None, expected, **identity)
        values = default_persona.read_factory_envelope(styled, **identity)
        assert values["factorySHA256"] == commitment["textSHA256"]
        assert values["textSHA256"] == hashlib.sha256(expected.encode()).hexdigest()
        assert values["styleMode"] == style and values["styleRevision"] == 2

    class CapturingClient:
        packets = []

        async def open_session(self, **request):
            return {"session": {"session_id": request["session_id"]}, "semantic_epoch": b"s" * 16}

        async def run_turn(self, **request):
            self.packets.append(json.loads(request["prompt_json"]))
            yield {"op": "text_append", "entity_kind": "text", "payload_json": b'{"text":"fixture"}'}
            raise ConnectionError("No live provider in the fixture")

    client = CapturingClient()
    monkeypatch.setattr("src.openclank.rust_supervisor_adapter.RustSupervisorClient", lambda *_: client)
    supervisor = RustSupervisorAdapter(
        str(tmp_path / "fixture.sock"), "fixture",
        native_text_models={"connection/model": "fixture/model"},
        native_owner_identity=lambda value: (account, 8) if value == owner else None,
    )
    supervisor._health.update(transport=True, protocol=True)
    binding = RuntimeBinding(owner=OwnerRef(subject_id=account, username=owner, auth_generation=8),
                             runtime_id="fixture-runtime", epoch=uuid4().bytes, generation=8)
    runtime = _NativeRuntime(supervisor, owner, supervisor._identity(owner), binding, None)
    stream = runtime.run_turn(
        chat, [{"role": "system", "content": base}, {"role": "user", "content": user_text}],
        owner=owner, model="connection/model", cwd=str(tmp_path), turn_envelope=endpoint,
    )
    assert await anext(stream) == 'data: {"delta": "fixture"}\n\n'
    with pytest.raises(Exception, match="outcome could not be confirmed"):
        await anext(stream)
    assert len(client.packets) == 1
    packet = client.packets[0]
    assert packet["system_prompt"] == expected
    assert packet["system_prompt"].count("Your name is clank.") == 1
    assert packet["allowed_tools"] == []
