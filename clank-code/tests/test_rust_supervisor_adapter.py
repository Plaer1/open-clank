from __future__ import annotations

import pytest

from src.openclank.rust_supervisor_adapter import RustSupervisorAdapter


def test_rust_adapter_is_health_only_and_fail_closed():
    adapter = RustSupervisorAdapter("/tmp/not-connected-supervisor.sock", "fixture-session")
    assert adapter.backend_name == "rust"
    assert adapter.available_models() == []
    assert adapter.readiness()["ready"] is False


@pytest.mark.asyncio
async def test_rust_adapter_rejects_turn_admission_until_lifecycle_closes():
    adapter = RustSupervisorAdapter("/tmp/not-connected-supervisor.sock", "fixture-session")
    with pytest.raises(Exception, match="health-only"):
        await adapter.admit_provider_control("alice")


@pytest.mark.asyncio
async def test_rust_adapter_keeps_declared_root_lifecycle_baseline(monkeypatch, tmp_path):
    class HealthClient:
        async def health(self):
            return {"transport": True, "protocol": True, "ready": False}

        async def close(self):
            return None

    monkeypatch.setattr("src.openclank.rust_supervisor_adapter.RustSupervisorClient", lambda *_args: HealthClient())
    target = tmp_path / "state.txt"
    target.write_text("before")
    adapter = RustSupervisorAdapter("fixture.sock", "fixture-session", declared_roots=[str(tmp_path)])
    await adapter.start()
    target.write_text("after")
    await adapter.stop()
    receipt = adapter.readiness()["history_capture"]
    assert receipt["coverage"] == "DeclaredRootsBaseline"
    assert receipt["before"]["manifest_digest"] != receipt["after"]["manifest_digest"]


@pytest.mark.asyncio
async def test_native_host_pins_focus_and_does_not_resubmit_after_restart(tmp_path, monkeypatch):
    import json
    from uuid import uuid4

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from core.database import ChatMessage, Session
    from src.openclank.generated.openclank_agent_supervisor_v1_pb2 import OwnerRef, RuntimeBinding
    from src.openclank.rust_supervisor_adapter import _NativeRuntime

    class TextClient:
        opened = []
        submitted = []

        async def open_session(self, **request):
            self.opened.append(request)
            return {"session": {"session_id": request["session_id"]}, "semantic_epoch": b"s" * 16}

        async def run_turn(self, **request):
            self.submitted.append(request)
            yield {"op": "text_append", "entity_kind": "text", "payload_json": b'{"text":"one"}'}
            raise ConnectionError("fixture disconnected after submission")

    client = TextClient()
    monkeypatch.setattr("src.openclank.rust_supervisor_adapter.RustSupervisorClient", lambda *_args: client)
    engine = create_engine(f"sqlite:///{tmp_path / 'host.db'}")
    Session.__table__.create(engine)
    ChatMessage.__table__.create(engine)
    session_factory = sessionmaker(bind=engine)
    monkeypatch.setattr("core.database.SessionLocal", session_factory)
    chat_id = uuid4().hex
    with session_factory() as db:
        db.add(Session(id=chat_id, owner="alice", name="native", endpoint_url="", model="fixture"))
        db.add(ChatMessage(id="turn-id", session_id=chat_id, role="user", content="Hello"))
        db.commit()

    def new_runtime():
        supervisor = RustSupervisorAdapter(
            str(tmp_path / "native.sock"), "fixture",
            native_text_models={"connection/model": "fixture/model"},
            native_owner_identity=lambda owner: ("account-id", 8) if owner == "alice" else None,
        )
        supervisor._health.update(transport=True, protocol=True)
        binding = RuntimeBinding(
            owner=OwnerRef(subject_id="account-id", username="alice", auth_generation=8),
            runtime_id="runtime-fixture", epoch=uuid4().bytes, generation=8,
        )
        return _NativeRuntime(supervisor, "alice", supervisor._identity("alice"), binding, None)

    def stream(runtime, **envelope):
        return runtime.run_turn(
            chat_id, [{"role": "user", "content": "Hello"}],
            owner="alice", model="connection/model", cwd=str(tmp_path),
            turn_envelope={"root_operation_id": "turn-id", **envelope},
        )

    with pytest.raises(Exception, match="tool-free"):
        await anext(stream(new_runtime()))
    assert not client.opened
    from src.default_persona import capture_style_turn
    from src.openclank.response_style import style_instruction
    def style(account):
        return capture_style_turn(owner="alice", account_id=account, chat_id=chat_id,
                                  root_operation_id="turn-id", mode="brief", revision=2)

    with pytest.raises(Exception, match="different turn"):
        await anext(stream(new_runtime(), allowed_tools=[], _private_style_turn=style("another-account")))
    first = stream(new_runtime(), allowed_tools=[], system_prompt="Teach with examples.",
                   _private_style_turn=style("account-id"))
    assert await anext(first) == 'data: {"delta": "one"}\n\n'
    with pytest.raises(Exception, match="outcome could not be confirmed"):
        await anext(first)
    with pytest.raises(Exception, match="already admitted"):
        await anext(stream(new_runtime(), allowed_tools=[]))
    assert len(client.submitted) == 1
    packet = json.loads(client.submitted[0]["prompt_json"])
    assert packet["system_prompt"] == "Teach with examples.\n\n" + style_instruction("brief")
    assert packet["text"] == "Hello"
    from src.openclank.native_turn_state import inspect_native_startup_receipts
    startup = inspect_native_startup_receipts()
    assert startup.malformed is False
    assert startup.unresolved is True
    assert startup.allows_startup is True
    assert startup.clear is False
    with session_factory() as db:
        claim = db.query(Session).filter_by(id=chat_id).one().mimo_state["native_text_v1"]["turns"]["turn-id"]
        assert claim["state"] == "submitted"
        assert claim["account_id"] == "account-id"
        assert "terminal" not in claim
    fresh, reopened = [json.loads(call["config_json"]) for call in client.opened]
    assert fresh["restore"] is False
    assert reopened == {**fresh, "restore": True}

    import hashlib
    from src.openclank.native_turn_state import observe_native_replayed_terminal

    # An offline fence keeps the original submitted claim and deduplication intact.
    from copy import deepcopy

    def replace_claim(receipt):
        with session_factory() as db:
            row = db.query(Session).filter_by(id=chat_id).one()
            state = deepcopy(row.mimo_state)
            state["native_text_v1"]["turns"]["turn-id"] = receipt
            row.mimo_state = state
            db.commit()

    replace_claim({"state": "claimed"})
    assert inspect_native_startup_receipts().clear
    with pytest.raises(Exception, match="already admitted"):
        await anext(stream(new_runtime(), allowed_tools=[]))
    replace_claim({"state": "claimed", "runtime_id": claim["runtime_id"]})
    assert inspect_native_startup_receipts().malformed
    assert not inspect_native_startup_receipts().allows_startup
    replace_claim(claim)

    fence = {"root": "turn-id", "outcome": "unknown", "stopped_invocation": "b" * 32,
             "runtime_id": claim["runtime_id"], "receipt_sha256": hashlib.sha256(
                 json.dumps(claim, sort_keys=True, separators=(",", ":")).encode()).hexdigest()}
    replace_claim({**claim, "offline_runtime_fence": fence})
    assert inspect_native_startup_receipts().clear
    with pytest.raises(Exception, match="already admitted"):
        await anext(stream(new_runtime(), allowed_tools=[]))
    replace_claim({**claim, "offline_runtime_fence": {**fence, "root": "another-turn"}})
    assert inspect_native_startup_receipts().malformed
    replace_claim({**claim, "runtime_generation": claim["runtime_generation"] + 1,
                   "offline_runtime_fence": fence})
    assert inspect_native_startup_receipts().malformed
    replace_claim(claim)

    item = {
        "type": "event", "op": "run_completed", "entity_kind": "turn", "entity_id": "turn-id",
        "owner_subject_id": "account-id", "session_id": chat_id, "turn_id": "turn-id", "run_id": "turn-id",
        "runtime_id": claim["runtime_id"], "runtime_epoch": claim["runtime_epoch"],
        "runtime_generation": claim["runtime_generation"], "semantic_epoch": b"s" * 16, "seq": 12,
        "payload_json": b"{}", "payload_sha256": hashlib.sha256(b"{}").digest(),
    }
    def replay(event, live=True):
        return observe_native_replayed_terminal(owner="alice", session_id=chat_id, turn_id="turn-id",
                                                item=event, current=lambda: live)
    assert not replay({**item, "semantic_epoch": b"x" * 16})
    assert not replay(item, live=False)
    assert inspect_native_startup_receipts().unresolved
    assert inspect_native_startup_receipts().allows_startup
    assert replay(item)
    assert inspect_native_startup_receipts().clear


@pytest.mark.asyncio
async def test_native_question_requires_live_owner_and_exact_session():
    from types import SimpleNamespace

    from src.openclank.native_question_handler import NativeQuestionHandler

    calls = []

    async def resolve(**request):
        calls.append(request)
        return {"accepted": True}

    runtime = SimpleNamespace(
        owner="alice", is_alive=lambda owner: owner == "alice",
        managed=None,
        supervisor=SimpleNamespace(client=SimpleNamespace(resolve_native_question=resolve)),
        identity={"subject_id": "alice-id", "username": "alice", "auth_generation": 1},
    )
    handler = NativeQuestionHandler(runtime)
    turn = SimpleNamespace(turn_id="root", session=SimpleNamespace(session_id="chat"))
    request_id, _ = handler.present(turn, {"question_id": "que_id", "questions": [{
        "question": "Proceed?", "options": [{"label": "Yes"}], "multiple": False, "custom": False,
    }]})
    assert await handler.resolve_result(request_id, owner="bob", session_id="chat", answers=[["Yes"]], rejected=False) == "stale"
    assert await handler.resolve_result(request_id, owner="alice", session_id="other", answers=[["Yes"]], rejected=False) == "stale"
    assert await handler.resolve_result(request_id, owner="alice", session_id="chat", answers=[["No"]], rejected=False) == "invalid_answer"
    assert not calls
    assert await handler.resolve_result(request_id, owner="alice", session_id="chat", answers=[["Yes"]], rejected=False) == "accepted"
    assert calls[0]["question_id"] == "que_id"
    assert await handler.resolve_result(request_id, owner="alice", session_id="chat", answers=None, rejected=True) == "stale"


@pytest.mark.asyncio
@pytest.mark.parametrize("outcome", ["correct", "dismiss", "timeout"])
async def test_native_question_retry_requires_explicit_rejection(outcome):
    import asyncio
    import json
    from types import SimpleNamespace
    from src.openclank.native_o08_turn import NativeO08Turn
    from src.openclank.native_question_handler import NativeQuestionHandler

    policy = {"version": 1, "allowedTools": ["question"], "disabledTools": [], "hiddenTools": [], "blockAllToolCalls": False}
    async def fresh(_tool):
        return policy

    authority = NativeO08Turn(session_id="ses_question", root="root", revision=1, current=lambda: True,
                              initial_policy=policy, resolve_policy=fresh, tool_limit=1, known_tools={"question"})
    call = {**authority.identity, "toolCallID": "call", "toolName": "question"}
    receipt = await authority.handle("admit", json.dumps({**call, "kind": "tool", "argumentsSHA256": "a" * 64}))
    event = {"tool_call_id": "call", "question_id": "que_test", "receipt_id": receipt["receiptID"],
             "arguments_sha256": "a" * 64, "questions": [{"question": "Which?", "options": []}]}
    assert await authority.question_current(event, presenting=True)
    started, release = asyncio.Event(), asyncio.Event()
    calls = []

    async def resolve(**request):
        calls.append(request["answers"])
        if len(calls) == 1:
            started.set()
            await release.wait()
            if outcome == "timeout":
                raise TimeoutError
            return {"accepted": False, "error": {"code": "question_invalid_answer"}}
        return {"accepted": True}

    runtime = SimpleNamespace(owner="alice", is_alive=lambda _: True, identity={}, managed=None,
                              supervisor=SimpleNamespace(client=SimpleNamespace(resolve_native_question=resolve)))
    handler = NativeQuestionHandler(runtime)
    turn = SimpleNamespace(turn_id="root", session=SimpleNamespace(session_id="chat"))
    request_id, _ = handler.present(turn, event, authority=authority)

    def submit(value):
        return handler.resolve_result(request_id, owner="alice", session_id="chat", current=lambda: True,
                                      answers=[[value]] if value else None, rejected=value is None)

    assert await submit("\ud800") == "invalid_answer"
    first = asyncio.create_task(submit("one"))
    await asyncio.wait_for(started.wait(), timeout=2)
    assert await submit(None) == "stale"
    release.set()
    if outcome == "timeout":
        with pytest.raises(TimeoutError):
            await first
        assert await submit("two") == "stale"
        assert calls == [[["one"]]]
        return
    assert await first == "invalid_answer"
    assert await submit(None if outcome == "dismiss" else "two") == "accepted"
    assert await submit("three") == "stale"
    assert calls == [[["one"]], None if outcome == "dismiss" else [["two"]]]


def test_native_source_receipt_requires_exact_runtime_and_canonical_text(tmp_path):
    import hashlib
    import json
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from core.database import BrowserTurnReceipt, ChatMessage, Session
    from src.openclank.generated.openclank_agent_supervisor_v1_pb2 import OwnerRef, RuntimeBinding, SessionBinding
    from src.openclank.native_browser_recovery import NativeBrowserReply

    engine = create_engine(f"sqlite:///{tmp_path / 'source-host.db'}")
    for model in (Session, ChatMessage, BrowserTurnReceipt):
        model.__table__.create(engine)
    factory = sessionmaker(bind=engine)
    runtime = RuntimeBinding(
        owner=OwnerRef(subject_id="account-alice", username="alice", auth_generation=2),
        runtime_id="fixture-runtime", epoch=b"r" * 16, generation=8,
    )
    binding = SessionBinding(runtime=runtime, session_id="chat", workspace_id="work")
    scope = {
        "account_id": "account-alice", "auth_generation": 2, "workspace_id": "work",
        "runtime_id": runtime.runtime_id, "runtime_epoch": runtime.epoch.hex(),
        "runtime_generation": runtime.generation, "semantic_epoch": (b"s" * 16).hex(),
    }
    browser = {
        "marker": "marker", "account": "account-alice", "workspace": "work", "auth_generation": 2,
        "root_digest": hashlib.sha256(b"question").hexdigest(),
        "epoch": scope["semantic_epoch"], "binding": binding.SerializeToString().hex(),
        "checkpoint": {"status": "done", "reply": "exact reply"},
    }
    terminal = {
        "state": "terminal_observed", **scope,
        "terminal": {"status": "completed", "sequence": 2, "payload_sha256": hashlib.sha256(b"{}").hexdigest()},
    }
    state = {
        "native_browser_v1": {"root": browser},
        "native_text_v1": {"binding": {}, "turns": {"root": terminal}},
    }
    with factory() as db:
        chat = Session(id="chat", owner="alice", name="fixture", workspace_id="work", endpoint_url="", model="fixture", mimo_state=state)
        db.add(chat)
        db.flush()
        db.add(BrowserTurnReceipt(session_id="chat", marker="marker", root_id="root", request_hash="x"))
        db.add(ChatMessage(id="root", session_id="chat", role="user", content="question", meta_data=json.dumps({
            "root_operation_id": "root", "client_turn_id": "marker",
        })))
        db.add(ChatMessage(id="assistant", session_id="chat", role="assistant", content="altered reply"))
        db.commit()

        reply = NativeBrowserReply("alice", "root", "done", lambda: True)
        reply.settle(db, chat, "assistant")
        assert "host_text" not in chat.mimo_state["native_text_v1"]["turns"]["root"]
        db.rollback()

        assistant = db.query(ChatMessage).filter_by(id="assistant").one()
        assistant.content = "exact reply"
        reply.settle(db, chat, "assistant")
        db.commit()
    with factory() as db:
        receipt = db.query(Session).filter_by(id="chat").one().mimo_state["native_text_v1"]["turns"]["root"]
        assert receipt["host_text"]["user_id"] == "root"
        assert receipt["host_text"]["assistant_id"] == "assistant"
        assert receipt["host_text"]["assistant_sha256"] == hashlib.sha256(b"exact reply").hexdigest()



@pytest.mark.asyncio
async def test_owner_rollover_waits_for_confirmation_before_replacement(monkeypatch):
    from types import SimpleNamespace

    generation = 2
    events = []
    confirmed = False

    class Client:
        async def retire_owner_runtime(self, **request):
            events.append(("retire", request["auth_generation"]))
            return {"accepted": confirmed, "error": None if confirmed else {
                "code": "runtime_retirement_uncertain", "safe_message": "Unable to confirm reaping",
                "phase": "runtime_actor", "retryable": False,
            }}

    adapter = RustSupervisorAdapter(
        "/tmp/not-connected.sock", "fixture",
        native_owner_identity=lambda _: ("fixture-account", generation),
        native_text_models={"connection/model": "fixture/model"},
    )
    adapter.client = Client()
    adapter._health.update(transport=True, protocol=True)

    async def activate(owner, identity):
        events.append(("activate", identity["auth_generation"]))
        async def stop():
            events.append(("stop", identity["auth_generation"]))
        return SimpleNamespace(owner=owner, identity=identity, binding=object(), retiring=False, stop=stop)

    monkeypatch.setattr(adapter, "_activate", activate)
    old = await adapter.for_owner("alice")
    generation = 3
    with pytest.raises(Exception, match="confirm reaping"):
        await adapter.for_owner("alice")
    assert old.retiring and adapter._runtimes["alice"] is old
    assert events == [("activate", 2), ("stop", 2), ("retire", 2)]
    confirmed = True
    new = await adapter.for_owner("alice")
    assert new.identity["auth_generation"] == 3
    assert events[-3:] == [("stop", 2), ("retire", 2), ("activate", 3)]


@pytest.mark.asyncio
async def test_chat_stop_cancels_exact_worker_executions_after_parent_finished(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, Mock

    from src.openclank.native_managed_provider import NativeManagedProvider
    from src.openclank.rust_supervisor_adapter import _NativeRuntime

    adapter = RustSupervisorAdapter("unused", "fixture", native_owner_identity=lambda name: ("alice-id", 1) if name == "alice" else None)
    adapter._health.update(transport=True, protocol=True)
    managed = NativeManagedProvider.__new__(NativeManagedProvider)
    managed._pending = {}
    managed._store = Mock()
    runtime = _NativeRuntime(adapter, "alice", adapter._identity("alice"), None, None, managed)
    from src.openclank.generated.openclank_agent_supervisor_v1_pb2 import SessionBinding
    session = SessionBinding(session_id="chat")
    runtime.sessions["chat"] = session
    adapter._runtimes["alice"] = runtime

    def add(chat, actor, root):
        child = Mock(_checkpoint=None)
        child.identity = dict(actorID=actor, rootOperationID=root, executionRevision=9, innerTurnID=actor + "-inner")
        item = SimpleNamespace(session_id=chat, actor_id=actor, root_operation_id=root, ingress_id=actor,
                               binding=SimpleNamespace(binding_id=actor), o08_turn=child, fenced=False)
        managed._pending[actor] = item
        return item
    one = add("chat", "detached", "old-root")
    two = add("chat", "nested", "new-root")
    other = add("elsewhere", "other", "old-root")
    async def retire(entry):
        managed._pending.pop(entry.ingress_id, None)
    managed._retire_entry = retire

    attempts = []
    fail_once = True
    async def cancel(**req):
        nonlocal fail_once
        assert req["subject_id"] == "alice-id" and req["session"] is session
        assert one.fenced and two.fenced and not other.fenced
        assert req["action"] == "CANCEL_EXECUTION"
        attempts.append((req["actor_id"], req["arguments"]))
        if req["actor_id"] == "nested" and fail_once:
            fail_once = False
            return {"result": {"stopped": False}}
        return {"result": {"stopped": True}}
    monkeypatch.setattr(adapter.client, "actor_input", cancel)
    monkeypatch.setattr(adapter.client, "cancel_turn", AsyncMock(return_value={"accepted":True}))
    assert adapter.native_chat_activity("chat", owner="alice") == 2
    assert not adapter.native_chat_activity("chat", owner="bob")
    assert not await adapter.cancel_active_turn("chat", owner="bob")
    runtime.active_turns["chat"] = {"internal"}
    internal = add("chat", "main", "internal")
    with pytest.raises(Exception, match="could not be confirmed for all executions"):
        await adapter.cancel_active_turn("chat", owner="alice", workers_only=True)
    assert not internal.fenced
    assert adapter.native_chat_activity("chat", owner="alice") == 1
    adapter.client.cancel_turn.assert_not_awaited()
    assert attempts[0] == ("detached", dict(executionRevision=9, rootOperationID="old-root", innerTurnID="detached-inner"))

    runtime.active_turns["chat"] = {"new-root"}
    assert await adapter.cancel_active_turn("chat", owner="alice")
    assert adapter.client.cancel_turn.await_args.kwargs["turn"].turn_id == "new-root"
    assert [a for a,_ in attempts] == ["detached", "nested", "nested"]
    assert not adapter.native_chat_activity("chat", owner="alice") and not other.fenced


@pytest.mark.asyncio
async def test_native_worker_enrollment_cannot_publish_after_stop():
    import asyncio
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, Mock

    from src.openclank.native_managed_provider import NativeManagedProvider, ManagedProviderCallbackError

    managed = NativeManagedProvider.__new__(NativeManagedProvider)
    managed._closed = False
    managed._store = Mock()
    enrollment_started = asyncio.Event()
    complete_enrollment = asyncio.Event()
    child = Mock(_retired=False, host_schemas=[])
    release = AsyncMock()

    async def enroll(*args):
        enrollment_started.set()
        await complete_enrollment.wait()
        return lambda: True, release

    parent = SimpleNamespace(ingress_id="entry", session_id="chat", root_operation_id="root", actor_id="main",
        binding=Mock(binding_id="binding"),runtime_model="connection/model", live=lambda:True, redeemed=True,
        grant_id=None, fenced=False, o08_turn=Mock(register_child=AsyncMock(return_value=child)), enroll_worker=enroll)
    managed._pending = {parent.ingress_id: parent}
    managed.prepare = AsyncMock()
    opening = asyncio.create_task(managed.prepare_child(parent, {"arguments":'{"operation":{"action":"spawn"}}'},
                                  {"sessionID":"session","actorID":"worker","executionRevision":1}, allowed_tools=set(), cancel=None))
    await enrollment_started.wait()
    managed.fence("chat", "root")
    complete_enrollment.set()
    with pytest.raises(ManagedProviderCallbackError, match="stopped during enrollment"):
        await opening
    release.assert_awaited_once()
    managed.prepare.assert_not_awaited()
    child.retire_actor.assert_called_once()
