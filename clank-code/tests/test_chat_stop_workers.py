"""Chat-level Stop remains usable after the last foreground turn is gone."""
import asyncio
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI, HTTPException

from routes import chat_routes
from src import agent_runs
from src.openclank import mapped_chat_workers as mapped_runtime


@pytest.mark.asyncio
async def test_chat_activity_and_cancellation(monkeypatch):
    workers = {"one": 2, "other": 1}
    mapped = {"one": 1}
    fail = False

    class Native:
        def native_chat_activity(self, chat, *, owner):
            assert owner == "alice"
            return workers.get(chat, 0)

        async def cancel_active_turn(self, chat, *, owner, workers_only=False):
            assert workers_only == (agent_runs.get_run(chat) is None)
            if fail:
                raise RuntimeError("worker unreachable")
            return bool(workers.pop(chat, 0))

    async def mapped_workers(request, chat, owner, *, stop=False, current=None, root_operation_id=None):
        if stop and fail:
            assert root_operation_id == "root-parent"
        assert owner == "alice"
        if stop and current():
            return mapped.pop(chat, 0)
        return mapped.get(chat, 0)

    def verify(request, chat):
        if chat not in workers and chat != "one":
            raise HTTPException(404)
        return "alice"

    app = FastAPI()
    app.state.mimo_supervisor = Native()
    monkeypatch.setattr(chat_routes, "_verify_session_owner", verify)
    monkeypatch.setattr(mapped_runtime, "mapped_chat_workers", mapped_workers)
    monkeypatch.setattr(agent_runs, "_RUNS", {})
    app.include_router(chat_routes.setup_chat_routes(SimpleNamespace(), None, None, None, None, None))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://fixture") as client:
        activity = await client.get("/api/chat/activity/one")
        assert activity.headers["cache-control"] == "no-store"
        assert activity.json() == {"main_active":False, "active_workers":3, "run_id":None}
        assert (await client.post("/api/chat/stop/foreign")).status_code == 404
        assert (await client.post("/api/chat/stop/one", headers={"X-Agent-Run-ID":"old"})).status_code == 409
        assert (await client.post("/api/chat/stop/one", headers={"X-Chat-Stop-Scope":"workers"})).json()["stopped"]
        assert (await client.get("/api/chat/activity/one")).json()["active_workers"] == 0
        assert workers == {"other": 1}

        started = asyncio.Event()
        async def stream():
            started.set()
            await asyncio.Event().wait()
            yield ""
        run = agent_runs.start("one", stream(), owner="alice")
        run.root_operation_id = "root-parent"
        try:
            await started.wait()
            assert (await client.get("/api/chat/activity/one")).json()["run_id"] == run.run_id
            assert (await client.post("/api/chat/stop/one", headers={"X-Chat-Stop-Scope":"workers"})).status_code == 409
            fail = True
            response = await client.post("/api/chat/stop/one", headers={"X-Agent-Run-ID":run.run_id})
            assert response.status_code == 503
            assert await asyncio.wait_for(run.settled, 2)
            assert run.status == "stopped"
        finally:
            if not run.settled.done():
                agent_runs.stop("one", expected_run_id=run.run_id)
                await run.settled
            if run.evict_task:
                run.evict_task.cancel()


@pytest.mark.asyncio
async def test_delayed_worker_stop_spares_successor(monkeypatch):
    entered = asyncio.Event()
    release = asyncio.Event()

    async def cancel(chat, *, owner):
        original = agent_runs.get_run(chat)
        assert original is not None and not original.task.cancelling()
        entered.set()
        await release.wait()
        return True

    async def mapped(*args, **kwargs):
        return 0

    async def stream():
        await asyncio.Event().wait()
        yield ""

    app = FastAPI()
    app.state.mimo_supervisor = SimpleNamespace(cancel_active_turn=cancel)
    monkeypatch.setattr(chat_routes, "_verify_session_owner", lambda *_: "alice")
    monkeypatch.setattr(mapped_runtime, "mapped_chat_workers", mapped)
    monkeypatch.setattr(agent_runs, "_RUNS", {})
    app.include_router(chat_routes.setup_chat_routes(SimpleNamespace(), None, None, None, None, None))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://fixture") as client:
        original = agent_runs.start("chat", stream(), owner="alice")
        attempt = asyncio.create_task(client.post("/api/chat/stop/chat", headers={"X-Agent-Run-ID":original.run_id}))
        try:
            await asyncio.wait_for(entered.wait(), 2)
            successor = agent_runs.start("chat", stream(), owner="alice")
            await asyncio.wait_for(original.settled, 2)
            release.set()
            response = await asyncio.wait_for(attempt, 2)
            assert response.json() == {"stopped":True, "run_id":original.run_id}
            assert agent_runs.is_active("chat") and not successor.task.cancelling()
        finally:
            release.set()
            await attempt
            current = agent_runs.get_run("chat")
            agent_runs.stop("chat", expected_run_id=current.run_id)
            await current.settled
            for run in (original, current):
                if run.evict_task:
                    run.evict_task.cancel()
