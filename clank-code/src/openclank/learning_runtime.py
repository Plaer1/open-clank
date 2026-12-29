"""Host-only learning workers. Jobs outlive their observers, never a server restart."""
from __future__ import annotations

import asyncio
from contextlib import closing, contextmanager
from dataclasses import asdict, dataclass
import json
import math
from pathlib import Path
import re
import sqlite3
import threading
import time
import uuid


class WorkerConflict(ValueError):
    """A stale or invalid claim. No producer was dispatched for this submission."""


@dataclass(frozen=True)
class WorkerScope:
    account_id: str
    workspace_id: str
    session_id: str
    revision: int

    def __post_init__(self):
        if (not self.account_id or not self.session_id or type(self.revision) is not int or self.revision < 0
                or not all(isinstance(v, str) and len(v) <= 256
                           for v in (self.account_id, self.workspace_id, self.session_id))):
            raise WorkerConflict("Invalid worker scope")


def _check(current):
    if current() is not True:
        raise PermissionError("Worker authority changed")


def _safe_content(value):
    from src.shell_policy import redact_text
    if isinstance(value, str):
        return redact_text(value)
    if isinstance(value, dict):
        if any(not isinstance(key, str) or re.fullmatch(
                r"(?i)(?:authorization|headers|cookie|password|credentials?|api[_-]?key|(?:access_|refresh_)?token)",
                key) for key in value):
            raise WorkerConflict("Credentials are not worker content")
        return {key: _safe_content(child) for key, child in value.items()}
    if isinstance(value, (list, tuple)):
        return [_safe_content(child) for child in value]
    return value


def _encode(value):
    raw = json.dumps(_safe_content(value), ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":"))
    if len(raw.encode()) > 262144:
        raise WorkerConflict("Worker record too large")
    return raw


class LearningRuntime:
    """One per server. Only trusted host code supplies policy, producer and validator.

    A producer uses host-authorized tools and model routes. Never pass a Request,
    headers, secrets or private-session content as input. Cost is the observed
    host charge, recorded alongside the result, never charged again on replay.
    """

    def __init__(self, path, *, parallel=4, queued=16):
        self.path = Path(path)
        self.path.touch(mode=0o600, exist_ok=True)
        self.slots = asyncio.Semaphore(parallel)
        self.limit = parallel + queued
        self.jobs = {}
        self.diagnostics = {}
        with self._db() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS worker_steps(
                account_id TEXT, workspace_id TEXT, session_id TEXT, revision INTEGER,
                run_id TEXT, request_id TEXT, delivery_id TEXT UNIQUE, role TEXT, interactive INTEGER,
                payload TEXT, status TEXT, result TEXT, cost REAL, delivered INTEGER DEFAULT 0,
                accepted_at_ms INTEGER,
                PRIMARY KEY(account_id,run_id,request_id))""")
            db.execute("UPDATE worker_steps SET status='interrupted' WHERE status='running'")

    @contextmanager
    def _db(self):
        with closing(sqlite3.connect(self.path, timeout=2)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN IMMEDIATE")
            yield db

    @staticmethod
    def _find(db, scope, run_id, request_id=None):
        row = db.execute("""SELECT * FROM worker_steps WHERE account_id=? AND run_id=?
            AND (? IS NULL OR request_id=?) ORDER BY rowid DESC LIMIT 1""",
            (scope.account_id, run_id, request_id, request_id)).fetchone()
        if row and any(row[k] != v for k, v in asdict(scope).items()):
            raise WorkerConflict("Worker scope changed")
        return row

    @staticmethod
    def _event(row):
        event = dict(row)
        del event["payload"]
        event["interactive"] = bool(event["interactive"])
        event["delivered"] = bool(event["delivered"])
        if row["result"] is None:
            del event["result"]
        else:
            event["result"] = json.loads(row["result"])
        return event

    def read(self, scope, run_id, *, current, request_id=None):
        _check(current)
        with self._db() as db:
            row = self._find(db, scope, run_id, request_id)
        _check(current)
        return self._event(row) if row else None

    def history(self, scope, run_id, *, current):
        """Host context for interactive continuations, in accepted input order."""
        _check(current)
        with self._db() as db:
            if not self._find(db, scope, run_id):
                return []
            rows = db.execute("""SELECT * FROM worker_steps WHERE account_id=? AND run_id=?
                ORDER BY rowid""", (scope.account_id, run_id)).fetchall()
        _check(current)
        return [dict(self._event(r), payload=json.loads(r["payload"])) for r in rows]

    def steps(self, scope, *, current, role, undelivered=False):
        """Ordered host evidence, never a public dump of worker payloads."""
        _check(current)
        with self._db() as db:
            rows = db.execute("""SELECT * FROM worker_steps WHERE account_id=? AND workspace_id=?
                AND session_id=? AND revision=? AND role=? AND (?=0 OR delivered=0)
                ORDER BY rowid""", (scope.account_id, scope.workspace_id, scope.session_id,
                                    scope.revision, role, int(undelivered))).fetchall()
        _check(current)
        return [dict(self._event(r), payload=json.loads(r["payload"])) for r in rows]

    def ack(self, scope, run_id, delivery_id, *, current):
        return bool(self.ack_many(scope, [delivery_id], current=current, run_id=run_id))

    def ack_many(self, scope, delivery_ids, *, current, run_id=None):
        _check(current)
        changed = 0
        with self._db() as db:
            for delivery_id in delivery_ids:
                row = db.execute("SELECT * FROM worker_steps WHERE delivery_id=?", (delivery_id,)).fetchone()
                if (not row or (run_id is not None and row["run_id"] != run_id)
                        or row["status"] == "running" or any(row[k] != v for k, v in asdict(scope).items())):
                    raise WorkerConflict("Stale delivery")
                changed += db.execute("UPDATE worker_steps SET delivered=1 WHERE delivery_id=? AND delivered=0",
                                      (delivery_id,)).rowcount
            _check(current)
        return changed

    def cancel(self, scope, run_id, *, current, request_id=None):
        _check(current)
        with self._db() as db:
            row = self._find(db, scope, run_id)
            if not row or (request_id is not None and row["request_id"] != request_id):
                raise WorkerConflict("Stale worker")
            if row["status"] not in ("running", "waiting"):
                return False
            db.execute("UPDATE worker_steps SET status='cancelled' WHERE delivery_id=?", (row["delivery_id"],))
        job = self.jobs.get(row["delivery_id"])
        if job:
            job[0].cancel()
        return True

    def chat_activity(self, account, chat, *, stop, current):
        count = 0
        for task, _, scope, run, request in list(self.jobs.values()):
            if not task.done() and not task.cancelling() and scope.account_id == account and scope.session_id == chat:
                count += int(not stop or self.cancel(scope, run, request_id=request, current=current))
        return count

    def diagnostic(self, scope, *, current, enabled=None):
        # Only in-memory previews, erased on disable and never restored after restart.
        _check(current)
        now = time.monotonic()
        key = (scope.account_id, scope.workspace_id, scope.session_id)
        self.diagnostics = {k: v for k, v in self.diagnostics.items() if v[0] > now}
        if enabled is False:
            self.diagnostics.pop(key, None)
        elif enabled is True:
            if key not in self.diagnostics and len(self.diagnostics) >= 64:
                self.diagnostics.pop(next(iter(self.diagnostics)))
            entry = (now + 900, {})
            self.diagnostics[key] = entry

            def expire():
                if self.diagnostics.get(key, (0,))[0] == now + 900:
                    self.diagnostics.pop(key, None)

            asyncio.get_running_loop().call_later(900, expire)
        return {"enabled": key in self.diagnostics,
                "exchanges": dict(self.diagnostics.get(key, (0, {}))[1])}

    def _capture(self, scope, role, request, response):
        key = (scope.account_id, scope.workspace_id, scope.session_id)
        expires, captures = self.diagnostics.get(key, (0, {}))
        if expires <= time.monotonic():
            self.diagnostics.pop(key, None)
            return
        from src.shell_policy import redact_text
        def preview(raw):
            # Never copy structured headers, tool arguments or arbitrary metadata.
            value = json.loads(raw)
            if isinstance(value, dict):
                value = value.get("text")
            return redact_text(value)[:512] if isinstance(value, str) else "[structured]"
        if role not in captures and len(captures) >= 16:
            captures.pop(next(iter(captures)))
        captures[role] = {"request": preview(request), "reply": preview(response)}

    async def stream(self, scope, *, run_id, request_id, role, payload, current, produce,
                     validate, interactive=False, private=False, previous_delivery_id=None):
        """Observe an idempotent host claim. Closing the iterator only detaches."""
        if private or not all(isinstance(i, str) and re.fullmatch(r"[\w.:/-]{1,160}", i)
                              for i in (run_id, request_id, role)):
            raise WorkerConflict("Private or invalid worker claim")
        _check(current)
        raw = _encode(payload)
        with self._db() as db:
            row = self._find(db, scope, run_id, request_id)
            if row:
                if (row["payload"], row["role"], row["interactive"]) != (raw, role, int(interactive)):
                    raise WorkerConflict("Request identity reused")
            else:
                prior = self._find(db, scope, run_id)
                if prior and not (interactive and prior["role"] == role and prior["status"] == "waiting"
                                  and prior["delivery_id"] == previous_delivery_id):
                    raise WorkerConflict("Worker already claimed or stale input")
                if not prior and previous_delivery_id is not None:
                    raise WorkerConflict("Missing previous delivery")
                if len(self.jobs) >= self.limit:
                    raise WorkerConflict("Worker queue full")
                delivery = uuid.uuid4().hex
                db.execute("""INSERT INTO worker_steps
                    (account_id,workspace_id,session_id,revision,run_id,request_id,delivery_id,
                     role,interactive,payload,status,accepted_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,'running',?)""",
                    (scope.account_id, scope.workspace_id, scope.session_id, scope.revision,
                     run_id, request_id, delivery, role, int(interactive), raw, time.time_ns() // 1_000_000))
        if row is None:
            listeners = set()
            task = asyncio.create_task(self._execute(scope, delivery, role, raw,
                                                     current, produce, validate, interactive, listeners))
            self.jobs[delivery] = task, listeners, scope, run_id, request_id
            task.add_done_callback(lambda done: self._finish(delivery, done))
        else:
            delivery = row["delivery_id"]
        job = self.jobs.get(delivery)
        if job:
            queue = asyncio.Queue(maxsize=64)
            job[1].add(queue)
            try:
                while (delta := await queue.get()) is not None:
                    _check(current)
                    if not job[0].done() and not job[0].cancelling():
                        yield dict(asdict(scope), run_id=run_id, request_id=request_id, delivery_id=delivery,
                                   role=role, status="running", delta=delta)
            finally:
                job[1].discard(queue)
        yield self.read(scope, run_id, request_id=request_id, current=current)

    @staticmethod
    def _send(listeners, delta):
        for queue in listeners:
            # The durable final value supersedes previews for slow observers.
            if queue.full():
                queue.get_nowait()
            queue.put_nowait(delta)

    def _finish(self, delivery, task):
        _, listeners, *_ = self.jobs.pop(delivery)
        try:
            if task.cancelled() or task.exception() is not None:
                with self._db() as db:
                    db.execute("""UPDATE worker_steps SET status='interrupted'
                        WHERE delivery_id=? AND status='running'""", (delivery,))
        finally:
            self._send(listeners, None)

    async def _execute(self, scope, delivery, role, raw,
                       current, produce, validate, interactive, listeners):
        async with self.slots:
            _check(current)
            async for update in produce(json.loads(raw)):
                _check(current)
                if asyncio.current_task().cancelling():
                    return
                if "result" not in update:
                    delta = update.get("delta")
                    if isinstance(delta, str) and len(delta) <= 16384:
                        self._send(listeners, _safe_content(delta))
                    continue
                result = _encode(update["result"])
                if validate(json.loads(result)) is not True:
                    continue
                cost = update.get("cost")
                if cost is not None and (type(cost) not in (float, int) or cost < 0 or not math.isfinite(cost)):
                    raise WorkerConflict("Invalid worker cost")
                _check(current)
                status = "waiting" if interactive and update.get("done") is not True else "completed"
                with self._db() as db:
                    saved = db.execute("""UPDATE worker_steps SET status=?, result=?, cost=?
                        WHERE delivery_id=? AND status='running'""", (status, result, cost, delivery)).rowcount
                if saved and self.diagnostics:
                    self._capture(scope, role, raw, result)
                return
            raise WorkerConflict("Worker produced no valid result")


_runtime = None
_runtime_lock = threading.Lock()


def worker_runtime():
    global _runtime
    with _runtime_lock:
        if _runtime is None:
            from src.constants import DATA_DIR
            _runtime = LearningRuntime(Path(DATA_DIR) / "learning-workers.sqlite")
        return _runtime


def active_learning_workers(account, chat, *, stop, current):
    if not account or _runtime is None:
        return 0
    return _runtime.chat_activity(account, chat, stop=stop, current=current)
