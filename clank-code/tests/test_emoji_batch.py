"""Optional artwork, mixed sprite frames, bounds and previous-edition pins."""
import hashlib
import sqlite3
import struct
import zlib

import pytest

from scripts.emoji_asset_bundle import installed_manifest
from scripts.emoji_runtime_schema import assert_schema, create_schema
from src.openclank import theme_emoji_assets as artwork


@pytest.mark.parametrize("dense", [False, True])
def test_sparse_sprite_batch(tmp_path, monkeypatch, dense):
    pack = tmp_path / "art.pack"
    db = sqlite3.connect(pack)
    create_schema(db, dense=dense)
    assert_schema(db)
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"/>'
    # Smallest accepted VP8L header for decoding-path tests.
    webp = b'RIFF' + struct.pack('<I', 18) + b'WEBPVP8L' + struct.pack('<I', 5) + b'\x2f' + bytes(5)
    for key, asset_id, fmt, codec, data in ((1, "g:123", "svg", 1, svg), (2, "k:123_456", "webp", 0, webp)):
        db.execute("INSERT INTO blobs VALUES (?,?,?,?,?,?,1,1)", (key, hashlib.sha256(data).digest(),
                   fmt, codec, len(data), zlib.compress(data) if codec else data))
        db.execute("INSERT INTO runtime_assets VALUES (?,?)", (asset_id, key))
    db.commit()
    db.close()
    monkeypatch.setattr(artwork, "_PACK", pack)
    monkeypatch.setattr(artwork, "get_emoji_catalogs", lambda: {})
    pair = ["k:123_456", "g:123"]
    assert artwork.get_packaged_batch(pair) == (
        b'OCB1' + struct.pack(">BI", 1, len(webp)) + webp + struct.pack(">BI", 2, len(svg)) + svg)
    assert artwork.get_packaged_asset("g:123", "google")[0] == svg
    monkeypatch.setattr(artwork, "BATCH_MAX_BYTES", len(svg))
    with pytest.raises(OverflowError):
        artwork.get_packaged_batch(pair)
    pack.unlink()
    with pytest.raises(RuntimeError, match="missing"):
        artwork.get_packaged_batch(pair)


@pytest.mark.parametrize("ids", [[], ["g:1", "g:1"], ["g:1f3ff"], ["../../"], [f"g:{x}" for x in range(25)]])
def test_reject_before_open(ids):
    with pytest.raises(KeyError):
        artwork.get_packaged_batch(ids)


def test_prior_edition_requires_exact_digest(tmp_path, monkeypatch):
    pack = tmp_path / "art.pack"
    pack.write_bytes(b'donor')
    pin = {"pack_bytes": 4, "pack_sha256": hashlib.sha256(b'lean').hexdigest(), "indexed_profile": {
        "source_bytes": 5, "source_sha256": hashlib.sha256(b'donor').hexdigest()}}
    monkeypatch.setattr(artwork, "_PACK", pack)
    monkeypatch.setattr(artwork, "expected_manifest", lambda _: pin)
    assert artwork._verify_frozen_pin(str(pack), artwork._pack_identity())
    pack.write_bytes(b'other')
    assert not artwork._verify_frozen_pin(str(pack), artwork._pack_identity())
    pack.write_bytes(b'lean')
    assert installed_manifest(pack, pin) is pin
    assert artwork._verify_frozen_pin(str(pack), artwork._pack_identity())
