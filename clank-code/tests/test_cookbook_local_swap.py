import asyncio
import os
from pathlib import Path
import sys

import httpx
import pytest

from src.openclank import cookbook_local_swap as swap


pytestmark = pytest.mark.skipif(sys.platform != "linux", reason="Linux owned-process lifecycle")

BACKEND = r"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import sys
import time

port, alias, model = sys.argv[1:]
fixture = Path(model)

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        content = json.dumps({"data": [{"id": alias if fixture.name != "wrong.gguf" else "wrong"}]}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if body["model"] != alias:
            self.send_error(409)
            return
        self.send_response(200)
        if body.get("stream"):
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            self.wfile.write(b"data: first\n\n")
            self.wfile.flush()
            deadline = time.monotonic() + 10
            while not fixture.with_suffix(".release").exists() and time.monotonic() < deadline:
                time.sleep(0.01)
            self.wfile.write(b"data: last\n\n")
        else:
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"backend": fixture.name}).encode())

ThreadingHTTPServer(("127.0.0.1", int(port)), Handler).serve_forever()
"""


async def wait_until(condition):
    async with asyncio.timeout(10):
        while not condition():
            await asyncio.sleep(0.05)


@pytest.fixture
def fake_backend(tmp_path, monkeypatch):
    fixture = tmp_path / "backend.py"
    fixture.write_text(BACKEND)
    monkeypatch.setattr(swap, "supported", lambda: True)

    def preflight(model, filename, context, parallel, resident_weights):
        path = Path(filename)
        st = path.stat()
        return path, (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns)

    monkeypatch.setattr(swap, "_preflight", preflight)
    monkeypatch.setattr(swap, "_backend_command", lambda path, port, alias, *_: [
        os.path.realpath(sys.executable), "-u", str(fixture), str(port), alias, str(path),
    ])
    return tmp_path


@pytest.mark.asyncio
async def test_real_loopback_handoff_drains_stream_before_owned_exit(fake_backend):
    state_path = fake_backend / "serve.json"
    manager = swap.LocalSwaps(state_path)
    owner = "alice"
    old = fake_backend / "old.gguf"
    new = fake_backend / "new.gguf"
    old.touch()
    new.touch()
    registrations = []

    async def register(url, model):
        registrations.append((url, model))
        return {"revision": 1}

    def check_binding(record):
        assert record["binding"]["revision"] == 1

    try:
        await manager.request_swap(owner, 0, "old", str(old), 4096, 1, register, check_binding)
        await wait_until(lambda: manager.status(owner)["revision"] == 1)
        await wait_until(lambda: not manager.status(owner)["busy"])
        url, model = registrations[0]
        old_target = manager.records[owner]["active"]
        async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
            async with client.stream("POST", url + "/chat/completions", json={"model": model, "stream": True}) as response:
                response.raise_for_status()
                lines = response.aiter_lines()
                assert await anext(lines) == "data: first"
                await manager.request_swap(owner, 1, "new", str(new), 4096, 1, register, check_binding)
                await wait_until(lambda: manager.status(owner)["revision"] == 2)
                assert manager.status(owner)["draining"]
                assert swap._command_matches(old_target["pid"], old_target)
                fresh = await client.post(url + "/chat/completions", json={"model": model})
                assert fresh.json() == {"backend": "new.gguf"}
                assert len(registrations) == 1
                old.with_suffix(".release").touch()
                assert [line async for line in lines] == ["", "data: last", ""]
            await wait_until(lambda: not manager.status(owner)["draining"])
            assert not swap._command_matches(old_target["pid"], old_target)
            assert manager.status(owner)["running"]
        await manager.close()
        manager = swap.LocalSwaps(state_path)
        await manager.start()
        async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
            await wait_until(lambda: all(server.started for server, _ in manager.servers.values()))
            fetched = await client.post(url + "/chat/completions", json={"model": model})
            assert fetched.json() == {"backend": "new.gguf"}
    finally:
        if manager.loaded:
            record = manager.records[owner]
            await manager.close()
            for target in (record.get("pending"), record.get("active"), record.get("retiring")):
                if target:
                    await swap._stop_owned(target)


@pytest.mark.asyncio
async def test_stale_binding_and_cancel_keep_current_target(fake_backend, monkeypatch):
    path = fake_backend / "model.gguf"
    path.touch()
    manager = swap.LocalSwaps(fake_backend / "state.json")
    owner = "alice"
    release_probe = asyncio.Event()

    async def register(*_):
        return {"revision": 1}

    def check_binding(_):
        if release_probe.is_set():
            raise swap.SwapError("stale binding")

    launch = manager._ready

    async def wait_probe(target):
        if target["model"] != "old":
            await release_probe.wait()
        await launch(target)

    monkeypatch.setattr(manager, "_ready", wait_probe)
    try:
        await manager.request_swap(owner, 0, "old", str(path), 4096, 1, register, check_binding)
        await wait_until(lambda: not manager.status(owner)["busy"])
        old = manager.records[owner]["active"]
        await manager.request_swap(owner, 1, "cancelled", str(path), 4096, 1, register, check_binding)
        await wait_until(lambda: manager.status(owner)["pending"] == "cancelled")
        with pytest.raises(swap.SwapError, match="changed"):
            manager.cancel(owner, "stale-operation")
        manager.cancel(owner, manager.status(owner)["operation_id"])
        await wait_until(lambda: not manager.status(owner)["busy"])
        assert manager.status(owner)["model"] == "old"
        assert manager.status(owner)["error"] == "Staging cancelled"
        await manager.request_swap(owner, 1, "stale", str(path), 4096, 1, register, check_binding)
        release_probe.set()
        await wait_until(lambda: not manager.status(owner)["busy"])
        assert manager.records[owner]["active"] == old
        assert manager.status(owner)["error"] == "stale binding"
    finally:
        record = manager.records[owner]
        await manager.close()
        for target in (record.get("pending"), record.get("active"), record.get("retiring")):
            if target:
                await swap._stop_owned(target)


@pytest.mark.asyncio
async def test_unready_candidate_is_removed_without_replacing_active(fake_backend, monkeypatch):
    good = fake_backend / "good.gguf"
    wrong = fake_backend / "wrong.gguf"
    good.touch()
    wrong.touch()
    manager = swap.LocalSwaps(fake_backend / "state.json")
    owner = "alice"

    async def register(*_):
        return {"revision": 1}

    def check_binding(_):
        pass

    try:
        await manager.request_swap(owner, 0, "good", str(good), 4096, 1, register, check_binding)
        await wait_until(lambda: not manager.status(owner)["busy"])
        old = manager.records[owner]["active"]
        monkeypatch.setattr(swap, "READY_TIMEOUT", 1)
        await manager.request_swap(owner, 1, "wrong", str(wrong), 4096, 1, register, check_binding)
        await wait_until(lambda: bool((manager.records[owner].get("pending") or {}).get("pid")))
        staged = manager.records[owner]["pending"]
        await wait_until(lambda: not manager.status(owner)["busy"])
        assert manager.records[owner]["active"] == old
        assert "did not become ready" in manager.status(owner)["error"]
        assert not swap._command_matches(staged["pid"], staged)
    finally:
        record = manager.records[owner]
        await manager.close()
        for target in (record.get("pending"), record.get("active"), record.get("retiring")):
            if target:
                await swap._stop_owned(target)


def test_preflight_declines_insufficient_ram(tmp_path, monkeypatch):
    gguf = tmp_path / "cached.gguf"
    gguf.write_bytes(b"GGUF")
    monkeypatch.setattr(swap, "supported", lambda: True)
    monkeypatch.setattr(swap, "_available_ram_gib", lambda: 0.01)
    monkeypatch.setattr(swap, "get_models", lambda: [{
        "name": "catalog/model", "parameter_count": "7B", "context_length": 4096,
    }])
    with pytest.raises(swap.SwapError, match="Insufficient measured RAM"):
        swap._preflight("catalog/model", str(gguf), 4096, 1)
