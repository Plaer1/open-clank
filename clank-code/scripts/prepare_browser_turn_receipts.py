#!/usr/bin/env python3
"""Stop Open Clank, then add browser request receipts to an existing SQLite store."""
import argparse
from contextlib import closing
import os
from pathlib import Path
import sqlite3


def prepare(source: Path, backup: Path):
    if source.is_symlink() or backup.is_symlink() or not source.is_file():
        raise ValueError("Choose an existing database file and a new backup file.")
    source = source.resolve(strict=True)
    backup = backup.resolve()
    if source == backup:
        raise ValueError("Choose a separate backup file.")
    with closing(sqlite3.connect(source.as_uri() + "?mode=rw", uri=True, timeout=2)) as db:
        db.execute("PRAGMA foreign_keys=ON")
        with db:
            db.execute("BEGIN IMMEDIATE")
            cols = {row[1] for row in db.execute("PRAGMA table_info(sessions)")}
            if not {"id", "owner", "transcript_revision", "provider_model_route_id"} <= cols:
                raise ValueError("This database does not have the Open Clank sessions schema.")
            if db.execute("SELECT 1 FROM sqlite_schema WHERE name='browser_turn_receipts'").fetchone():
                raise ValueError("Browser turn receipts already exist.")
            fd = os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            os.close(fd)
            with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as snapshot, closing(sqlite3.connect(backup)) as dst:
                snapshot.backup(dst)
                if dst.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                    raise ValueError("Backup did not pass quick_check.")
            db.execute("""CREATE TABLE browser_turn_receipts (
                session_id VARCHAR NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                marker VARCHAR(36) NOT NULL,
                request_hash VARCHAR(64) NOT NULL,
                root_id VARCHAR(37) NOT NULL,
                PRIMARY KEY (session_id, marker)
            )""")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("backup", type=Path, help="a new file for the pre-upgrade snapshot")
    args = parser.parse_args()
    prepare(args.database, args.backup)
    print("Browser turn receipts ready. The pre-upgrade database is in", args.backup)
