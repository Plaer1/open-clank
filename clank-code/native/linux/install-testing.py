#!/usr/bin/env python3
"""Register the Linux testing desktop launchers for an existing standalone service."""
import argparse
import importlib.util
import os
from pathlib import Path
import shlex
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
APP = HERE.parent.parent


def write(dest, data, mode):
    dest.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as part:
        try:
            part.write(data)
            part.close()
            os.chmod(part.name, mode)
            os.replace(part.name, dest)
        finally:
            Path(part.name).unlink(missing_ok=True)


def desktop_icon(home):
    icon = APP / "static/icons/open-clank-testing.svg"
    write(home / ".local/share/icons/hicolor/scalable/apps" / icon.name, icon.read_bytes(), 0o644)


def systemd_path(path):
    return '"-' + str(path).replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%") + '"'


def install(tray):
    spec = importlib.util.spec_from_file_location("testing_service", HERE / "testing-service.py")
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    live = Path(helper.live_property("WorkingDirectory")).resolve(strict=True)
    helper.validate_source(live)
    data, props = helper.live_arguments_and_environment()
    helper.validate_paths(data, props)

    tray = tray.resolve(strict=True)
    help_text = subprocess.check_output([tray, "--help"], text=True, env={**os.environ, "QT_QPA_PLATFORM": "offscreen"})
    if "--testing" not in help_text:
        raise ValueError("Build the testing-capable openclank-tray target before registering it")

    home = Path.home()
    lib = home / ".local/lib/open-clank-testing"
    bindir = home / ".local/bin"
    for path in (lib, home / ".local/opt/open-clank-testing", home / ".local/share/open-clank-testing"):
        path.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not helper.native_testing(live):
        for relative in helper.LEGACY_FILES:
            write(lib / "overlay" / relative, (APP / relative).read_bytes(), 0o600)
    for script in ("testing-service.py", "testing-network.py"):
        write(lib / script, (HERE / script).read_bytes(), 0o600)
    for unit in ("openclank-testing.service", "openclank-testing-seed.service", "openclank-testing-tray.service"):
        write(home / ".config/systemd/user" / unit, (HERE / unit).read_bytes(), 0o644)
    denied = " ".join(systemd_path(p) for p in (live, data))
    write(home / ".config/systemd/user/openclank-testing.service.d/live-roots.conf",
          f"[Service]\nInaccessiblePaths={denied}\n".encode(), 0o644)
    desktop_icon(home)
    write(bindir / "open-clank-launch", (HERE / "open-clank-launch").read_bytes(), 0o755)
    write(bindir / "open-clank-launch-testing", (HERE / "open-clank-launch").read_bytes(), 0o755)
    write(bindir / "open-clank-testing-tray", tray.read_bytes(), 0o755)
    desktop = (HERE / "open-clank-testing.desktop").read_text()
    # Desktop Exec quoting differs from shell quoting; double-quoted absolute
    # executable names keep working when desktop PATH lacks ~/.local/bin.
    absolute = str(bindir / "open-clank-launch").replace("%", "%%")
    for char in ('\\', '"', '$', '`'):
        absolute = absolute.replace(char, '\\' + char)
    desktop = desktop.replace("Exec=open-clank-launch ", 'Exec="' + absolute + '" ')
    write(home / ".local/share/applications/open-clank-testing.desktop", desktop.encode(), 0o644)
    # Older standalone builds expose the CLI as a symlink to their launcher.
    # An app-specific shim handles exactly one new argument and forwards every
    # other call unchanged. Leave owner-provided wrappers in place.
    cli = bindir / "openclank"
    if cli.is_symlink() and cli.resolve() == live / "openclank":
        installed_cli = live / "src/openclank/cli.py"
        if '"-testing"' not in installed_cli.read_text():
            original = shlex.quote(str(cli.resolve()))
            testing = shlex.quote(str(bindir / "open-clank-launch-testing"))
            script = ('#!/bin/sh\nif [ "$#" -eq 1 ]; then\n'
                      f'    case "$1" in -testing|--testing) exec {testing} -testing ;; esac\n'
                      f'fi\nexec {original} "$@"\n')
            write(cli, script.encode(), 0o755)
    subprocess.run(["systemctl", "--user", "daemon-reload"], check=True)
    print("Open Clank Testing registered. Launch it from Applications or run open-clank-launch -testing.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tray-bin", required=True, type=Path, help="built native openclank-tray executable")
    install(parser.parse_args().tray_bin)
