"""Stage current Beta 4.2.1 sources, a private CPython and the activated Linux helpers."""
import argparse
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))
from scripts.windows_portable_build import stage_data
from scripts.linux_package import (
    HELPERS,
    TARGET,
    child,
    digest,
    require_native_supervisor,
    stage_native_supervisor,
    verify_elf,
    verify_native_supervisor,
    write_json,
)


def verify_qt_baseline(binary):
    # Qt tags every linked application with the minor version of its build headers.
    symbols = subprocess.check_output(["readelf", "--version-info", "--wide", binary], text=True,
                                      env={**os.environ, "LC_ALL": "C"})
    minors = [int(value) for value in re.findall(r"Name: Qt_6\.(\d+)\b", symbols)]
    if not minors or max(minors) > 8:
        raise RuntimeError(f"{binary.name}: build against the Linux release baseline (Qt 6.8)")


QT_HELPERS = ("openclank-tray", "odysseus-kde-thumbnail-adapter")


def stage_qt_helpers(native, qt_runtime, binaries, notices_out):
    """Stage the Qt/KF6 build's matching libraries and notices with both helpers."""
    qt_runtime = qt_runtime.resolve(strict=True)
    runtime_out = binaries / "openclank-qt"
    for directory in ("lib", "plugins", "notices"):
        source = qt_runtime / directory
        if not source.is_dir() or not any(source.iterdir()):
            raise ValueError(f"Qt runtime {directory} is missing or empty.")
    for directory in ("lib", "plugins"):
        source = qt_runtime / directory
        shutil.copytree(source, runtime_out / directory, symlinks=True)
    worker = qt_runtime / "kioworker"
    verify_elf(worker)
    shutil.copy2(worker, runtime_out / worker.name)
    for node in runtime_out.rglob("*"):
        if node.is_symlink():
            if os.path.isabs(os.readlink(node)) or not node.resolve(strict=True).is_relative_to(runtime_out):
                raise ValueError(f"External Qt runtime link: {node.relative_to(runtime_out)}")
    shutil.copytree(qt_runtime / "notices", notices_out / "qt-kf6", symlinks=False)
    for name in QT_HELPERS:
        source = native / name
        verify_elf(source)
        verify_qt_baseline(source)
        shutil.copy2(source, runtime_out / name)
        wrapper = binaries / name
        wrapper.write_text(f'''#!/bin/sh
set -eu
here=$(dirname "$(readlink -f "$0")")/openclank-qt
export LD_LIBRARY_PATH="$here/lib"
export QT_PLUGIN_PATH="$here/plugins"
unset QT_QPA_PLATFORM_PLUGIN_PATH
exec "$here/{name}" "$@"
''')
        wrapper.chmod(0o755)


def stage_notices(notices, out):
    """Retain dependency notices without embedding package-manager paths."""
    shutil.copytree(notices, out, symlinks=False,
                    ignore=lambda root, _names: {"engine", "inventory.json"} if Path(root) == notices else set())
    inventory = json.loads((notices / "inventory.json").read_text())
    for record in inventory["components"]:
        if record["kind"] != "engine-notice":
            continue
        notice = record["notice"]
        source = child(notices, notice["path"])
        if digest(source) != notice["sha256"]:
            raise ValueError("A compiled engine notice does not match its manifest.")
        relative = Path("engine") / notice["sha256"][:16] / source.name
        target = out / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists():
            shutil.copyfile(source, target)
        notice["path"] = relative.as_posix()
    write_json(out / "inventory.json", inventory)


def stage_vendor(out, vendor):
    from src.openclank.engine_build import _source_directory_excluded, _source_file_excluded, load_vendor_manifest
    def excluded(directory, entries):
        parent = Path(directory)
        skip = []
        for name in entries:
            path = parent / name
            relative = path.relative_to(vendor)
            if path.is_dir() and _source_directory_excluded(relative):
                skip.append(name)
            elif path.is_file() and _source_file_excluded(relative) and name != "openclank-vendor.json":
                skip.append(name)
        return skip
    shutil.copytree(vendor, out / "packages/mimo-code", symlinks=True, ignore=excluded)
    load_vendor_manifest(out)


def stage(out, python, engine, native, vendor, notices, *, qt_runtime, native_agent_supervisor=None, with_emoji=False, source_commit=None, source_manifest_sha256=None):
    if source_commit is None:
        source_commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()
    if source_manifest_sha256 is not None and (len(source_manifest_sha256) != 64 or any(c not in "0123456789abcdef" for c in source_manifest_sha256)):
        raise ValueError("Invalid source manifest SHA-256.")
    supervisor = require_native_supervisor(native, native_agent_supervisor, notices)
    stage_data(out)
    if with_emoji:
        assets = Path("static/vendor/google-emoji")
        manifest = json.loads((out / assets / "bundle-manifest.json").read_text())
        pack = REPO / assets / "emoji-assets.pack"
        if pack.stat().st_size != manifest["pack_bytes"] or digest(pack) != manifest["pack_sha256"]:
            raise ValueError("Emoji artwork differs from the release manifest.")
        shutil.copyfile(pack, out / assets / pack.name)
    stage_vendor(out, vendor)
    # The worker's host-app shim uses this package's interpreter path.
    binaries = out / "bin"
    binaries.mkdir()
    for name in HELPERS[:-1]:
        if name in QT_HELPERS:
            continue
        source = native / name
        verify_elf(source)
        shutil.copy2(source, binaries / name)
    # The unpacked app uses the source-mode capture lookup. Keep the binaries
    # at its expected private path without installing anything on the host.
    capture = out / "native/capture/target/release"
    capture.mkdir(parents=True)
    for name in ("openclank-native-capture", "openclank-native-capture-frame"):
        source = native / name
        verify_elf(source)
        shutil.copy2(source, capture / name)
    supervisor_record = stage_native_supervisor(supervisor, out)
    write_json(binaries / "helper-artifacts.json", {
        "schema_version": 1, "target": TARGET, "artifacts": [supervisor_record],
    })
    notices_out = out / "licenses/build-components"
    stage_notices(notices, notices_out)
    stage_qt_helpers(native, qt_runtime, binaries, notices_out)
    verify_native_supervisor(out)
    pointer = json.loads((engine / "current.json").read_text())
    artifact = child(engine, pointer["artifact"])
    provenance = artifact / "provenance.json"
    record = json.loads(provenance.read_text())
    manifest = REPO / "packages/mimo-code/openclank-vendor.json"
    if (record["target"] != "linux-x64" or digest(provenance) != pointer["provenance_sha256"]
        or record["inputs"]["source_sha256"] != json.loads(manifest.read_text())["build"]["source_sha256"]
        or record["inputs"]["vendor_manifest_sha256"] != digest(manifest)
        or digest(artifact / "openclank-engine") != record["binary"]["sha256"]):
        raise ValueError("The active engine does not match the current checkout's pinned build.")
    engine_dest = out / "libexec/openclank/engine"
    shutil.copytree(artifact, engine_dest / pointer["artifact"])
    shutil.copy2(engine / "current.json", engine_dest)
    shutil.copytree(python, out / "python", symlinks=True,
                    ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    # Console-script shebangs from pip refer to the build host. Use python -m.
    executable = (out / "python/bin/python3").resolve(strict=True).name
    for tool in (out / "python/bin").iterdir():
        if tool.name not in {"python", "python3", executable}:
            tool.unlink()
    for node in (out / "python").rglob("*"):
        if node.is_symlink() and not node.resolve().is_relative_to((out / "python").resolve()):
            raise ValueError(f"External runtime link: {node.name}")
    launcher = out / "openclank"
    launcher.write_text('''#!/bin/sh
set -eu
here=$(dirname "$(readlink -f "$0")")
export OPEN_CLANK_FILES_SERVICE_BIN="$here/bin/odysseus-files-service"
export OPENCLANK_HISTORY_SERVICE_BIN="$here/bin/openclank-history-service"
export OPEN_CLANK_MEMERY_WORKER="$here/bin/memery-worker"
exec "$here/python/bin/python3" -B "$here/scripts/openclank" "$@"
''')
    launcher.chmod(0o755)
    host = binaries / HELPERS[-1]
    host.write_text('''#!/bin/sh
here=$(dirname "$(dirname "$(readlink -f "$0")")")
cd "$here" || exit 1
exec "$here/python/bin/python3" -B -m src.openclank.linux_host_apps --worker "$@"
''')
    host.chmod(0o755)
    identity = {"channel":"Beta 4.2.1", "emoji_artwork": with_emoji, "source_commit":source_commit,
        "app_sha256":digest(out/"app.py"), "engine_sha256":record["binary"]["sha256"],
        "stylesheet_sha256":digest(out/"static/style.css")}
    if source_manifest_sha256 is not None:
        identity["source_manifest_sha256"] = source_manifest_sha256
    (out / "release.json").write_text(json.dumps(identity, indent=2) + "\n")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for key in ("out", "python", "engine", "native", "vendor", "notices"):
        p.add_argument(key, type=Path)
    p.add_argument("--native-agent-supervisor", type=Path,
                   help="override the required Supervisor path (default: <native>/openclank-agent-supervisor)")
    p.add_argument("--qt-runtime", required=True, type=Path,
                   help="verified Qt/KF6 runtime containing lib/, plugins/ and redistribution notices/")
    p.add_argument("--source-commit", help="base commit for a reviewed source export")
    p.add_argument("--source-manifest-sha256", help="identity of the reviewed source export")
    p.add_argument("--with-emoji", action="store_true", help="include the verified offline artwork pack")
    stage(**vars(p.parse_args()))
