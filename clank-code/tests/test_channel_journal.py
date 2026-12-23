"""Durability and authorization checks using local SQLite and a fake Host/service."""
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
import asyncio
import sqlite3

import httpx
import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import sessionmaker

from scripts.prepare_channel_journal import prepare
from src.openclank.channels.access import Access
from src.openclank.channels.base import DeliveryDeferred, Inbound, Limits
from src.openclank.channels.bridge import ChannelBridge, _binding, _installation
from src.openclank.channels.journal import ChannelJournal, Source, initialize_connection
from src.openclank.channels.store import ChannelStore
from src.openclank.channels.turn_guard import current_channel_turn


def world(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'app.db'}")

    @event.listens_for(engine, "connect")
    def foreign_keys(connection, _record):
        connection.execute("PRAGMA foreign_keys=ON")

    with engine.begin() as connection:
        connection.exec_driver_sql("""CREATE TABLE sessions (
            id TEXT PRIMARY KEY, owner TEXT, name TEXT, workspace_id TEXT, archived INTEGER, last_accessed REAL
        )""")
        connection.exec_driver_sql("""CREATE TABLE chat_messages (
            id TEXT PRIMARY KEY, session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE, role TEXT, content TEXT
        )""")
        connection.exec_driver_sql("INSERT INTO sessions VALUES ('source','owner','Source',NULL,0,0)")
        connection.exec_driver_sql("INSERT INTO sessions VALUES ('task','owner','Task',NULL,0,0)")
        initialize_connection(connection)

    now = [1000]
    db = sessionmaker(engine)
    return db, now, ChannelJournal(db, clock=lambda: now[0])


def inbound(msg_id, *, body="same words", topic="10"):
    return Inbound("telegram", "conversation", "sender", body, msg_id, True, thread_id=topic)


class Adapter:
    name = "telegram"
    installation = "owner-bot"
    supports_topics = True
    limits = Limits(8, 1024)

    def __init__(self):
        self.sends = []
        self.outcome = None

    async def send_text(self, conversation, topic, body):
        self.sends.append((conversation, topic, body))
        if self.outcome is not None:
            outcome, self.outcome = self.outcome, None
            raise outcome


def source_for(adapter, topic="10"):
    installation = _installation(adapter)
    binding = _binding("account", installation, adapter.name, "conversation", topic)
    return Source("owner", "account", installation, adapter.name, "conversation", topic, "sender", True, binding)


def test_atomic_concurrent_claim_identity_scope_and_restart(tmp_path):
    db, now, journal = world(tmp_path)
    adapter = Adapter()
    key = b"test key"
    src = source_for(adapter)
    with ThreadPoolExecutor(max_workers=8) as pool:
        claimed = list(pool.map(lambda _: journal.claim(src, inbound("ev1"), key), range(12)))
    roots = {root for root, _ in claimed}
    assert len(roots) == 1
    assert [phase for _, phase in claimed].count("new") == 1

    restarted = ChannelJournal(db, clock=lambda: now[0])
    restarted.recover(adapter.name)
    assert restarted.claim(src, inbound("ev1"), key) == (next(iter(roots)), "unresolved")
    assert restarted.claim(src, inbound("ev1", body="edit"), key)[1] == "conflict"
    assert restarted.claim(src, inbound("ev2"), key)[1] == "new"
    assert restarted.claim(source_for(adapter, "20"), inbound("ev1", topic="20"), key)[1] == "new"
    restarted.erase_owner(src.owner, src.account)
    assert restarted.summary(src.owner, src.account)["receipts"] == {}


def test_delivery_survives_restart_and_never_repeats_ambiguous_part(tmp_path):
    db, now, journal = world(tmp_path)
    store = ChannelStore(str(tmp_path / "channels.json"), enc=lambda value: value, dec=lambda value: value)
    store.set_owner("owner")
    store.set_enabled("telegram", True)
    store.allow("telegram", "sender", "sender", True)
    adapter = Adapter()
    src = source_for(adapter)
    store.bind(src.binding, "source")
    store.bind(source_for(adapter, "20").binding, "source")
    calls = []

    async def host(request):
        assert request.url.path == "/api/chat_stream"
        guard = current_channel_turn.get()
        assert guard is not None
        calls.append(guard.root_id)
        session = SimpleNamespace(id="source", owner="owner")
        with db.begin() as tx:
            tx.execute(text("INSERT INTO chat_messages VALUES (:id,'source','user','same words')"), {"id": guard.root_id})
            guard.journal.admit(tx, guard.root_id, guard.source, session.id, guard.root_id)
            final_id = guard.root_id + "_final"
            body = "one two three four"
            tx.execute(text("INSERT INTO chat_messages VALUES (:id,'source','assistant',:body)"), {"id": final_id, "body": body})
            guard.journal.conclude(tx, guard.root_id, session.id, final_id, body, [], guard.limits)
        return httpx.Response(200, text='data: {"delta":"partial"}\n\ndata: [DONE]\n\n')

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(host), base_url="http://test") as client:
            bridge = ChannelBridge(store, Access(store), client, journal=journal, account_id=lambda _: "account")
            adapter.outcome = DeliveryDeferred(4)
            await bridge.handle(adapter, inbound("ev1"))
            assert [body for _, _, body in adapter.sends] == ["one two"]
            await bridge.handle(adapter, inbound("ev1"))
            assert len(calls) == 1
            now[0] += 5
            recovered = ChannelJournal(db, clock=lambda: now[0])
            recovered.recover(adapter.name)
            bridge = ChannelBridge(store, Access(store), client, journal=recovered, account_id=lambda _: "account")
            adapter.outcome = httpx.ReadTimeout("remote outcome unknown")
            await bridge.flush(adapter)
            await bridge.flush(adapter)
            assert [body for _, _, body in adapter.sends] == ["one two", "one two"]
            assert recovered.summary(src.owner, src.account)["reply_parts"] == {"pending": 2, "uncertain": 1}
            await bridge.handle(adapter, inbound("ev2", topic="20"))
            assert len(calls) == 2
            assert {topic for _, topic, _ in adapter.sends} == {"10", "20"}
            assert recovered.withdraw(src.owner, src.account, calls[0])
            await bridge.flush(adapter)
            assert recovered.summary(src.owner, src.account)["reply_parts"] == {"sent": 3, "withdrawn": 3}

    asyncio.run(scenario())


def test_sender_revocation_retires_pending_admission(tmp_path):
    db, _, journal = world(tmp_path)
    src = source_for(Adapter())
    root, _ = journal.claim(src, inbound("ev1"), b"test key")
    assert journal.mark(root, "claimed", "submitted", session="source")
    journal.revoke(src.owner, src.account, src.channel, kind="sender", ident=src.sender)
    with pytest.raises(PermissionError), db.begin() as transaction:
        journal.admit(transaction, root, src, "source", root)
    assert journal.summary(src.owner, src.account)["receipts"] == {"unresolved": 1}


def test_preparation_copies_existing_db_and_leaves_source_untouched(tmp_path):
    source = tmp_path / "original.db"
    prepared = tmp_path / "prepared.db"
    with sqlite3.connect(source) as connection:
        connection.execute("""CREATE TABLE sessions (
            id TEXT PRIMARY KEY, owner TEXT, transcript_revision INTEGER, provider_model_route_id TEXT
        )""")
        connection.execute("CREATE TABLE chat_messages (id TEXT PRIMARY KEY)")
        connection.execute("INSERT INTO sessions VALUES ('original','owner',0,NULL)")
    original_bytes = source.read_bytes()
    prepare(source, prepared)
    assert source.read_bytes() == original_bytes
    with sqlite3.connect(prepared) as connection:
        assert connection.execute("SELECT owner FROM sessions WHERE id='original'").fetchone() == ("owner",)
        assert connection.execute("SELECT count(*) FROM channel_receipts").fetchone() == (0,)
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []


def test_context_has_no_backfill_and_unsubscribe_stops_access(tmp_path):
    db, now, journal = world(tmp_path)
    src = source_for(Adapter())
    assert journal.set_subscription(src.owner, src.account, "task", src.binding, "source")

    def admit(event, created):
        now[0] = created
        root, _ = journal.claim(src, inbound(event), b"test key")
        assert journal.mark(root, "claimed", "submitted", session="source")
        with db.begin() as tx:
            tx.execute(text("INSERT INTO chat_messages VALUES (:id,'source','user','text')"), {"id": root})
            journal.admit(tx, root, src, "source", root)

    admit("before-follow", 990)
    admit("after-follow", 1001)
    assert [row["body"] for row in journal.read_context(src.owner, src.account, "task")] == ["text"]
    assert journal.read_context(src.owner, "replacement-account", "task") == []
    with db.begin() as tx:
        tx.execute(text("UPDATE sessions SET workspace_id='shared' WHERE id='task'"))
    assert journal.read_context(src.owner, src.account, "task") == []
    assert journal.set_subscription(src.owner, src.account, "task", src.binding, None)
    assert journal.read_context(src.owner, src.account, "task") == []
