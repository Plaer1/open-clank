"""Build an Open Clank pack from the finished Notomoji Kitchen databases."""
from __future__ import annotations

import argparse
from contextlib import closing
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import sys
import xml.etree.ElementTree as ET
import zlib

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.emoji_asset_bundle import expected_manifest, file_digest, verify
from scripts.emoji_runtime_schema import IDENTITY, MAX_METADATA_BYTES, create_schema, encode_payload, read_metadata, webp_dimensions


def import_bundle(noto_pack: Path, noto_pin: Path, kitchen: Path, output: Path) -> None:
    base = expected_manifest(noto_pin)
    if file_digest(noto_pack) != (base["pack_bytes"], base["pack_sha256"]):
        raise ValueError("Noto donor does not match its pin")

    inputs = {name: kitchen / f"kitchen{suffix}.sqlite3" for name, suffix in (
        ("original", ""), ("restored", "-restorations"), ("family", "-families")
    )}
    digests = {name: file_digest(path)[1] for name, path in inputs.items()}
    revision = hashlib.sha256((base["pack_sha256"] + "".join(digests.values())).encode()).hexdigest()
    output.mkdir(parents=True)
    pack = output / "emoji-assets.pack"

    with closing(sqlite3.connect(pack, uri=True)) as db, db:
        create_schema(db, dense=True)
        db.execute("ATTACH ? AS noto", (noto_pack.resolve().as_uri() + "?mode=ro&immutable=1",))
        for name, path in inputs.items():
            db.execute(f"ATTACH ? AS {name}", (path.resolve().as_uri() + "?mode=ro&immutable=1",))
        db.execute("""
            INSERT INTO blobs SELECT b.* FROM noto.blobs b
            WHERE b.id IN (SELECT blob_id FROM noto.runtime_assets WHERE identity LIKE 'g:%')
        """)
        db.execute("INSERT INTO runtime_assets SELECT * FROM noto.runtime_assets WHERE identity LIKE 'g:%'")
        keys = {digest: blob_id for blob_id, digest in db.execute("SELECT id,sha256 FROM blobs")}
        missing = {f"k:{a}_{b}" for a, b in db.execute("SELECT a,b FROM original.pair WHERE image_id IS NULL")}
        restored = {f"k:{a}_{b}" for a, b in db.execute("SELECT a,b FROM restored.artwork")}
        if missing != restored or len(missing) != 17:
            raise ValueError("Restoration coverage differs from the finished bundle")

        for namespace, query, fmt in (
            ("original", "SELECT p.a,p.b,i.data FROM original.pair p JOIN original.image i ON p.image_id=i.id ORDER BY p.a,p.b", "webp"),
            ("restored", "SELECT a,b,data FROM restored.artwork ORDER BY a,b", "webp"),
            ("family", "SELECT a,b,data FROM family.artwork ORDER BY a,b", "svg"),
        ):
            count = 0
            for a, b, stored in db.execute(query):
                identity = f"k:{a}_{b}"
                if not IDENTITY.fullmatch(identity):
                    raise ValueError(f"Unsupported Kitchen identity: {identity}")
                codec = int(fmt == "svg")
                data = zlib.decompress(stored) if codec else stored
                width, height = webp_dimensions(data) if not codec else (None, None)
                if codec:
                    # Assets are also directly addressable, so SVGs must be self-contained.
                    root = ET.fromstring(data)
                    for element in root.iter():
                        if element.tag.rsplit("}", 1)[-1] in {"script", "style", "foreignObject", "image"}:
                            raise ValueError(f"Unexpected SVG element in {identity}")
                        for key, value in element.attrib.items():
                            key = key.rsplit("}", 1)[-1].lower()
                            urls = re.findall(r"url\(([^)]*)\)", value, re.IGNORECASE)
                            if (key.startswith("on") or (key == "href" and not value.startswith("#"))
                                    or any(not url.strip(" \"'").startswith("#") for url in urls)):
                                raise ValueError(f"Unexpected SVG reference in {identity}")
                digest = hashlib.sha256(data).digest()
                if digest not in keys:
                    cursor = db.execute("INSERT INTO blobs(sha256,format,codec,decoded_bytes,data,width,height) VALUES (?,?,?,?,?,?,?)",
                                        (digest, fmt, codec, len(data), stored, width, height))
                    keys[digest] = cursor.lastrowid
                db.execute("INSERT INTO runtime_assets VALUES (?,?)", (identity, keys[digest]))
                count += 1
            if count != {"original": 146983, "restored": 17, "family": 1218}[namespace]:
                raise ValueError(f"Incomplete {namespace} Kitchen input")

        with closing(sqlite3.connect(noto_pack.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)) as source:
            google = json.loads(read_metadata(source)["runtime_catalogs"])["google"]
        identities = [name for name, in db.execute("SELECT identity FROM runtime_assets ORDER BY identity")]
        kitchens = [name for name in identities if name.startswith("k:")]
        for key, value in {
            "runtime_available": "true",
            "runtime_catalogs": json.dumps({"google": google, "kitchen": kitchens}, separators=(",", ":")),
            "upstream_exceptions": "[]",
            "bundle_complete": "true",
            "expected_kitchen_count": str(len(kitchens)),
            "pack_revision": revision,
        }.items():
            raw = value.encode()
            db.execute("INSERT INTO metadata VALUES (?,?,1,?)", (key, encode_payload(raw, 1, limit=MAX_METADATA_BYTES), len(raw)))

    size, digest = file_digest(pack)
    manifest = {key: base[key] for key in ("google_resolvable", "google_sampler", "noto_commit", "kitchen_commit", "runtime_schema")}
    manifest.update(complete=True, runtime_available=True, expected_kitchen=len(kitchens), available_kitchen=len(kitchens),
                    pack_bytes=size, pack_sha256=digest, kitchen_format="mixed", exceptions=[],
                    runtime_identity_sha256=hashlib.sha256(("\n".join(identities) + "\n").encode()).hexdigest(),
                    optimization={"profile": {"max_dimension": 160}},
                    kitchen_source={"name": "Notomoji Kitchen Lean", "databases_sha256": digests, "revision": revision,
                                    "google_pairs": 146983, "restored_pairs": 17, "family_pairs": 1218})
    verify(pack, manifest)
    (output / "bundle-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ("noto_pack", "noto_pin", "kitchen_dist", "output"):
        cli.add_argument(name, type=Path)
    args = cli.parse_args()
    import_bundle(args.noto_pack, args.noto_pin, args.kitchen_dist, args.output)
