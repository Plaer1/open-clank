"""Proof-bound foreground delivery for Gribble. The device owns every effect."""

from __future__ import annotations

import asyncio
import base64
from contextlib import contextmanager
import hashlib
import json
import logging
import re
import sqlite3
import threading

from jsonschema import Draft7Validator, validators

from src.openclank.browser_control_service import _safe_url, _sanitize_result
from .registry import COMPANION_ONLY, DeviceError, companion_methods

# JSON Schema permits integral floats, while the native wire format requires integer literals.
_WireValidator = validators.extend(
    Draft7Validator,
    type_checker=Draft7Validator.TYPE_CHECKER.redefine("integer", lambda _, value: type(value) is int),
)


def _object(**fields):
    return {"type": "object", "additionalProperties": False, "properties": fields,
            "required": [key for key in fields if key != "cursor"]}


def _text(maximum):
    return {"type": "string", "maxLength": maximum}


_HANDLE = {**_text(256), "minLength": 1, "not": {"pattern": "[^a-zA-Z0-9_-]"}}
_URL = {**_text(8192), "minLength": 1}
_BOOL = {"type": "boolean"}
_DELTA = {"type": "integer", "minimum": -100000, "maximum": 100000}
_DOCUMENT = dict(tab=_HANDLE, document=_HANDLE)
_ELEMENT = dict(**_DOCUMENT, element=_HANDLE)
_REVISION = dict(alarm=_HANDLE, revision={"type": "integer", "minimum": 1, "maximum": 2**53 - 1})
_ALARM = dict(label=_text(256), time={"type": "string", "pattern": "^([01][0-9]|2[0-3]):[0-5][0-9]$", "maxLength": 5},
              days={"type": "array", "items": {"type": "integer", "minimum": 1, "maximum": 7},
                    "maxItems": 7, "uniqueItems": True})
_OFFSET = {"type": "integer", "minimum": 0, "maximum": 64 * 1024 * 1024}
_CHUNK = _text(32768)
_FILENAME = {**_text(255), "minLength": 1, "not": {"enum": [".", ".."]}}
_ENTRY = _object(id=_HANDLE, name=_FILENAME, folder=_BOOL,
                 size={"type": "integer", "minimum": -1, "maximum": 2**53 - 1})
PHONE_FILES = {
    "files.list": _object(folder=_HANDLE, cursor=_HANDLE),
    "files.read": _object(file=_HANDLE, offset=_OFFSET),
    "files.write": _object(folder=_HANDLE, name=_FILENAME, offset=_OFFSET, data=_CHUNK, final=_BOOL),
}
COMMAND_SCHEMAS = {
    **PHONE_FILES,
    "phone.status": _object(),
    "phone.diagnostics": _object(report={"enum": ["disk", "uptime", "memory"]}),
    "linux.open": _object(),
    "timer.open": _object(seconds={"type": "integer", "minimum": 1, "maximum": 86400}),
    "settings.open": _object(panel={"enum": ["wifi", "bluetooth", "display", "sound", "battery", "apps", "accessibility"]}),
    "terminal.open": _object(),
    "tabs.list": _object(),
    "tabs.create": _object(url=_URL),
    "tabs.activate": _object(tab=_HANDLE),
    "tabs.close": _object(tab=_HANDLE),
    "page.navigate": _object(tab=_HANDLE, url=_URL),
    "page.inspect": _object(**_DOCUMENT, cursor=_HANDLE),
    "page.click": _object(**_ELEMENT),
    "page.type": _object(**_ELEMENT, text=_text(32768)),
    "page.scroll": _object(**_DOCUMENT, x=_DELTA, y=_DELTA),
    "downloads.start": _object(**_DOCUMENT, url=_URL),
    "downloads.status": _object(download=_HANDLE),
    "downloads.cancel": _object(download=_HANDLE),
    "alarms.list": _object(),
    "alarms.get": _object(alarm=_HANDLE),
    "alarms.create": _object(**_ALARM),
    "alarms.update": _object(**_REVISION, **_ALARM),
    **{f"alarms.{op}": _object(**_REVISION) for op in ("enable", "disable", "delete")},
}
_TAB = _object(**_DOCUMENT, title=_text(8192), url=_URL,
               capabilities={"type": "array", "items": {"enum": list(COMMAND_SCHEMAS)},
                             "uniqueItems": True, "maxItems": len(COMMAND_SCHEMAS)})
_CLOCK = _object(**_REVISION, **_ALARM, enabled=_BOOL, scheduled=_BOOL)
_DOWNLOAD = _object(download=_HANDLE, state={"enum": ["pending", "running", "completed", "cancelled", "failed"]})
_OK = _object(ok={"type": "boolean", "const": True})
_RESULTS = {
    "phone.status": _object(battery={"type": "integer", "minimum": -1, "maximum": 100}, charging=_BOOL),
    "phone.diagnostics": _object(tool={"enum": ["busybox", "toybox"]}, output=_text(4096)),
    "linux.open": _OK,
    "timer.open": _OK,
    "files.list": _object(entries={"type": "array", "items": _ENTRY, "maxItems": 64}, cursor=_HANDLE),
    "files.read": _object(data=_CHUNK, eof=_BOOL),
    "files.write": _object(file=_HANDLE, offset=_OFFSET),
    "settings.open": _OK, "terminal.open": _OK,
    "tabs.list": _object(tabs={"type": "array", "items": _TAB, "maxItems": 256}),
    "tabs.create": _TAB, "tabs.activate": _TAB, "page.navigate": _TAB, "tabs.close": _OK,
    "page.inspect": _object(**_DOCUMENT, title=_text(8192), url=_URL, text=_text(65536), cursor=_HANDLE,
                            nodes={"type": "array", "maxItems": 256,
                                   "items": _object(element=_HANDLE, role=_text(128), name=_text(8192))}),
    "page.click": _OK, "page.type": _OK, "page.scroll": _OK,
    "downloads.start": _DOWNLOAD, "downloads.status": _DOWNLOAD, "downloads.cancel": _DOWNLOAD,
    "alarms.list": _object(alarms={"type": "array", "items": _CLOCK, "maxItems": 256}),
    "alarms.get": _CLOCK, "alarms.create": _CLOCK, "alarms.update": _CLOCK,
    "alarms.enable": _CLOCK, "alarms.disable": _CLOCK, "alarms.delete": _OK,
}
_ERRORS = {
    "denied": "Access was denied on this device.",
    "unsupported": "This device or tab does not support the action.",
    "stale_target": "The original target changed. Inspect it again.",
    "needs_foreground": "Open Gribble on the paired device.",
    "expired": "The request expired before delivery. Open Gribble and try again.",
    "id_conflict": "This request ID already identifies another action.",
    "failed": "The device could not complete this action.",
    "unknown_outcome": "The device may have performed the action. Check its state before retrying.",
    "cancelled": "Cancellation was requested. An action already underway may have completed.",
}
_ERROR_SCHEMA = _object(code={"enum": list(_ERRORS)}, message=_text(1024), retryable=_BOOL)
_PENDING = ("queued", "accepted", "running")
_ACTIVE = None
_log = logging.getLogger(__name__)


def configured_delivery():
    return _ACTIVE


def configure_delivery(service):
    global _ACTIVE
    _ACTIVE = service


def _invalid(message):
    return DeviceError(422, "failed", message)


def _encoded(value):
    try:
        return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True,
                          separators=(",", ":")).encode("utf-8")
    except (ValueError, TypeError, RecursionError):
        raise _invalid("Invalid device JSON.") from None


def _validate_url(url):
    try:
        if "\\" in url or any(ch.isspace() or ord(ch) < 32 or 127 <= ord(ch) <= 159 for ch in url):
            raise ValueError()
        _safe_url(url)
    except ValueError:
        raise _invalid("Use an HTTP(S) URL without embedded credentials.") from None


def _chunk_length(data):
    try:
        return len(base64.b64decode(data, validate=True))
    except ValueError:
        raise _invalid("Invalid phone transfer data.") from None


def validate_params(method, params):
    if not isinstance(method, str) or method not in COMMAND_SCHEMAS:
        raise DeviceError(422, "unsupported", _ERRORS["unsupported"])
    if len(_encoded(params)) > 65536 or not _WireValidator(COMMAND_SCHEMAS[method]).is_valid(params):
        raise _invalid(f"Invalid parameters for {method}.")
    if method == "files.write":
        length = _chunk_length(params["data"])
        if (re.search(r"[/\\\x00-\x1f\x7f]", params["name"]) or (not length and not params["final"])
                or params["offset"] + length > _OFFSET["maximum"]):
            raise _invalid("Invalid file name, empty chunk or upload over 64 MiB.")
    if "url" in params:
        _validate_url(params["url"])
    return params


def _validate_result(method, params, result):
    if len(_encoded(result)) > 65536 or not _WireValidator(_RESULTS[method]).is_valid(result):
        raise _invalid(f"Invalid device result for {method}.")
    for item in result.get("tabs", [result]):
        if "url" in item:
            _validate_url(item["url"])
    for key in ("tab", "document", "alarm", "download"):
        if key in params and key in result and params[key] != result[key]:
            raise DeviceError(409, "stale_target", _ERRORS["stale_target"])
    if method == "files.read":
        length = _chunk_length(result["data"])
        if (not length and not result["eof"]) or params["offset"] + length > _OFFSET["maximum"]:
            raise _invalid("Invalid phone read or download over 64 MiB.")
        return result  # URL redaction and text truncation corrupt binary chunks.
    if method == "files.write" and result["offset"] != params["offset"] + _chunk_length(params["data"]):
        raise _invalid("Phone acknowledged a different upload offset.")
    return _sanitize_result(result)


def _id(request_id):
    if not isinstance(request_id, str) or not re.fullmatch("[a-zA-Z0-9_-]{1,256}", request_id):
        raise _invalid("Invalid request ID.")
    return request_id


class Delivery:
    """All authorizations and state changes share the registry's write transaction."""

    def __init__(self, registry, *, wake=None, clock=None):
        self.registry = registry
        self._clock = clock or registry.clock
        self._wake = wake
        self._lock = threading.Lock()
        self._waiters = {}
        with registry.connect(write=True) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS delivery (
                binding TEXT NOT NULL, id TEXT NOT NULL, policy INTEGER NOT NULL,
                method TEXT NOT NULL, digest BLOB NOT NULL, deadline INTEGER NOT NULL,
                state TEXT NOT NULL, params BLOB, reply BLOB, completed INTEGER,
                PRIMARY KEY(binding,id))""")
            db.execute("CREATE INDEX IF NOT EXISTS delivery_expiry ON delivery(deadline)")
            db.execute("CREATE INDEX IF NOT EXISTS delivery_live ON delivery(binding) WHERE completed IS NULL")
            db.execute("CREATE INDEX IF NOT EXISTS delivery_reply ON delivery(completed) WHERE reply IS NOT NULL")
            db.execute("""CREATE TABLE IF NOT EXISTS delivery_meta (
                binding TEXT PRIMARY KEY, cursor INTEGER NOT NULL, last_wake INTEGER NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS alarm_wake (
                binding TEXT PRIMARY KEY REFERENCES device_binding(binding) ON DELETE CASCADE,
                endpoint TEXT NOT NULL, p256dh BLOB NOT NULL, auth BLOB NOT NULL)""")
            if wake is None:
                db.execute("DELETE FROM alarm_wake")
            self._expire(db)
        registry.invalidate = self.invalidate

    def _now(self):
        return int(self._clock() * 1000)

    def _expire(self, db):
        now = self._now()
        db.execute("DELETE FROM delivery WHERE deadline <= ?", (now - 86400000,))
        db.execute("UPDATE delivery SET reply=NULL WHERE deadline<=? AND reply IS NOT NULL AND completed <= ?",
                   (now, now - 120000))
        # Once pulled, no observer can assume that the action didn't happen.
        db.execute("""UPDATE delivery SET params=NULL,completed=?,
                      state=CASE WHEN state='queued' THEN 'expired' ELSE 'unknown_outcome' END
                      WHERE completed IS NULL AND deadline<=?""", (now, now))

    def sweep(self):
        with self.registry.connect(write=True) as db:
            self._expire(db)

    async def maintenance(self):
        """Remove expired payloads even while all devices are asleep."""
        while True:
            await asyncio.sleep(60)
            try:
                await asyncio.to_thread(self.sweep)
            except sqlite3.Error:
                _log.warning("Device queue cleanup deferred after database error")

    @contextmanager
    def _watch(self, binding):
        loop, event = asyncio.get_running_loop(), asyncio.Event()
        with self._lock:
            self._waiters.setdefault(binding, set()).add((loop, event))
        try:
            yield event
        finally:
            with self._lock:
                self._waiters[binding].remove((loop, event))
                if not self._waiters[binding]:
                    del self._waiters[binding]

    def _notify(self, binding):
        with self._lock:
            for loop, event in self._waiters.get(binding, ()):
                if not loop.is_closed():
                    loop.call_soon_threadsafe(event.set)

    def invalidate(self, db, binding):
        db.execute("DELETE FROM alarm_wake WHERE binding=?", (binding,))
        self.cancel_prefix(db, binding, "")

    def register_wake(self, device, params):
        disable = params == {"endpoint": ""}
        with self.registry.connect(write=True) as db:
            current = self._native(db, device)
            if current["platform"] != "android":
                raise DeviceError(409, "unsupported", "Alarm wake requires Android.")
            binding = current["binding"]
            if disable:
                db.execute("DELETE FROM alarm_wake WHERE binding=?", (binding,))
            else:
                if not self._wake:
                    raise DeviceError(409, "unsupported", "The server has no trusted UnifiedPush origin.")
                if not current["alarms"] or not any(m.startswith("alarms.") for m in current["capabilities"]):
                    raise DeviceError(403, "denied", "Enable Android alarms on this device first.")
                try:
                    subscription = self._wake.subscription(**params)
                except (TypeError, ValueError):
                    raise _invalid("Check the UnifiedPush distributor origin and subscription keys.") from None
                db.execute("INSERT OR REPLACE INTO alarm_wake VALUES(?,?,?,?)", (binding, *subscription))
        return {"ok": True}

    def _submit_wake(self, binding, subscription):
        def current():
            with self.registry.connect() as db:
                device = self.registry.get_binding(binding, db=db)
                return device["alarms"] and db.execute("""SELECT 1 FROM alarm_wake JOIN delivery USING(binding)
                    WHERE binding=? AND endpoint=? AND p256dh=? AND auth=? AND state='queued'
                    AND method LIKE 'alarms.%' AND deadline>? LIMIT 1""",
                    (binding, *subscription, self._now())).fetchone() is not None

        def expired():
            with self.registry.connect(write=True) as db:
                db.execute("DELETE FROM alarm_wake WHERE binding=? AND endpoint=? AND p256dh=? AND auth=?",
                           (binding, *subscription))

        self._wake.submit(subscription, current, expired)

    def cancel_prefix(self, db, binding, prefix):
        # Prefixes are internal namespaces, never user-supplied SQL patterns.
        db.execute("""UPDATE delivery SET state=CASE WHEN completed IS NULL THEN 'cancelled' ELSE state END,
                      params=NULL,reply=NULL,completed=COALESCE(completed,?)
                      WHERE binding=? AND substr(id,1,length(?))=?
                      AND (completed IS NULL OR reply IS NOT NULL)""", (self._now(), binding, prefix, prefix))
        self._advance(db, binding)
        self._notify(binding)

    @staticmethod
    def _check_grant(device, policy, method):
        companion = device["platform"] == "android-companion"
        grant = "alarms" if method.startswith("alarms.") else "browser"
        if device["policy"] != policy or (not companion and not device[grant]):
            raise DeviceError(403, "denied", _ERRORS["denied"])
        supported = (method in companion_methods(device["alarms"]) if companion else
                     device["platform"] == "android" and method not in COMPANION_ONLY)
        if not supported or method not in device["capabilities"]:
            raise DeviceError(409, "unsupported", _ERRORS["unsupported"])

    @staticmethod
    def _advance(db, binding):
        db.execute("""INSERT INTO delivery_meta(binding,cursor,last_wake) VALUES (?,1,0)
                      ON CONFLICT(binding) DO UPDATE SET cursor=cursor+1""", (binding,))

    @staticmethod
    def _get(db, binding, request_id):
        row = db.execute("SELECT * FROM delivery WHERE binding=? AND id=?", (binding, _id(request_id))).fetchone()
        if row is None:
            raise DeviceError(404, "failed", "Unknown request for this device.")
        return row

    @staticmethod
    def _response(row):
        state = row["state"]
        result = {"v": 1, "binding": row["binding"], "id": row["id"], "state": state}
        if row["reply"]:
            result.update(json.loads(row["reply"]))
        elif state == "succeeded":
            result.update(state="expired", error={
                "code": "expired", "message": "This action succeeded. Its saved result expired.",
                "retryable": False,
            })
        elif state in _ERRORS:
            result["error"] = {"code": state, "message": _ERRORS[state], "retryable": state == "expired"}
        return result

    def enqueue(self, *, binding, account, policy, method, params, request_id, timeout_s=120, authorize=None, origin=None):
        _id(request_id)
        if not account or (request_id.startswith("ctr_") and authorize is None):
            raise DeviceError(403, "denied", _ERRORS["denied"])
        validate_params(method, params)
        if type(policy) is not int or policy < 1 or type(timeout_s) not in (int, float) or not 0 < timeout_s <= 120:
            raise _invalid("Invalid policy revision or request lifetime.")
        digest = hashlib.sha256(_encoded([policy, method, params])).digest()
        with self.registry.connect(write=True) as db:
            if authorize is not None:
                authorize(db)
            device = self.registry.get_binding(binding, account=account, db=db, origin=origin)
            self._check_grant(device, policy, method)
            self._expire(db)
            old = db.execute("SELECT * FROM delivery WHERE binding=? AND id=?", (binding, request_id)).fetchone()
            if old:
                if old["digest"] != digest:
                    raise DeviceError(409, "id_conflict", _ERRORS["id_conflict"])
                return self._response(old)
            count = db.execute("SELECT COUNT(*) FROM delivery WHERE binding=? AND completed IS NULL",
                               (binding,)).fetchone()[0]
            if count >= 32:
                raise DeviceError(429, "failed", "The device queue already has 32 pending requests.", True)
            now = self._now()
            deadline = now + max(1, int(timeout_s * 1000))
            db.execute("""INSERT INTO delivery(binding,id,policy,method,digest,deadline,state,params)
                          VALUES (?,?,?,?,?,?,'queued',?)""",
                       (binding, request_id, policy, method, digest, deadline, _encoded(params)))
            self._advance(db, binding)
            wake = self._wake and method.startswith("alarms.") and db.execute(
                """SELECT endpoint,p256dh,auth FROM alarm_wake JOIN delivery_meta USING(binding)
                   WHERE binding=? AND last_wake<=?""", (binding, now - 10000)).fetchone()
            if wake:
                db.execute("UPDATE delivery_meta SET last_wake=? WHERE binding=?", (now, binding))
            response = self._response(self._get(db, binding, request_id))
        self._notify(binding)
        if wake:
            try:
                self._submit_wake(binding, tuple(wake))
            except Exception:
                # A hint is optional. The next foreground pull can still claim the command.
                pass
        return response

    def status(self, *, binding, account, request_id, authorize=None, origin=None):
        if not account or (_id(request_id).startswith("ctr_") and authorize is None):
            raise DeviceError(403, "denied", _ERRORS["denied"])
        with self.registry.connect() as db:
            if authorize is not None:
                authorize(db)
            device = self.registry.get_binding(binding, account=account, db=db, origin=origin)
            row = self._get(db, binding, request_id)
            self._check_grant(device, row["policy"], row["method"])
            now = self._now()
            if row["deadline"] > now or (row["completed"] is not None and now < row["completed"] + 120000):
                return self._response(row)
        # Normally status is read-only, even when many agent turns are waiting.
        with self.registry.connect(write=True) as db:
            if authorize is not None:
                authorize(db)
            device = self.registry.get_binding(binding, account=account, db=db, origin=origin)
            self._expire(db)
            row = self._get(db, binding, request_id)
            self._check_grant(device, row["policy"], row["method"])
            return self._response(row)

    def cancel(self, *, binding, account, request_id, authorize=None, origin=None):
        if not account or (_id(request_id).startswith("ctr_") and authorize is None):
            raise DeviceError(403, "denied", _ERRORS["denied"])
        with self.registry.connect(write=True) as db:
            if authorize is not None:
                authorize(db)
            self.registry.get_binding(binding, account=account, db=db, origin=origin)
            self._expire(db)
            row = self._get(db, binding, request_id)
            if row["completed"] is None:
                db.execute("""UPDATE delivery SET state='cancelled',completed=?,params=NULL
                              WHERE binding=? AND id=?""", (self._now(), binding, request_id))
                self._advance(db, binding)
        self._notify(binding)
        return self.status(binding=binding, account=account, request_id=request_id, authorize=authorize, origin=origin)

    async def invoke(self, *, binding, account, policy, method, params, request_id, current, timeout_s=120, origin=None):
        identity = dict(binding=binding, account=account, request_id=request_id, origin=origin)
        if not current():
            raise DeviceError(403, "denied", "The originating turn is no longer active.")
        # Shield admission so cancellation cannot race a still-uncommitted enqueue.
        admission = asyncio.create_task(asyncio.to_thread(
            self.enqueue, **identity, policy=policy, method=method, params=params, timeout_s=timeout_s))
        try:
            response = await asyncio.shield(admission)
            with self._watch(binding) as event:
                while response["state"] in _PENDING:
                    if not current():
                        await asyncio.to_thread(self.cancel, **identity)
                        raise DeviceError(403, "denied", "The originating turn ended during delivery.")
                    event.clear()
                    response = await asyncio.to_thread(self.status, **identity)
                    if response["state"] in _PENDING:
                        try:
                            await asyncio.wait_for(event.wait(), 0.5)
                        except asyncio.TimeoutError:
                            pass
            if not current():
                raise DeviceError(403, "denied", "The originating turn ended before result delivery.")
            return response
        except asyncio.CancelledError:
            try:
                await admission
                await asyncio.to_thread(self.cancel, **identity)
            except DeviceError:
                pass
            raise

    def _native(self, db, device):
        return self.registry.get_binding(device["binding"], session=device["session"], db=db, origin=device["origin"])

    async def events(self, device, cursor):
        if type(cursor) is not int or not 0 <= cursor <= 2**53 - 1:
            raise _invalid("Invalid device event cursor.")

        def snapshot():
            with self.registry.connect() as db:
                self._native(db, device)
                row = db.execute("SELECT cursor FROM delivery_meta WHERE binding=?",
                                 (device["binding"],)).fetchone()
                return row[0] if row else 0

        with self._watch(device["binding"]) as event:
            latest = await asyncio.to_thread(snapshot)
            if latest == cursor:
                try:
                    await asyncio.wait_for(event.wait(), 25)
                except asyncio.TimeoutError:
                    pass
                latest = await asyncio.to_thread(snapshot)
            return {"cursor": latest}

    def pull(self, device, *, alarms_only=False):
        if type(alarms_only) is not bool:
            raise _invalid("alarmsOnly must be a boolean.")
        binding = device["binding"]
        with self.registry.connect(write=True) as db:
            device = self._native(db, device)
            if alarms_only and device["platform"] not in ("android", "android-companion"):
                raise DeviceError(409, "unsupported", "Alarm-only pulls require Android.")
            if alarms_only and not device["alarms"]:
                raise DeviceError(403, "denied", "Enable Android alarms on this device first.")
            self._expire(db)
            cancelled = [r[0] for r in db.execute(
                """SELECT id FROM delivery WHERE binding=? AND state='cancelled' AND deadline>?
                   AND (NOT ? OR method LIKE 'alarms.%')
                   ORDER BY completed DESC LIMIT 32""", (binding, self._now(), alarms_only))]
            requests = []
            for row in db.execute("""SELECT * FROM delivery WHERE binding=? AND state='queued'
                                     AND (NOT ? OR method LIKE 'alarms.%')
                                     ORDER BY rowid LIMIT 2""", (binding, alarms_only)):
                if requests:
                    # Wake the next long poll even if several commands arrived as one burst.
                    self._advance(db, binding)
                    break
                self._check_grant(device, row["policy"], row["method"])
                db.execute("UPDATE delivery SET state='accepted' WHERE binding=? AND id=?", (binding, row["id"]))
                requests.append({"v": 1, "binding": binding, "id": row["id"], "policy": row["policy"],
                                 "deadline": row["deadline"], "method": row["method"],
                                 "params": json.loads(row["params"])})
            return {"requests": requests, "cancelled": cancelled}

    def native_status(self, device, request_id):
        with self.registry.connect(write=True) as db:
            self._native(db, device)
            self._expire(db)
            row = self._get(db, device["binding"], request_id)
            return {"id": request_id, "state": row["state"]}

    def result(self, device, data):
        binding = device["binding"]
        state = data.get("state")
        if state not in ("running", "succeeded", "failed", "cancelled", "unknown_outcome"):
            raise _invalid("Invalid device response state.")
        expected = {"id", "state"}
        if state == "succeeded":
            expected.add("result")
        elif state in ("failed", "unknown_outcome", "cancelled") and "error" in data:
            expected.add("error")
            if not Draft7Validator(_ERROR_SCHEMA).is_valid(data["error"]):
                raise _invalid("Invalid device error.")
        if set(data) != expected:
            raise _invalid("Unexpected fields in device result.")
        with self.registry.connect(write=True) as db:
            device = self._native(db, device)
            self._expire(db)
            row = self._get(db, binding, data["id"])
            self._check_grant(device, row["policy"], row["method"])
            if row["state"] == state:
                return {"ok": True}
            if row["state"] not in ("accepted", "running"):
                raise DeviceError(409, "denied", "This request is not awaiting a device result.")
            reply = None
            if state == "succeeded":
                result = _validate_result(row["method"], json.loads(row["params"]), data["result"])
                reply = _encoded({"result": result})
            elif state == "failed":
                code = data.get("error", {}).get("code", "failed")
                reply = _encoded({"error": {"code": code, "message": _ERRORS[code],
                                             "retryable": code in {"stale_target", "needs_foreground"}}})
            completed = self._now() if state != "running" else None
            db.execute("""UPDATE delivery SET state=?,reply=?,completed=?,
                          params=CASE WHEN ?='running' THEN params ELSE NULL END
                          WHERE binding=? AND id=?""",
                       (state, reply, completed, state, binding, data["id"]))
        self._notify(binding)
        return {"ok": True}
