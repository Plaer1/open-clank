"""Account-bound Gribble enrollment and durable grant readback."""
from __future__ import annotations

import hashlib
import logging
import os
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path

from fastapi import HTTPException

from .proof import ORIGIN, decode

log = logging.getLogger(__name__)
_registry = None
COMPANION_ONLY = frozenset({"phone.status", "phone.diagnostics", "linux.open", "timer.open"})
COMPANION_METHODS = COMPANION_ONLY | {"settings.open", "terminal.open", "files.list", "files.read", "files.write"}
ALARM_METHODS = frozenset(f"alarms.{op}" for op in ("list", "get", "create", "update", "enable", "disable", "delete"))


def companion_methods(alarms):
    return COMPANION_METHODS | ALARM_METHODS if alarms else COMPANION_METHODS


def configure_registry(registry):
    global _registry
    _registry = registry


def configured_registry():
    return _registry


class DeviceError(HTTPException):
    def __init__(self, status_code, code, message, retryable=False):
        super().__init__(status_code, {"code": code, "message": message, "retryable": retryable})


def denied():
    return DeviceError(403, "denied", "Device authorization unavailable. Check the pairing and permissions.")


def _fingerprint(key):
    return hashlib.sha256(decode(key)).hexdigest()


def _identifier():
    return secrets.token_urlsafe(24)


class DeviceRegistry:
    def __init__(self, path=None, *, clock=time.time):
        if path is None:
            from src.constants import DATA_DIR
            path = Path(DATA_DIR) / "devices.sqlite3"
        self.path = Path(path)
        self.clock = clock
        self.auth_manager = None
        self.invalidate = None

    def now(self):
        return int(self.clock() * 1000)

    @contextmanager
    def connect(self, *, write=False):
        try:
            os.close(os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        except FileExistsError:
            pass
        with closing(sqlite3.connect(self.path)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            if not db.execute("PRAGMA user_version").fetchone()[0]:
                db.executescript("""
                    BEGIN IMMEDIATE;
                    CREATE TABLE IF NOT EXISTS device_binding(
                        binding TEXT PRIMARY KEY, account TEXT NOT NULL, owner TEXT NOT NULL,
                        pairing TEXT UNIQUE NOT NULL, code TEXT UNIQUE, expires INTEGER NOT NULL,
                        key TEXT, label TEXT, platform TEXT, challenge TEXT,
                        human INTEGER DEFAULT 0, native INTEGER DEFAULT 0, revoked INTEGER,
                        policy INTEGER DEFAULT 1, browser INTEGER DEFAULT 1, alarms INTEGER DEFAULT 0,
                        capabilities TEXT DEFAULT '', session TEXT, session_expires INTEGER DEFAULT 0,
                        seen INTEGER DEFAULT 0
                    );
                    CREATE INDEX IF NOT EXISTS device_account ON device_binding(account, revoked);
                    CREATE TABLE IF NOT EXISTS device_nonce(
                        key TEXT, nonce TEXT, expires INTEGER, PRIMARY KEY(key,nonce)
                    );
                    CREATE INDEX IF NOT EXISTS device_nonce_expiry ON device_nonce(expires);
                    CREATE TABLE IF NOT EXISTS device_rate(bucket TEXT PRIMARY KEY, start INTEGER, count INTEGER);
                    PRAGMA user_version=1;
                    COMMIT;
                """)
            if db.execute("PRAGMA user_version").fetchone()[0] == 1:
                # Original bindings were only issued to the apex. Serialize startup migrations.
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    if db.execute("PRAGMA user_version").fetchone()[0] == 1:
                        db.execute("ALTER TABLE device_binding ADD COLUMN origin TEXT NOT NULL DEFAULT 'https://openclank.dev'")
                        db.execute("PRAGMA user_version=2")
            if db.execute("PRAGMA user_version").fetchone()[0] != 2:
                raise RuntimeError("Unsupported device database version")
            with db:
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                yield db

    def consume_nonce(self, key, nonce):
        with self.connect(write=True) as db:
            now = self.now()
            db.execute("DELETE FROM device_nonce WHERE expires<=?", (now,))
            if not db.execute("INSERT OR IGNORE INTO device_nonce VALUES(?,?,?)",
                              (key, nonce, now + 121_000)).rowcount:
                raise DeviceError(403, "denied", "Device proof already used. Sign a new request.")

    def limit(self, bucket, maximum):
        with self.connect(write=True) as db:
            now = self.now()
            db.execute("DELETE FROM device_rate WHERE start<=?", (now - 60_000,))
            db.execute("""INSERT INTO device_rate VALUES(?,?,1)
                          ON CONFLICT(bucket) DO UPDATE SET count=count+1""", (bucket, now))
            if db.execute("SELECT count FROM device_rate WHERE bucket=?", (bucket,)).fetchone()[0] > maximum:
                raise DeviceError(429, "denied", "Pairing limit reached. Try again in one minute.", True)

    def _authorize(self, row):
        manager = self.auth_manager
        if manager is not None:
            if (manager.account_id(row["owner"]) != row["account"]
                    or manager.is_account_lifecycle_fenced(row["owner"])
                    or manager.get_privileges(row["owner"]).get("can_use_browser") is not True):
                raise denied()

    def start(self, owner, account, *, origin=ORIGIN):
        self.limit("start:" + account, 8)
        with self.connect(write=True) as db:
            now = self.now()
            db.execute("DELETE FROM device_binding WHERE expires<=? AND (human=0 OR native=0)", (now,))
            pairing, binding = _identifier(), _identifier()
            code = "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(10))
            db.execute("""INSERT INTO device_binding(binding,account,owner,pairing,code,expires,origin)
                          VALUES(?,?,?,?,?,?,?)""", (binding, account, owner, pairing,
                          hashlib.sha256(code.encode()).hexdigest(), now + 120_000, origin))
            return {"id": pairing, "state": "waiting", "expires": now + 120_000, "code": code,
                    "account": owner, "controller": origin}

    def claim(self, key, code, label, platform, *, origin=ORIGIN):
        with self.connect(write=True) as db:
            row = db.execute("SELECT * FROM device_binding WHERE code=? AND origin=? AND expires>? AND revoked IS NULL",
                             (hashlib.sha256(code.encode()).hexdigest(), origin, self.now())).fetchone()
            if not row:
                raise DeviceError(403, "denied", "Code expired, invalid or already claimed.")
            self._authorize(row)
            controllers = db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='device_controller'"
            ).fetchone()
            if controllers and db.execute(
                    """SELECT 1 FROM device_controller WHERE key=? AND revoked IS NULL
                       AND (expires>? OR (human AND native AND approved))""", (key, self.now())
            ).fetchone():
                raise DeviceError(403, "denied", "Use a separate device key for this pairing.")
            challenge = f"{secrets.randbelow(1_000_000):06d}"
            db.execute("""UPDATE device_binding SET code=NULL, key=?,label=?,platform=?,challenge=?,browser=?
                WHERE binding=?""", (key, label, platform, challenge, platform != "android-companion", row["binding"]))
            return {"binding": row["binding"], "challenge": challenge, "account": row["owner"],
                    "expires": row["expires"]}

    def pairing(self, account, pairing, *, challenge=None, cancel=False, origin=ORIGIN):
        with self.connect(write=cancel or challenge is not None) as db:
            row = db.execute("SELECT * FROM device_binding WHERE account=? AND pairing=? AND origin=? AND revoked IS NULL",
                             (account, pairing, origin)).fetchone()
            if not row or (not (row["human"] and row["native"]) and row["expires"] <= self.now()):
                raise DeviceError(410, "expired", "Pairing expired. Request another code.")
            if cancel:
                if row["human"] and row["native"]:
                    raise DeviceError(409, "denied", "Already paired. Revoke the device instead.")
                db.execute("DELETE FROM device_binding WHERE pairing=?", (pairing,))
                return {"ok": True}
            if challenge is not None:
                if not row["key"] or row["challenge"] != challenge:
                    raise denied()
                db.execute("UPDATE device_binding SET human=1 WHERE pairing=?", (pairing,))
                log.info("Device pairing approved binding=%s", row["binding"])
            result = {"id": pairing, "expires": row["expires"], "account": row["owner"],
                      "controller": origin, "state": "waiting"}
            if row["key"]:
                approved = challenge is not None or row["human"]
                result.update(name=row["label"], platform=row["platform"], challenge=row["challenge"],
                              fingerprint=_fingerprint(row["key"]), binding=row["binding"],
                              state=("paired" if row["native"] else "approved") if approved else "claimed")
            return result

    def confirm(self, key, binding, challenge, *, origin=ORIGIN):
        with self.connect(write=True) as db:
            changed = db.execute("""UPDATE device_binding SET native=1 WHERE binding=? AND key=?
                                    AND challenge=? AND origin=? AND expires>? AND revoked IS NULL""",
                                 (binding, key, challenge, origin, self.now()))
            if not changed.rowcount:
                raise denied()
            log.info("Local device confirmation binding=%s", binding)
            return {"ok": True}

    def get_binding(self, binding, *, account=None, owner=None, session=None, db=None, key=None, origin=None):
        if db is None:
            with self.connect() as db:
                return self.get_binding(binding, account=account, owner=owner, session=session, db=db, key=key, origin=origin)
        row = db.execute("SELECT * FROM device_binding WHERE binding=? AND revoked IS NULL", (binding,)).fetchone()
        if (not row or (origin is not None and row["origin"] != origin)
                or (account is not None and row["account"] != account)
                or (owner is not None and row["owner"] != owner) or (key is not None and row["key"] != key)):
            raise denied()
        self._authorize(row)
        now = self.now()
        if not (row["human"] and row["native"]):
            if row["expires"] <= now:
                raise DeviceError(410, "expired", "Pairing expired.")
            raise DeviceError(409, "denied", "Waiting for both confirmations.", True)
        if session is not None and (session != row["session"] or row["session_expires"] <= now):
            raise DeviceError(401, "expired", "Renew the device session.", True)
        return dict(binding=binding, account=row["account"], owner=row["owner"], name=row["label"],
                    platform=row["platform"], policy=row["policy"], browser=bool(row["browser"]),
                    alarms=bool(row["alarms"]), capabilities=row["capabilities"].split(),
                    session=row["session"], lastSeen=row["seen"], online=row["session_expires"] > now
                    and now - row["seen"] < 60_000, origin=row["origin"], controller=row["origin"], fingerprint=_fingerprint(row["key"]))

    def list_devices(self, account, *, origin=ORIGIN):
        with self.connect() as db:
            rows = db.execute("""SELECT binding FROM device_binding WHERE account=? AND origin=? AND revoked IS NULL
                                 AND human AND native ORDER BY seen DESC""", (account, origin))
            result = []
            for row in rows:
                device = self.get_binding(row["binding"], account=account, db=db)
                device.pop("session")
                device.pop("account")
                device.pop("owner")
                result.append(device)
            return result

    def pending_companion(self, owner, account, origin):
        """Report the missing confirmation without exposing codes, labels or keys."""
        with self.connect() as db:
            row = db.execute("""SELECT human, native FROM device_binding
                                WHERE owner=? AND account=? AND origin=? AND platform='android-companion'
                                AND revoked IS NULL AND expires>? AND (human=0 OR native=0)
                                ORDER BY expires DESC LIMIT 1""", (owner, account, origin, self.now())).fetchone()
            return [side for side in ("human", "native") if not row[side]] if row else []

    def hello(self, key, binding, policy, browser, alarms, capabilities, *, origin=ORIGIN):
        with self.connect(write=True) as db:
            current = self.get_binding(binding, key=key, db=db, origin=origin)
            if current["platform"] == "android-companion":
                if (browser or not (COMPANION_METHODS | ALARM_METHODS).issuperset(capabilities)
                        or alarms != bool(ALARM_METHODS.intersection(capabilities))):
                    raise DeviceError(422, "unsupported", "Use only Android companion grants.")
            elif COMPANION_ONLY.intersection(capabilities):
                raise DeviceError(422, "unsupported", "These methods require the Android companion.")
            if policy < current["policy"] or (policy == current["policy"] and
                    (browser != current["browser"] or alarms != current["alarms"])):
                raise DeviceError(409, "denied", "Advance the local permission revision.")
            if current["platform"] not in ("android", "android-companion") and (
                    alarms or any(c.startswith("alarms.") for c in capabilities)):
                raise DeviceError(400, "unsupported", "Alarms require Android.")
            if self.invalidate and (policy != current["policy"] or set(current["capabilities"]).difference(capabilities)):
                self.invalidate(db, binding)
            session = _identifier()
            now = self.now()
            expires = now + 900_000
            db.execute("""UPDATE device_binding SET session=?,session_expires=?,seen=?,policy=?,
                          browser=?,alarms=?,capabilities=? WHERE binding=?""",
                       (session, expires, now, policy, browser, alarms, " ".join(capabilities), binding))
            return {"session": session, "expires": expires}

    def revoke(self, binding, *, account=None, session=None, origin=ORIGIN):
        with self.connect(write=True) as db:
            self.get_binding(binding, account=account, session=session, db=db, origin=origin)
            if self.invalidate:
                self.invalidate(db, binding)
            db.execute("""UPDATE device_binding SET revoked=?,session=NULL,key=NULL,challenge=NULL,
                          browser=0,alarms=0,policy=policy+1 WHERE binding=?""", (self.now(), binding))
            log.info("Device revoked binding=%s", binding)
            return {"ok": True}
