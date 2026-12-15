import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace

from fastapi import HTTPException
import httpx
import pytest

from src.openclank.mapped_chat_workers import mapped_chat_workers


@pytest.mark.asyncio
async def test_worker_only_stop_scopes_pending_nested_entries_and_preserves_new_root():
    def actor(name, **changes):
        return dict({"actorID":name, "sessionID":"inner" if name == "nested" else "root",
                     "state":"active", "stableChatID":"chat", "rootSessionID":"root",
                     "rootOperationID":"original", "executionRevision":3, "holderID":"holder",
                     "owner":"alice","ownerAccountID":"account"}, **changes)
    entries = {name:actor(name) for name in ("direct","main")}
    entries.update(foreign=actor("foreign", stableChatID="other"), retired=actor("retired", state="finished"))
    bridge = SimpleNamespace(_owner="alice", _stopped_chat_roots=set(), _managed_execution_lock=asyncio.Lock(), _managed_actor_executions=entries,
                             _managed_provider_generation="holder", mapped_sessions=lambda owner:{"chat":"root"},
                             mapped_session_workspace=lambda chat:"/workspace")
    paths = []
    def rpc(req):
        assert req.url.params["directory"] == "/workspace"
        assert req.read() == b'{"executionRevision":3}'
        paths.append(req.url.path)
        entries["nested"] = actor("nested")
        entries["replacement"] = actor("replacement", rootOperationID="future")
        return httpx.Response(200,json={"stopped":True})
    @asynccontextmanager
    async def client(timeout):
        async with httpx.AsyncClient(transport=httpx.MockTransport(rpc),base_url="http://engine") as session:
            yield session
    worker = SimpleNamespace(_proc=object(), _bridge=bridge,is_alive=lambda:True,internal_http_client=client)
    pool = SimpleNamespace(worker_for_owner=lambda owner:worker)
    supervisor = SimpleNamespace(backend_name="acp",owner_lifecycle_pool=lambda:pool)
    auth = SimpleNamespace(account_id=lambda owner:"account",username_for_account_id=lambda account:"alice")
    req = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(auth_manager=auth,mimo_supervisor=supervisor)))
    direct = entries.pop("direct")
    assert await mapped_chat_workers(req,"chat","alice",stop=True,root_operation_id="pending") == 0
    assert bridge._stopped_chat_roots == {("holder","chat","pending")}
    entries["direct"] = direct
    assert await mapped_chat_workers(req,"chat","alice") == 1
    assert not paths
    assert await mapped_chat_workers(req,"chat","alice",stop=True) == 2
    assert paths == ["/session/root/actors/direct/stop", "/session/inner/actors/nested/stop"]
    with pytest.raises(HTTPException) as exc:
        await mapped_chat_workers(req,"chat","alice",stop=True,current=lambda:False)
    assert exc.value.status_code == 409
    bridge._managed_provider_generation = None
    assert await mapped_chat_workers(req,"chat","alice") == 0

@pytest.mark.asyncio
async def test_stop_lands_while_the_first_worker_resolves_ancestry():
    from src.openclank.acp_bridge import ACPBridge, _TurnState

    bridge = ACPBridge.__new__(ACPBridge)
    bridge._owner = "alice"
    bridge._managed_execution_lock = asyncio.Lock()
    bridge._stopped_chat_roots = set()
    bridge._managed_actor_turns = {}
    bridge._managed_actor_executions = {}
    bridge._managed_finished_turns = {}
    bridge._prepared_managed_handoffs = {}
    root = _TurnState()
    root.root_operation_id = "operation"
    bridge._turns = {"session": root}
    bridge._session_context = {"session": {"root_operation_id": "operation"}}
    started, release = asyncio.Event(), asyncio.Event()

    async def resolve(session, operation, actor, revision):
        started.set()
        await release.wait()
        return dict(sessionID=session, rootOperationID=operation, actorID=actor,
                    holderID="holder", stableChatID="chat", executionRevision=revision,
                    rootSessionID=session, lineage=[], parentActorID=None, owner="alice", authorityWorkspaceID="")
    bridge.resolve_managed_actor_execution = resolve
    params = dict(sessionID="session", rootOperationID="operation", actorID="peer",
                  executionRevision=1, innerTurnID="turn")
    work = asyncio.create_task(bridge._start_with_owner_admission(params, None, None, None, None))
    await asyncio.wait_for(started.wait(), timeout=2)
    async with bridge._managed_execution_lock:
        bridge._stopped_chat_roots.add(("holder", "chat", "operation"))
    release.set()
    with pytest.raises(ValueError, match="chat operation was stopped"):
        await work
    assert not bridge._managed_actor_executions
