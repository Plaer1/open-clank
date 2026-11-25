"""Create the private data directory for a Linux Open Clank testing instance."""

from contextlib import closing, contextmanager, nullcontext
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import tempfile
import time



MARKER = ".openclank-testing-profile.json"
SQLITE_HEADER = b"SQLite format 3\0"
# These belong to a running instance. History's mutable redb catalog only
# supports offline copying and its grants point to actual host resources.
ROOT_OWNED_STATE = {
    "runtime", "history", "history.redb", "sessions.json", "bg_jobs", "bg_jobs.json",
    "cookbook_state.json", "open-clank-file-roots.json", "logs", "cache", "tts_cache",
    "files-transactions-v1", "mcp_oauth", "memory_import_staging",
}


def _instance_state(name: str) -> bool:
    return (name in ROOT_OWNED_STATE or name.endswith((".lock", ".sock", ".pid"))
            or name.startswith(("history-credentials", "file-policy-derived-roots-",
                                "graph-profile-", ".prepare-"))
            or (name.startswith(".") and ".tmp." in name))


@contextmanager
def _copal_read_lock(source: Path):
    # Linux flock works on a read-only descriptor, including when the testing
    # service sees the live profile through a read-only mount.
    with os.fdopen(os.open(source, os.O_RDONLY | os.O_NOFOLLOW), "rb") as lock:
        fcntl.flock(lock, fcntl.LOCK_SH)
        yield


def _inactive_database_stamp(source: Path):
    for suffix in ("-wal", "-journal"):
        sidecar = Path(str(source) + suffix)
        try:
            if sidecar.lstat().st_size:
                return None
        except FileNotFoundError:
            pass
    info = source.stat()
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _copy_database(source: Path, target: Path) -> None:
    # Pin a read transaction so even a perpetually busy writer cannot force
    # the online backup to keep restarting. Committed WAL frames are included.
    deadline = time.monotonic() + 120

    def progress(status, remaining, total):
        if status != sqlite3.SQLITE_DONE and time.monotonic() > deadline:
            raise TimeoutError(f"Timed out copying testing database {source.name}")

    def backup(uri):
        with (closing(sqlite3.connect(uri, uri=True)) as live,
              closing(sqlite3.connect(target)) as clone):
            live.execute("PRAGMA query_only=ON")
            live.execute("BEGIN")
            live.execute("SELECT count(*) FROM sqlite_schema").fetchone()
            live.backup(clone, pages=256, progress=progress, sleep=0.05)

    uri = source.as_uri() + "?mode=ro"
    # SQLite opens WAL/shared-memory sidecars even with mode=ro. A stopped
    # WAL database can have neither. Don't create them in the live directory.
    with source.open("rb") as main:
        main.seek(18)
        wal_mode = main.read(2) == b"\x02\x02"
    if wal_mode and not all(Path(str(source) + suffix).is_file() for suffix in ("-wal", "-shm")):
        before = _inactive_database_stamp(source)
        if before is None:
            raise RuntimeError("Live WAL is awaiting recovery; retry after its writer is ready")
        backup(uri + "&immutable=1")
        if _inactive_database_stamp(source) != before:
            raise RuntimeError("Live database changed during testing snapshot; retry")
        return
    backup(uri)



def _copy_tree(source: Path, target: Path, *, top: bool = False) -> None:
    with os.scandir(source) as entries:
        for entry in entries:
            name = entry.name
            src, dst = source / name, target / name
            if top and _instance_state(name):
                continue
            if entry.is_symlink() or (top and name == MARKER):
                continue
            if entry.is_dir(follow_symlinks=False):
                dst.mkdir(mode=0o700)
                # Copal publishes its loose Markdown and manifest under one
                # commit lock. Never create a lock in the source profile.
                lock = nullcontext()
                if top and name == "copal-vaults" and (src / ".copal-commit.lock").is_file():
                    lock = _copal_read_lock(src / ".copal-commit.lock")
                with lock:
                    _copy_tree(src, dst)
            elif entry.is_file(follow_symlinks=False):
                if name.endswith(("-wal", "-shm", "-journal")):
                    base = source / name.rsplit("-", 1)[0]
                    if base.is_file() and not base.is_symlink():
                        with base.open("rb") as main:
                            if main.read(16) == SQLITE_HEADER:
                                continue
                with os.fdopen(os.open(src, os.O_RDONLY | os.O_NOFOLLOW), "rb") as reader:
                    mode = os.fstat(reader.fileno()).st_mode
                    if not stat.S_ISREG(mode):
                        raise OSError("Testing snapshot encountered a changing file")
                    is_db = reader.read(16) == SQLITE_HEADER
                    if is_db:
                        _copy_database(src, dst)
                    else:
                        reader.seek(0)
                        with dst.open("xb") as writer:
                            shutil.copyfileobj(reader, writer, length=1024 * 1024)
                dst.chmod(0o700 if mode & stat.S_IXUSR else 0o600)


def _detach_instance_settings(stage: Path, live: Path, destination: Path) -> None:
    settings = stage / "settings.json"
    if settings.exists():
        value = json.loads(settings.read_text())
        value.update(tool_path_extra_roots=[], app_public_url="", channels_enabled=False,
                     desktop_capture_enabled=False, desktop_control_enabled=False)
        settings.write_text(json.dumps(value, ensure_ascii=False) + "\n")

    channels = stage / "channels.json"
    if channels.exists():
        config = json.loads(channels.read_text())
        config["token"] = None
        channels.write_text(json.dumps(config, ensure_ascii=False) + "\n")

    # Preserve accepted course memberships but invalidate copied invite links.
    courses = stage / "treehouse.sqlite3"
    if courses.is_file():
        with closing(sqlite3.connect(courses)) as db, db:
            if db.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='treehouse_grants'").fetchone():
                db.execute("UPDATE treehouse_grants SET token_hash=lower(hex(randomblob(32)))")

    db_path = stage / "app.db"
    if not db_path.exists():
        return
    with closing(sqlite3.connect(db_path)) as db, db:
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
        # API, TUI and channel tokens share api_tokens. Outbound model account
        # credentials stay with configured providers; one-use leases do not.
        for table in ("api_tokens", "published_file_grants", "provider_refresh_leases",
                      "provider_credential_leases"):
            if table in tables:
                db.execute(f"DELETE FROM {table}")
        if "file_policy_locations" in tables:
            for key, raw in db.execute("SELECT id,canonical_path FROM file_policy_locations").fetchall():
                path = Path(raw).resolve()
                if path.is_relative_to(live):
                    relative = path.relative_to(live)
                    copy = stage / relative
                    relocated = destination / relative
                else:
                    # Keep workspace relationships but remove absolute authority
                    # over live host files even if this location is re-enabled.
                    opaque = hashlib.sha256(key.encode()).hexdigest()
                    relocated = destination / ".disconnected-locations" / opaque
                    copy = None
                info = copy.stat() if copy is not None and copy.exists() else None
                identity = {"volume_id": str(info.st_dev), "file_id": None, "device": info.st_dev,
                            "inode": info.st_ino, "case_sensitive": True} if info else {}
                db.execute("""UPDATE file_policy_locations SET canonical_path=?,canonical_key=?,
                    display_path=?,platform_identity_json=?,availability=?,
                    enabled=CASE WHEN ? THEN enabled ELSE 0 END WHERE id=?""",
                    (str(relocated), os.path.normcase(str(relocated)), str(relocated),
                     json.dumps(identity), "available" if info else "missing", bool(info), key))
        if "file_policy_full_filesystem_access" in tables:
            db.execute("UPDATE file_policy_full_filesystem_access SET human=0,agent=0")
        if "webhooks" in tables:
            db.execute("UPDATE webhooks SET is_active=0")
        if "scheduled_tasks" in tables:
            db.execute("UPDATE scheduled_tasks SET status='paused' WHERE status='active'")
        if "email_accounts" in tables:
            db.execute("UPDATE email_accounts SET enabled=0")


def prepare_testing_profile(live_data: Path, testing_data: Path) -> Path:
    """Seed once, then resume the same private profile on subsequent launches."""
    live = Path(live_data).expanduser().resolve(strict=True)
    requested = Path(testing_data).expanduser()
    destination = requested.resolve()
    if (requested.is_symlink() or live.is_relative_to(destination) or destination.is_relative_to(live)
            or not live.is_dir() or (live / MARKER).exists()):
        raise ValueError("The live and testing data directories must be separate")
    source_id = hashlib.sha256(os.fsencode(live)).hexdigest()
    manifest = {"version": 1, "source_id": source_id}
    destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock_path = destination.parent / f".{destination.name}.snapshot.lock"
    with os.fdopen(os.open(lock_path, os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR, 0o600), "rb+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        marker = destination / MARKER
        if destination.exists():
            if (destination.is_symlink() or marker.is_symlink() or not marker.is_file()
                    or json.loads(marker.read_text()) != manifest):
                raise ValueError("Existing testing destination belongs to a different profile")
            return destination
        stage = Path(tempfile.mkdtemp(prefix=f".{destination.name}.seeding-", dir=destination.parent))
        try:
            _copy_tree(live, stage, top=True)
            _detach_instance_settings(stage, live, destination)
            (stage / MARKER).write_text(json.dumps(manifest) + "\n")
            (stage / MARKER).chmod(0o600)
            stage.rename(destination)
        finally:
            if stage.exists():
                shutil.rmtree(stage)
    return destination
