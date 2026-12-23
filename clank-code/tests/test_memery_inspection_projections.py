"""Focused regression checks for memory inspection projections."""

from dataclasses import asdict
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
import json
import sqlite3

from PIL import Image

from routes.memory.health import connectivity
from routes.memory.visual_recall import _candidate_photos, _save_vector, _vector
from src.memery_external_sources import SourceRef
from src.memory_provider import MemoryRevisionRef, RecallInvocation
from src.openclank.native_chat_memory import _read_context_selection


def test_connectivity_ignores_hidden_endpoints_loops_and_duplicates():
    edges = [("a", "b"), ("b", "a"), ("a", "a"), ("b", "hidden"), ("hidden", "c")]
    assert connectivity(["a", "b", "c"], edges, False) == {
        "coverage": "visible_native_snapshot", "nodes": 3, "groups": 2, "largest": 2, "isolated": 1,
    }
    assert connectivity(["a", "b", "c"], edges, True)["isolated"] is None
    assert connectivity([], [], False)["groups"] == 0


def test_selection_requires_a_complete_single_attempt(tmp_path):
    path = tmp_path / "receipts.db"
    source = SourceRef(2, "host_user_body", "account", "chat", "main", "root", "body", 1, "a" * 64, None, None)
    source_id = "hostpart_" + sha256(b'[2,"account","chat","main","root","body"]').hexdigest()
    ref = MemoryRevisionRef("owner", "global", None, "b1", 1, "b" * 64)
    invocation = RecallInvocation("native", "root", "main", 1, "root", "attempt")
    with sqlite3.connect(path) as db:
        db.execute("""CREATE TABLE fm_v2_change_sets (
            owner_id TEXT, change_set_id TEXT, source_event_id TEXT, reason TEXT,
            operation_metadata_json TEXT, content_hash TEXT)""")

        def insert(key, reason, payload):
            raw = json.dumps(payload)
            db.execute("INSERT INTO fm_v2_change_sets VALUES (?,?,?,?,?,?)",
                       ("owner", key, source_id, reason, raw, sha256(raw.encode()).hexdigest()))

        insert("found", "s06.found.v1", {"observation": {
            "memory": asdict(ref), "invocation": asdict(invocation), "source": asdict(source),
        }})
        request = {"found_event_id": "found", "workspace_id": "global", "dispatch_id": "dispatch",
                   "attestation_id": "attest", "context_part_id": "context", "body_sha256": "c" * 64}
        insert("old", "s06.admitted.v1", {"version": "s06.context-admitted.v1", "request": request})
        db.commit()
        assert _read_context_selection(path, "owner", source) is None
        db.execute("DELETE FROM fm_v2_change_sets WHERE change_set_id='old'")
        request["selection"] = {"version": 1, "index": 0, "count": 1, "curated_id": "curated",
                                "duplicate": 2, "budget": 1}
        insert("current", "s06.admitted.v1", {"version": "s06.context-admitted.v1", "request": request})
        db.commit()
        assert _read_context_selection(path, "owner", source) == (
            invocation, (("curated", ref),), {"match": "direct", "selected": 1, "duplicate": 2, "budget": 1},
        )
        assert _read_context_selection(path, "other", source) is None
        db.execute("DELETE FROM fm_v2_change_sets WHERE change_set_id='found'")
        db.commit()
        assert _read_context_selection(path, "owner", source) is None


def test_visual_index_filters_owner_and_files_and_cascades_asset_erasure(tmp_path):
    path = tmp_path / "media.db"
    store = SimpleNamespace(db_path=str(path), _blob_path=lambda owner, rev: tmp_path / f"{owner}_{rev}.bin")

    def image(color, size):
        out = BytesIO()
        Image.new("RGB", size, color).save(out, "PNG")
        return out.getvalue()

    red = image("red", (8, 8))
    red_large = image("red", (16, 16))
    blue = image("blue", (8, 8))
    assert _vector(red) == _vector(red_large)
    assert _vector(red) != _vector(blue)
    schema = Path(__file__).resolve().parents[1] / "src/openclank/memory_schema/media.sql"
    with sqlite3.connect(path) as db:
        db.executescript(schema.read_text())
        db.executescript("PRAGMA foreign_keys=ON; PRAGMA user_version=16;")
        for owner, img in (("alice", red), ("bob", blue)):
            checksum = sha256(img).hexdigest()
            store._blob_path(owner, checksum).write_bytes(img)
            db.execute("INSERT INTO fm_v2_media_assets VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                       (owner, "asset", "source", "same caption", "image/png", 8, 8,
                        len(img), checksum, checksum, "blob", "active", "now"))
        db.commit()
        photo, = _candidate_photos(store, "alice", "global", index=True)
        _save_vector(store, "alice", "global", photo, _vector(red), lambda: True)
        assert _candidate_photos(store, "alice", "global")[0]["vector"] == _vector(red)
        assert _candidate_photos(store, "bob", "global")[0]["vector"] is None
        assert _candidate_photos(store, "alice", "other")[0]["vector"] is None
        store._blob_path("alice", photo["canonical_sha256"]).unlink()
        assert _candidate_photos(store, "alice", "global") == []
        db.execute("DELETE FROM fm_v2_media_assets WHERE owner_id='alice'")
        assert db.execute("SELECT count(*) FROM fm_v2_media_visual_index").fetchone()[0] == 0


def test_visual_search_build_and_thumbnails_respect_current_account(tmp_path, monkeypatch):
    from contextlib import asynccontextmanager
    from fastapi import APIRouter, FastAPI
    from fastapi.testclient import TestClient

    from routes.memory import visual_recall
    from services.memory.media_assets import MemoryMediaStore, admit_photo

    store = MemoryMediaStore(str(tmp_path / "media.db"), str(tmp_path))
    with sqlite3.connect(store.db_path) as db:
        db.executescript(Path("src/openclank/memory_schema/media.sql").read_text())
        db.execute("PRAGMA user_version=16")

    def add(owner, color, size, name):
        output = BytesIO()
        Image.new("RGB", size, color).save(output, "PNG")
        photo = admit_photo(output.getvalue(), name)
        store.put(owner=owner, source_id=name, filename=name, photo=photo, associated_text=name, provenance={})
        return photo.asset_id

    seed = add("alice", "red", (8, 8), "invoice.png")
    similar = add("alice", "red", (16, 16), "trail.png")
    distinct = add("alice", "blue", (8, 8), "invoice.png")
    hidden = add("bob", "red", (24, 24), "private.png")
    # One committed signature survives an interrupted pass.
    retained = next(photo for photo in _candidate_photos(store, "alice", "global") if photo["asset_id"] == seed)
    _save_vector(store, "alice", "global", retained, _vector(store.read_blob("alice", seed)[1]), lambda: True)

    @asynccontextmanager
    async def admitted(_user):
        yield

    def capture(_request, user):
        return {"account": user, "owner": user, "workspace": "global", "prepared": None,
                "barrier": SimpleNamespace(admitted=admitted), "current": lambda: True}

    async def owned(call):
        return call()

    app = FastAPI()
    router = APIRouter()
    visual_recall.register_visual_recall(router, require_human=lambda request: request.headers["x-test-owner"],
                                         capture_context=capture, owned=owned, media_store=lambda: store,
                                         provider=SimpleNamespace(_workspace_id="global"))
    app.include_router(router)
    with TestClient(app, headers={"x-test-owner": "alice"}) as client:
        assert client.post("/visual-recall/index").status_code == 200
        import time
        for _ in range(100):
            status = client.get("/visual-recall").json()
            if not status["running"]:
                break
            time.sleep(0.01)
        assert sum(item["indexed"] for item in status["photos"]) == 3
        found = client.get("/visual-recall", params={"selected": seed}).json()["matches"]
        assert [item["id"] for item in found] == [similar, distinct]
        assert client.get(f"/visual-recall/photo/{similar}").headers["content-type"] == "image/jpeg"
        assert client.get(f"/visual-recall/photo/{hidden}").status_code == 404
        assert client.post("/visual-recall/pause").json()["state"] == "paused"
        assert client.post("/visual-recall/remove").json()["state"] == "removed"
        assert client.get("/visual-recall", params={"selected": seed}).status_code == 404
        monkeypatch.setattr(visual_recall, "find_spec", lambda name: None)
        assert client.get("/visual-recall").json()["state"] == "encoder_missing"
        assert client.post("/visual-recall/index").status_code == 409
