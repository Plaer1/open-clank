"""Two permission consumers, one public ACP handler and one isolated ledger.

The authenticated identity and turn projection are fixtures. No provider runs.
The consumer appends a single marker to a disposable file on approval.
"""
import asyncio
import json
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI

from routes import chat_routes
from src import permission_mode
from src.openclank import operation_approvals, transcript_projection
from src.openclank.acp_bridge import PermissionHandler
from src.openclank.permission_grants import GrantStore


@pytest.fixture
def host(tmp_path, monkeypatch):
    db = tmp_path / "policy.db"
    auth = tmp_path / "auth.json"
    auth.write_text(json.dumps({"users": {"tester": {"account_id": "tester-id", "is_admin": True}}}))
    monkeypatch.setattr(operation_approvals, "_authority_paths", lambda: (str(db), str(auth)))
    store = GrantStore(str(db))
    repo = store.repository
    contexts, projections = {}, {}
    for chat in ("first", "second"):
        folder = tmp_path / chat
        folder.mkdir()
        location = repo.create_location(actor_subject_id="tester-id", path=str(folder),
                                        kind="directory", capabilities=("read", "write"))
        workspace = repo.create_workspace(actor_subject_id="tester-id", owner_subject_id="tester-id",
                                          location_id=location.id, name=chat)
        contexts[chat] = dict(owner="tester", odysseus_session_id=chat, is_admin=True,
                              workspace=str(folder), authority_workspace_id=workspace.id)
        projections[chat] = dict(mimo_session_id=chat, active_turn_id="turn", transcript_revision=1)

    monkeypatch.setattr(transcript_projection, "get_projection", lambda chat, owner: projections[chat])
    monkeypatch.setattr(permission_mode, "_load_review", lambda owner: ({"profile": "legacy", "overrides": {}}, "ask"))
    monkeypatch.setattr(chat_routes, "effective_user", lambda request: "tester")
    monkeypatch.setattr(chat_routes, "_verify_session_owner", lambda request, session_id: "tester")
    monkeypatch.setattr(chat_routes, "FilePolicyRepository", lambda: repo)
    handler = PermissionHandler(grant_store=store)
    handler.set_context_resolver(contexts.get)
    app = FastAPI()
    app.state.auth_manager = operation_approvals.ReadOnlyAuthSnapshot(str(auth))
    app.state.mimo_supervisor = SimpleNamespace(
        permission_handler_for=lambda owner, **kw: handler, grant_store_for=lambda owner: store)
    app.include_router(chat_routes.setup_chat_routes(None, None, None, None, None, None))
    return SimpleNamespace(app=app, handler=handler, store=store, root=tmp_path,
                           contexts=contexts, projections=projections)


async def request_edit(host, chat):
    target = host.root / chat / "sample.txt"
    surfaced = asyncio.Queue()
    host.handler.on_request(surfaced.put)

    async def consumer():
        response = await host.handler.handle({
            "sessionId": chat, "options": ["once", "always", "reject"],
            "toolCall": {"toolCallId": chat, "title": "edit", "rawInput": {"filepath": str(target)}},
        })
        if response["outcome"]["optionId"] == "once":
            with target.open("a", encoding="utf-8") as stream:
                stream.write("approved\n")

    task = asyncio.create_task(consumer())
    request = await asyncio.wait_for(surfaced.get(), timeout=5)
    return request.request_id, task, target


async def answer(client, chat, request, choice):
    return await client.post(f"/api/session/{chat}/permission",
                             data={"request_id": request, "option_id": choice})


@pytest.mark.parametrize("scenario", ["once", "reject", "cancel", "stale"])
def test_single_decision(host, scenario):
    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=host.app), base_url="http://test") as client:
            request, task, target = await request_edit(host, "first")
            assert (await answer(client, "second", request, "once")).status_code == 409
            if scenario in ("once", "reject"):
                response = await answer(client, "first", request, scenario)
                assert response.json() == {"ok": True}
            else:
                if scenario == "stale":
                    host.projections["first"]["transcript_revision"] += 1
                    assert (await answer(client, "first", request, "workspace")).status_code == 409
                task.cancel()
            assert (await answer(client, "first", request, "workspace")).status_code == 409
            if scenario in ("cancel", "stale"):
                with pytest.raises(asyncio.CancelledError):
                    await task
            else:
                await asyncio.wait_for(task, timeout=5)
            assert not host.handler.pending_requests
            assert (await answer(client, "first", request, "once")).status_code == 409
            assert host.store.list_records(owner="tester") == []
            assert (target.read_text() if target.exists() else "") == ("approved\n" if scenario == "once" else "")

    asyncio.run(run())


def test_workspace_reset_preserves_unrelated_pending_and_grant(host):
    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=host.app), base_url="http://test") as client:
            first, pending, target = await request_edit(host, "first")
            second, other, sample = await request_edit(host, "second")

            async def reset():
                return await client.post("/api/mimo/permission-grants/reset", json={
                    "scope": "workspace", "workspace_id": host.contexts["first"]["authority_workspace_id"]})

            assert (await reset()).json()["pending_rejected"] == 1
            await asyncio.wait_for(pending, timeout=5)
            assert not target.exists()
            assert (await answer(client, "first", first, "workspace")).status_code == 409
            assert not other.done()
            assert (await answer(client, "second", second, "workspace")).status_code == 200
            await asyncio.wait_for(other, timeout=5)
            assert sample.read_text() == "approved\n"
            assert (await reset()).json()["revoked"] == 0
            grants = host.store.list_records(owner="tester")
            assert [g["workspace_id"] for g in grants] == [host.contexts["second"]["authority_workspace_id"]]
            url = f"/api/mimo/permission-grants/{grants[0]['id']}"
            assert (await client.delete(url)).status_code == 200
            assert (await client.delete(url)).status_code == 404
            assert (await answer(client, "second", second, "workspace")).status_code == 409
            assert host.store.list_records(owner="tester") == []
            assert sample.read_text() == "approved\n"

    asyncio.run(run())


@pytest.mark.parametrize("choice", ["chat", "workspace", "always"])
@pytest.mark.parametrize("persist", [True, False])
def test_receipt_requires_confirmed_storage(host, choice, persist, monkeypatch):
    if not persist:
        monkeypatch.setattr(operation_approvals, "record_operation_approval", lambda **kw: False)

    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=host.app), base_url="http://test") as client:
            request, task, target = await request_edit(host, "first")
            wrong = await answer(client, "second", request, choice)
            assert wrong.status_code == 409
            responses = await asyncio.gather(*(answer(client, "first", request, choice) for _ in range(2)))
            assert sorted(r.status_code for r in responses) == ([200, 409] if persist else [409, 409])
            assert [r.json() for r in responses if r.status_code == 200] == (
                [{"ok": True, "remembered_scope": choice}] if persist else [])
            assert all("remembered_scope" not in r.json() for r in responses if r.status_code != 200)
            records = host.store.list_records(owner="tester")
            assert len(records) == int(persist)
            if persist:
                expected_workspace = host.contexts["first"]["authority_workspace_id"] if choice in ("chat", "workspace") else ""
                assert records[0]["workspace_id"] == expected_workspace
                assert records[0]["session_id"] == ("first" if choice == "chat" else "")
            await asyncio.wait_for(task, timeout=5)
            assert (target.read_text() if target.exists() else "") == ("approved\n" if persist else "")
            assert not host.handler.pending_requests

    asyncio.run(run())


def test_explicit_wait_deadline_rejects_late_grant(host, monkeypatch):
    from src.openclank.acp_bridge import PermissionRequest

    wait = PermissionRequest.wait
    monkeypatch.setattr(PermissionRequest, "wait", lambda req: wait(req, timeout=0.05))

    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=host.app), base_url="http://test") as client:
            request, task, target = await request_edit(host, "first")
            await asyncio.wait_for(task, timeout=5)
            assert not host.handler.pending_requests
            assert (await answer(client, "first", request, "always")).status_code == 409
            assert not target.exists()
            assert not host.store.list_records(owner="tester")

    asyncio.run(run())


@pytest.mark.parametrize("choice", ["chat", "workspace", "always"])
def test_saved_scope_after_reopen_and_revoke(host, choice):
    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=host.app), base_url="http://test") as client:
            request, task, target = await request_edit(host, "first")
            result = await answer(client, "first", request, choice)
            assert result.json() == {"ok": True, "remembered_scope": choice}
            await asyncio.wait_for(task, timeout=5)
            store = GrantStore(str(host.root / "policy.db"))
            scope = dict(owner="tester", session_id="first",
                         workspace_id=host.contexts["first"]["authority_workspace_id"])
            child = target.parent / "sub" / "case.txt"
            child.parent.mkdir()
            child.touch()

            grant, = store.list_records(owner="tester")
            assert grant["pattern"] == str(target)
            scope["resource"] = grant["resource"]

            def matches(path=target, **overrides):
                return store.match("edit", filepath=str(path), **{**scope, **overrides})

            assert matches()
            assert not matches(child)
            assert not matches(resource="")
            assert not matches(host.root / "second" / "case.txt")
            assert not matches(host.root / "first-other" / "case.txt")
            assert not matches(owner="foreign")
            assert not store.match("read", filepath=str(target), **scope)
            assert matches(session_id="another") == (choice != "chat")
            if choice != "always":
                assert not matches(workspace_id=host.contexts["second"]["authority_workspace_id"])
                assert not matches(workspace_id="")

            handler = PermissionHandler(grant_store=store)
            handler.set_context_resolver(host.contexts.get)
            surfaced = []

            async def deny_new_request(req):
                surfaced.append(req.request_id)
                assert req.resolve("reject")

            handler.on_request(deny_new_request)
            params = {"sessionId": "first", "options": ["once", "always", "reject"],
                      "toolCall": {"toolCallId": "next", "title": "edit", "rawInput": {"filepath": str(target)}}}
            assert (await handler.handle(params))["outcome"]["optionId"] == "once"
            assert not surfaced
            assert not store.revoke(grant["id"], owner="foreign")
            assert matches()
            assert (await client.delete(f"/api/mimo/permission-grants/{grant['id']}")).status_code == 200
            assert not matches()
            assert (await handler.handle(params))["outcome"]["optionId"] == "reject"
            assert len(surfaced) == 1
            assert not handler.pending_requests

    asyncio.run(run())

@pytest.mark.parametrize("changed", ["owner", "account_id", "authority_workspace_id", "stop"])
def test_change_after_claim_rejects_before_save(host, changed, monkeypatch):
    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=host.app), base_url="http://test") as client:
            request, task, target = await request_edit(host, "first")
            resolve = host.handler.resolve_for

            def claim(*args, **kwargs):
                assert resolve(*args, **kwargs)
                if changed == "stop":
                    assert host.handler.reject_scope(session_id="first") == 1
                else:
                    host.contexts["first"][changed] = "foreign"
                return True

            monkeypatch.setattr(host.handler, "resolve_for", claim)
            assert (await answer(client, "first", request, "workspace")).status_code == 409
            await asyncio.wait_for(task, timeout=5)
            assert not target.exists()
            assert not host.store.list_records(owner="tester")
            assert not host.handler.pending_requests

    asyncio.run(run())
