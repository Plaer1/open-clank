"""Durable channel ingress and reply bookkeeping on the Host chat database."""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import hmac
import json
import time
import uuid

from sqlalchemy import inspect, text

from src.openclank.channels.chunking import split_text

REPLAY_SECONDS = 30 * 86400
MAX_RECEIPTS = 20000
MAX_PARTS = 128
SCHEMA = (
    """CREATE TABLE IF NOT EXISTS channel_receipts (
        root TEXT PRIMARY KEY, owner TEXT NOT NULL, account TEXT NOT NULL,
        installation TEXT NOT NULL, channel TEXT NOT NULL, conversation TEXT NOT NULL,
        topic TEXT NOT NULL, event TEXT NOT NULL, sender TEXT NOT NULL,
        direct INTEGER NOT NULL, payload_hash TEXT NOT NULL, binding TEXT NOT NULL,
        created REAL NOT NULL, phase TEXT NOT NULL,
        session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
        final_id TEXT REFERENCES chat_messages(id) ON DELETE SET NULL,
        final_hash TEXT, gap REAL NOT NULL DEFAULT 0,
        UNIQUE(account, installation, channel, conversation, topic, event)
    )""",
    """CREATE TABLE IF NOT EXISTS channel_reply_parts (
        root TEXT NOT NULL REFERENCES channel_receipts(root) ON DELETE CASCADE,
        part INTEGER NOT NULL, start_at INTEGER, end_at INTEGER, image TEXT,
        state TEXT NOT NULL DEFAULT 'pending', attempt INTEGER NOT NULL DEFAULT 0,
        available REAL NOT NULL DEFAULT 0,
        PRIMARY KEY(root, part)
    )""",
    """CREATE TABLE IF NOT EXISTS channel_context_subscriptions (
        owner TEXT NOT NULL, account TEXT NOT NULL,
        task TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        source TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        binding TEXT NOT NULL, created REAL NOT NULL,
        PRIMARY KEY(account, task, binding)
    )""",
    "CREATE INDEX IF NOT EXISTS ix_channel_receipt_expiry ON channel_receipts(created)",
    "CREATE INDEX IF NOT EXISTS ix_channel_receipt_session ON channel_receipts(session_id, created)",
    "CREATE INDEX IF NOT EXISTS ix_channel_receipt_delivery ON channel_receipts(channel, account, installation, created)",
)


def initialize_connection(connection):
    for statement in SCHEMA:
        connection.exec_driver_sql(statement)


def _fingerprint(key: bytes, evidence) -> str:
    canonical = json.dumps(evidence, ensure_ascii=True, separators=(",", ":"))
    return hmac.new(key, canonical.encode(), hashlib.sha256).hexdigest()


def _digest(body: str) -> str:
    return hashlib.sha256(body.encode()).hexdigest()


@dataclass(frozen=True)
class Source:
    owner: str
    account: str
    installation: str
    channel: str
    conversation: str
    topic: str
    sender: str
    direct: bool
    binding: str


class ChannelJournal:
    def __init__(self, session_factory, *, clock=time.time):
        self._db = session_factory
        self._clock = clock

    @staticmethod
    def _begin(db):
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")

    def claim(self, source: Source, inbound, key: bytes) -> tuple[str, str]:
        now = self._clock()
        if inbound.event_time is not None and not now - REPLAY_SECONDS <= inbound.event_time <= now + 300:
            return "", "expired"
        evidence = [source.sender, source.direct, inbound.text, [
            [part.identity, part.name, part.mime, part.size] for part in inbound.attachments
        ]]
        params = {**vars(source), "event": inbound.message_id, "payload_hash": _fingerprint(key, evidence),
                  "created": now, "root": "chan_" + uuid.uuid4().hex, "cutoff": now - REPLAY_SECONDS}
        with self._db() as db:
            self._begin(db)
            db.execute(text("DELETE FROM channel_receipts WHERE created < :cutoff"), params)
            found = db.execute(text("""SELECT root, phase, payload_hash FROM channel_receipts WHERE
                account=:account AND installation=:installation AND channel=:channel AND
                conversation=:conversation AND topic=:topic AND event=:event"""), params).first()
            if found:
                db.commit()
                return found.root, found.phase if hmac.compare_digest(found.payload_hash, params["payload_hash"]) else "conflict"
            if db.execute(text("SELECT count(*) FROM channel_receipts")).scalar_one() >= MAX_RECEIPTS:
                db.commit()
                return "", "capacity"
            db.execute(text("""INSERT INTO channel_receipts
                (root,owner,account,installation,channel,conversation,topic,event,sender,direct,payload_hash,binding,created,phase)
                VALUES (:root,:owner,:account,:installation,:channel,:conversation,:topic,:event,:sender,:direct,
                        :payload_hash,:binding,:created,'claimed')"""), params)
            db.commit()
            return params["root"], "new"

    def mark(self, root: str, old: str, state: str, *, session: str | None = None) -> bool:
        with self._db.begin() as db:
            result = db.execute(text("""UPDATE channel_receipts SET phase=:state, session_id=COALESCE(:session,session_id)
                WHERE root=:root AND phase=:old"""), {"root": root, "old": old, "state": state, "session": session})
            return result.rowcount == 1

    def admit(self, db, root: str, source: Source, session: str, message: str):
        if message != root or db.execute(text("""UPDATE channel_receipts SET phase='admitted'
            WHERE root=:root AND phase='submitted' AND account=:account AND session_id=:session"""),
            {"root": root, "account": source.account, "session": session}).rowcount != 1:
            raise PermissionError("Channel admission already settled or unavailable")

    def conclude(self, db, root: str, session: str, final_id: str, body: str, images: list[str], limits):
        content = body or ""
        cursor = 0
        parts = []
        for chunk in split_text(content, limits.max_text):
            start = content.index(chunk, cursor)
            cursor = start + len(chunk)
            parts.append((start, cursor, None))
        parts += [(None, None, image) for image in images[:4]]
        phase = "concluded" if len(parts) <= MAX_PARTS else "unresolved"
        params = {"root": root, "session": session, "final_id": final_id, "final_hash": _digest(content),
                  "gap": limits.send_gap_seconds, "phase": phase}
        if db.execute(text("""UPDATE channel_receipts SET phase=:phase, final_id=:final_id, final_hash=:final_hash, gap=:gap
            WHERE root=:root AND session_id=:session AND phase='admitted'
            AND EXISTS (SELECT 1 FROM chat_messages WHERE id=:root AND session_id=:session AND role='user')"""), params).rowcount != 1:
            raise PermissionError("Channel completion lost its committed input")
        if parts and phase == "concluded":
            db.execute(text("""INSERT INTO channel_reply_parts(root, part, start_at, end_at, image)
                VALUES (:root, :part, :start, :end, :image)"""), [
                {"root": root, "part": i, "start": start, "end": end, "image": image}
                for i, (start, end, image) in enumerate(parts)
            ])

    def start_delivery(self, account: str, installation: str, channel: str, *, only_root: str | None = None):
        with self._db() as db:
            self._begin(db)
            params = {"account": account, "installation": installation, "channel": channel,
                      "root": only_root, "now": self._clock(), "cutoff": self._clock() - REPLAY_SECONDS}
            rows = db.execute(text("""SELECT r.*, p.part, p.attempt, p.start_at, p.end_at, p.image, m.content
                FROM channel_receipts r JOIN channel_reply_parts p ON p.root=r.root
                LEFT JOIN chat_messages m ON m.id=r.final_id AND m.session_id=r.session_id AND m.role='assistant'
                WHERE r.account=:account AND r.installation=:installation AND r.channel=:channel
                AND r.phase='concluded' AND r.created >= :cutoff AND (:root IS NULL OR r.root=:root)
                AND p.state IN ('pending','deferred') AND p.available <= :now
                AND NOT EXISTS (SELECT 1 FROM channel_reply_parts q WHERE q.root=r.root
                                AND q.part<p.part AND q.state != 'sent')
                AND NOT EXISTS (SELECT 1 FROM channel_receipts prior JOIN channel_reply_parts q ON q.root=prior.root
                                WHERE prior.binding=r.binding AND prior.account=r.account AND prior.created>=:cutoff
                                AND (prior.created<r.created OR (prior.created=r.created AND prior.rowid<r.rowid))
                                AND q.state IN ('pending','deferred','sending','uncertain'))
                ORDER BY r.created,r.rowid,p.part LIMIT 1"""), params).mappings().first()
            if rows is None:
                db.commit()
                return None
            part = dict(rows)
            part["attempt"] += 1
            if not isinstance(part["content"], str) or _digest(part["content"]) != part["final_hash"]:
                self._withdraw(db, part["root"])
                db.commit()
                return None
            db.execute(text("""UPDATE channel_reply_parts SET state='sending',attempt=:attempt
                WHERE root=:root AND part=:part"""), part)
            db.commit()
            return part

    @staticmethod
    def _withdraw(db, root):
        db.execute(text("""UPDATE channel_reply_parts SET state='withdrawn' WHERE root=:root
            AND state IN ('pending','deferred','sending')"""), {"root": root})

    def delivery_current(self, part) -> bool:
        with self._db() as db:
            body = db.execute(text("""SELECT m.content FROM channel_reply_parts p
                JOIN channel_receipts r ON r.root=p.root
                JOIN chat_messages m ON m.id=r.final_id AND m.session_id=r.session_id AND m.role='assistant'
                JOIN sessions s ON s.id=r.session_id
                WHERE p.root=:root AND p.part=:part AND p.attempt=:attempt AND p.state='sending'
                AND s.owner=r.owner AND NOT COALESCE(s.archived,0)
                AND EXISTS (SELECT 1 FROM chat_messages u WHERE u.id=r.root AND u.session_id=s.id AND u.role='user')
                """), part).scalar_one_or_none()
        return isinstance(body, str) and _digest(body) == part["final_hash"]

    def finish_delivery(self, part, state: str, *, delay: float = 0) -> None:
        with self._db() as db:
            self._begin(db)
            params = {**part, "state": state, "available": self._clock() + delay}
            settled = db.execute(text("""UPDATE channel_reply_parts SET state=:state,available=:available
                WHERE root=:root AND part=:part AND attempt=:attempt AND state='sending'"""), params).rowcount
            if settled and state == "sent":
                db.execute(text("""UPDATE channel_reply_parts SET available=:available WHERE root=:root
                    AND part=:part+1 AND state='pending'"""), params)
            elif settled and state in ("withdrawn", "failed"):
                self._withdraw(db, part["root"])
            db.commit()

    def prune(self) -> None:
        with self._db.begin() as db:
            if inspect(db.connection()).has_table("channel_receipts"):
                db.execute(text("DELETE FROM channel_receipts WHERE created < :cutoff"),
                           {"cutoff": self._clock() - REPLAY_SECONDS})

    def erase_owner(self, owner: str, account: str) -> None:
        with self._db.begin() as db:
            if not inspect(db.connection()).has_table("channel_receipts"):
                return
            params = {"owner": owner, "account": account}
            db.execute(text("DELETE FROM channel_context_subscriptions WHERE owner=:owner AND account=:account"), params)
            db.execute(text("DELETE FROM channel_receipts WHERE owner=:owner AND account=:account"), params)

    def revoke(self, owner: str, account: str, channel: str, *, kind: str, ident: str) -> None:
        scope = """owner=:owner AND account=:account AND channel=:channel
            AND ((:kind='sender' AND direct=1 AND sender=:ident) OR (:kind='group' AND direct=0 AND conversation=:ident))"""
        params = {"owner": owner, "account": account, "channel": channel, "kind": kind, "ident": ident}
        with self._db.begin() as db:
            db.execute(text(f"""UPDATE channel_receipts SET phase='unresolved'
                WHERE phase IN ('claimed','submitted','admitted') AND {scope}"""), params)
            db.execute(text(f"""UPDATE channel_reply_parts SET state='withdrawn' WHERE state IN ('pending','deferred')
                AND root IN (SELECT root FROM channel_receipts WHERE {scope})"""), params)

    def withdraw(self, owner: str, account: str, root: str) -> bool:
        with self._db.begin() as db:
            settled = db.execute(text("""UPDATE channel_reply_parts SET state='withdrawn'
                WHERE root=:root AND state IN ('pending','deferred','uncertain')
                AND EXISTS (SELECT 1 FROM channel_receipts WHERE root=:root AND owner=:owner AND account=:account)
                AND NOT EXISTS (SELECT 1 FROM channel_reply_parts p WHERE p.root=:root AND p.state='sending')"""),
                {"root": root, "owner": owner, "account": account})
            return bool(settled.rowcount)

    def recover(self, channel: str) -> None:
        """Startup after the owning runner has shut down. Remote acceptance is unknowable."""
        with self._db.begin() as db:
            db.execute(text("""UPDATE channel_reply_parts SET state='uncertain' WHERE state='sending' AND root IN
                (SELECT root FROM channel_receipts WHERE channel=:channel)"""), {"channel": channel})
            if channel == "wecom":
                db.execute(text("""UPDATE channel_reply_parts SET state='failed'
                    WHERE state IN ('pending','deferred') AND root IN
                    (SELECT root FROM channel_receipts WHERE channel=:channel)"""), {"channel": channel})
            db.execute(text("""UPDATE channel_receipts SET phase='unresolved' WHERE channel=:channel
                AND phase IN ('claimed','submitted','admitted')"""), {"channel": channel})

    def summary(self, owner: str, account: str) -> dict:
        """Safe for AA. No payload, external address, sender, secret, or error string."""
        params = {"owner": owner, "account": account, "cutoff": self._clock() - REPLAY_SECONDS}
        with self._db() as db:
            receipts = {phase: count for phase, count in db.execute(text("""SELECT phase,count(*) FROM channel_receipts
                WHERE owner=:owner AND account=:account AND created>=:cutoff GROUP BY phase"""), params)}
            parts = {state: count for state, count in db.execute(text("""SELECT p.state,count(*) FROM channel_reply_parts p
                JOIN channel_receipts r ON r.root=p.root
                WHERE r.owner=:owner AND r.account=:account AND r.created>=:cutoff GROUP BY p.state"""), params)}
            review = [dict(row) for row in db.execute(text("""SELECT r.root,r.channel,r.session_id
                FROM channel_receipts r WHERE r.owner=:owner AND r.account=:account AND r.created>=:cutoff
                AND EXISTS (SELECT 1 FROM channel_reply_parts p WHERE p.root=r.root AND p.state='uncertain')
                ORDER BY r.created DESC LIMIT 25"""), params).mappings()]
        return {"receipts": receipts, "reply_parts": parts, "review": review}

    def context_catalog(self, owner: str, account: str):
        params = {"owner": owner, "account": account, "cutoff": self._clock() - REPLAY_SECONDS}
        with self._db() as db:
            sources = db.execute(text("""SELECT r.binding, r.channel, r.installation, r.conversation,
                r.topic,r.sender,r.session_id,s.name FROM channel_receipts r JOIN sessions s ON s.id=r.session_id
                WHERE r.owner=:owner AND r.account=:account AND r.direct=1 AND r.created>=:cutoff
                AND r.phase IN ('admitted','concluded') AND s.owner=:owner AND NOT COALESCE(s.archived,0)
                AND r.created=(SELECT MAX(p.created) FROM channel_receipts p WHERE p.binding=r.binding
                    AND p.account=r.account AND p.direct=1 AND p.phase IN ('admitted','concluded'))
                ORDER BY r.created DESC LIMIT 200"""), params).mappings().all()
            tasks = db.execute(text("""SELECT s.id,s.name FROM sessions s
                WHERE s.owner=:owner AND NOT COALESCE(s.archived,0) AND s.workspace_id IS NULL
                AND NOT EXISTS(SELECT 1 FROM channel_receipts r WHERE r.session_id=s.id)
                ORDER BY s.last_accessed DESC LIMIT 200"""), params).mappings().all()
            subscriptions = db.execute(text("""SELECT c.binding,c.task,s.name FROM channel_context_subscriptions c
                JOIN sessions s ON s.id=c.task WHERE c.owner=:owner AND c.account=:account AND s.owner=:owner
                ORDER BY c.created DESC"""), params).mappings().all()
        return [dict(row) for row in sources], [dict(row) for row in tasks], [dict(row) for row in subscriptions]

    def set_subscription(self, owner: str, account: str, task: str, binding: str, source: str | None) -> bool:
        params = {"owner": owner, "account": account, "task": task, "binding": binding,
                  "source": source, "created": self._clock()}
        with self._db() as db:
            self._begin(db)
            if source is None:
                db.execute(text("""DELETE FROM channel_context_subscriptions WHERE
                    owner=:owner AND account=:account AND task=:task AND binding=:binding"""), params)
            else:
                result = db.execute(text("""INSERT INTO channel_context_subscriptions(owner,account,task,source,binding,created)
                    SELECT :owner,:account,:task,:source,:binding,:created
                    WHERE :task<>:source AND (SELECT COUNT(*) FROM channel_context_subscriptions WHERE account=:account)<32
                    AND EXISTS(SELECT 1 FROM sessions s WHERE s.owner=:owner AND s.id=:task
                        AND s.workspace_id IS NULL AND NOT COALESCE(s.archived,0)
                        AND NOT EXISTS (SELECT 1 FROM channel_receipts r WHERE r.session_id=s.id))
                    AND EXISTS(SELECT 1 FROM sessions s WHERE s.owner=:owner AND s.id=:source
                        AND NOT COALESCE(s.archived,0))
                    ON CONFLICT(account,task,binding) DO NOTHING"""), params)
                if not result.rowcount:
                    return False
            db.commit()
            return True

    def read_context(self, owner: str, account: str, task: str):
        with self._db() as db:
            return [dict(row) for row in db.execute(text("""SELECT r.binding,r.channel,r.installation,
                r.conversation,r.topic,r.sender,r.session_id,s.name,substr(m.content,1,4000) AS body
                FROM channel_context_subscriptions c JOIN sessions t ON t.id=c.task
                JOIN sessions s ON s.id=c.source
                JOIN channel_receipts r ON r.binding=c.binding AND r.session_id=c.source
                JOIN chat_messages m ON m.id=r.root AND m.session_id=r.session_id AND m.role='user'
                WHERE c.owner=:owner AND c.account=:account AND c.task=:task AND t.owner=:owner AND s.owner=:owner
                AND NOT COALESCE(t.archived,0) AND NOT COALESCE(s.archived,0) AND t.workspace_id IS NULL
                AND NOT EXISTS(SELECT 1 FROM channel_receipts x WHERE x.session_id=t.id)
                AND r.owner=:owner AND r.account=:account AND r.direct=1 AND r.created>c.created
                AND r.created>=:cutoff AND r.phase IN ('admitted','concluded')
                ORDER BY r.created DESC LIMIT 32"""), {"owner": owner, "account": account, "task": task,
                "cutoff": self._clock() - REPLAY_SECONDS}).mappings()]
