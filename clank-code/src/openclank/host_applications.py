"""Fixed actions on the signed-in Linux desktop, outside the workspace shell."""

import asyncio
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import socket
import stat
import subprocess
import sys
from contextlib import ExitStack

LAUNCHERS = (Path("/usr/bin/steam"), Path("/usr/games/steam"))
PROCS = Path("/proc")
DEBUG_PORT = 8080
_restart = asyncio.Lock()


def _launcher():
    for path in LAUNCHERS:
        try:
            mode = path.stat()
            if mode.st_uid == 0 and stat.S_ISREG(mode.st_mode) and not mode.st_mode & 0o022 and os.access(path, os.X_OK):
                return str(path)
        except FileNotFoundError:
            continue
    return None


def _steam_root():
    import pwd

    return Path(pwd.getpwuid(os.getuid()).pw_dir) / ".steam"


def _client():
    root = _steam_root()
    try:
        pid = int((root / "steam.pid").read_text().strip())
        proc = PROCS / str(pid)
        if proc.stat().st_uid == os.getuid() and (proc / "exe").resolve(strict=True) in {
            (root / "root" / architecture / "steam").resolve() for architecture in ("steamrt64", "ubuntu12_32")
        }:
            return pid
    except (FileNotFoundError, PermissionError, ValueError, ProcessLookupError):
        pass


def _games():
    games = set()
    for proc in PROCS.iterdir():
        try:
            if not proc.name.isdigit() or proc.stat().st_uid != os.getuid():
                continue
            with (proc / "environ").open("rb") as stream:
                for entry in stream.read(2 << 20).split(b"\0"):
                    key, _, value = entry.partition(b"=")
                    if key in (b"SteamAppId", b"SteamGameId", b"STEAM_COMPAT_APP_ID") and value.isdigit() and value != b"0":
                        games.add(value.decode())
            executable = os.readlink(proc / "exe")
            if "/steamapps/common/" in executable:
                game = executable.split("/steamapps/common/", 1)[1].split("/", 1)[0]
                if not game.startswith(("SteamLinuxRuntime", "Proton ")):
                    games.add(game)
        except (FileNotFoundError, ProcessLookupError):
            continue
        except PermissionError:
            # Session managers are commonly non-dumpable. An unreadable
            # process under an application scope might be a protected game.
            try:
                if "/app.slice/" in (proc / "cgroup").read_text():
                    games.add("unidentified active application")
            except (FileNotFoundError, ProcessLookupError):
                continue
    return sorted(games)


def _debug_state():
    endpoints = {}
    for name in ("tcp", "tcp6"):
        try:
            rows = (PROCS / "net" / name).read_text().splitlines()[1:]
        except FileNotFoundError:
            continue
        for row in rows:
            parts = row.split()
            address, port = parts[1].split(":")
            if int(port, 16) != DEBUG_PORT or parts[3] != "0A":
                continue
            raw = bytes.fromhex(address)
            if sys.byteorder == "little":
                raw = b"".join(raw[i:i+4][::-1] for i in range(0, len(raw), 4))
            endpoints["socket:[" + parts[9] + "]"] = ipaddress.ip_address(raw)
    if not endpoints:
        return "off"
    if any(not addr.is_loopback for addr in endpoints.values()):
        return "non_loopback_listener"
    root = _steam_root() / "root"
    webhelpers = {(root / folder / "steamwebhelper").resolve() for folder in ("steamrt64", "ubuntu12_64", "ubuntu12_64/steam-runtime-heavy")}
    for proc in PROCS.iterdir():
        try:
            if proc.name.isdigit() and proc.stat().st_uid == os.getuid() and (proc / "exe").readlink() in webhelpers:
                for fd in (proc / "fd").iterdir():
                    try:
                        endpoints.pop(os.readlink(fd), None)
                    except FileNotFoundError:
                        continue
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue
    return "port_in_use" if endpoints else "steam_loopback"


# This client constructs --remote-debugging-address=127.0.0.1 alongside
# --remote-debugging-port. A Steam update requires a fresh review of that
# launch path before Open Clank will enable debugging on the new client.
_LOCAL_DEBUG_CLIENT = "dab8df0daa27ffa6594ef5d6bc8cf707f37990220628f1f249fb30f4d88ade91"


def _local_debug_supported():
    try:
        with (_steam_root() / "root/steamrt64/steamclient.so").open("rb") as library:
            return hashlib.file_digest(library, "sha256").hexdigest() == _LOCAL_DEBUG_CLIENT
    except OSError:
        return False


def _reserve_external_addresses(stack):
    # A bind without listen blocks wildcard and interface-address binds during
    # startup. No packets are accepted. Leave both loopback TCP families free.
    result = subprocess.run(["/usr/bin/ip", "-j", "address", "show"], capture_output=True, timeout=3, check=True)
    for interface in json.loads(result.stdout):
        for entry in interface["addr_info"]:
            addr = ipaddress.ip_address(entry["local"])
            if addr.is_loopback:
                continue
            family = socket.AF_INET if addr.version == 4 else socket.AF_INET6
            sock = stack.enter_context(socket.socket(family, socket.SOCK_STREAM))
            if family == socket.AF_INET6:
                sock.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
                sock.bind((str(addr), DEBUG_PORT, 0, interface["ifindex"]))
            else:
                sock.bind((str(addr), DEBUG_PORT))


async def _launch(*args):
    # Start in the user's desktop manager, independent of the Open Clank service.
    proc = await asyncio.create_subprocess_exec("/usr/bin/systemd-run", "--user", "--quiet", "--collect",
        "--service-type=exec", "--", *args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return await asyncio.wait_for(proc.wait(), 8) == 0


def _status():
    return {"app": "steam", "installed": _launcher() is not None, "pid": _client(),
            "active_game_ids": _games(), "debugging": _debug_state()}


async def operate(arguments, current):
    """Only the native foreground Agent binding calls this function."""
    if sys.platform != "linux" or not current():
        return {"error": "host_application_unavailable"}
    if arguments.get("app") != "steam" or arguments.get("action") not in {"status", "restart"}:
        return {"error": "unsupported_host_application_action"}
    if arguments["action"] == "status":
        return await asyncio.to_thread(_status)
    if _restart.locked():
        return {"error": "restart_in_progress"}
    async with _restart:
        before = await asyncio.to_thread(_status)
        if before["active_game_ids"]:
            return {**before, "error": "game_running", "message": "Steam was left running. Close the game before requesting a restart."}
        launcher = _launcher()
        if not launcher or not before["pid"]:
            return {**before, "error": "running_native_steam_not_found"}
        debug = arguments.get("local_debugging") is True
        if debug and not await asyncio.to_thread(_local_debug_supported):
            return {**before, "error": "unverified_loopback_client", "message": "This Steam build has not been verified for local debugging. Steam was left running."}
        if debug and before["debugging"] not in {"off", "steam_loopback"}:
            return {**before, "error": "debug_port_unavailable"}
        with ExitStack() as guards:
            if debug:
                try:
                    await asyncio.to_thread(_reserve_external_addresses, guards)
                except (OSError, subprocess.SubprocessError, ValueError, KeyError):
                    return {"error": "loopback_debugging_unavailable", "message": "Steam was left running."}
            if (await asyncio.to_thread(_games) or _client() != before["pid"] or not current()):
                return {"error": "restart_conditions_changed"}
            if not await _launch(launcher, "-shutdown"):
                return {"error": "shutdown_request_failed"}
            for _ in range(60):
                pid = _client()
                if pid != before["pid"] and not (PROCS / str(before["pid"])).exists():
                    break
                await asyncio.sleep(.5)
            else:
                return {"error": "graceful_shutdown_unconfirmed"}
            if not current() or _client():
                return {"error": "relaunch_conditions_changed"}
            if debug and not await asyncio.to_thread(_local_debug_supported):
                return {"error": "steam_client_changed_before_launch"}
            if not current():
                return {"error": "relaunch_conditions_changed"}
            if not await _launch(launcher, *(["-cef-enable-debugging"] if debug else [])):
                return {"error": "launch_request_failed"}
            for _ in range(80):
                new_pid = _client()
                if new_pid and new_pid != before["pid"] and (not debug or await asyncio.to_thread(_debug_state) == "steam_loopback"):
                    return {"app": "steam", "restarted": True, "pid": new_pid,
                            "debugging": await asyncio.to_thread(_debug_state)}
                await asyncio.sleep(.5)
            return {"error": "launch_unconfirmed", "pid": _client(), "debugging": await asyncio.to_thread(_debug_state)}
