"""Linux AppImage host. Keep detached server binaries at a persistent path."""
import contextlib
import fcntl
import hashlib
import json
import re
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

BASE = Path(__file__).resolve().parent
DATA = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share").expanduser().resolve()
ROOT = DATA / "open-clank-appimage"
PAYLOAD_DIGEST = (BASE / "payload.sha256").read_text().strip()
if not re.fullmatch(r"[0-9a-f]{64}", PAYLOAD_DIGEST):
    raise ValueError("The installer payload checksum is invalid.")
RELEASE = ROOT / ("beta4-" + PAYLOAD_DIGEST[:16])
IMAGE = ROOT / "Open-Clank.AppImage"
DESKTOP = DATA / "applications/open-clank-appimage.desktop"
MARKER = "X-OpenClank-AppImage=true"
PROFILE = "appimage"
LOCAL_URL = "http://127.0.0.1:7777"


@contextlib.contextmanager
def locked():
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (ROOT / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def atomic_copy(source, destination, mode):
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as stage:
        path = Path(stage.name)
        try:
            with source.open("rb") as stream:
                shutil.copyfileobj(stream, stage, 1024 * 1024)
            stage.flush()
            os.fsync(stage.fileno())
            path.chmod(mode)
            path.replace(destination)
        finally:
            path.unlink(missing_ok=True)


def prepare_runtime():
    with locked():
        if not RELEASE.exists():
            with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
                with (BASE / "payload.tar.gz").open("rb") as payload:
                    if hashlib.file_digest(payload, "sha256").hexdigest() != PAYLOAD_DIGEST:
                        raise ValueError("The installation archive is damaged.")
                    payload.seek(0)
                    with tarfile.open(fileobj=payload, mode="r:gz") as archive:
                        archive.extractall(tmp, filter="data")
                candidate = Path(tmp) / "openclank"
                if not os.access(candidate / "openclank", os.X_OK):
                    raise ValueError("The application executable is missing.")
                (candidate / ".appimage-payload").write_text(PAYLOAD_DIGEST + "\n")
                candidate.rename(RELEASE)
        binary = RELEASE / "openclank"
        if RELEASE.is_symlink() or not os.access(binary, os.X_OK):
            raise ValueError("The extracted application is incomplete.")
        marker = RELEASE / ".appimage-payload"
        if not marker.is_file() or marker.read_text().strip() != PAYLOAD_DIGEST:
            raise ValueError("The extracted application does not match this AppImage. Reinstall using a new verified AppImage.")
        if (RELEASE / "release.json").read_bytes() != (BASE / "release.json").read_bytes():
            raise ValueError("The extracted application has different release metadata.")
    return binary


def desktop_entry():
    target = str(IMAGE)
    if any(c in target for c in '\r\n'):
        raise ValueError("The applications directory contains a line break.")
    # Desktop Entry string escaping is applied after Exec quoting.
    for char in ('\\', '"', '`', '$'):
        target = target.replace(char, '\\' + char)
    target = target.replace('\\', '\\\\').replace('%', '%%')
    return (f'[Desktop Entry]\nType=Application\nName=Open Clank (AppImage)\n'
            f'Exec="{target}" --launch\nIcon={ROOT}/open-clank.png\n'
            f'Categories=Education;\nTerminal=false\nActions=Uninstall;\n{MARKER}\n'
            f'\n[Desktop Action Uninstall]\nName=Uninstall Open Clank\nExec="{target}" --confirm-uninstall\n')


def integrate():
    original = os.environ.get("APPIMAGE", "")
    if not original or not Path(original).is_file():
        raise ValueError("Open the downloaded AppImage to add it to your applications.")
    with locked():
        if DESKTOP.exists() and MARKER not in DESKTOP.read_text().splitlines():
            raise ValueError("An unrelated launcher already uses this filename.")
        DESKTOP.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            entry = Path(tmp) / "launcher"
            entry.write_text(desktop_entry())
            atomic_copy(BASE / "open-clank.png", ROOT / "open-clank.png", 0o644)
            if Path(original).resolve() != IMAGE.resolve():
                atomic_copy(Path(original), IMAGE, 0o755)
            atomic_copy(entry, DESKTOP, 0o644)


def runtime_environment():
    env = os.environ.copy()
    env.update(OPEN_CLANK_DATA_DIR=str(ROOT / "data"),
               XDG_CONFIG_HOME=str(ROOT / "config"), APP_PORT="7777")
    for key in ("APPIMAGE", "APPDIR", "LD_LIBRARY_PATH", "PYTHONHOME", "PYTHONPATH"):
        env.pop(key, None)
    return env


def browser_environment(env):
    # Keep AppImage's private client profiles, but resolve the browser under
    # the desktop session's XDG settings.
    if env.get("BROWSER"):
        return
    gio = shutil.which("gio")
    if not gio:
        return
    import shlex
    desktop_config = os.environ.get("XDG_CONFIG_HOME")
    xdg_argument = ("-u XDG_CONFIG_HOME" if desktop_config is None
                    else shlex.quote("XDG_CONFIG_HOME=" + desktop_config))
    env["BROWSER"] = f"env {xdg_argument} {shlex.quote(gio)} open %s"


def uninstall():
    with locked():
        packages = []
        for path in ROOT.iterdir():
            if not re.fullmatch(r"beta[34]-[0-9a-f]{16}", path.name) or path.is_symlink():
                continue
            record = path / "release.json"
            if record.is_file() and json.loads(record.read_text()).get("channel") in {"Beta 3", "Beta 4", "Beta 4.20", "Beta 4.2.1"}:
                packages.append(path)
        state = ROOT / "config/openclank/runtime/server.json"
        if state.exists():
            pid = int(json.loads(state.read_text()).get("pid") or 0)
            if pid > 0 and Path(f"/proc/{pid}").exists():
                executable = Path(f"/proc/{pid}/exe").resolve()
                active = next((p for p in packages if executable.is_relative_to(p)), None)
                if active is None:
                    raise ValueError("The recorded server belongs to another installation.")
                subprocess.run([active / "openclank", "--profile", PROFILE, "server", "stop"],
                               env=runtime_environment(), cwd=ROOT, check=True)
        if DESKTOP.exists() and MARKER in DESKTOP.read_text().splitlines():
            DESKTOP.unlink()
        IMAGE.unlink(missing_ok=True)
        (ROOT / "open-clank.png").unlink(missing_ok=True)
        for path in packages:
            shutil.rmtree(path)


def cli(args):
    binary = prepare_runtime()
    env = runtime_environment()
    if "--open-browser" in args:
        browser_environment(env)
    if args and args[0] == "server":
        with locked():
            result = subprocess.run([binary, "profile", "list"], env=env, text=True,
                                    capture_output=True, check=True)
            # The wizard owns this profile. Preserve custom URLs and leave a
            # server on the previous default running until the user stops it.
            current_url = next((row[1] for line in result.stdout.splitlines()
                                if len(row := line.lstrip("* ").split()) >= 2 and row[0] == PROFILE), None)
            migrate = False
            if args[1:2] == ["start"] and current_url == "http://127.0.0.1:17777":
                old = subprocess.run([binary, "--profile", PROFILE, "server", "status"],
                                     env=env, text=True, capture_output=True)
                migrate = old.returncode == 1 and old.stdout.startswith("Open Clank stopped at ")
            if current_url is None or migrate:
                subprocess.run([binary, "profile", "add", PROFILE, LOCAL_URL,
                                    "--auto-start"], env=env, check=True)
        if args[1:2] == ["start"]:
            args = [*args, "--appimage-startup"]
        args = ["--profile", PROFILE, *args]
    status = subprocess.run([binary, *args], env=env, cwd=ROOT).returncode
    image = os.environ.get("APPIMAGE")
    if image and status == 0 and args[2:4] == ["server", "start"] and "--open-browser" in args:
        tray = binary.parent / "bin/openclank-tray"
        if os.access(tray, os.X_OK):
            try:
                url = LOCAL_URL if current_url is None or migrate else current_url
                desktop_env = os.environ.copy()
                for key in ("APPIMAGE", "APPDIR", "LD_LIBRARY_PATH", "PYTHONHOME", "PYTHONPATH"):
                    desktop_env.pop(key, None)
                subprocess.Popen([tray, "--appimage", image, "--url", url], env=desktop_env, cwd=ROOT,
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL, start_new_session=True)
            except OSError as exc:
                print(f"Open Clank tray could not start: {exc}", file=sys.stderr)
    return status


def confirm_uninstall():
    title = "Uninstall Open Clank?"
    detail = "Your journal, chats and settings will be kept."
    try:
        import gi
        gi.require_version("Gtk", "3.0")
        from gi.repository import Gtk
    except (ImportError, ValueError):
        if shutil.which("kdialog"):
            return subprocess.run(["kdialog", "--warningyesno", detail, "--title", title]).returncode == 0
        if shutil.which("zenity"):
            return subprocess.run(["zenity", "--question", "--title", title, "--text", detail]).returncode == 0
        raise RuntimeError("No desktop confirmation dialog is available. Run the AppImage with --uninstall from a terminal to confirm.")
    dialog = Gtk.MessageDialog(text=title, message_type=Gtk.MessageType.QUESTION)
    dialog.format_secondary_text(detail)
    dialog.add_button("Cancel", Gtk.ResponseType.CANCEL)
    dialog.add_button("Uninstall", Gtk.ResponseType.ACCEPT)
    dialog.set_default_response(Gtk.ResponseType.CANCEL)
    return dialog.run() == Gtk.ResponseType.ACCEPT


if __name__ == "__main__":
    arguments = sys.argv[1:]
    if arguments == ["--uninstall"] or arguments == ["--confirm-uninstall"]:
        if arguments == ["--confirm-uninstall"] and not confirm_uninstall():
            sys.exit(0)
        uninstall()
        sys.exit(0)
    if arguments == ["--version"]:
        record = json.loads((BASE / "release.json").read_text())
        edition = "with-emoji" if record["emoji_artwork"] else "no-emoji"
        print(f"Open Clank {record['channel']} ({edition}, {record['source_commit'][:12]})")
        sys.exit(0)
    if arguments == ["--launch"]:
        # Surface startup failures in the same themed window.
        os.execv(sys.executable, [sys.executable, str(BASE / "setup_host.py"), "--launch"])
    if arguments == ["--remove-launcher"]:
        with locked():
            if DESKTOP.exists() and MARKER in DESKTOP.read_text().splitlines():
                DESKTOP.unlink()
                IMAGE.unlink(missing_ok=True)
                (ROOT / "open-clank.png").unlink(missing_ok=True)
        sys.exit(0)
    sys.exit(cli(arguments))
