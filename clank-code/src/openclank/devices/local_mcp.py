"""Private Gribble MCP client. One native consent session per selected chat."""
import asyncio
import os
import re
from pathlib import Path

from fastapi import HTTPException

from .delivery import COMMAND_SCHEMAS, _ERRORS, _validate_result, validate_params
from .registry import DeviceError

BINDING = "gribble_local"
BROWSER = frozenset(k for k in COMMAND_SCHEMAS if k.startswith(("tabs.", "page.", "downloads.")))


def local_origin(request):
    host = request.headers.getlist("host")
    if (len(host) != 1 or not re.fullmatch(r"(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?", host[0])
            or not request.client or request.client.host not in ("127.0.0.1", "::1")
            or request.headers.getlist("sec-fetch-site") != ["same-origin"]
            or any(k.startswith(("forwarded", "x-forwarded-", "cf-", "x-real-ip")) for k in request.headers)):
        return None
    return request.url.scheme + "://" + host[0]


def executable():
    name = "gribble-mcp.exe" if os.name == "nt" else "gribble-mcp"
    configured = os.environ.get("OPEN_CLANK_GRIBBLE_MCP")
    candidates = [Path(configured)] if configured else [
        Path.home()/".local/bin"/name, Path("/usr/local/bin")/name, Path("/usr/bin")/name,
        Path("/Applications/Gribble.app/Contents/MacOS")/name]
    for path in candidates:
        if path.is_absolute() and path.is_file() and os.access(path, os.X_OK):
            return str(path.resolve())
    raise HTTPException(503, "Install gribble-mcp on this computer or set OPEN_CLANK_GRIBBLE_MCP.")


def _sdk():
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client
    return ClientSession, StdioServerParameters, stdio_client


class Desktop:
    binding = BINDING
    policy = 1
    tab = None
    name = "Gribble · MCP"

    def __init__(self, account, workspace, origin):
        self.account, self.workspace, self.origin = account, workspace, origin
        self.ready = asyncio.get_running_loop().create_future()
        self.lock = asyncio.Lock()
        self.dispatched = set()
        self.calls = asyncio.Queue(1)
        self.worker = asyncio.create_task(self._serve())

    async def _serve(self):
        # Keep SDK context entry and exit in the same task, even across turns.
        pending = self.ready
        try:
            ClientSession, StdioServerParameters, stdio_client = await asyncio.to_thread(_sdk)
            params = StdioServerParameters(command=executable(), args=[], cwd=str(Path.home()),
                                           env={k: os.environ[k] for k in ("XDG_RUNTIME_DIR", "XDG_DATA_HOME", "XDG_CONFIG_HOME")
                                                if k in os.environ})
            async with stdio_client(params) as streams, ClientSession(*streams) as client:
                await client.initialize()
                self.methods = BROWSER.intersection(tool.name for tool in (await client.list_tools()).tools)
                if not self.methods:
                    raise ValueError("No browser tools")
                pending.set_result(True)
                while True:
                    method, args, live, pending = await asyncio.wait_for(self.calls.get(), 600)
                    if pending.cancelled() or not live():
                        if not pending.done():
                            pending.set_result(None)
                        continue
                    reply = await client.call_tool(method, args)
                    if reply.is_error:
                        code = getattr(reply.content[0], "text", "") if reply.content else ""
                        if code not in _ERRORS:
                            code = "failed"
                        pending.set_exception(DeviceError(409, code, _ERRORS[code]))
                    else:
                        pending.set_result(_validate_result(method, args, reply.structured_content))
        except Exception:
            if not pending.done():
                if pending is self.ready:
                    pending.set_result(False)
                else:
                    pending.set_exception(DeviceError(409, "unknown_outcome", _ERRORS["unknown_outcome"]))
        finally:
            if not pending.done():
                pending.cancel()

    def close(self):
        self.worker.cancel()

    def public(self):
        return dict(binding=self.binding, name=self.name, policy=1)

    def device(self, account):
        if account != self.account or self.worker.done() or self.worker.cancelling():
            raise HTTPException(409, "Reconnect Gribble on this computer.")
        return dict(platform="local", browser=True, alarms=False, capabilities=self.methods)

    async def call(self, method, args, live, request_id):
        validate_params(method, args)
        async with self.lock:
            if not live() or method not in self.methods or self.worker.done():
                raise HTTPException(403, "Gribble access changed.")
            if request_id in self.dispatched:
                raise DeviceError(409, "unknown_outcome", _ERRORS["unknown_outcome"])
            if len(self.dispatched) >= 8192:
                self.close()
                raise HTTPException(409, "Reconnect Gribble to continue.")
            self.dispatched.add(request_id)
            reply = asyncio.get_running_loop().create_future()
            self.calls.put_nowait((method, args, live, reply))
            try:
                async with asyncio.timeout(90):
                    while not reply.done():
                        await asyncio.wait({reply}, timeout=0.5)
                        if not live():
                            self.close()
                            raise HTTPException(409, "The browser session ended.")
                    result = reply.result()
            except asyncio.CancelledError:
                self.close()
                raise
            except TimeoutError:
                self.close()
                raise HTTPException(504, "Check Gribble before retrying. The action may have completed.") from None
            if result is None:
                raise HTTPException(409, "Check Gribble permissions and the current page before retrying.")
            return result
