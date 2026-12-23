"""Native controllers pair to one browser. Controller keys cannot act as devices."""

import hashlib
import secrets

from fastapi import APIRouter, Request
from starlette.concurrency import run_in_threadpool

from routes.device_routes import (
    _body, _fields, _response, _token, device_origin, native_request, signed_request, web_account,
)
from src.openclank.devices.registry import DeviceError, _fingerprint, denied


def _browser_method(name):
    return isinstance(name, str) and name.startswith(("tabs.", "page.", "downloads."))


def _prefix(controller):
    return f"ctr_{controller}_"


def _digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


class Controllers:
    def __init__(self, registry, delivery):
        self.registry = registry
        self.delivery = delivery
        with registry.connect(write=True) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS device_controller(
                controller TEXT PRIMARY KEY, binding TEXT NOT NULL REFERENCES device_binding(binding),
                code TEXT UNIQUE, expires INTEGER NOT NULL, key TEXT, label TEXT, challenge TEXT,
                human INTEGER DEFAULT 0, native INTEGER DEFAULT 0, approved INTEGER DEFAULT 0, revoked INTEGER,
                session TEXT, session_expires INTEGER DEFAULT 0
            )""")
            if not any(column["name"] == "approved" for column in db.execute("PRAGMA table_info(device_controller)")):
                db.execute("ALTER TABLE device_controller ADD COLUMN approved INTEGER DEFAULT 0")
            db.execute("CREATE INDEX IF NOT EXISTS controller_binding ON device_controller(binding,revoked)")

    def _revoke(self, db, binding, controller):
        db.execute("""UPDATE device_controller SET revoked=?,key=NULL,session=NULL,code=NULL,challenge=NULL
                      WHERE binding=? AND controller=?""", (self.registry.now(), binding, controller))
        self.delivery.cancel_prefix(db, binding, _prefix(controller))
        return {"ok": True}

    def manage(self, operation, account, data, origin):
        binding = _token(data, "binding")
        if operation == "start":
            self.registry.limit("controller-start:" + account, 8)
        with self.registry.connect(write=True) as db:
            device = self.registry.get_binding(binding, account=account, db=db, origin=origin)
            now = self.registry.now()
            db.execute("DELETE FROM device_controller WHERE expires<=? AND (human=0 OR native=0 OR approved=0)", (now,))
            if operation == "list":
                _fields(data, "binding")
                rows = db.execute("""SELECT * FROM device_controller
                                     WHERE binding=? AND revoked IS NULL ORDER BY rowid DESC""", (binding,))
                return {"controllers": [self._summary(row) for row in rows]}
            if operation == "start":
                _fields(data, "binding")
                if not device["browser"]:
                    raise denied()
                controller = secrets.token_hex(12)
                code = "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(10))
                db.execute("""INSERT INTO device_controller(controller,binding,code,expires)
                              VALUES(?,?,?,?)""", (controller, binding, _digest(code), now + 120_000))
                return {"controller": controller, "code": code, "expires": now + 120_000}
            controller = _token(data, "controller")
            row = db.execute("""SELECT * FROM device_controller
                               WHERE controller=? AND binding=? AND revoked IS NULL""",
                             (controller, binding)).fetchone()
            if not row:
                raise DeviceError(410, "expired", "App pairing expired or revoked.")
            if operation == "revoke":
                _fields(data, "binding", "controller")
                return self._revoke(db, binding, controller)
            _fields(data, "binding", "controller", "challenge")
            if not device["browser"] or row["challenge"] != _token(data, "challenge") or row["expires"] <= now:
                raise denied()
            db.execute("UPDATE device_controller SET human=1 WHERE controller=?", (controller,))
            return {"ok": True}

    @staticmethod
    def _summary(row):
        result = {"controller": row["controller"], "expires": row["expires"], "state": "waiting"}
        if row["key"]:
            result.update(label=row["label"], fingerprint=_fingerprint(row["key"]))
            if not row["human"]:
                result.update(state="claimed", challenge=row["challenge"])
            else:
                result["state"] = ("paired" if row["native"] else "approved") if row["approved"] else "device"
        return result

    def review(self, operation, device, data):
        binding = device["binding"]
        with self.registry.connect(write=True) as db:
            current = self.registry.get_binding(binding, session=device["session"], db=db, origin=device["origin"])
            if operation == "pending":
                _fields(data)
                rows = db.execute("""SELECT * FROM device_controller WHERE binding=? AND key IS NOT NULL
                                     AND approved=0 AND revoked IS NULL AND expires>?""",
                                  (binding, self.registry.now()))
                return {"controllers": [dict(controller=r["controller"], label=r["label"],
                                             fingerprint=_fingerprint(r["key"]), challenge=r["challenge"],
                                             expires=r["expires"]) for r in rows]}
            _fields(data, "controller", "challenge", "allow")
            controller = _token(data, "controller")
            if type(data["allow"]) is not bool or (data["allow"] and not current["browser"]):
                raise denied()
            changed = db.execute("""UPDATE device_controller SET approved=? WHERE binding=? AND controller=?
                                    AND challenge=? AND expires>? AND revoked IS NULL AND approved=0""",
                                 (data["allow"], binding, controller, _token(data, "challenge"), self.registry.now()))
            if not changed.rowcount:
                raise denied()
            if not data["allow"]:
                return self._revoke(db, binding, controller)
            return {"ok": True}

    def claim(self, key, data, origin):
        _fields(data, "code", "label")
        code, label = _token(data, "code"), data["label"]
        if not isinstance(label, str) or not label.strip() or not label.isprintable() or len(label) > 80:
            raise DeviceError(422, "failed", "Use a printable app name of up to 80 characters.")
        with self.registry.connect(write=True) as db:
            now = self.registry.now()
            row = db.execute("SELECT * FROM device_controller WHERE code=? AND expires>? AND revoked IS NULL",
                             (_digest(code), now)).fetchone()
            if not row or db.execute("""SELECT 1 FROM device_binding WHERE key=? AND revoked IS NULL
                                        AND (expires>? OR (human AND native))""", (key, now)).fetchone():
                raise denied()
            device = self.registry.get_binding(row["binding"], db=db, origin=origin)
            if not device["browser"]:
                raise denied()
            challenge = f"{secrets.randbelow(1_000_000):06d}"
            db.execute("UPDATE device_controller SET code=NULL,key=?,label=?,challenge=? WHERE controller=?",
                       (key, label, challenge, row["controller"]))
            return {"controller": row["controller"], "challenge": challenge, "expires": row["expires"],
                    "account": device["owner"], "device": device["name"], "binding": row["binding"],
                    "fingerprint": _fingerprint(key)}

    def _identify(self, db, key, controller, origin, session=None):
        row = db.execute("""SELECT * FROM device_controller WHERE controller=? AND key=? AND revoked IS NULL""",
                         (controller, key)).fetchone()
        if not row:
            raise denied()
        now = self.registry.now()
        if not (row["human"] and row["native"] and row["approved"]) and now >= row["expires"]:
            raise DeviceError(410, "expired", "App pairing expired.")
        if session is not None:
            if not row["human"] or not row["native"] or not row["approved"] or row["session"] != session or row["session_expires"] <= now:
                raise DeviceError(401, "expired", "Renew your controller session.")
        return row, self.registry.get_binding(row["binding"], db=db, origin=origin)

    def native(self, operation, key, data, origin):
        if operation == "claim":
            return self.claim(key, data, origin)
        controller = _token(data, "controller")
        session = None if operation in ("confirm", "hello") else _token(data, "session")
        with self.registry.connect(write=True) as db:
            row, device = self._identify(db, key, controller, origin, session)
            if operation == "revoke":
                _fields(data, "controller", "session")
                return self._revoke(db, device["binding"], controller)
            if not device["browser"]:
                raise denied()
            if operation == "confirm":
                _fields(data, "controller", "challenge")
                if row["challenge"] != _token(data, "challenge") or self.registry.now() >= row["expires"]:
                    raise denied()
                db.execute("UPDATE device_controller SET native=1 WHERE controller=?", (controller,))
                return {"ok": True}
            if operation == "hello":
                _fields(data, "controller")
                if not row["human"] or not row["native"] or not row["approved"]:
                    raise DeviceError(409, "denied", "Waiting for account, app and device confirmations.", True)
                token = secrets.token_urlsafe(24)
                expiry = self.registry.now() + 900_000
                db.execute("UPDATE device_controller SET session=?,session_expires=? WHERE controller=?",
                           (token, expiry, controller))
                return {"session": token, "expires": expiry, "binding": device["binding"],
                        "policy": device["policy"], "capabilities": list(filter(_browser_method, device["capabilities"]))}

        # Check the controller again in the transaction that reads or changes the queue.
        def authorize(db):
            _, current = self._identify(db, key, controller, origin, session)
            if not current["browser"] or current["binding"] != device["binding"]:
                raise denied()

        request_id = _token(data, "id")
        identity = dict(binding=device["binding"], account=device["account"], authorize=authorize, origin=origin,
                        request_id=_prefix(controller) + _digest(request_id))
        if operation == "send":
            _fields(data, "controller", "session", "id", "policy", "method", "params")
            if not _browser_method(data["method"]):
                raise denied()
            response = self.delivery.enqueue(**identity, policy=data["policy"], method=data["method"],
                                             params=data["params"])
        else:
            _fields(data, "controller", "session", "id")
            action = self.delivery.cancel if operation == "cancel" else self.delivery.status
            response = action(**identity)
        return dict(response, id=request_id)


def setup_device_controller_routes(*, registry, delivery, auth_manager, account_request_barrier):
    router = APIRouter(prefix="/api/devices")
    controllers = Controllers(registry, delivery)

    async def manage(request: Request):
        owner, account = web_account(request, auth_manager)
        _, data = await _body(request)
        async with account_request_barrier.admitted(owner):
            if web_account(request, auth_manager) != (owner, account):
                raise denied()
            operation = request.scope["route"].path.rsplit("/", 1)[1]
            return _response(await run_in_threadpool(controllers.manage, operation, account, data, device_origin(request)))

    async def native(request: Request):
        operation = request.scope["route"].path.rsplit("/", 1)[1]
        if operation in ("pending", "approve"):
            device, data = await native_request(request, registry)
            return _response(await run_in_threadpool(controllers.review, operation, device, data))
        if operation == "claim":
            await run_in_threadpool(registry.limit, "controller-claim", 60)
        key, data = await signed_request(request, registry)
        return _response(await run_in_threadpool(controllers.native, operation, key, data, device_origin(request)))

    for operation in ("list", "start", "approve", "revoke"):
        router.add_api_route("/controllers/" + operation, manage, methods=["POST"])
    for operation in ("pending", "approve", "claim", "confirm", "hello", "send", "status", "cancel", "revoke"):
        router.add_api_route("/v1/controller/" + operation, native, methods=["POST"])
    return router
