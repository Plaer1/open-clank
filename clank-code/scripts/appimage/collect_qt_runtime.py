"""Collect the private Qt/KF6 runtime from the helpers' Debian 13 build root."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess

LIB = Path("usr/lib/x86_64-linux-gnu")
PLUGINS = LIB / "qt6/plugins"
# Use host graphics drivers and the host C/C++ runtime. Collect matching
# Qt/KF6 and the userspace libraries whose SONAME differs across desktops.
PRIVATE = re.compile(r"^lib(?:Qt6|KF6|KExiv2Qt6\.|exiv2\.|b2\.|double-conversion\.|icu|jpeg\.|md4c\.|pcre2-16\.|wayland-|xcb-|xkbcommon-x11\.)")
PLUGIN_DIRS = (
    "platforms", "imageformats", "iconengines", "xcbglintegrations",
    "wayland-decoration-client", "wayland-graphics-integration-client",
    "wayland-shell-integration",
)


def needed(path):
    symbols = subprocess.check_output(["readelf", "--dynamic", "--wide", path], text=True)
    return re.findall(r"\(NEEDED\).*\[([^\]]+)\]", symbols)


def collect(root, native, out):
    root = root.resolve(strict=True)
    out.mkdir()
    files = {}
    seen = set()

    def copy(source, target):
        if source not in files:
            physical = (root / source).resolve(strict=True)
            if not physical.is_relative_to(root) or not physical.is_file():
                raise ValueError(f"Invalid Debian runtime input: {source}")
            path = out / target
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(physical, path)
            files[source] = path
        return files[source]

    def libraries(binary):
        for name in needed(binary):
            if name in seen or not PRIVATE.match(name):
                continue
            seen.add(name)
            libraries(copy(LIB / name, Path("lib") / name))

    for helper in ("openclank-tray", "odysseus-kde-thumbnail-adapter"):
        libraries(native / helper)
    worker = LIB / "libexec/kf6/kioworker"
    libraries(copy(worker, Path("kioworker")))
    for name in ("kio/kio_file", "kio/thumbnail", "thumbcreator/imagethumbnail",
                 "thumbcreator/jpegthumbnail", "thumbcreator/svgthumbnail"):
        plugin = Path("kf6") / (name + ".so")
        libraries(copy(PLUGINS / plugin, Path("plugins") / plugin))
    for directory in PLUGIN_DIRS:
        for plugin in sorted((root / PLUGINS / directory).glob("*.so")):
            source = plugin.relative_to(root)
            libraries(copy(source, Path("plugins") / directory / plugin.name))

    # Match package-manager file ownership. Resolve symlinked package notices
    # within the same build root to avoid reading a host package's notices.
    packages = {}
    wanted = {"/" + path.as_posix(): path for path in files}
    for path in sorted((root / "var/lib/dpkg/info").glob("*.list")):
        owned = wanted.keys() & set(path.read_text().splitlines())
        if not owned:
            continue
        package = path.stem.split(":")[0]
        packages.update({wanted[item]: package for item in owned})
    if packages.keys() != files.keys():
        raise ValueError(f"Missing Debian package ownership: {sorted(files.keys() - packages.keys())}")
    versions = {}
    for entry in (root / "var/lib/dpkg/status").read_text().split("\n\n"):
        headers = dict(line.split(": ", 1) for line in entry.splitlines()
                       if line.startswith(("Package: ", "Version: ", "Status: ")))
        if headers.get("Status") in {"install ok installed", "install ok unpacked"}:
            versions[headers["Package"]] = headers["Version"]
    notices = out / "notices"
    notices.mkdir()
    for package in sorted(set(packages.values())):
        copyright = (root / "usr/share/doc" / package / "copyright").resolve(strict=True)
        if not copyright.is_relative_to(root):
            raise ValueError(f"Invalid Debian notice link: {package}")
        shutil.copyfile(copyright, notices / f"{package}-copyright.txt")
    inventory = []
    for source, path in sorted(files.items()):
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        package = packages[source]
        inventory.append({"path": path.relative_to(out).as_posix(), "package": package,
                          "version": versions[package], "sha256": digest})
    (notices / "runtime-inventory.json").write_text(json.dumps(inventory, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("root", "native", "out"):
        parser.add_argument(name, type=Path)
    collect(**vars(parser.parse_args()))
