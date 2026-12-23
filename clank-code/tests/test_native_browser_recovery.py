"""Disposable Host restart around the browser's original native run receipt."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
import uuid

from src.openclank import native_browser_recovery as recovery


_CASES = ("checkpoint", "replay", "lost", "pending", "foreign", "acp", "stopped", "error", "forged", "edited", "replay_error", "legacy_error")
_CHAT = {name: f"native-{name}" for name in _CASES}
_ROOT = {name: "root_" + f"{i + 1:032x}" for i, name in enumerate(_CASES)}
_MARKER = {name: str(uuid.UUID(int=(4 << 76) + (2 << 62) + i)) for i, name in enumerate(_CASES)}
_ACCOUNT = "subject-alice"
_IDENTITY = {"subject_id": _ACCOUNT, "username": "alice", "auth_generation": 5}
_EPOCH = b"j" * 16
_RUNTIME_EPOCH = b"r" * 16


async def _seed():
    from core.database import BrowserTurnReceipt, ChatMessage, Session, SessionLocal
    from src import agent_runs
    from src.openclank.generated.openclank_agent_supervisor_v1_pb2 import OwnerRef, RuntimeBinding, SessionBinding

    from src.openclank.native_turn_state import mark_native_dispatch, native_turn_state, observe_native_terminal

    with SessionLocal() as db:
        for name in _CASES:
            db.add(Session(id=_CHAT[name], owner="alice", name=name, endpoint_url="", model="fixture", message_count=1))
        db.flush()
        for name in _CASES:
            db.add(BrowserTurnReceipt(session_id=_CHAT[name], marker=_MARKER[name],
                                      request_hash="a" * 64, root_id=_ROOT[name]))
            db.add(ChatMessage(id=_ROOT[name], session_id=_CHAT[name], role="user", content="once",
                               meta_data=json.dumps({"root_operation_id": _ROOT[name], "client_turn_id": _MARKER[name]})))
        db.add(ChatMessage(id="fake-assistant", session_id=_CHAT["forged"], role="assistant", content="forged answer",
                           meta_data=json.dumps({"native_browser_root": _ROOT["forged"], "native_browser_status": "done"})))
        db.commit()
    runtime = RuntimeBinding(owner=OwnerRef(**_IDENTITY), runtime_id="runtime", epoch=_RUNTIME_EPOCH, generation=9)
    for name in set(_CASES) - {"acp"}:
        assert recovery.claim(_CHAT[name], "alice", _ROOT[name], account=_ACCOUNT)
        binding = SessionBinding(session_id=_CHAT[name], runtime=runtime)
        assert recovery.bind(_CHAT[name], "alice", _ROOT[name], _IDENTITY, binding, _EPOCH, 12)
        if name in {"checkpoint", "replay"}:
            scope = {"workspace_id": "", "workspace_directory": "/fixture", "engine_session_id": f"ses_{name}"}
            native_turn_state(owner="alice", session_id=_CHAT[name], binding=scope, turn_id=_ROOT[name])
            identity = mark_native_dispatch(owner="alice", session_id=_CHAT[name], binding=scope, turn_id=_ROOT[name],
                                            identity=_IDENTITY, session=binding, semantic_epoch=_EPOCH)
            if name == "checkpoint":
                assert observe_native_terminal(owner="alice", session_id=_CHAT[name], binding=scope, turn_id=_ROOT[name],
                                               scope=identity, item=_event(name, 15, "run_completed"))
    assert recovery.checkpoint(_CHAT["checkpoint"], "alice", _ROOT["checkpoint"], "done", "already exact")
    assert recovery.checkpoint(_CHAT["stopped"], "alice", _ROOT["stopped"], "stopped", "confirmed partial")
    assert recovery.checkpoint(_CHAT["legacy_error"], "alice", _ROOT["legacy_error"], "error", "")
    transcript = recovery.TerminalText(_ROOT["error"])
    assert recovery.checkpoint(_CHAT["error"], "alice", _ROOT["error"],
                               *transcript.accept(_event("error", 15, "error_upsert")))
    assert recovery.checkpoint(_CHAT["edited"], "alice", _ROOT["edited"], "done", "must not attach")
    with SessionLocal() as db:
        db.query(ChatMessage).filter_by(id=_ROOT["edited"]).one().content = "a changed user message"
        db.commit()

    async def stream():
        await asyncio.Future()
        yield ""

    run = agent_runs.start(_CHAT["checkpoint"], stream(), owner="alice", run_id=_ROOT["checkpoint"],
                           client_turn_id=_MARKER["checkpoint"])
    assert agent_runs.get_run(_CHAT["checkpoint"]) is run
    # Abrupt process loss skips detached generator and daemon cleanup.
    os._exit(0)


def _event(name, seq, op, *, text=None, offset=0, turn=None):
    payload = json.dumps({"text": text} if text is not None else {}).encode()
    if op == "error_upsert":
        payload = json.dumps({"safe_message": "Skill reference missing.", "code": "skill_missing",
                              "raw": "private trace"}).encode()
    return {
        "type": "event", "owner_subject_id": _ACCOUNT, "session_id": _CHAT[name],
        "runtime_id": "runtime", "runtime_epoch": _RUNTIME_EPOCH.hex(), "runtime_generation": 9,
        "run_id": turn or _ROOT[name], "turn_id": turn or _ROOT[name], "semantic_epoch": _EPOCH,
        "seq": seq, "op": op, "entity_kind": "text" if text is not None else "turn",
        "entity_id": "body" if text is not None else turn or _ROOT[name], "payload_json": payload,
        "payload_sha256": hashlib.sha256(payload).digest(), "append_offset_utf8_bytes": offset,
    }


async def _recover(*, daemon_present):
    from fastapi import FastAPI, Request
    import httpx

    from core.database import ChatMessage, Session, SessionLocal
    from core.models import set_session_manager_instance
    from core.session_manager import SessionManager
    from src.openclank.conversation_archive import configure_conversation_archive_owner_resolver
    from routes.chat_routes import setup_chat_routes
    from src import agent_runs

    resolve_account = lambda user: _ACCOUNT if user == "alice" else None
    resolve_user = lambda account: "alice" if account == _ACCOUNT else None
    configure_conversation_archive_owner_resolver(resolve_account, resolve_user)
    sessions = SessionManager()
    set_session_manager_instance(sessions)
    app = FastAPI()
    calls = []

    @app.middleware("http")
    async def authenticate(request: Request, call_next):
        request.state.authenticated = True
        request.state.current_user = request.headers.get("fixture-user", "alice")
        return await call_next(request)

    async def attach_semantic(*, session, since_seq, semantic_epoch, grade, **identity):
        name = session.session_id.removeprefix("native-")
        assert daemon_present and name in {"replay", "lost", "pending", "forged", "replay_error"}
        assert identity == _IDENTITY
        assert (since_seq, semantic_epoch, grade) == (12, _EPOCH, "delta")
        calls.append(name)
        if name in {"lost", "forged"}:
            yield {"type": "error", "error": {"code": "replay_gap"}}
            return
        yield _event(name, 13, "run_completed", turn="other-root")
        yield _event(name, 14, "text_append", text="🙂")
        if name == "replay_error":
            yield _event(name, 15, "error_upsert")
        if name == "replay":
            yield _event(name, 15, "text_append", text=" exact", offset=4)
            yield _event(name, 16, "run_completed")

    async def unexpected(**kwargs):
        raise AssertionError("Recovery must not submit or open an actor")

    app.state.mimo_supervisor = SimpleNamespace(
        _identity=lambda owner: _IDENTITY if owner == "alice" else None,
        client=SimpleNamespace(attach_semantic=attach_semantic, run_turn=unexpected, open_session=unexpected),
    ) if daemon_present else None
    app.state.auth_manager = SimpleNamespace(account_id=resolve_account, username_for_account_id=resolve_user)
    app.state.capture_original_credential = lambda request, owner, account: (
        lambda: request.headers.get("fixture-credential") == "live")
    app.state.session_manager = sessions
    app.include_router(setup_chat_routes(sessions, None, None, None, None, None))
    assert agent_runs.get_run(_CHAT["checkpoint"]) is None

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://fixture", headers={"fixture-credential": "live"}) as client:
        async def status(name, **headers):
            return await client.get(f"/api/chat/stream_status/{_CHAT[name]}",
                                    headers={"X-Client-Turn-ID": _MARKER[name], **headers})

        # Device/owner/credential changes do not expose the journal or saved reply.
        assert (await status("foreign", **{"fixture-user": "bob"})).status_code == 404
        assert (await status("foreign", **{"fixture-credential": "revoked"})).status_code == 404
        assert (await status("acp")).json()["status"] == "saved"
        reload = await client.get(f"/api/chat/stream_status/{_CHAT['checkpoint']}")
        if daemon_present:
            assert reload.json()["status"] == "native_saved"
        else:
            assert reload.status_code == 404
        for name, body in (("checkpoint", "already exact"), ("replay", "🙂 exact")):
            result = await status(name)
            assert result.status_code == 200, result.text
            receipt = result.json()
            assert receipt["status"] == "saved", (name, receipt)
            response = await client.get(f"/api/chat/resume/{_CHAT[name]}", headers={"X-Agent-Run-ID": _ROOT[name]})
            assert response.headers["X-Agent-Run-ID"] == _ROOT[name]
            assert "event: replay_settled" in response.text and receipt["message_id"] in response.text
            with SessionLocal() as db:
                rows = db.query(ChatMessage).filter_by(session_id=_CHAT[name], role="assistant").all()
                assert [(row.id, row.content) for row in rows] == [(receipt["message_id"], body)]
                native = db.get(Session, _CHAT[name]).mimo_state["native_text_v1"]["turns"][_ROOT[name]]
                assert native["state"] == "terminal_observed"
                assert native["terminal"]["sequence"] == (15 if name == "checkpoint" else 16)
                if name == "checkpoint":
                    assert native["host_text"]["assistant_id"] == receipt["message_id"]
                    assert native["host_text"]["assistant_sha256"] == hashlib.sha256(body.encode()).hexdigest()
                else:
                    assert "host_text" not in native
        for name in ("stopped", "error", "replay_error", "legacy_error"):
            result = (await status(name)).json()
            assert (result["status"], result["run_id"]) == ("stopped" if name == "stopped" else "error", _ROOT[name]), result
            with SessionLocal() as db:
                row = db.query(ChatMessage).filter_by(session_id=_CHAT[name], role="assistant").one()
                if name == "stopped":
                    assert row.content == "confirmed partial"
                elif name == "legacy_error":
                    assert "No error details were saved" in row.content
                else:
                    assert row.content == ("🙂\n\n" if name == "replay_error" else "") + "Skill reference missing."
                    assert json.loads(row.meta_data)["error"]["code"] == "skill_missing"
                    assert "private trace" not in row.meta_data
        assert (await status("forged")).json()["status"] == "native_unknown"
        assert (await status("edited")).json()["status"] == "native_unknown"
        assert (await status("lost")).json()["status"] == "native_unknown"
        assert (await client.get(f"/api/chat/resume/{_CHAT['foreign']}", headers={
            "X-Agent-Run-ID": _ROOT["checkpoint"],
        })).status_code == 404
        assert (await status("pending")).json()["status"] == ("native_pending" if daemon_present else "native_unknown")

    assert sorted(calls) == (["forged", "lost", "pending", "replay", "replay_error"] if daemon_present else [])


def test_browser_run_survives_disposable_host_restart(tmp_path):
    cwd = Path(__file__).resolve().parents[1]
    env = {
        **os.environ, "DATABASE_URL": f"sqlite:///{tmp_path / 'chat.db'}",
        "OPEN_CLANK_DATA_DIR": str(tmp_path), "FM_DB_PATH": str(tmp_path / "memory.db"),
        "OPENCLANK_MEMORY_STORE_PROFILE": "legacy-v16",
        "OPENCLANK_CONVERSATION_ARCHIVE_DB": str(tmp_path / "conversation.sqlite3"),
        "PYTHONPATH": os.pathsep.join(filter(None, [str(cwd), os.environ.get("PYTHONPATH")])),
    }
    for phase in ("seed", "replay", "settled"):
        proc = subprocess.run([sys.executable, str(Path(__file__).resolve()), phase], cwd=cwd, env=env,
                              capture_output=True, text=True, timeout=35)
        assert proc.returncode == 0, proc.stdout + proc.stderr


if __name__ == "__main__":
    if sys.argv[1] == "seed":
        asyncio.run(_seed())
    else:
        asyncio.run(_recover(daemon_present=sys.argv[1] == "replay"))


def test_public_driver_reason_preserves_detail_and_ignores_private_error():
    failure = {"safe_message": "Provider returned HTTP 429", "code": "provider_error", "error": "private"}
    message = recovery.driver_message(failure)
    assert "429" in message and "quota" in message and "private" not in message
    failure["safe_message"] = "A specific tool result failed validation."
    assert recovery.driver_message(failure) == failure["safe_message"]
    del failure["safe_message"]
    assert "provider_error" in recovery.driver_message(failure) and "private" not in recovery.driver_message(failure)
