"""Lifecycle for the explicitly selected native agent supervisor."""

from __future__ import annotations

import asyncio
import json
import os
import platform
import secrets
import stat
import sys
import tempfile
from pathlib import Path
from typing import Callable

from src.openclank.agent_supervisor_factory import AgentSupervisorConfigurationError
from src.openclank.rust_supervisor_adapter import RustSupervisorAdapter

_BINDING_ENV = "OPENCLANK_AGENT_SUPERVISOR_SESSION_BINDING"
_MODELS_ENV = "OPEN_CLANK_AGENT_NATIVE_TEXT_MODELS"


def _native_models(*, managed: bool = False) -> dict[str, str]:
    if managed and not os.getenv(_MODELS_ENV):
        return {}  # Managed model IDs come from each authenticated account.
    def qualified(value: object) -> bool:
        return (
            isinstance(value, str) and len(value) <= 256
            and all(value.split("/", 1)) and "/" in value
            and not any(char.isspace() or ord(char) < 32 for char in value)
        )

    try:
        models = json.loads(os.getenv(_MODELS_ENV, ""))
    except ValueError:
        models = None
    if not isinstance(models, dict) or not 1 <= len(models) <= 64 or not all(
        qualified(key) and qualified(value) for key, value in models.items()
    ):
        raise AgentSupervisorConfigurationError(
            f"{_MODELS_ENV} must map a qualified Open Clank connection/model to a native profile provider/model"
        )
    return models


def _supervisor_binary() -> Path:
    configured = os.getenv("OPEN_CLANK_AGENT_SUPERVISOR_BIN")
    if configured:
        candidates = [Path(configured).expanduser()]
    else:
        crate = "openclank-agent-supervisor"
        executable = crate + (".exe" if sys.platform == "win32" else "")
        source = Path(__file__).resolve().parents[2]
        bundle = Path(getattr(sys, "_MEIPASS", source))
        candidates = [
            bundle / "bin" / executable,
            source / "packages" / crate / "target" / "release" / executable,
            source / "packages" / crate / "target" / "debug" / executable,
        ]
    for candidate in candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate.resolve()
    raise AgentSupervisorConfigurationError(
        "Native agent supervisor executable is missing. Set OPEN_CLANK_AGENT_SUPERVISOR_BIN to the matching release binary."
    )


def _private_profile(data_dir: Path, *, managed: bool = False) -> Path:
    name = "native-managed-agent-profiles" if managed else "native-agent-profiles"
    profile = data_dir.resolve(strict=True) / name
    profile.mkdir(mode=0o700, exist_ok=True)
    if not private_native_directory(profile):
        raise AgentSupervisorConfigurationError("Native agent profile root must be owner-only")
    return profile


def private_native_directory(path: Path) -> bool:
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode):
        return False
    if sys.platform == "win32":
        from src.openclank.windows_driver_callback_pipe import private_directory
        return not (info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT) and private_directory(path)
    return info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700


class NativeAgentProcess:
    def __init__(
        self,
        supervisor: RustSupervisorAdapter,
        process: asyncio.subprocess.Process,
        runtime: tempfile.TemporaryDirectory,
        profile: Path,
    ) -> None:
        self.supervisor = supervisor
        self._process = process
        self._runtime = runtime
        self.profile = profile
        self._monitor = asyncio.create_task(self._watch())

    async def _watch(self) -> None:
        await self._process.wait()
        await self.supervisor.stop()

    async def stop(self) -> None:
        if not self._monitor.done():
            self._monitor.cancel()
            await asyncio.gather(self._monitor, return_exceptions=True)
            try:
                await self.supervisor.stop()
            finally:
                await _terminate(self._process)
                self._runtime.cleanup()
        else:
            try:
                await self._monitor
            finally:
                self._runtime.cleanup()


async def _terminate(process: asyncio.subprocess.Process) -> None:
    if process.returncode is not None:
        return
    try:
        if process.stdin is not None:
            process.stdin.close()
        else:
            process.terminate()
        await asyncio.wait_for(process.wait(), timeout=3)
    except ProcessLookupError:
        await process.wait()
    except TimeoutError:
        try:
            process.kill()
        except ProcessLookupError:
            pass
        await process.wait()


def native_foreground_supported() -> bool:
    if sys.platform == "win32":
        return sys.maxsize > 2**32 and platform.machine().lower() in {"amd64", "x86_64"}
    return sys.platform.startswith("linux") or (sys.platform == "darwin" and os.uname().machine == "arm64")


async def start_native_agent_process(
    *,
    data_dir: Path,
    engine: Path,
    owner_identity: Callable[[str], tuple[str, int] | None],
    managed_foreground: bool = False,
    legacy_foreground: bool = False,
    provider_store=None,
) -> NativeAgentProcess:
    """Start the private daemon and require its exact native wire contract."""
    if not native_foreground_supported():
        raise AgentSupervisorConfigurationError("Native agent startup supports Linux, Windows x64 and Apple Silicon macOS")
    managed = managed_foreground or os.getenv("OPEN_CLANK_AGENT_NATIVE_MANAGED") == "1"
    models = _native_models(managed=managed)
    daemon = _supervisor_binary()
    profile = _private_profile(data_dir, managed=managed)
    engine = engine.resolve(strict=True)
    if not engine.is_file() or not os.access(engine, os.X_OK):
        raise AgentSupervisorConfigurationError("Verified native driver executable is unavailable")
    warm = sys.platform.startswith("linux") and os.getenv("OPEN_CLANK_AGENT_SUPERVISOR_WARM_DRIVER") == "1"
    # A user-selected TMPDIR can exceed sockaddr_un even on Linux. mkdtemp
    # creates a fresh owner-only directory under the short system temp root.
    socket_parent = None if sys.platform == "win32" else "/private/tmp" if sys.platform == "darwin" else "/tmp"
    runtime = tempfile.TemporaryDirectory(prefix="oc-native-", dir=socket_parent)
    process = None
    supervisor = None
    try:
        root = Path(runtime.name).resolve()
        windows = sys.platform == "win32"
        socket_path = (r"\\.\pipe\openclank-supervisor-" + secrets.token_hex(16)) if windows else root / "supervisor.sock"
        if windows and not private_native_directory(root):
            raise AgentSupervisorConfigurationError("Native runtime directory must be owner-private")
        callback_path = root / ("driver-callback-" + "0" * 32 + ".sock")
        if not windows and len(os.fsencode(callback_path)) > 100:
            raise AgentSupervisorConfigurationError("Native agent runtime path is too long for its private sockets")
        binding = secrets.token_urlsafe(32)
        driver_args = (
            "openclank-driver", "--protocol-major", "1",
            "--protocol-minor", "0",
            *(() if windows else ("--control-fd", "3")),
        )
        arguments = [
            str(daemon), "serve", "--runtime-root", str(root), "--session-binding-env", "--watch-host-stdin",
            "--driver-program", str(engine), "--driver-cwd", str(root),
            "--native-profile-root", str(profile),
        ]
        environment = {"PATH": os.defpath, _BINDING_ENV: binding}
        if windows:
            from src.openclank.windows_driver_callback_pipe import windows_directory
            environment["SystemRoot"] = windows_directory()
            arguments.extend(("--host-pipe", str(socket_path)))
        if managed:
            environment["OPEN_CLANK_AGENT_NATIVE_MANAGED"] = "1"
        for arg in driver_args:
            arguments.extend(("--driver-arg", arg))
        if warm:
            arguments.append("--warm-driver")
        process = await asyncio.create_subprocess_exec(
            *arguments, stdin=asyncio.subprocess.PIPE,
            env=environment,
        )
        async with asyncio.timeout(8):
            while not windows and not socket_path.is_socket():
                if process.returncode is not None:
                    raise AgentSupervisorConfigurationError("Native agent supervisor exited before binding its socket")
                await asyncio.sleep(0.025)
            supervisor = RustSupervisorAdapter(
                socket_path=str(socket_path), session_binding=binding, native_runtime_dir=root,
                native_windows_pid=process.pid if windows else None,
                native_owner_identity=owner_identity, native_text_models=models, native_warm_driver=warm,
                native_managed_provider=managed,
                native_legacy_foreground=managed and legacy_foreground,
                provider_store=provider_store,
                native_manual_question=managed_foreground or (managed and os.getenv("OPEN_CLANK_AGENT_NATIVE_MANUAL_QUESTION") == "1"),
                native_workspace_files_read=os.getenv("OPEN_CLANK_AGENT_NATIVE_WORKSPACE_FILES_READ") == "1",
            )
            while True:
                try:
                    await supervisor.start()
                    break
                except FileNotFoundError:
                    if not windows or process.returncode is not None:
                        raise
                    await asyncio.sleep(0.025)
            handshake = await supervisor.client.negotiate(required_features=("runtime_actor", "session", "driver"))
            if handshake["error"] is not None:
                code = handshake["error"]["code"]
                raise AgentSupervisorConfigurationError(f"Native agent supervisor negotiation failed: {code}")
            if not supervisor.is_alive():
                raise AgentSupervisorConfigurationError("Native agent supervisor transport is unavailable")
        return NativeAgentProcess(supervisor, process, runtime, profile)
    except BaseException:
        try:
            if supervisor is not None:
                await supervisor.stop()
        finally:
            if process is not None:
                await _terminate(process)
            runtime.cleanup()
        raise
