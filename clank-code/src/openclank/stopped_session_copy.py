"""Prepare an additional chat feature on a separate, settled SQLite copy."""
from contextlib import closing
import os
from pathlib import Path
import sqlite3


def add_session_table(source: Path, destination: Path, table: str, ddl: str):
    add_session_tables(source, destination, (table,), (ddl,))


def add_session_tables(source: Path, destination: Path, tables: tuple[str, ...], statements: tuple[str, ...]):
    if source.is_symlink() or not source.is_file():
        raise ValueError("An existing stopped database copy is required")
    source = source.resolve(strict=True)
    for path in (source, destination):
        if any(os.path.lexists(str(path) + suffix) for suffix in ("-wal", "-shm", "-journal")):
            raise ValueError("Use settled database filenames without SQLite companions")
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as src:
        columns = {row[1] for row in src.execute("PRAGMA table_info(sessions)")}
        if not {"id", "owner", "transcript_revision", "provider_model_route_id"} <= columns:
            raise ValueError("Open Clank session schema unavailable")
        for table in tables:
            if src.execute("SELECT 1 FROM sqlite_schema WHERE name=?", (table,)).fetchone():
                raise ValueError(f"{table} already exists")
        fd = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        os.close(fd)
        try:
            with closing(sqlite3.connect(destination)) as dst:
                src.backup(dst)
                with dst:
                    dst.execute("BEGIN")
                    for statement in statements:
                        dst.execute(statement)
                if dst.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or dst.execute("PRAGMA foreign_key_check").fetchone():
                    raise ValueError("Prepared copy failed integrity checks")
        except BaseException:
            destination.unlink()
            raise
