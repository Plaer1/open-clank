"""Durable scheduled notice state. No task execution or event triggers."""

import json
import os
import sqlite3
import time
import uuid
from contextlib import closing, contextmanager
from pathlib import Path

MAX_WATCHES = 12
MAX_NOTICES = 100


class NoticeStore:
    def __init__(self, path=None, *, clock=time.time):
        if path is None:
            from src.constants import DATA_DIR
            path = Path(DATA_DIR) / "change-notices.sqlite3"
        self.path = Path(path)
        self.clock = clock

    @contextmanager
    def connect(self, *, write=False):
        # This independently versioned store keeps optional notice data out of
        # the main database's strict offline schema upgrade contract.
        try:
            fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            pass
        else:
            os.close(fd)
        with closing(sqlite3.connect(self.path)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys = ON")
            if not db.execute("PRAGMA user_version").fetchone()[0]:
                db.executescript("""
                    BEGIN IMMEDIATE;
                    CREATE TABLE IF NOT EXISTS watch (
                        id TEXT PRIMARY KEY, account TEXT NOT NULL, config TEXT NOT NULL,
                        generation INTEGER NOT NULL DEFAULT 1, sequence INTEGER NOT NULL DEFAULT 0,
                        status TEXT NOT NULL DEFAULT 'baseline', due REAL NOT NULL,
                        baseline TEXT, pending TEXT, next_notice REAL NOT NULL DEFAULT 0,
                        changed REAL, state TEXT NOT NULL DEFAULT '{}'
                    );
                    CREATE INDEX IF NOT EXISTS watch_due ON watch(due);
                    CREATE INDEX IF NOT EXISTS watch_account ON watch(account);
                    CREATE TABLE IF NOT EXISTS notice (
                        watch TEXT NOT NULL REFERENCES watch(id) ON DELETE CASCADE,
                        generation INTEGER NOT NULL, sequence INTEGER NOT NULL, observed REAL NOT NULL,
                        PRIMARY KEY(watch, generation, sequence)
                    );
                    CREATE TABLE IF NOT EXISTS origin (
                        name TEXT PRIMARY KEY, next_request REAL NOT NULL,
                        state TEXT NOT NULL DEFAULT '{}'
                    );
                    CREATE TABLE IF NOT EXISTS web_sample (
                        url TEXT PRIMARY KEY, observed REAL NOT NULL, state TEXT NOT NULL
                    );
                    PRAGMA user_version = 1;
                    COMMIT;
                """)
            if db.execute("PRAGMA user_version").fetchone()[0] != 1:
                raise RuntimeError("Unsupported change notice store")
            if write:
                db.execute("BEGIN IMMEDIATE")
            with db:
                yield db

    @staticmethod
    def decode(row):
        value = dict(row)
        value['config'] = json.loads(value['config'])
        value['state'] = json.loads(value['state'])
        return value

    def create(self, account, config):
        watch_id = uuid.uuid4().hex
        with self.connect(write=True) as db:
            rows = db.execute("SELECT config FROM watch WHERE account = ?", (account,)).fetchall()
            if len(rows) >= MAX_WATCHES:
                raise ValueError(f"An account can have at most {MAX_WATCHES} watches")
            if any(json.loads(row['config']) == config for row in rows):
                raise ValueError("This watch already exists")
            db.execute("INSERT INTO watch(id, account, config, due) VALUES (?, ?, ?, ?)",
                       (watch_id, account, json.dumps(config), self.clock()))
        return watch_id

    def list(self, account):
        with self.connect() as db:
            rows = db.execute("SELECT * FROM watch WHERE account = ? ORDER BY rowid", (account,))
            return [self.decode(row) for row in rows]

    def get(self, account, watch_id):
        with self.connect() as db:
            row = db.execute("SELECT * FROM watch WHERE account = ? AND id = ?", (account, watch_id)).fetchone()
            return self.decode(row) if row else None

    def has_unread(self, account):
        with self.connect() as db:
            return db.execute("SELECT 1 FROM notice JOIN watch ON watch.id = notice.watch "
                              "WHERE watch.account = ? LIMIT 1", (account,)).fetchone() is not None

    def notices(self, account):
        with self.connect() as db:
            return [dict(row) for row in db.execute(
                "SELECT notice.* FROM notice JOIN watch ON watch.id = notice.watch "
                "WHERE watch.account = ? ORDER BY notice.observed DESC, notice.rowid DESC LIMIT ?",
                (account, MAX_NOTICES),
            )]

    def acknowledge(self, account, watch_id, generation, sequence):
        with self.connect(write=True) as db:
            return db.execute("DELETE FROM notice WHERE watch = ? AND generation = ? AND sequence = ? "
                              "AND watch IN (SELECT id FROM watch WHERE account = ?)",
                              (watch_id, generation, sequence, account)).rowcount > 0

    def change(self, account, watch_id, operation):
        now = self.clock()
        with self.connect(write=True) as db:
            if operation == "remove":
                return db.execute("DELETE FROM watch WHERE id = ? AND account = ?", (watch_id, account)).rowcount > 0
            if operation == "pause":
                return db.execute("UPDATE watch SET generation = generation + 1, status = 'paused' "
                                  "WHERE id = ? AND account = ? AND status != 'paused'", (watch_id, account)).rowcount > 0
            if operation != "resume":
                raise ValueError("Unknown watch operation")
            # Preserve next due so Stop/Resume cannot bypass polling restrictions.
            return db.execute("UPDATE watch SET generation = generation + 1, status = 'baseline', "
                              "baseline = NULL, pending = NULL, state = '{}', next_notice = 0, due = MAX(due, ?) "
                              "WHERE id = ? AND account = ? AND status IN ('paused', 'revoked')",
                              (now, watch_id, account)).rowcount > 0

    def edit_sensor(self, watch, config):
        with self.connect(write=True) as db:
            return db.execute(
                "UPDATE watch SET config = ?, generation = generation + 1, baseline = NULL, "
                "pending = NULL, next_notice = 0, state = '{}', "
                "status = CASE WHEN status = 'paused' THEN 'paused' ELSE 'baseline' END "
                "WHERE id = ? AND account = ? AND generation = ?",
                (json.dumps(config), watch['id'], watch['account'], watch['generation']),
            ).rowcount > 0

    def claim_due(self):
        now = self.clock()
        # Claim one slot globally. A crash leaves a short lease. Never catch up.
        with self.connect(write=True) as db:
            row = db.execute("SELECT * FROM watch WHERE due <= ? AND status IN ('baseline', 'active', 'unavailable') "
                             "ORDER BY due, id LIMIT 1", (now,)).fetchone()
            if row is None:
                return None
            due = now + 300
            db.execute("UPDATE watch SET due = ? WHERE id = ?", (due, row['id']))
            return {**self.decode(row), 'due': due}

    def settle(self, watch, *, status, due, state=None, baseline=None, pending=None, emit=False, next_notice=None):
        """Commit observation and inbox insertion in one transaction."""
        now = self.clock()
        sequence = watch['sequence'] + int(emit)
        with self.connect(write=True) as db:
            changed = db.execute("UPDATE watch SET status = ?, due = ?, state = ?, baseline = ?, pending = ?, "
                                 "sequence = ?, next_notice = ?, changed = ? WHERE id = ? AND generation = ? AND due = ?",
                                 (status, due, json.dumps(watch['state'] if state is None else state), baseline, pending,
                                  sequence, watch['next_notice'] if next_notice is None else next_notice,
                                  now if emit else watch['changed'], watch['id'], watch['generation'], watch['due'])).rowcount
            if changed and emit:
                db.execute("INSERT INTO notice VALUES (?, ?, ?, ?)", (watch['id'], watch['generation'], sequence, now))
                db.execute("DELETE FROM notice WHERE rowid IN ("
                           "SELECT notice.rowid FROM notice JOIN watch ON watch.id = notice.watch "
                           "WHERE watch.account = ? ORDER BY notice.observed DESC, notice.rowid DESC LIMIT -1 OFFSET ?)",
                           (watch['account'], MAX_NOTICES))
        return bool(changed)

    def reserve_origin(self, origin, url, *, gap):
        """Reserve one shared origin slot or reuse a recent public URL sample."""
        now = self.clock()
        with self.connect(write=True) as db:
            row = db.execute("SELECT * FROM origin WHERE name = ?", (origin,)).fetchone()
            state = json.loads(row['state']) if row else {}
            sample = db.execute("SELECT * FROM web_sample WHERE url = ?", (url,)).fetchone()
            if sample is not None and sample['observed'] + 21600 > now:
                return 'cached', sample['observed'], state, json.loads(sample['state'])
            if row is not None and row['next_request'] > now:
                return 'wait', row['next_request'], state, None
            until = now + max(gap, state.get('gap', gap))
            if row is None:
                db.execute("INSERT INTO origin(name, next_request) VALUES (?, ?)", (origin, until))
            else:
                db.execute("UPDATE origin SET next_request = ? WHERE name = ?", (until, origin))
            db.execute("DELETE FROM web_sample WHERE observed < ?", (now - 30 * 86400,))
            db.execute("DELETE FROM origin WHERE next_request < ?", (now - 30 * 86400,))
            return 'reserved', until, state, json.loads(sample['state']) if sample else None

    def settle_origin(self, origin, *, hold=0, state=None, url=None, sample=None):
        now = self.clock()
        with self.connect(write=True) as db:
            db.execute("UPDATE origin SET next_request = MAX(next_request, ?), state = COALESCE(?, state) WHERE name = ?",
                       (now + hold, json.dumps(state) if state is not None else None, origin))
            if url is not None and sample is not None:
                db.execute("DELETE FROM web_sample WHERE url = ?", (url,))
                db.execute("INSERT INTO web_sample VALUES (?, ?, ?)", (url, now, json.dumps(sample)))

    def purge(self, account):
        with self.connect(write=True) as db:
            db.execute("DELETE FROM watch WHERE account = ?", (account,))
