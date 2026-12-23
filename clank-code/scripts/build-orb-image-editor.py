"""Rebuild the local Orb image editor from clean, pinned upstream archives."""
from pathlib import Path
import argparse
import gzip
import os
import shutil
import subprocess
import tempfile

APP = Path(__file__).resolve().parents[1]
VENDOR = APP / "static/vendor/photocraft"
PATCH = Path(__file__).with_name("orb-image-editor.patch")
VERSION = "3257bf2425cc88e1d3b1ff7e94d0494555072a91"
PART = 20 * 1024 * 1024


def archive(repo, revision, dest):
    dest.mkdir()
    with tempfile.TemporaryFile() as tar:
        subprocess.run(["git", "-C", repo, "archive", revision], stdout=tar, check=True)
        tar.seek(0)
        subprocess.run(["tar", "-x", "-C", dest], stdin=tar, check=True)


def bundle(out):
    # Keep file-picker integration within the generated bindings, never patch DOM prototypes.
    js = (out / "photocraft-web.js").read_text()
    # Only move ES imports. The Wasm import table must keep the original module keys.
    js = "".join(line.replace("./snippets/", "../snippets/") if line.startswith("import ") else line
                 for line in js.splitlines(keepends=True))
    for snippet in (out / "snippets").glob("*/*.js"):
        if snippet.read_bytes() != (VENDOR / snippet.relative_to(out)).read_bytes():
            raise ValueError("Review the new eframe snippet before updating")
    for before, after in (
        ("arg0.click();", "if (!window.orbPhotoPicker?.(arg0)) arg0.click();"),
        ("const ret = URL.createObjectURL(arg1);",
         "const ret = URL.createObjectURL(arg1);\n            if (arg1 instanceof Blob) window.orbPhotoBlobs?.set(ret, arg1);"),
        ("URL.revokeObjectURL(getStringFromWasm0(arg0, arg1));",
         "window.orbPhotoBlobs?.delete(getStringFromWasm0(arg0, arg1));\n            URL.revokeObjectURL(getStringFromWasm0(arg0, arg1));"),
    ):
        if js.count(before) != 1:
            raise ValueError(f"Unexpected wasm-bindgen output for {before}")
        js = js.replace(before, after)
    app = VENDOR / "app"
    data = gzip.compress((out / "photocraft-web.wasm").read_bytes(), compresslevel=9, mtime=0)
    names = []
    for index, offset in enumerate(range(0, len(data), PART)):
        name = f"orb-image.part-a{chr(ord('a') + index)}"
        (app / name).write_bytes(data[offset:offset + PART])
        names.append(name)
    (app / "parts.txt").write_text("photocraft-parts 1\n" + "\n".join(names) + "\n")
    (app / "photocraft-web.js").write_text(js)
    loader = (out / "photocraft-web-boot.js").read_text()
    (VENDOR / "image-loader.js").write_text(loader.replace("photocraft-web-boot_bg.wasm", "image-loader.wasm"))
    shutil.copyfile(out / "photocraft-web-boot.wasm", VENDOR / "image-loader.wasm")


def build(editor_repo, translation_repo, work):
    src, catalogs, out = work / "editor", work / "catalogs", work / "out"
    archive(editor_repo, VERSION, src)
    archive(translation_repo, (src / "craft-i18n.rev").read_text().strip(), catalogs)
    subprocess.run(["patch", "-p1", "-i", PATCH], check=True, cwd=src)
    for name in ("ComicClank-Regular.ttf", "ComicClank-Bold.ttf", "ComicClankMono-Regular.ttf", "triangle.png"):
        shutil.copyfile(APP / "static/brand/open-clank/installer/windows" / name, src / "assets" / name)
    for catalog in catalogs.glob("locales/*/photocraft.tsv"):
        lines = catalog.read_text().splitlines(keepends=True)
        catalog.write_text("".join(line if line.startswith("#") or "help.website" in line or "PhotoCraft Website" in line
                                   else line.replace("PhotoCraft", "Open Clank") for line in lines))
    target = "wasm32-unknown-unknown"
    env = dict(os.environ, CRAFT_I18N_DIR=str(catalogs), CARGO_TARGET_DIR=str(work / "target"))
    subprocess.run(["cargo", "build", "--locked", "--profile", "wasm-release", "--target", target,
                    "-p", "photocraft-web", "-p", "photocraft-web-boot", "--features", "photocraft-web/heif"],
                   cwd=src, env=env, check=True)
    for name in ("photocraft-web-boot", "photocraft-web"):
        wasm = work / "target" / target / "wasm-release" / f"{name}.wasm"
        subprocess.run(["wasm-bindgen", "--target", "web", "--no-typescript", "--out-dir", out, wasm], check=True)
        subprocess.run(["wasm-opt", "--enable-bulk-memory", "--enable-reference-types", "--enable-nontrapping-float-to-int",
                        "--enable-sign-ext", "--enable-mutable-globals", "--enable-multivalue", "--enable-simd",
                        "--strip-debug", "--strip-producers", "-Oz", out / f"{name}_bg.wasm", "-o", out / f"{name}.wasm"], check=True)
    bundle(out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("editor_repo", type=Path)
    parser.add_argument("translation_repo", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        build(args.editor_repo, args.translation_repo, Path(directory))
