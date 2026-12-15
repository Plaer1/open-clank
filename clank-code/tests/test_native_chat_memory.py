from types import SimpleNamespace

import pytest

from src.memory import MemoryManager
from src.memory_provider import MemoryRequestRejectedError, NativeMemoryProvider
from src.openclank.native_chat_memory import native_recall_chat, native_recall_store


def test_ordinary_tool_free_shape_and_account_boundaries():
    envelope = {"mode":"chat", "no_memory":False, "memory_read_allowed":True, "allowed_tools":[],
                "_native_recall_requested":True, "_private_personal_context_allowed":True}
    assert native_recall_chat(envelope)
    shared = {**envelope, "provider_grant_id": "loan"}
    assert native_recall_chat(shared, allow_shared=True)
    assert not native_recall_chat({**shared, "allowed_tools": ["ls"]}, allow_shared=True)
    for key, value in (("incognito", True), ("compare_mode", True), ("no_memory", True),
                       ("memory_read_allowed", False), ("_private_personal_context_allowed", False),
                       ("_native_recall_requested", False), ("provider_grant_id","loan"),
                       ("allowed_tools",["manage_memory"]), ("disabled_tools",["recall_memory"]),
                       ("native_files_read", True), ("mode","agent")):
        assert not native_recall_chat({**envelope,key:value})
    assert native_recall_store(SimpleNamespace(memory_provider=object())) is None
    assert native_recall_store(SimpleNamespace(s05_profile=object(),memory_provider=object())) is None


@pytest.mark.asyncio
async def test_explicit_remember_and_scoped_recall_use_real_native_store(tmp_path, monkeypatch):
    from unittest.mock import Mock
    from routes import prefs_routes
    from src import database
    from src.chat_handler import ChatHandler

    manager = MemoryManager(str(tmp_path))
    provider = NativeMemoryProvider(manager)
    monkeypatch.setattr(prefs_routes, 'PREFS_FILE', str(tmp_path/'prefs.json'))
    monkeypatch.setattr(database, 'update_session_last_accessed', lambda _: None)
    handler = ChatHandler.__new__(ChatHandler)
    handler.memory_manager = manager
    handler.chat_processor = SimpleNamespace(memory_provider=provider)
    handler.session_manager = Mock()
    session = SimpleNamespace(id='first-chat',add_message=Mock())
    await provider.remember('Orchard project is reserved for another owner.',owner='someone-else')
    result = await handler.handle_memory_command(session,'remember: The orchard marker is larch.',owner='one')
    assert result == 'Saved to memory: The orchard marker is larch.'
    hits = await provider.recall('orchard marker',owner='one')
    assert [hit.memory.text for hit in hits] == ['The orchard marker is larch.']
    assert not await handler.handle_memory_command(session,'plain discussion',owner='one')
    with pytest.raises(MemoryRequestRejectedError,match='candidate review'):
        await provider.remember('Never curate an unapproved item.',owner='one',capture_mode='review_only')
    assert len(manager.load(owner='one')) == 1


@pytest.mark.asyncio
async def test_live_read_is_scoped_to_source_and_privilege(tmp_path, monkeypatch):
    from core import models
    from routes import prefs_routes
    from src.openclank.account_request_barrier import AccountRequestBarrier
    from src.openclank.foreground_admission import _issue_native_foreground_proof
    from src.openclank.native_chat_memory import recall_for_turn
    from src.openclank.transcript_projection import make_current_input_owner_receipt

    owner, subject, chat, root = 'alice', 'subject', 'chat', 'root'
    priv = {'can_manage_memory':True}
    auth = SimpleNamespace(account_id=lambda name: subject if name == owner else None,
                           username_for_account_id=lambda identity: owner if identity == subject else None,
                           get_privileges=lambda name: priv)
    session = SimpleNamespace(owner=owner,workspace_id='work',incognito=False)
    provider = NativeMemoryProvider(MemoryManager(str(tmp_path)))
    await provider.remember('Quarterly citrus label: orchard.', owner=owner)
    await provider.remember('Quarterly citrus label: wrong account.', owner='other')
    state = SimpleNamespace(memory_provider=provider,auth_manager=auth)
    manager = SimpleNamespace(lifecycle_context=state,get_session=lambda ident:session if ident==chat else None)
    monkeypatch.setattr(models,'get_session_manager_instance',lambda:manager)
    monkeypatch.setattr(prefs_routes,'PREFS_FILE',str(tmp_path/'prefs.json'))
    barrier = AccountRequestBarrier(lambda _:False)
    admission = await barrier.acquire(owner)
    try:
        proof = await _issue_native_foreground_proof(owner=owner,chat_id=chat,context=(subject,auth,barrier,admission),
            envelope={'root_operation_id':root,'_private_original_credential_current':lambda:True,
                      '_host_current_input_owner':make_current_input_owner_receipt(owner,subject,chat,root)})
        args = dict(proof=proof,owner=owner,chat=chat,root=root,query='quarterly citrus label',workspace='work')
        result = await recall_for_turn(**args)
        assert result.current() and 'orchard' in result.text and 'wrong account' not in result.text
        priv['can_manage_memory']=False
        assert not result.current()
        with pytest.raises(ValueError,match='authority changed'):
            await recall_for_turn(**args)
        priv['can_manage_memory']=True
        session.workspace_id=None
        assert not result.current()
        session.workspace_id='work'
        state.s05_profile=object()
        assert not result.current()
    finally:
        await barrier.release(admission)
    assert not result.current()


@pytest.mark.asyncio
async def test_guarded_recall_rechecks_canonical_source_and_selected_revision(monkeypatch, tmp_path):
    from unittest.mock import AsyncMock

    from sqlalchemy import create_engine, text
    from sqlalchemy.orm import sessionmaker

    from core import database
    from src import memery_external_sources
    from src.memory_provider import MemoryRevisionRef, RecallInvocation
    from src.openclank import conversation_archive, host_source_schema, memery_preferences
    from src.openclank.chat_source_bridge import HostOriginAdmission, digest, enqueue_new
    from src.openclank.native_chat_memory import guarded_recall_for_turn

    host = tmp_path / "host.sqlite"
    engine = create_engine(f"sqlite:///{host}")
    with engine.begin() as db:
        db.execute(text("CREATE TABLE sessions(id TEXT PRIMARY KEY, owner TEXT, workspace_id TEXT)"))
        db.execute(text("CREATE TABLE chat_messages(id TEXT PRIMARY KEY, session_id TEXT, role TEXT, "
                        "content TEXT, timestamp TEXT)"))
        db.execute(text("INSERT INTO sessions VALUES ('chat', 'alice', 'work')"))
        db.execute(text("INSERT INTO chat_messages VALUES ('root','chat','user','orchard apple','2026-01-01')"))
    host_source_schema.convert(str(host))
    host_source_schema.upgrade_origin_producer(str(host))
    factory = sessionmaker(bind=engine)
    archive = SimpleNamespace(resolve_owner=lambda owner: "account" if owner == "alice" else None)
    with factory() as db:
        enqueue_new(
            db, archive=archive, owner="account", chat_id="chat", message_id="root", body="orchard apple",
            origin=HostOriginAdmission(
                "account", "chat", "root", '{"incognito":false,"noMemory":false,"compareMode":false}', "a" * 64, True,
            ),
        )
        db.commit()
    monkeypatch.setattr(database, "SessionLocal", factory)
    monkeypatch.setattr(conversation_archive, "get_conversation_archive", lambda: archive)
    monkeypatch.setattr(memery_external_sources, "resolve_owned_workspace",
                        lambda *args, **kwargs: SimpleNamespace(workspace=SimpleNamespace(id="work")))
    receipts = []
    verify_origin = memery_external_sources.CurrentHostUserSource.verify_feedback_origin

    def verify(self, ref):
        receipts.append(ref)
        return verify_origin(self, ref)

    monkeypatch.setattr(memery_external_sources.CurrentHostUserSource, "verify_feedback_origin", verify)
    monkeypatch.setattr(memery_preferences, "owner_preferences", lambda _: {
        "memery_prompt_recall_enabled": True, "memery_prompt_recall_limit": 3, "memery_prompt_recall_chars": 1200,
    })
    selected = MemoryRevisionRef("alice", "personal", None, "block-1", 4, "a" * 64)
    foreign = MemoryRevisionRef("bob", "personal", None, "block-2", 4, "b" * 64)
    provider = SimpleNamespace(
        _guarded_preparation=None, _workspace_id="personal", _scope=lambda name: SimpleNamespace(owner=name),
        _s07_bounded_candidates=AsyncMock(return_value=({"results": [
            {"record": {"id": "memory-1", "content": "orchard apple is ripe"}},
            {"record": {"id": "memory-2", "content": "orchard apple is another owner's"}},
        ]}, (selected, foreign))),
        _rank_s07_selected=AsyncMock(side_effect=lambda selection, *args, **kwargs: selection),
        _s07_revalidate_candidates=AsyncMock(return_value=True),
    )
    auth = SimpleNamespace(
        account_id=lambda owner: "account" if owner == "alice" else None,
        get_privileges=lambda _: {"can_manage_memory": True},
    )
    attempt = SimpleNamespace(
        owner="alice", chat="chat", root="root", current=lambda: True,
        proof=SimpleNamespace(_auth=auth, account_id="account"),
        lane=SimpleNamespace(provider=provider, state=SimpleNamespace(auth_manager=auth)),
        fence=SimpleNamespace(binding=SimpleNamespace(
            source_account_id="account", memory_owner="alice", memory_workspace="personal",
        )),
    )
    invocation = RecallInvocation("ses_exact", "root", "main", 7, "root", "attempt")
    result = await guarded_recall_for_turn(attempt=attempt, invocation=invocation, workspace="work")
    assert "is ripe" in result.text and "another owner" not in result.text
    assert receipts[-1].message_id == "root" and receipts[-1].content_hash == digest("orchard apple")
    assert provider._s07_bounded_candidates.await_args.kwargs["query"] == "orchard apple"
    assert provider._s07_revalidate_candidates.await_args.kwargs["selected"] == (("memory-1", selected),)
    assert provider._s07_revalidate_candidates.await_args.kwargs["invocation"] is invocation
    assert await result.confirm()
    provider._s07_revalidate_candidates.return_value = False
    assert not await result.confirm()
    skipped = await guarded_recall_for_turn(attempt=attempt, invocation=invocation, workspace="work")
    assert skipped.text == "" and skipped.confirm is None and skipped.publish is None
    provider._s07_revalidate_candidates.return_value = True
    with engine.begin() as db:
        db.execute(text("UPDATE host_source_delivery_intent SET origin_state = 'vetoed'"))
    assert not await result.confirm()
    with engine.begin() as db:
        db.execute(text("UPDATE chat_messages SET source_body_revision = 2"))
    with pytest.raises(ValueError, match="source unavailable"):
        await guarded_recall_for_turn(attempt=attempt, invocation=invocation, workspace="work")


@pytest.mark.asyncio
async def test_context_publication_binds_receipt_and_rechecks_authority():
    from unittest.mock import AsyncMock

    from src.memery_external_sources import SourceRef
    from src.memery_provider import _HostContextAdmittedObservation, _HostObservationProjection
    from src.memory_provider import MemoryRevisionRef, RecallInvocation
    from src.openclank.memory_context_admission import S07ContextEvidence, publish_s07_context

    source = SourceRef(1, "host_user_body", "acct-a", "chat", "main", "root", "body", 1, "a" * 64, "work", None)
    target = SimpleNamespace(memory_owner="alice", memory_workspace="personal")
    ref = MemoryRevisionRef("alice", "personal", None, "block", 4, "b" * 64)
    invocation = RecallInvocation("ses_exact", "root", "main", 7, "root", "attempt")
    evidence = S07ContextEvidence("alice", "acct-a", source, target, invocation, (("memory", ref),))
    projection = _HostObservationProjection("alice", "personal", "origin", source, "alice", "c" * 64, "d" * 64)
    provider = SimpleNamespace(
        _host_append_found=AsyncMock(return_value={"event_id": "cs_s06found_" + "e" * 64}),
        _host_source_refs=lambda **kwargs: ([projection], None),
        _host_append_context_admitted=AsyncMock(),
    )
    receipt = {"contextPartID": "part", "attestationID": "attest", "textSHA256": "f" * 64,
               "dispatchID": "dispatch", "bodySHA256": "a" * 64}
    args = dict(provider=provider, authority=object(), evidence=evidence, receipt=receipt)
    assert not await publish_s07_context(**args, current=AsyncMock(side_effect=[True, False]))
    provider._host_append_context_admitted.assert_not_awaited()
    assert await publish_s07_context(**args, current=AsyncMock(return_value=True))
    provider._host_append_context_admitted.assert_awaited_once_with(_HostContextAdmittedObservation(
        projection, "cs_s06found_" + "e" * 64, "part", "attest", "f" * 64, "dispatch", "a" * 64,
    ))
