"""Two observers and a disposable ledger, no network or provider credentials."""
import asyncio
from dataclasses import replace
from types import SimpleNamespace

from fastapi import APIRouter, FastAPI
import httpx
import pytest

from src.openclank import agent_session_gateway, learning_runtime
from src.openclank.learning_runtime import LearningRuntime, WorkerScope, WorkerConflict
from src.openclank.mapped_chat_workers import mapped_chat_workers


pytestmark = pytest.mark.asyncio
SCOPE = WorkerScope("account", "", "chat", 3)


def live():
    return True


def claim(runtime, produce, **changes):
    params = dict(run_id="run", request_id="question", role="side_chat", payload={"text": "input"},
                  current=live, produce=produce, validate=lambda value: value is not None)
    return runtime.stream(SCOPE, **{**params, **changes})


async def collect(stream):
    return [event async for event in stream]


@pytest.mark.parametrize("value", [False, 0])
async def test_duplicate_observers_reload_before_ack_and_single_charge(tmp_path, value):
    runtime = LearningRuntime(tmp_path / "jobs.db")
    calls = []
    release = asyncio.Event()

    async def produce(payload):
        calls.append(payload)
        yield {"delta": "started"}
        await release.wait()
        yield {"result": None}
        yield {"result": value, "cost": 0.25}
        pytest.fail("A second result should never be requested")

    first = claim(runtime, produce)
    assert (await anext(first))["delta"] == "started"
    observer = asyncio.create_task(collect(claim(runtime, produce)))
    await asyncio.sleep(0)
    await first.aclose()
    assert len(runtime.jobs) == 1
    release.set()
    result, = await observer
    assert result["result"] is value and result["status"] == "completed"
    runtime = LearningRuntime(runtime.path)
    assert await collect(claim(runtime, produce)) == [result]
    assert len(calls) == 1 and len(runtime.history(SCOPE, "run", current=live)) == 1
    assert result["cost"] == 0.25 and not result["delivered"]
    assert runtime.ack(SCOPE, "run", result["delivery_id"], current=live)
    assert not runtime.ack(SCOPE, "run", result["delivery_id"], current=live)
    with pytest.raises(WorkerConflict):
        await collect(claim(runtime, produce, payload={"text": "changed"}))
    with pytest.raises(WorkerConflict):
        runtime.read(replace(SCOPE, revision=4), "run", current=live)
    with pytest.raises(PermissionError):
        runtime.read(SCOPE, "run", current=lambda: False)
    assert not runtime.cancel(SCOPE, "run", current=live)


async def test_interactive_wait_resumes_after_restart_and_atomic_delivery(tmp_path):
    runtime = LearningRuntime(tmp_path / "jobs.db")

    async def reply(payload):
        yield {"result": payload["text"]}

    first, = await collect(claim(runtime, reply, interactive=True))
    runtime = LearningRuntime(runtime.path)
    assert runtime.read(SCOPE, "run", current=live)["status"] == "waiting"
    params = dict(interactive=True, previous_delivery_id=first["delivery_id"])
    second, = await collect(claim(runtime, reply, request_id="next", **params))
    with pytest.raises(WorkerConflict):
        await collect(claim(runtime, reply, request_id="racing", **params))
    with pytest.raises(WorkerConflict):
        runtime.ack_many(SCOPE, [first["delivery_id"], "unknown"], current=live)
    pending = runtime.steps(SCOPE, role="side_chat", current=live, undelivered=True)
    assert [s["request_id"] for s in pending] == ["question", "next"]
    assert runtime.ack_many(SCOPE, [first["delivery_id"], second["delivery_id"]], current=live) == 2
    assert runtime.cancel(SCOPE, "run", current=live)
    assert not runtime.steps(SCOPE, role="side_chat", current=live, undelivered=True)


async def test_stream_revocation_prevents_stale_emission_and_tool_replay(tmp_path):
    runtime = LearningRuntime(tmp_path / "jobs.db")
    allowed = True
    effects = []
    release = asyncio.Event()

    async def work(payload):
        effects.append(1)
        yield {"delta": "preview"}
        await release.wait()
        yield {"result": "secret"}

    stream = claim(runtime, work, current=lambda: allowed)
    assert (await anext(stream))["delta"] == "preview"
    allowed = False
    release.set()
    with pytest.raises(PermissionError):
        await anext(stream)
    with runtime._db() as db:
        # Simulate a server crash after claim and before final settlement.
        db.execute("UPDATE worker_steps SET status='running'")
    runtime = LearningRuntime(runtime.path)
    replay, = await collect(claim(runtime, work))
    assert replay["status"] == "interrupted" and "result" not in replay and effects == [1]


async def test_chat_stop_and_queue_saturation_release_claims(tmp_path, monkeypatch):
    runtime = LearningRuntime(tmp_path / "jobs.db", parallel=1, queued=1)
    monkeypatch.setattr(learning_runtime, "_runtime", runtime)
    auth = SimpleNamespace(account_id=lambda owner: "account", username_for_account_id=lambda account: "alice")
    req = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(auth_manager=auth)))
    started = asyncio.Event()
    effects = []

    async def slow(payload):
        effects.append(1)
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            yield {"result": "too late"}

    first = asyncio.create_task(collect(claim(runtime, slow)))
    await asyncio.wait_for(started.wait(), 2)
    second = asyncio.create_task(collect(claim(runtime, slow, run_id="second")))
    await asyncio.sleep(0)
    assert await mapped_chat_workers(req, "chat", "alice") == 2
    with pytest.raises(WorkerConflict, match="queue full"):
        await collect(claim(runtime, slow, run_id="third"))
    assert await mapped_chat_workers(req, "chat", "alice", stop=True) == 2
    for events in await asyncio.wait_for(asyncio.gather(first, second), 2):
        assert events[-1]["status"] == "cancelled" and "result" not in events[-1]
    assert not runtime.jobs and effects == [1]

    async def quick(payload):
        yield {"result": 1}

    assert (await collect(claim(runtime, quick, run_id="third")))[0]["result"] == 1


async def test_local_diagnostics_and_session_gateway(tmp_path, monkeypatch):
    runtime = LearningRuntime(tmp_path / "jobs.db")
    monkeypatch.setattr(learning_runtime, "_runtime", runtime)
    identity = SimpleNamespace(owner="alice", account_id="account", current=live, credential_kind="cookie")
    monkeypatch.setattr(agent_session_gateway, "capture_identity", lambda *_: identity)
    monkeypatch.setattr(agent_session_gateway, "_session", lambda *_:
                        SimpleNamespace(archived=False, workspace_id=None, transcript_revision=3))
    app = FastAPI()
    router = APIRouter()
    agent_session_gateway.install_session_gateway(router)
    app.include_router(router)
    base = "/sessions/chat/learning-workers"
    secret = "synthetic-example-credential"
    monkeypatch.setenv("EXAMPLE_SECRET", secret)

    async def work(payload):
        yield {"result": "example " + secret}

    with pytest.raises(WorkerConflict):
        await collect(claim(runtime, work, private=True))
    with pytest.raises(WorkerConflict):
        await collect(claim(runtime, work, payload={"headers": {"Authorization": secret}}))
    assert not runtime.diagnostic(SCOPE, current=live)["enabled"]
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.post(base + "/diagnostics?enabled=true")).json()["enabled"]
        event, = await collect(claim(runtime, work))
        diagnostic = (await client.post(base + "/diagnostics")).json()
        assert secret not in str(diagnostic) and "side_chat" in diagnostic["exchanges"]
        assert event["accepted_at_ms"] > 0 and secret not in event["result"]
        assert secret.encode() not in runtime.path.read_bytes()
        assert (await client.get(base + "/run")).json() == {k:v for k,v in event.items() if k != "result"}
        result = await client.post(base + "/run/ack", params={"delivery_id":event["delivery_id"]})
        assert result.status_code == 409
        assert not runtime.read(SCOPE, "run", current=live)["delivered"]
        other, = await collect(claim(runtime, work, role="result", run_id="other"))
        result = await client.post(base + "/other/ack", params={"delivery_id":other["delivery_id"]})
        assert result.json() == {"acknowledged": True}
        assert not (await client.post(base + "/diagnostics?enabled=false")).json()["exchanges"]
        identity.credential_kind = "api"
        assert (await client.get(base + "/run")).status_code == 403
