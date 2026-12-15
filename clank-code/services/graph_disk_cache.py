"""Bounded disk cache for verified Journal and Wiki link resolutions."""

from contextlib import closing, contextmanager
import gzip
import hashlib
import io
import json
from pathlib import Path
import sqlite3
import time
import zlib

MAX_BATCH_BYTES = 128 * 1024
MAX_RAW_BYTES = 2 * 1024 * 1024
MAX_BATCHES = 64
RETAIN_SECONDS = 7 * 24 * 60 * 60
SCHEMA_VERSION = 1


def _key(account, scope, generation, sources):
    encoded = json.dumps(
        [SCHEMA_VERSION, account, scope["owner"], scope["workspace_id"], generation, sources],
        separators=(",", ":"), ensure_ascii=True,
    ).encode()
    return hashlib.sha256(encoded).hexdigest()


def workspace_sidecar(root):
    """Inspect exactly the workspace-owned sidecar. Never follow redirected paths."""
    root = Path(root).absolute()
    path = root / ".clanker"
    if root != root.resolve() or path.is_symlink():
        return None
    return path


@contextmanager
def _database(root, *, create=False):
    sidecar = workspace_sidecar(root)
    if sidecar is None or not sidecar.parent.is_dir():
        raise OSError("Workspace sidecar unavailable")
    directory = sidecar / "graphs"
    if directory.is_symlink():
        raise OSError("Workspace graph directory is redirected")
    if create:
        sidecar.mkdir(mode=0o700, exist_ok=True)
        directory.mkdir(mode=0o700, exist_ok=True)
        try:
            with (directory / ".gitignore").open("x", encoding="utf-8") as ignore:
                ignore.write("*\n")
        except FileExistsError:
            pass
    path = directory / "journal-graph-v1.sqlite3"
    if path.is_symlink():
        raise OSError("Workspace graph cache is redirected")
    mode = "rwc" if create else "ro"
    with closing(sqlite3.connect(f"{path.absolute().as_uri()}?mode={mode}", uri=True, timeout=0.2)) as db:
        if create:
            path.chmod(0o600)
        with db:
            yield db


def read(root, account, scope, generation, sources):
    """Return only a current, matching batch. A missing cache is ordinary."""
    try:
        with _database(root) as db:
            row = db.execute(
                "SELECT body FROM batches WHERE cache_key=? AND expires>?",
                (_key(account, scope, generation, sources), int(time.time())),
            ).fetchone()
        if not row or len(row[0]) > MAX_BATCH_BYTES:
            return None
        with gzip.GzipFile(fileobj=io.BytesIO(row[0])) as reader:
            data = reader.read(MAX_RAW_BYTES + 1)
        result = json.loads(data) if len(data) <= MAX_RAW_BYTES else None
        return result if isinstance(result, list) and len(result) == len(sources) else None
    except (sqlite3.Error, OSError, EOFError, ValueError, RuntimeError, zlib.error):
        return None


def write(root, account, scope, generation, sources, results):
    """Save verified IDs and statuses, without document contents or link text."""
    try:
        raw = json.dumps(results, separators=(",", ":"), ensure_ascii=False).encode()
        if len(raw) > MAX_RAW_BYTES:
            return
        body = gzip.compress(raw, compresslevel=3, mtime=0)
        if len(body) > MAX_BATCH_BYTES:
            return
        now = int(time.time())
        with _database(root, create=True) as db:
            db.execute("PRAGMA max_page_count=2304")
            db.execute(
                "CREATE TABLE IF NOT EXISTS batches (cache_key TEXT PRIMARY KEY, expires INTEGER NOT NULL, body BLOB NOT NULL)"
            )
            db.execute("DELETE FROM batches WHERE expires<=?", (now,))
            db.execute(
                "DELETE FROM batches WHERE rowid IN (SELECT rowid FROM batches ORDER BY expires DESC, rowid DESC LIMIT -1 OFFSET ?)",
                (MAX_BATCHES - 1,),
            )
            db.execute(
                "INSERT OR REPLACE INTO batches VALUES (?, ?, ?)",
                (_key(account, scope, generation, sources), now + RETAIN_SECONDS, body),
            )
    except (sqlite3.Error, OSError, ValueError, RuntimeError):
        # A full, locked or unwritable cache must never break Graph.
        return
