"""Managed Linux llama.cpp endpoints with durable target generations."""

from __future__ import annotations

import asyncio
import contextlib
from functools import lru_cache
import json
import logging
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import sys
import uuid

import httpx
import uvicorn
from starlette.requests import Request
from starlette.responses import JSONResponse, Response, StreamingResponse

from core.atomic_io import atomic_write_json
from services.hwfit.fit import assess_configuration
from services.hwfit.models import get_models


logger = logging.getLogger(__name__)
LOOPBACK = "127.0.0.1"
READY_TIMEOUT = 180


class SwapError(ValueError):
    pass


def supported():
    return (sys.platform == "linux" and hasattr(os, "pidfd_open")
            and hasattr(signal, "pidfd_send_signal") and bool(shutil.which("llama-server")))


def _socket(port=0):
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((LOOPBACK, port))
        return sock
    except BaseException:
        sock.close()
        raise


def _url(port):
    return f"http://{LOOPBACK}:{port}/v1"


def _command_matches(pid, target):
    try:
        proc = Path(f"/proc/{pid}")
        if proc.stat().st_uid != os.getuid():
            return False
        raw = (proc / "cmdline").read_bytes().rstrip(b"\0").split(b"\0")
        if [os.fsdecode(arg) for arg in raw] != target["argv"]:
            return False
        executable = (proc / "exe").stat()
        return [executable.st_dev, executable.st_ino] == target["executable"]
    except (OSError, ValueError):
        return False


def _owned_handle(target):
    """Open the pidfd before checking identity, so PID reuse cannot retarget a signal."""
    recorded = target.get("pid")
    candidates = [recorded] if recorded else (
        int(proc.name) for proc in Path("/proc").iterdir() if proc.name.isdigit()
    )
    for pid in candidates:
        try:
            fd = os.pidfd_open(pid)
        except OSError:
            continue
        if _command_matches(pid, target):
            return fd
        os.close(fd)
    return None


def _owns_listener(target):
    pid = target.get("pid")
    if not pid or not _command_matches(pid, target):
        return False
    address = f"0100007F:{target['port']:04X}"
    try:
        listeners = {
            columns[9] for row in Path(f"/proc/{pid}/net/tcp").read_text().splitlines()[1:]
            if len(columns := row.split()) > 9 and columns[1] == address and columns[3] == "0A"
        }
        for fd in Path(f"/proc/{pid}/fd").iterdir():
            with contextlib.suppress(OSError):
                dest = os.readlink(fd)
                if dest.startswith("socket:[") and dest[8:-1] in listeners:
                    return _command_matches(pid, target)
    except OSError:
        pass
    return False


async def _stop_owned(target):
    fd = _owned_handle(target)
    if fd is None:
        return
    try:
        exited = asyncio.Event()
        loop = asyncio.get_running_loop()
        loop.add_reader(fd, exited.set)
        try:
            with contextlib.suppress(ProcessLookupError):
                signal.pidfd_send_signal(fd, signal.SIGTERM)
            try:
                await asyncio.wait_for(exited.wait(), 10)
            except TimeoutError:
                with contextlib.suppress(ProcessLookupError):
                    signal.pidfd_send_signal(fd, signal.SIGKILL)
                await asyncio.wait_for(exited.wait(), 5)
        finally:
            loop.remove_reader(fd)
    finally:
        os.close(fd)


def _available_ram_gib():
    """Use the Linux memory observation and any enclosing cgroup v2 limits."""
    try:
        match = re.search(r"^MemAvailable:\s+(\d+) kB$", Path("/proc/meminfo").read_text(), re.M)
        if not match:
            raise ValueError("MemAvailable missing")
        available = int(match[1]) * 1024
        cgroup = next((row[3:] for row in Path("/proc/self/cgroup").read_text().splitlines()
                       if row.startswith("0::")), None)
        if cgroup is not None:
            root = Path("/sys/fs/cgroup")
            group = root / cgroup.lstrip("/")
            for current in (group, *group.parents):
                if current != root and root not in current.parents:
                    break
                limit = current / "memory.max"
                if limit.is_file() and (raw := limit.read_text().strip()) != "max":
                    available = min(available, int(raw) - int((current / "memory.current").read_text()))
    except (OSError, ValueError) as exc:
        raise SwapError("Fresh available RAM is required to check overlap") from exc
    return max(0, available) / 2**30


def _preflight(model_name, file_name, context, parallel, resident_weights_gib=0):
    if not supported():
        raise SwapError("Managed serve needs Linux and an installed llama-server on PATH")
    catalog = get_models()
    model = next((entry for entry in catalog if entry.get("name") == model_name), None)
    if model is None:
        matches = [entry for entry in catalog if any(
            isinstance(source, dict) and source.get("repo") == model_name
            for source in entry.get("gguf_sources") or ()
        )]
        model = matches[0] if len(matches) == 1 else None
    if model is None:
        raise SwapError("Overlap sizing needs a model with an exact Cookbook catalog match")
    if not (type(context) is int and 1 <= context <= (model.get("context_length") or 0)):
        raise SwapError("Requested context exceeds the catalog limit or is invalid")
    if not (type(parallel) is int and 1 <= parallel <= 64 and context >= parallel):
        raise SwapError("Requested parallel slot count is invalid")
    path = Path(file_name).expanduser()
    try:
        if not path.is_absolute() or path.suffix.lower() != ".gguf" or not path.is_file():
            raise SwapError("Select an existing local GGUF file")
        if re.search(r"-\d{5}-of-\d{5}\.gguf$", path.name, re.I):
            raise SwapError("Managed serve currently needs a single-file GGUF")
        with path.open("rb") as handle:
            if handle.read(4) != b"GGUF":
                raise SwapError("The selected file has no GGUF header")
            st = os.fstat(handle.fileno())
    except OSError as exc:
        raise SwapError("Unable to read the selected GGUF") from exc
    # MemAvailable can include reclaimable file-backed pages mapped by the
    # active model. Reserve its weights while both servers may touch them.
    system = {"available_ram_gb": max(0, _available_ram_gib() - resident_weights_gib)}
    fit = assess_configuration(
        model, system, quant="GGUF", context=context, engine="llamacpp", parallel=parallel,
        weights_gib=st.st_size / 2**30, kv_type="f16",
    )
    if fit["status"] != "fits_estimate":
        raise SwapError("Insufficient measured RAM for the requested model to stage")
    return path, (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns)


def _backend_command(path, port, alias, context, parallel):
    binary = str(Path(shutil.which("llama-server")).resolve(strict=True))
    return [binary, "--model", str(path), "--host", LOOPBACK, "--port", str(port),
            "--alias", alias, "--ctx-size", str(context), "--parallel", str(parallel),
            "--n-gpu-layers", "0"]


class LoopbackServer(uvicorn.Server):
    def capture_signals(self):
        return contextlib.nullcontext()


class LeasedStream(StreamingResponse):
    def __init__(self, upstream, release):
        super().__init__(upstream.aiter_bytes(), status_code=upstream.status_code,
                         media_type=upstream.headers.get("content-type"))
        self.upstream = upstream
        self.release = release

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            try:
                await self.upstream.aclose()
            finally:
                self.release()


class LocalSwaps:
    def __init__(self, path):
        self.path = Path(path)
        self.records = {}
        self.users = {}
        self.active_requests = {}
        self.jobs = {}
        self.operations = {}
        self.servers = {}
        self.io = None
        self.lock = None
        self.serial = asyncio.Lock()
        self.loaded = False
        self.children = set()

    def save(self):
        atomic_write_json(str(self.path), self.records)

    async def start(self):
        if self.loaded:
            return
        if sys.platform != "linux":
            raise SwapError("Managed local serve is available on Linux")
        import fcntl
        self.path.parent.mkdir(parents=True, exist_ok=True)
        lock = open(str(self.path) + ".lock", "a+b")
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.records = json.loads(self.path.read_text()) if self.path.exists() else {}
        except (OSError, ValueError) as exc:
            lock.close()
            raise SwapError("Managed serve state is unavailable") from exc
        self.lock = lock
        self.io = httpx.AsyncClient(timeout=httpx.Timeout(10, read=None), trust_env=False)
        self.loaded = True
        for owner, record in self.records.items():
            if record.get("active"):
                try:
                    await self._listen(owner, record["port"])
                except (OSError, RuntimeError):
                    record["error"] = "Could not restore the loopback endpoint"
                    continue
            self._job(owner, self._recover(owner))

    async def close(self):
        if not self.loaded:
            return
        for task in self.jobs.values():
            task.cancel()
        await asyncio.gather(*self.jobs.values(), return_exceptions=True)
        for server, _ in self.servers.values():
            server.should_exit = True
        await asyncio.gather(*(task for _, task in self.servers.values()), return_exceptions=True)
        self.servers.clear()
        await self.io.aclose()
        self.lock.close()
        self.loaded = False

    async def _listen(self, owner, port):
        if owner in self.servers:
            return self.records[owner]["port"]
        sock = _socket(port)
        actual = sock.getsockname()[1]

        async def ingress(scope, receive, send):
            if scope["type"] == "websocket":
                await send({"type": "websocket.close"})
                return
            request = Request(scope, receive)
            if request.headers.get("host") != f"{LOOPBACK}:{actual}" or request.headers.get("origin"):
                response = JSONResponse({"error": "Direct loopback access required"}, status_code=403)
            else:
                response = await self.forward(owner, request)
            await response(scope, receive, send)

        server = LoopbackServer(uvicorn.Config(
            ingress, access_log=False, lifespan="off", interface="asgi3", ws="none",
            timeout_graceful_shutdown=5,
        ))
        task = asyncio.create_task(server.serve(sockets=[sock]))
        self.servers[owner] = server, task
        # Binding the socket before scheduling the server reserves the port.
        return actual

    def _job(self, owner, work):
        task = asyncio.create_task(work)
        self.jobs[owner] = task
        self.operations[owner] = uuid.uuid4().hex

        def finished(done):
            if self.jobs.get(owner) is done:
                self.jobs.pop(owner, None)
                self.operations.pop(owner, None)
            if not done.cancelled() and (exc := done.exception()):
                logger.error("Cookbook lifecycle operation failed: %s", exc)

        task.add_done_callback(finished)

    def status(self, owner):
        record = self.records.get(owner, {})
        active = record.get("active") or {}
        pending = record.get("pending") or {}
        return {
            "supported": supported(),
            "revision": record.get("revision", 0),
            "model": active.get("model"),
            "pending": pending.get("model"),
            "busy": owner in self.jobs,
            "operation_id": self.operations.get(owner),
            "draining": bool(record.get("retiring")),
            "running": bool(active and _command_matches(active.get("pid") or 0, active)),
            "binding": record.get("binding"),
            "error": record.get("error"),
        }

    async def request_swap(self, owner, expected, model, path, context, parallel, register, check_binding):
        async with self.serial:
            await self.start()
            record = self.records.get(owner)
            if expected != (record or {}).get("revision", 0) or self.jobs:
                raise SwapError("Managed serve revision changed or an operation is in progress")
            if record and record.get("binding"):
                check_binding(record)
            if not record:
                record = {"revision": 0, "route_model": f"cookbook/local-{uuid.uuid4().hex}"}
                self.records[owner] = record
            if owner not in self.servers:
                record["port"] = await self._listen(owner, record.get("port", 0))
            self._job(owner, self._swap(owner, record, model, path, context, parallel, register, check_binding))
            return self.status(owner)

    async def _swap(self, owner, record, model, filename, context, parallel, register, check_binding):
        target = None
        try:
            resident_weights = sum(
                (generation.get("active") or {}).get("weights_gib", 0)
                for generation in self.records.values()
            )
            path, file_identity = await asyncio.to_thread(
                _preflight, model, filename, context, parallel, resident_weights,
            )
            with _socket() as reserved:
                port = reserved.getsockname()[1]
            alias = f"cookbook-backend-{uuid.uuid4().hex}"
            argv = _backend_command(path, port, alias, context, parallel)
            binary = Path(argv[0]).stat()
            target = {
                "model": model, "port": port, "alias": alias,
                "weights_gib": file_identity[2] / 2**30,
                "argv": argv, "executable": [binary.st_dev, binary.st_ino],
            }
            record["pending"] = target
            record.pop("error", None)
            self.save()
            st = path.stat()
            if (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns) != file_identity:
                raise SwapError("The selected model file changed during preflight")
            proc = await asyncio.create_subprocess_exec(
                *target["argv"], start_new_session=True, stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
            )
            target["pid"] = proc.pid
            self.save()
            reap = asyncio.create_task(proc.wait())
            self.children.add(reap)
            reap.add_done_callback(self.children.discard)
            await self._ready(target)
            if not record.get("binding"):
                record["binding"] = await register(_url(record["port"]), record["route_model"])
                self.save()
            check_binding(record)
            # No await between reading/writing the ingress pointer and persisting it.
            replacement = {**record, "active": target, "pending": None,
                           "retiring": record.get("active"), "revision": record["revision"] + 1}
            self.records[owner] = replacement
            try:
                self.save()
            except BaseException:
                self.records[owner] = record
                raise
            target = None
            await self._recover(owner)
        except asyncio.CancelledError:
            record["error"] = "Staging cancelled"
            raise
        except (OSError, ValueError, TimeoutError, httpx.HTTPError) as exc:
            record["error"] = str(exc)
        finally:
            if target is not None:
                await _stop_owned(target)
            if self.records[owner] is record:
                record.pop("pending", None)
                self.save()

    async def _ready(self, target):
        try:
            async with asyncio.timeout(READY_TIMEOUT):
                while Path(f"/proc/{target['pid']}").exists():
                    try:
                        async with asyncio.timeout(5):
                            if _owns_listener(target):
                                base = _url(target["port"])
                                health = await self.io.get(base.removesuffix("/v1") + "/health")
                                models = await self.io.get(base + "/models")
                                ids = {item["id"] for item in models.json().get("data", [])}
                                if health.status_code == 200 and models.status_code == 200 and ids == {target["alias"]}:
                                    return
                    except (TimeoutError, httpx.HTTPError, ValueError, KeyError, TypeError):
                        pass
                    await asyncio.sleep(0.25)
        except TimeoutError as exc:
            raise SwapError("Staged model did not become ready before the deadline") from exc
        raise SwapError("Staged model exited before it became ready")

    async def _recover(self, owner):
        record = self.records[owner]
        for slot in ("pending", "retiring"):
            target = record.get(slot)
            if not target:
                continue
            event = self.active_requests.get(target["alias"])
            if event:
                while not event.is_set():
                    try:
                        await asyncio.wait_for(event.wait(), 0.5)
                    except TimeoutError:
                        active = record.get("active")
                        if (slot == "retiring" and active
                                and not _command_matches(active.get("pid") or 0, active)
                                and _owns_listener(target)):
                            # The new backend died while the previous one could
                            # still serve. Keep existing streams on their leases.
                            rollback = {**record, "active": target, "retiring": active,
                                        "revision": record["revision"] + 1,
                                        "error": "Replacement exited during drain. Restored the previous model."}
                            self.records[owner] = rollback
                            try:
                                self.save()
                            except BaseException:
                                self.records[owner] = record
                                raise
                            await self._recover(owner)
                            return
            await _stop_owned(target)
            record[slot] = None
            self.save()

    def cancel(self, owner, operation_id):
        record = self.records.get(owner, {})
        if record.get("retiring"):
            raise SwapError("The new model is active and the previous model is draining")
        if not operation_id or self.operations.get(owner) != operation_id:
            raise SwapError("The staging operation changed")
        job = self.jobs.get(owner)
        if job:
            job.cancel()
        return self.status(owner)

    async def stop(self, owner, expected, check_binding):
        async with self.serial:
            await self.start()
            record = self.records.get(owner)
            if not record or not record.get("active"):
                return self.status(owner)
            if record["revision"] != expected or owner in self.jobs:
                raise SwapError("Managed serve revision changed or an operation is in progress")
            check_binding(record)
            replacement = {**record, "retiring": record["active"], "active": None,
                           "revision": record["revision"] + 1}
            self.records[owner] = replacement
            try:
                self.save()
            except BaseException:
                self.records[owner] = record
                raise
            self._job(owner, self._recover(owner))
            return self.status(owner)

    def acquire(self, owner):
        record = self.records.get(owner, {})
        target = record.get("active")
        if not target:
            raise SwapError("Managed model is unavailable")
        alias = target["alias"]
        self.users[alias] = self.users.get(alias, 0) + 1
        self.active_requests.setdefault(alias, asyncio.Event())
        return target, record["route_model"]

    def release(self, alias):
        remaining = self.users[alias] - 1
        if remaining:
            self.users[alias] = remaining
        else:
            del self.users[alias]
            self.active_requests.pop(alias).set()

    async def forward(self, owner, request):
        record = self.records.get(owner, {})
        path = request.url.path
        if path == "/v1/models" and request.method == "GET":
            models = [{"id": record["route_model"], "object": "model"}] if record.get("active") else []
            return JSONResponse({"object": "list", "data": models})
        if request.method != "POST" or path != "/v1/chat/completions":
            return JSONResponse({"error": "Unsupported managed model operation"}, status_code=404)
        try:
            data = await request.json()
            if not isinstance(data, dict) or data.get("model") != record.get("route_model"):
                raise SwapError("Managed model ID does not match")
            target, _ = self.acquire(owner)
        except (ValueError, TypeError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=409)
        alias = target["alias"]
        transferred = False
        try:
            if not _owns_listener(target):
                return JSONResponse({"error": "Managed backend is unavailable"}, status_code=503)
            upstream = await self.io.send(self.io.build_request(
                "POST", _url(target["port"]) + "/chat/completions", json={**data, "model": alias},
            ), stream=True)
            media_type = upstream.headers.get("content-type")
            if not data.get("stream") or upstream.status_code >= 400:
                try:
                    raw = await upstream.aread()
                    return Response(raw, status_code=upstream.status_code, media_type=media_type)
                finally:
                    await upstream.aclose()

            transferred = True
            return LeasedStream(upstream, lambda: self.release(alias))
        except httpx.HTTPError:
            return JSONResponse({"error": "Managed backend transport failed"}, status_code=503)
        finally:
            if not transferred:
                self.release(alias)


@lru_cache(maxsize=8)
def local_swaps_for(state_path):
    return LocalSwaps(Path(state_path).with_name("cookbook-local-serves.json"))
