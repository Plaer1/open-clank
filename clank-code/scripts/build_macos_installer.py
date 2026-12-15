#!/usr/bin/env python3
"""Wrap a verified Apple Silicon OpenClank.app in the offline Open Clank wizard."""
import argparse
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile

from macos_package import ROOT, digest, entries, verify_bundle, write_json

THEME = Path("brand/open-clank/installer")


def run(*args):
    subprocess.run([str(arg) for arg in args], check=True)


def make_icon(directory, destination):
    icons = directory / "Setup.iconset"
    icons.mkdir()
    for size in (16, 32, 128, 256, 512):
        for scale in (1, 2):
            pixels = str(size * scale)
            suffix = "@2x" if scale == 2 else ""
            run("/usr/bin/sips", "-z", pixels, pixels, ROOT / "static/icons/open-clank-appimage-eye.png",
                "--out", icons / f"icon_{size}x{size}{suffix}.png")
    run("/usr/bin/iconutil", "-c", "icns", icons, "-o", destination)


ARTWORK = Path("Contents/Resources/runtime/_internal/static/vendor/google-emoji")


def add_artwork(app, pack, work, receipt):
    """Seal a full edition without modifying the verified base application."""
    manifest = json.loads((app / ARTWORK / "bundle-manifest.json").read_text())
    if pack.stat().st_size != manifest["pack_bytes"] or digest(pack) != manifest["pack_sha256"]:
        raise ValueError("Emoji pack does not match the application manifest")
    variant = work / app.name
    run("/usr/bin/ditto", app, variant)
    shutil.copyfile(pack, variant / ARTWORK / "emoji-assets.pack")
    contents = variant / "Contents"
    write_json(contents / "Resources/package-manifest.json", {**receipt, "files": entries(contents)})
    run("/usr/bin/codesign", "--force", "--sign", "-", variant)
    verify_bundle(contents)
    return variant


def build(app, output, emoji_pack=None):
    if sys.platform != "darwin" or platform.machine() != "arm64":
        raise SystemExit("Run on Apple Silicon with the Xcode command line tools installed.")
    if app.name != "OpenClank.app":
        raise ValueError("Expected OpenClank.app")
    receipt = verify_bundle(app / "Contents")
    version = receipt["version"]
    output.mkdir(parents=True, exist_ok=True)
    if (app / ARTWORK / "emoji-assets.pack").exists():
        raise ValueError("Expected a pack-free base application")
    edition = "with-emoji" if emoji_pack else "no-emoji"
    archive = output / f"Open-Clank-{version}-macos-arm64-{edition}-Setup.zip"
    with tempfile.TemporaryDirectory(prefix=".openclank-setup-", dir=output) as scratch:
        work = Path(scratch)
        if emoji_pack:
            app = add_artwork(app, emoji_pack, work, receipt)
        info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
        signature = subprocess.check_output(["/usr/bin/codesign", "-dvvv", app], stderr=subprocess.STDOUT, text=True)
        cdhash = re.search(r"^CDHash=([0-9a-f]{40})$", signature, re.M)
        if not cdhash:
            raise RuntimeError("Missing app code signature hash")
        setup = work / "Open Clank Setup.app"
        contents = setup / "Contents"
        resources = contents / "Resources"
        binaries = contents / "MacOS"
        binaries.mkdir(parents=True)
        ui = resources / "ui"
        wizard = ui / THEME
        wizard.mkdir(parents=True)
        for name in ("mac.html", "mac.js", "theme.css", "setup.js"):
            shutil.copy2(ROOT / "static" / THEME / name, wizard / name)
        shutil.copy2(ROOT / "scripts/appimage/applet.css", wizard)
        for relative in ("icons/open-clank-appimage-eye.png", "brand/open-clank/SVG/open-clank-pyramid-eye.svg",
                         "brand/open-clank/SVG/open-clank-wordmark-wide.svg", "fonts/ComicClank-Regular.woff2",
                         "fonts/ComicClank-Bold.woff2", "fonts/ComicClankMono-Regular.woff2"):
            dest = ui / relative
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / "static" / relative, dest)
        for name in ("migrate_macos_installer_profile.py", "migrate_openclank_config.py"):
            shutil.copy2(ROOT / "scripts" / name, resources / name)
        run(sys.executable, ROOT / "scripts/installer_languages.py", wizard / "languages.js")
        run(sys.executable, ROOT / "scripts/installer_notices.py", "--compiled-engine",
            app / "Contents/Resources/runtime/_internal", wizard / "notices.js")
        run("/usr/bin/swiftc", "-O", "-target", "arm64-apple-macos15.0", ROOT / "native/OpenClankSetup.swift",
            "-o", binaries / "OpenClankSetup")
        make_icon(work, resources / "Setup.icns")
        payload = resources / "OpenClank.zip"
        run("/usr/bin/ditto", "-c", "-k", "--keepParent", "--sequesterRsrc", app, payload)
        (resources / "payload.json").write_text(json.dumps({
            "sha256": digest(payload), "bytes": payload.stat().st_size, "cdhash": cdhash[1]
        }) + "\n")
        with (contents / "Info.plist").open("wb") as stream:
            plistlib.dump({"CFBundleName": "Open Clank Setup", "CFBundleIdentifier": "org.openclank.setup",
                          "CFBundleDisplayName": "Open Clank Setup", "CFBundlePackageType": "APPL",
                          "CFBundleExecutable": "OpenClankSetup", "CFBundleIconFile": "Setup.icns",
                          "OpenClankVersion": version, "CFBundleVersion": info["CFBundleVersion"],
                          "CFBundleShortVersionString": info["CFBundleShortVersionString"],
                          "LSMinimumSystemVersion": "15.0", "NSHighResolutionCapable": True}, stream)
        run("/usr/bin/codesign", "--force", "--sign", "-", setup)
        run("/usr/bin/codesign", "--verify", "--deep", "--strict", setup)
        staged = work / archive.name
        run("/usr/bin/ditto", "-c", "-k", "--keepParent", "--sequesterRsrc", setup, staged)
        os.replace(staged, archive)
    print(f"{digest(archive)}  {archive}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--emoji-pack", type=Path, help="Include the artwork matching the bundled manifest")
    args = parser.parse_args()
    build(args.app.resolve(strict=True), args.output.resolve(), args.emoji_pack)
