"""Derive a separate, pinned indexed-color edition from verified v2 artwork."""
from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor
from contextlib import closing
import hashlib
import io
import json
from pathlib import Path
import sqlite3
import sys

from PIL import Image, ImageChops, ImageStat, __version__ as pillow_version, features

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.emoji_asset_bundle import expected_manifest, file_digest, installed_manifest, verify
from scripts.emoji_runtime_schema import create_schema, encode_payload, webp_dimensions

# All channel distances below are measured on the rendered sprite, including
# alpha. Keep the original color for outliers instead of flattening small details.
PALETTE = 48
LIMIT = 20
RMS = 3.0


def reduce_sprite(row):
    key, sha, fmt, codec, count, data, width, height = row
    if fmt != 'webp':
        return row, 0
    with Image.open(io.BytesIO(data)) as source:
        image = source.convert("RGBA")
    if image.getcolors(PALETTE) is not None or not image.getcolors(256):
        return row, 0
    q = image.quantize(PALETTE, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE).convert("RGBA")
    before = image.convert('RGBa')
    after = q.convert('RGBa')
    diff = ImageChops.difference(before, after)
    # Over white the signed alpha difference is subtracted from each RGB
    # error. The sum of magnitudes bounds every channel on any backdrop.
    red, green, blue, alpha = diff.split()
    err = ImageChops.add(ImageChops.lighter(ImageChops.lighter(red, green), blue), alpha)
    keep = err.point([255 if x > LIMIT else 0 for x in range(256)])
    # Preserve the exact silhouette, including holes and opaque interiors.
    opaque = [0 if x == 0 else 255 if x == 255 else 128 for x in range(256)]
    edges = ImageChops.difference(before.getchannel(3).point(opaque), after.getchannel(3).point(opaque))
    keep = ImageChops.lighter(keep, edges.point([0]+[255]*255))
    q.paste(image, mask=keep)
    score = ImageStat.Stat(err, mask=ImageChops.invert(keep)).rms[0] if keep.getextrema()[0] == 0 else 0
    if score > RMS or q.getcolors(256) is None:
        return row, 0
    out = io.BytesIO()
    q.save(out, format="WEBP", lossless=True, quality=75, method=4, exact=True)
    payload = out.getvalue()
    if len(payload) >= count or payload[12:16] != b'VP8L' or payload[25] & 7 != 7:
        return row, 0
    with Image.open(io.BytesIO(payload)) as decoded:
        if webp_dimensions(payload) != (width, height) or decoded.convert('RGBA').tobytes() != q.tobytes():
            raise ValueError("Indexed WebP round trip changed pixels")
    return (key, hashlib.sha256(payload).digest(), fmt, codec, len(payload), payload, width, height), score


def build(pack: Path, manifest: Path, output: Path, workers: int):
    pin = installed_manifest(pack, expected_manifest(manifest))
    if pin.get('indexed_profile', {}).get('source_sha256', pin['pack_sha256']) != pin['pack_sha256']:
        raise ValueError('Choose the original artwork pack, not a quantized edition')
    verify(pack, pin)
    profile = {'palette': PALETTE, 'max_channel_error': LIMIT, 'rms_limit': RMS,
               'pillow': pillow_version, 'webp': features.version('webp'), 'version': 1}
    output.mkdir(parents=True, exist_ok=False)
    destination = output / 'emoji-assets.pack'
    converted = processed = 0
    highest = 0.
    revision = hashlib.sha256()
    revision.update(bytes.fromhex(pin['pack_sha256']))
    with closing(sqlite3.connect(pack.resolve().as_uri()+'?mode=ro&immutable=1', uri=True)) as source, \
            closing(sqlite3.connect(destination)) as result, result:
        create_schema(result, dense=True)
        cursor = source.execute('SELECT * FROM blobs ORDER BY id')
        with ProcessPoolExecutor(max_workers=workers) as pool:
            while batch := cursor.fetchmany(1024):
                for original, (row, score) in zip(batch, pool.map(reduce_sprite, batch, chunksize=16), strict=True):
                    processed += 1
                    converted += int(original[1] != row[1])
                    highest = max(highest, score)
                    revision.update(row[1])
                    result.execute('INSERT INTO blobs VALUES (?,?,?,?,?,?,?,?)', row)
                if processed % 8192 == 0:
                    print(f'{processed} sprites, {converted} optimized', flush=True)
        result.executemany("INSERT INTO runtime_assets VALUES (?,?)", source.execute("SELECT * FROM runtime_assets ORDER BY identity"))
        result.executemany("INSERT INTO metadata VALUES (?,?,?,?)", source.execute("SELECT * FROM metadata WHERE key!='pack_revision'"))
        raw = revision.hexdigest().encode()
        result.execute("INSERT INTO metadata VALUES ('pack_revision',?,1,?)", (encode_payload(raw, 1), len(raw)))
    size, digest = file_digest(destination)
    candidate = dict(pin, pack_bytes=size, pack_sha256=digest,
                     indexed_profile=dict(profile, source_sha256=pin['pack_sha256'], source_bytes=pin['pack_bytes'],
                                          sqlite=sqlite3.sqlite_version, converted=converted, max_rms=highest))
    verify(destination, candidate)
    (output/'bundle-manifest.json').write_text(json.dumps(candidate, indent=2)+'\n', encoding='utf-8')
    print(json.dumps(candidate['indexed_profile']), size, digest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ('pack', 'manifest', 'output'):
        parser.add_argument('--'+field, type=Path, required=True)
    parser.add_argument('--workers', type=int, choices=range(1, 17), default=4)
    build(**vars(parser.parse_args()))
