"""Launch a private installed copy from the Linux desktop Testing entry."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


def live_property(name):
    return subprocess.check_output(
        ["systemctl", "--user", "show", "openclank.service", "-p", name, "--value"],
        text=True,
    ).strip()


def live_arguments_and_environment():
    def service_property(name):
        value = subprocess.check_output(
            ["busctl", "--user", "--json=short", "get-property", "org.freedesktop.systemd1",
             "/org/freedesktop/systemd1/unit/openclank_2eservice", "org.freedesktop.systemd1.Service", name],
            text=True)
        return json.loads(value)["data"]

    starts = service_property("ExecStart")
    if len(starts) != 1:
        raise ValueError("Testing expects one installed live bootstrap invocation")
    argv = starts[0][1]
    if not any(Path(arg).name == "openclank_bootstrap.py" for arg in argv):
        raise ValueError("Unrecognized live server launcher")
    if service_property("EnvironmentFiles"):
        raise ValueError("Testing requires the live storage selectors directly on the registered service")
    props = dict(item.split("=", 1) for item in service_property("Environment"))
    parser = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    parser.add_argument("--data-dir", default=props.get("OPEN_CLANK_DATA_DIR"))
    parser.add_argument("--port", default=props.get("APP_PORT", "7777"))
    args, _ = parser.parse_known_args(argv)
    if args.port != "7777":
        raise ValueError("Testing requires the live listener on its protected port 7777")
    if not args.data_dir or not Path(args.data_dir).is_absolute():
        raise ValueError("Testing requires the live service's explicit absolute data directory")
    return Path(args.data_dir).resolve(strict=True), props


def check_links(tree):
    """Only relative links within the payload keep working in a private copy."""
    for directory, dirs, files in os.walk(tree):
        for name in dirs + files:
            path = Path(directory, name)
            if path.is_symlink() and (
                path.readlink().is_absolute() or not path.resolve().is_relative_to(tree)
            ):
                raise ValueError(f"Installed build contains a link outside its payload: {path.relative_to(tree)}")


# This is the standalone Beta 3 payload for which the bootstrap can be
# backported. New builds already carry testing support. Refuse to apply the
# compatibility files to a different legacy implementation.
LEGACY_FILES = {
    "app.py": "b3bdead07e536c5f46b0f35d61de2d7c9dab3dc4caee502a7c376ed50dbb17a0",
    "routes/provider_v1_routes.py": "e0daa404ff0c54337768c14b1d13104e069c6f6806eb85a9d67d349b343896a6",
    "scripts/openclank_bootstrap.py": "8d698a2b0ec7d716b210130ac8d11fbfeb7a70593b6e15931b06beadf670dc79",
    "src/memery_provider.py": "632c008aa70ffc95b83ea2cf58246467bb2c08677c4c11e8742adf176ea60cca",
    "src/openclank/browser_control_broker.py": "62cc12be3ae68175e2d7ac0870cbe20f6851c29d1d3ee1a38c0f5ac6faf45a06",
    "src/openclank/acp_bridge.py": "bf2ed3a865efbcac655a171ddacf6db8b743870a3b82bcac0f81fd28f0b69c1f",
    "src/openclank/lifetools_server.py": "064d18c7a1c93a4f2694a93c8b1ac4136320ecf3006fb096de0e1fec48a7d2bd",
    "scripts/testing_environment.py": None, "scripts/testing_profile.py": None,
    "src/source_layout.py": None, "src/openclank/broker_origin.py": None,
    "src/openclank/instance_mode.py": None,
    "src/openclank/testing_presence.py": None,
}


def native_testing(app):
    return (app / "scripts/testing_profile.py").is_file() and "--resume-testing" in (
        app / "scripts/openclank_bootstrap.py").read_text()


def validate_source(live):
    if native_testing(live):
        return
    for name, expected in LEGACY_FILES.items():
        path = live / name
        observed = hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None
        # The live-only badge backport also qualifies for the same testing overlay.
        if name == "app.py" and observed == "fca51dc357048b15e9373b317965882f125b18f283de4ca2e353a1a1df1bb6b5":
            continue
        if name == "src/openclank/testing_presence.py" and observed == "77114efa9b7e58859790ecc333988fad0e7776ad6b393f963003a8311a7e73c4":
            continue
        if expected != observed:
            raise ValueError(f"Unsupported legacy installation ({name}); install a testing-capable release")


def validate_paths(data, props):
    locations = {
        "COPAL_LOOSE_ROOT": ("copal-vaults",),
        "OPEN_CLANK_AUTHORITY_DB_PATH": ("app.db",),
        "OPEN_CLANK_MEMERY_DB_PATH": ("memery.db", "frankenmemory.db"),
        "FM_DB_PATH": ("memery.db", "frankenmemory.db"),
        "OPEN_CLANK_FM_DB_PATH": ("memery.db", "frankenmemory.db"),
    }
    if props.get("DATABASE_URL") and props["DATABASE_URL"] != f"sqlite:///{data}/app.db":
        raise ValueError("Testing cannot seed a relocated live application database")
    for key, names in locations.items():
        if props.get(key) and not any(Path(props[key]).resolve() == data / name for name in names):
            raise ValueError(f"Testing cannot seed a relocated live {key}")


def apply_overlay(app, overlay):
    required = tuple(LEGACY_FILES)
    if not all((overlay / name).is_file() for name in required):
        raise ValueError("The installed testing launcher is missing its bootstrap overlay")
    for relative in required:
        source = overlay / relative
        dest = app / relative
        if not dest.resolve().is_relative_to(app):
            raise ValueError(f"Testing overlay destination escapes the payload: {relative}")
        if dest.is_file() and dest.read_bytes() == source.read_bytes():
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as part:
            try:
                with source.open("rb") as payload:
                    shutil.copyfileobj(payload, part)
                part.close()
                os.replace(part.name, dest)
            finally:
                Path(part.name).unlink(missing_ok=True)


def installed_copy(live, container, overlay):
    container.mkdir(mode=0o700, parents=True, exist_ok=True)
    app = container / "app"
    if app.is_symlink() or container.is_relative_to(live) or live.is_relative_to(container):
        raise ValueError("The testing installation must be separate from the live installation")
    with (container / ".install.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        validate_source(live)
        if not app.exists():
            check_links(live)
            with tempfile.TemporaryDirectory(prefix=".install-", dir=container) as staging:
                copied = Path(staging) / "app"
                subprocess.run(["cp", "-a", "--reflink=auto", "--", live, copied], check=True)
                if not native_testing(live):
                    apply_overlay(copied, overlay)
                copied.rename(app)
        elif not native_testing(app):
            raise ValueError("Existing private payload lacks testing support")
    return app


def main():
    os.umask(0o077)
    live = Path(live_property("WorkingDirectory")).resolve(strict=True)
    if not (live / "scripts/openclank_bootstrap.py").is_file() or not (live / "python/bin/python3").is_file():
        raise ValueError("Testing requires an installed Open Clank server with a bundled Python runtime")
    data, props = live_arguments_and_environment()
    validate_paths(data, props)
    home = Path.home()
    testing = (home / ".local/share/open-clank-testing").resolve()
    container = (home / ".local/opt/open-clank-testing").resolve()
    for private in (testing, container):
        if private.is_relative_to(data) or data.is_relative_to(private) or private.is_relative_to(live) or live.is_relative_to(private):
            raise ValueError("Live and testing paths overlap")
    app = installed_copy(live, container, Path(__file__).resolve().parent / "overlay")
    # Seeding does not need provider credentials or helper endpoints. Pass the
    # explicit root and the same private destination used by the serving unit.
    env = {"HOME": str(home), "XDG_DATA_HOME": str(testing.parent), "PATH": os.defpath}
    os.chdir(app)
    python = str(app / "python/bin/python3")
    os.execve(python, [python, "-B", str(app / "scripts/openclank_bootstrap.py"),
                       "--data-dir", str(data), "-testing", "seed"], env)


if __name__ == "__main__":
    main()
