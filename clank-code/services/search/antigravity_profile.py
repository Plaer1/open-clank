"""Enroll an Open Clank account with the official Antigravity CLI."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import shlex
import tempfile
import stat
import subprocess
import sys

from src.constants import AUTH_FILE, DATA_DIR


def _profile(account_id):
    # Accept migrated stable IDs too, but never resolve caller-controlled path segments.
    if not isinstance(account_id, str) or not re.fullmatch(r"account-[A-Za-z0-9_-]{1,120}", account_id):
        raise ValueError("A signed-in Open Clank account is required.")
    return Path(DATA_DIR) / "antigravity-research" / account_id


def _private_directory(path, *, create=False):
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Antigravity research needs a private directory owned by the Open Clank service user.")


def _enrolled(account_id):
    profile = _profile(account_id)
    _private_directory(profile.parent)
    _private_directory(profile)
    marker = profile / "enrolled"
    info = marker.lstat()
    return stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and not (info.st_mode & 0o077)


def research_available(account_id):
    if not sys.platform.startswith("linux"):
        return False
    try:
        return _enrolled(account_id)
    except (OSError, ValueError):
        return False


def _launch(profile):
    binary = shutil.which("agy")
    if not binary:
        raise ValueError("Install the official Google Antigravity CLI (agy) on the Open Clank host.")
    runtime = profile / "run"
    _private_directory(runtime, create=True)
    # Linux Secret Service uses D-Bus independently of HOME. Disable the
    # desktop bus, including auto-discovery, for both interactive and batch CLI.
    env = {
        "PATH": os.defpath,
        "HOME": str(profile),
        "XDG_CONFIG_HOME": str(profile / ".config"),
        "XDG_DATA_HOME": str(profile / ".local" / "share"),
        "XDG_CACHE_HOME": str(profile / ".cache"),
        "XDG_RUNTIME_DIR": str(runtime),
        "DBUS_SESSION_BUS_ADDRESS": "unix:path=/dev/null",
        "LANG": "C.UTF-8",
    }
    return [os.path.abspath(binary)], env


def _interactive_login(command, env, profile, browser=None):
    env = {**env, "TERM": os.environ.get("TERM", "xterm")}
    desktop = os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")
    if not desktop or os.environ.get("SSH_CONNECTION"):
        env.update(SSH_TTY=os.ttyname(0), SSH_CONNECTION=os.environ.get("SSH_CONNECTION") or "127.0.0.1 1 127.0.0.1 22")
        subprocess.run(command, env=env, cwd=profile, check=True)
        return

    if browser is None:
        browser = os.environ.get("BROWSER") or input(
            "Browser for Google sign-in (Enter for system default, or type an executable such as brave): "
        ).strip()
    opener = shutil.which(browser or "xdg-open")
    if not opener:
        raise ValueError("Browser executable not found. Retry connect with --browser followed by its executable path.")
    print(f"Opening Google sign-in with {opener}. If no Google page appears, quit and retry with --browser brave or another browser.", flush=True)

    # Only the browser launcher receives the desktop session. agy keeps its
    # private HOME and disabled Secret Service, including during loopback OAuth.
    desktop_keys = ("HOME", "PATH", "USER", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR",
                    "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CURRENT_DESKTOP", "DBUS_SESSION_BUS_ADDRESS", "LANG")
    assignments = [key + "=" + os.environ[key] for key in desktop_keys if key in os.environ]
    with tempfile.TemporaryDirectory(prefix="browser-", dir=profile / "run") as directory:
        shim = Path(directory) / "xdg-open"
        shim.write_text("#!/bin/sh\n" +
                        'case "$1" in https://accounts.google.com/*|https://antigravity.google/*|https://antigravity.google.com/*) ;; *) exit 1 ;; esac\n' +
                        "exec " + shlex.join(["/usr/bin/env", "-i", *assignments, opener]) + ' "$1"\n')
        shim.chmod(0o700)
        env.update(PATH=directory + os.pathsep + env["PATH"], BROWSER=str(shim), DISPLAY=os.environ.get("DISPLAY", ""))
        subprocess.run(command, env=env, cwd=profile, check=True)


def research_launch(account_id):
    if not sys.platform.startswith("linux"):
        raise ValueError("Antigravity research needs a Linux host with isolated account profiles.")
    if not research_available(account_id):
        raise ValueError("Connect Antigravity research for this Open Clank account on the host first.")
    return _launch(_profile(account_id))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["connect", "disconnect"])
    parser.add_argument("username", help="Existing local Open Clank username")
    parser.add_argument("--browser", metavar="EXECUTABLE", help="Desktop browser to open for this sign-in")
    args = parser.parse_args(argv)
    if not sys.platform.startswith("linux"):
        parser.exit(1, "Antigravity research login currently requires a Linux host.\n")
    if not sys.stdin.isatty() and args.action == "connect":
        parser.exit(1, "Connect from an interactive terminal on the Open Clank host.\n")
    # Starting another AuthManager can prune the running server's session file.
    # This local operation needs only the persisted account-to-ID mapping.
    try:
        with open(AUTH_FILE, encoding="utf-8") as config:
            account = json.load(config)["users"].get(args.username.strip().lower(), {}).get("account_id")
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        parser.exit(1, "Could not read Open Clank accounts. Check the installation data directory.\n")
    if not account:
        parser.exit(1, "No such Open Clank account in this installation.\n")
    profile = _profile(account)
    marker = profile / "enrolled"
    try:
        if args.action == "disconnect":
            if research_available(account):
                marker.unlink()
            print("Research access disabled. The private Google sign-in is retained.")
            return
        _private_directory(profile.parent, create=True)
        _private_directory(profile, create=True)
        command, env = _launch(profile)
        print("Choose Google OAuth. Complete sign-in in the browser, then exit Antigravity.", flush=True)
        _interactive_login(command, env, profile, args.browser)
        # The official runtime owns credentials. Only check its public exit status.
        verified = subprocess.run([*command, "models"], cwd=profile, env=env, timeout=45,
                                  stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if verified.returncode:
            parser.exit(1, "Antigravity could not list models for this profile. Check sign-in and network, then retry.\n")
        marker.touch(mode=0o600, exist_ok=True)
        print("Connected. Select Google Antigravity in Open Clank's search settings.")
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        parser.exit(1, f"Antigravity setup failed: {exc}\n")


if __name__ == "__main__":
    main()
