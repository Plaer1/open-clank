import sqlite3
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from core.database import Base, Session as DbSession
from src.openclank.chat_lifecycle import ChatLifecycleError, ChatLifecycleService
from src.openclank.session_deletion import attachment_scope


def _factory(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'chat-lifecycle.db'}")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)


@pytest.mark.parametrize("has_upload", [False, True])
def test_attachment_scope_reads_other_chats_only_for_known_uploads(tmp_path, has_upload):
    database_path = tmp_path / "archive.db"
    upload_id = "a" * 32 + ".png"
    with sqlite3.connect(database_path) as conn:
        conn.executescript("""
            CREATE TABLE conversation_parts (owner TEXT, chat_id TEXT, content TEXT);
            CREATE TABLE conversation_part_assets (owner TEXT, chat_id TEXT, asset_id TEXT, provenance TEXT);
            CREATE TABLE conversation_archive_migration_envelopes (owner TEXT, chat_id TEXT, payload_json TEXT);
        """)
        conn.execute("INSERT INTO conversation_parts VALUES (?, ?, ?)", ("other-account", "chat-a", f"/api/upload/{upload_id}"))
        if has_upload:
            conn.execute("INSERT INTO conversation_part_assets VALUES (?, ?, ?, ?)", ("account", "chat-a", f"upload:{upload_id}", None))

    queries = []

    def connect():
        connection = sqlite3.connect(database_path)
        connection.set_trace_callback(queries.append)
        return connection

    archive = SimpleNamespace(resolve_owner=lambda owner: "account", _connect=connect)
    uploads = SimpleNamespace(
        conversation_attachment_intent=lambda **kwargs: {"candidate_ids": [], "image_ids": []},
        attachment_inventory_status=lambda: {"complete": True},
    )
    factory = _factory(tmp_path)
    with factory() as db:
        candidates, shared, hashes, unknown = attachment_scope(
            db, owner="alice", session_id="chat-a", archive=archive, upload_handler=uploads,
        )

    expected = {upload_id} if has_upload else set()
    assert (candidates, shared, hashes, unknown) == (expected, expected, set(), set())
    assert any("WHERE NOT" in query for query in queries) is has_upload


@pytest.mark.asyncio
async def test_archive_restore_coordinates_projection_owner_and_process_cache(tmp_path, monkeypatch):
    factory = _factory(tmp_path)
    db = factory()
    try:
        db.add(DbSession(
            id="chat-a",
            name="Chat A",
            endpoint_url="http://model.invalid",
            model="model-a",
            owner="alice",
            archived=False,
        ))
        db.commit()
    finally:
        db.close()

    purges = []

    async def purge(supervisor, session_id, *, owner=None):
        purges.append((supervisor, session_id, owner))
        return True

    monkeypatch.setattr("src.openclank.transcript_projection.purge_execution_projection", purge)
    monkeypatch.setattr("src.agent_runs.is_active", lambda _session_id: False)
    cached = SimpleNamespace(archived=False)
    manager = SimpleNamespace(sessions={"chat-a": cached})
    supervisor = object()
    service = ChatLifecycleService(
        session_factory=factory,
        session_manager=manager,
        mimo_supervisor=supervisor,
    )

    await service.set_archived(owner="alice", session_id="chat-a", archived=True)
    assert cached.archived is True
    await service.set_archived(owner="alice", session_id="chat-a", archived=False)
    assert cached.archived is False
    assert purges == [
        (supervisor, "chat-a", "alice"),
        (supervisor, "chat-a", "alice"),
    ]
    db = factory()
    try:
        assert db.query(DbSession.archived).filter(DbSession.id == "chat-a").scalar() is False
    finally:
        db.close()

    with pytest.raises(ChatLifecycleError) as denied:
        await service.set_archived(owner="bob", session_id="chat-a", archived=True)
    assert denied.value.code == "chat_unavailable"


@pytest.mark.asyncio
async def test_active_run_rejects_before_projection_or_database_mutation(tmp_path, monkeypatch):
    factory = _factory(tmp_path)
    db = factory()
    try:
        db.add(DbSession(
            id="chat-active",
            name="Active",
            endpoint_url="http://model.invalid",
            model="model-a",
            owner="alice",
            archived=False,
        ))
        db.commit()
    finally:
        db.close()

    purged = []

    async def purge(*_args, **_kwargs):
        purged.append(True)

    monkeypatch.setattr("src.openclank.transcript_projection.purge_execution_projection", purge)
    monkeypatch.setattr("src.agent_runs.is_active", lambda session_id: session_id == "chat-active")
    service = ChatLifecycleService(session_factory=factory)
    with pytest.raises(ChatLifecycleError) as blocked:
        await service.set_archived(owner="alice", session_id="chat-active", archived=True)
    assert blocked.value.code == "active_run"
    assert purged == []
    db = factory()
    try:
        assert db.query(DbSession.archived).filter(DbSession.id == "chat-active").scalar() is False
    finally:
        db.close()


@pytest.mark.asyncio
async def test_erase_marks_execution_retired_only_after_projection_authority_returns(tmp_path, monkeypatch):
    factory = _factory(tmp_path)
    db = factory()
    try:
        db.add(DbSession(
            id="chat-delete",
            name="Delete",
            endpoint_url="http://model.invalid",
            model="model-a",
            owner="alice",
            archived=False,
        ))
        db.commit()
    finally:
        db.close()
    monkeypatch.setattr("src.agent_runs.is_active", lambda _session_id: False)
    monkeypatch.setattr("src.openclank.conversation_archive.get_conversation_archive", lambda: SimpleNamespace(begin_chat_erasure=lambda **_kwargs: None))
    deleted = []

    class Manager:
        sessions = {"chat-delete": SimpleNamespace(owner="alice", incognito=False)}

        @staticmethod
        def delete_session(session_id, *, retired_execution=False):
            deleted.append((session_id, retired_execution))
            return True

    async def successful_purge(*_args, **_kwargs):
        return False  # Existing authority confirms no native projection is mapped.

    monkeypatch.setattr("src.openclank.transcript_projection.purge_execution_projection", successful_purge)
    service = ChatLifecycleService(session_factory=factory, session_manager=Manager())
    await service.erase(owner="alice", session_id="chat-delete")
    assert deleted == [("chat-delete", True)]

    deleted.clear()

    async def unavailable_purge(*_args, **_kwargs):
        raise RuntimeError("native projection unavailable")

    monkeypatch.setattr("src.openclank.transcript_projection.purge_execution_projection", unavailable_purge)
    with pytest.raises(ChatLifecycleError):
        await service.erase(owner="alice", session_id="chat-delete")
    assert deleted == []
