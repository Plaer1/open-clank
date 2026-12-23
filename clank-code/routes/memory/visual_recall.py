"""Optional, local visual search over owner-scoped legacy saved photos."""

import asyncio
from contextlib import closing
from importlib.util import find_spec
from io import BytesIO
from pathlib import Path
import re
import sqlite3
import stat

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse, Response

from src.memory_scope import CHAT_WORKSPACE

_HEADERS = {"Cache-Control": "private, no-store"}
_ENCODER = "pillow-rgb-grid-v1"
_VECTOR_BYTES = 8 * 8 * 3
_MAX_INDEX = 64
_BATCH = 8
_SCHEMA = """
CREATE TABLE IF NOT EXISTS fm_v2_media_visual_index (
    owner_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    revision TEXT NOT NULL,
    encoder TEXT NOT NULL,
    vector BLOB NOT NULL,
    PRIMARY KEY (owner_id, workspace_id, encoder, asset_id, source_id, revision),
    FOREIGN KEY (owner_id, asset_id) REFERENCES fm_v2_media_assets(owner_id, asset_id) ON DELETE CASCADE
)
"""


def _vector(data):
    from PIL import Image

    with Image.open(BytesIO(data)) as image:
        if getattr(image, "n_frames", 1) != 1 or image.width * image.height > 40_000_000:
            raise ValueError("unsupported photo")
        # Composite transparent pixels onto a fixed background and downsample
        # color and layout. Captions and model providers are never consulted.
        rgba = image.convert("RGBA")
        canvas = Image.new("RGB", rgba.size, "white")
        canvas.paste(rgba, mask=rgba.getchannel("A"))
        return canvas.resize((8, 8), Image.Resampling.BOX).tobytes()


def _connect(store, writable=False):
    uri = Path(store.db_path).resolve().as_uri() + ("?mode=rw" if writable else "?mode=ro")
    db = sqlite3.connect(uri, uri=True, timeout=0.5)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db


def _table(db, name):
    return db.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?", (name,)).fetchone() is not None


def _supported(db):
    # Only the legacy photo store admits the saved-image format indexed here.
    return db.execute("PRAGMA user_version").fetchone()[0] == 16 and _table(db, "fm_v2_media_assets")


def _live_file(store, owner, item):
    try:
        source = store._blob_path(owner, item["canonical_sha256"])
        info = source.lstat()
        return stat.S_ISREG(info.st_mode) and info.st_size == item["byte_size"]
    except (OSError, ValueError):
        return False


def _candidate_photos(store, owner, workspace, *, index=False):
    with closing(_connect(store)) as db:
        if not _supported(db):
            return None
        lookup = ""
        params = [owner]
        if _table(db, "fm_v2_media_visual_index"):
            lookup = """
                LEFT JOIN fm_v2_media_visual_index v ON v.owner_id=a.owner_id AND v.asset_id=a.asset_id
                  AND v.source_id=a.source_id AND v.revision=a.canonical_sha256
                  AND v.workspace_id=? AND v.encoder=?
            """
            values = "v.vector"
            params = [workspace, _ENCODER, owner]
        else:
            values = "NULL"
        photos = db.execute(
            f"""SELECT a.asset_id,a.source_id,a.filename,a.canonical_sha256,a.byte_size,{values} AS vector
                FROM fm_v2_media_assets a {lookup}
                WHERE a.owner_id=? AND a.state='active'
                ORDER BY a.asset_id LIMIT ?""",
            (*params, _MAX_INDEX),
        )
        return [dict(row) for row in photos if _live_file(store, owner, row)
                and (not index or row["vector"] is None)]


def _save_vector(store, owner, workspace, item, vector, current):
    with closing(_connect(store, writable=True)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if not current() or not _supported(db) or not _live_file(store, owner, item):
            return
        db.execute(_SCHEMA)
        db.execute(
            """INSERT OR IGNORE INTO fm_v2_media_visual_index
               SELECT owner_id,?,asset_id,source_id,canonical_sha256,?,?
               FROM fm_v2_media_assets
               WHERE owner_id=? AND asset_id=? AND source_id=? AND canonical_sha256=? AND state='active'
                 AND (SELECT count(*) FROM fm_v2_media_visual_index
                      WHERE owner_id=? AND workspace_id=? AND encoder=?) < ?""",
            (workspace, _ENCODER, vector, owner, item["asset_id"], item["source_id"], item["canonical_sha256"],
             owner, workspace, _ENCODER, _MAX_INDEX),
        )


def _remove_vectors(store, owner, workspace, current):
    with closing(_connect(store, writable=True)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if not current() or not _supported(db):
            return
        if _table(db, "fm_v2_media_visual_index"):
            db.execute("DELETE FROM fm_v2_media_visual_index WHERE owner_id=? AND workspace_id=?", (owner, workspace))


def _thumbnail(store, owner, asset_id, expected_revision):
    from PIL import Image

    metadata, data = store.read_blob(owner, asset_id)
    if metadata["canonical_sha256"] != expected_revision:
        raise ValueError("photo revision changed")
    with Image.open(BytesIO(data)) as image:
        if image.width * image.height > 40_000_000 or getattr(image, "n_frames", 1) != 1:
            raise ValueError("unsupported photo")
        image.thumbnail((160, 160))
        out = BytesIO()
        image.convert("RGB").save(out, "JPEG", quality=75)
        return out.getvalue()


def _photo_public(photo):
    return {"id": photo["asset_id"], "name": photo["filename"],
            "indexed": type(photo["vector"]) is bytes and len(photo["vector"]) == _VECTOR_BYTES}


def register_visual_recall(router, *, require_human, capture_context, owned, media_store, provider):
    running = {}
    removing = set()

    def context_for(request):
        try:
            user = require_human(request)
            context = capture_context(request, user)
            if (provider is None or context["prepared"] is not None
                    or context["workspace"] != CHAT_WORKSPACE
                    or context["workspace"] != getattr(provider, "_workspace_id", None)):
                raise HTTPException(409, "This provider does not expose the legacy saved-photo store.")
            return user, context
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(403, "Saved photo access unavailable") from None

    def unavailable():
        return {"state": "unavailable"}

    @router.get("/visual-recall")
    async def visual_status(request: Request, selected: str | None = None):
        if selected and not re.fullmatch(r"asset_[0-9a-f]{32}", selected):
            raise HTTPException(404, "Photo unavailable")
        if find_spec("PIL") is None:
            return JSONResponse({"state": "encoder_missing"}, headers=_HEADERS)
        try:
            user, context = context_for(request)
        except HTTPException as exc:
            if exc.status_code == 409:
                return JSONResponse({"state": "unsupported"}, headers=_HEADERS)
            raise
        owner, workspace = context["owner"], context["workspace"]
        try:
            async with context["barrier"].admitted(user):
                if not await owned(context["current"]):
                    raise ValueError("scope changed")
                photos = await asyncio.to_thread(_candidate_photos, media_store(), owner, workspace)
                if not await owned(context["current"]):
                    raise ValueError("scope changed")
                if photos is None:
                    return JSONResponse({"state": "unsupported"}, headers=_HEADERS)
                matches = []
                if selected:
                    seed = next((p for p in photos if p["asset_id"] == selected), None)
                    if seed is None or not _photo_public(seed)["indexed"]:
                        raise HTTPException(404, "Indexed photo unavailable")
                    pool = [photo for photo in photos if photo is not seed and _photo_public(photo)["indexed"]]
                    pool.sort(key=lambda photo: sum((a - b) ** 2 for a, b in zip(seed["vector"], photo["vector"], strict=True)))
                    matches = [_photo_public(photo) for photo in pool[:8]]
                key = (context["account"], workspace)
                task = running.get(key)
                return JSONResponse({
                    "state": "available", "running": task is not None and not task[0].done(),
                    "cost": {"max_photos": _MAX_INDEX, "batch": _BATCH, "bytes_per_photo": _VECTOR_BYTES},
                    "photos": [_photo_public(photo) for photo in photos], "matches": matches,
                }, headers=_HEADERS)
        except HTTPException:
            raise
        except Exception:
            return JSONResponse(unavailable(), 503, headers=_HEADERS)

    @router.post("/visual-recall/{action}")
    async def visual_control(request: Request, action: str):
        if action not in ("index", "pause", "remove"):
            raise HTTPException(404, "Unknown visual index action")
        user, context = context_for(request)
        owner, workspace = context["owner"], context["workspace"]
        current = context["current"]
        key = (context["account"], workspace)
        if not await owned(current):
            raise HTTPException(403, "Saved photo access unavailable")
        known = running.get(key)
        if key in removing:
            raise HTTPException(409, "Visual index removal is active")
        if action == "remove":
            removing.add(key)
            try:
                if known is not None:
                    known[1].set()
                    await asyncio.shield(known[0])
                async with context["barrier"].admitted(user):
                    await owned(lambda: _remove_vectors(media_store(), owner, workspace, current))
            finally:
                removing.discard(key)
        if action == "pause" and known is not None:
            known[1].set()
            await asyncio.shield(known[0])
        if action == "index":
            if find_spec("PIL") is None:
                raise HTTPException(409, "Local encoder unavailable")
            if known is not None and not known[0].done():
                return JSONResponse({"state": "running"}, headers=_HEADERS)
            stop = asyncio.Event()

            async def build():
                try:
                    async with context["barrier"].admitted(user):
                        store = media_store()
                        photos = await asyncio.to_thread(_candidate_photos, store, owner, workspace, index=True)
                        for item in (photos or [])[:_BATCH]:
                            if stop.is_set() or not await owned(current):
                                break
                            try:
                                metadata, data = await asyncio.to_thread(store.read_blob, owner, item["asset_id"])
                                if metadata["canonical_sha256"] != item["canonical_sha256"]:
                                    continue
                                vector = await asyncio.to_thread(_vector, data)
                                if not stop.is_set() and await owned(current):
                                    await asyncio.to_thread(_save_vector, store, owner, workspace, item, vector, current)
                            except (OSError, ValueError):
                                continue
                except Exception:
                    return
                finally:
                    if running.get(key, (None,))[0] is asyncio.current_task():
                        running.pop(key, None)

            running[key] = (asyncio.create_task(build()), stop)
            return JSONResponse({"state": "running"}, headers=_HEADERS)
        return JSONResponse({"state": "paused" if action == "pause" else "removed"}, headers=_HEADERS)

    @router.get("/visual-recall/photo/{asset_id}")
    async def visual_thumbnail(request: Request, asset_id: str):
        user, context = context_for(request)
        owner, workspace = context["owner"], context["workspace"]
        try:
            async with context["barrier"].admitted(user):
                if not await owned(context["current"]):
                    raise ValueError("scope changed")
                store = media_store()
                photos = await asyncio.to_thread(_candidate_photos, store, owner, workspace)
                photo = next(item for item in photos or [] if item["asset_id"] == asset_id)
                thumbnail = await asyncio.to_thread(_thumbnail, store, owner, asset_id, photo["canonical_sha256"])
                if not await owned(context["current"]):
                    raise ValueError("scope changed")
        except Exception:
            raise HTTPException(404, "Photo unavailable") from None
        return Response(thumbnail, media_type="image/jpeg", headers={**_HEADERS, "X-Content-Type-Options": "nosniff"})
