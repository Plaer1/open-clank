"""C1 — permission ask UX: durable grants + no-timeout prompt flow.

Managed host consent is separate from the engine's single-use decision.
New file approval cards describe a specific target. Legacy subtree grants
are covered independently by the grant-store tests.
"""

import asyncio
import concurrent.futures
import json
import inspect
import sqlite3
from types import SimpleNamespace

import pytest

from src.openclank.file_policy import FilePolicyError
from src.openclank.permission_grants import GrantStore, derive_pattern, grant_scope_for_lifetime
from src.openclank.acp_bridge import PermissionHandler, PermissionRequest


def _params(title="external_directory", raw_input=None, session_id="mimo_sess_1"):
    return {
        "sessionId": session_id,
        "toolCall": {"toolCallId": "tc1", "title": title, "rawInput": raw_input or {}},
        "options": [
            {"optionId": "once", "kind": "allow_once", "name": "Allow once"},
            {"optionId": "always", "kind": "allow_always", "name": "Always allow"},
            {"optionId": "reject", "kind": "reject_once", "name": "Reject"},
        ],
    }


def _route_handler(router, path, method):
    return next(
        route.endpoint
        for route in router.routes
        if getattr(route, "path", "") == path
        and method in getattr(route, "methods", set())
    )


# ── GrantStore ──


@pytest.fixture
def grants(tmp_path, monkeypatch):
    auth = tmp_path / "auth.json"
    auth.write_text(json.dumps({"users": {name: {"account_id": name + "-id"} for name in ("alice", "bob")}}))
    monkeypatch.setenv("OPEN_CLANK_AUTHORITY_AUTH_PATH", str(auth))
    store = GrantStore(str(tmp_path / "app.db"))
    root = tmp_path / "files"
    project = root / "proj"
    project.mkdir(parents=True)
    location = store.repository.create_location(actor_subject_id="admin-id", path=str(root),
                                                kind="directory", capabilities=("read", "write"))
    ws = store.repository.create_workspace(actor_subject_id="alice-id", owner_subject_id="alice-id",
                                           location_id=location.id, name="Project")
    return store, str(project), ws.id


def test_grant_subtree_match_respects_dir_boundaries(grants):
    store, path, _ = grants
    store.add("read", path, owner="alice")
    for suffix in ("", "/sub/f.txt"):
        assert store.match("read", filepath=path + suffix, owner="alice")
    for suffix in ("other/f.txt", "/../other/f.txt"):
        assert not store.match("read", filepath=path + suffix, owner="alice")


def test_grants_are_type_scoped(grants):
    store, path, _ = grants
    store.add("read", path, owner="alice")
    assert not store.match("edit", filepath=path + "/f.txt", owner="alice")
    with pytest.raises(ValueError):
        store.add("read", path)


def test_wildcard_requires_bound_authority(grants):
    store, path, workspace = grants
    with pytest.raises(ValueError):
        store.add("bash", "*", owner="alice")
    store.add("edit", "*", owner="alice", workspace_id=workspace)
    assert store.match("edit", filepath=path, owner="alice", workspace_id=workspace)
    assert not store.match("edit", filepath="/anything", owner="alice", workspace_id=workspace)
    assert not store.match("read", filepath=path, owner="alice", workspace_id=workspace)


def test_grants_persist_across_reopen(grants, tmp_path):
    store, path, _ = grants
    store.add("read", path, owner="alice")
    assert GrantStore(str(tmp_path / "app.db")).match("read", filepath=path + "/a", owner="alice")


def test_duplicate_add_is_idempotent(grants):
    store, path, _ = grants
    for _ in range(2):
        store.add("read", path, owner="alice")
    assert len(store.list(owner="alice")) == 1


def test_derive_pattern():
    assert derive_pattern({"filepath": "/tmp/x/a/b.txt"}) == "/tmp/x/a"
    assert derive_pattern({"command": "ls"}) == "*"
    assert derive_pattern(None) == "*"


def test_grant_lifetime_dimensions_are_not_ambiguous():
    assert grant_scope_for_lifetime(
        "chat",
        session_id="chat-1",
        workspace="/work",
        workspace_id="workspace-a",
    ) == ("chat-1", "", "workspace-a")
    assert grant_scope_for_lifetime("chat", workspace="/work") == ("", "", "")
    assert grant_scope_for_lifetime(
        "workspace",
        session_id="chat-1",
        workspace="/work",
        workspace_id="workspace-a",
    ) == ("", "", "workspace-a")
    assert grant_scope_for_lifetime(
        "workspace", workspace="/work"
    ) == ("", "", "")
    assert grant_scope_for_lifetime(
        "always", session_id="chat-1", workspace="/work"
    ) == ("", "", "")


def test_stable_workspace_grants_do_not_follow_paths(grants):
    store, path, workspace = grants
    store.add("edit", "*", owner="alice", workspace_id=workspace)
    assert store.match("edit", owner="alice", workspace=path, workspace_id=workspace)
    assert not store.match("edit", owner="alice", workspace=path, workspace_id="workspace-b")
    assert not store.match("edit", owner="alice", workspace=path)


def test_stable_caller_does_not_inherit_legacy_path_grant(grants):
    store, path, workspace = grants
    with pytest.raises(ValueError, match="immutable"):
        store.add("edit", "*", owner="alice", workspace=path)
    assert not store.match("edit", owner="alice", workspace=path, workspace_id=workspace)


def test_old_grant_schema_is_refused_without_migration(tmp_path):
    db = tmp_path / "app.db"
    with sqlite3.connect(db) as connection:
        connection.executescript(
            """
            CREATE TABLE permission_grants (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner TEXT NOT NULL DEFAULT '',
                session_id TEXT NOT NULL DEFAULT '',
                permission_type TEXT NOT NULL,
                pattern TEXT NOT NULL,
                workspace TEXT NOT NULL DEFAULT '',
                resource TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                expires_at TEXT,
                revoked_at TEXT,
                UNIQUE(owner,session_id,permission_type,pattern,workspace,resource)
            );
            INSERT INTO permission_grants
                (id,owner,session_id,permission_type,pattern,workspace,resource,revoked_at)
            VALUES
                (1,'alice','','edit','*','/workspace','',NULL),
                (2,'alice','chat-1','edit','*','/workspace','',NULL),
                (3,'alice','','edit','*','','',NULL),
                (4,'alice','','edit','*','/revoked','','2026-01-01');
            """
        )
    before = db.read_bytes()
    for _ in range(2):
        with pytest.raises(FilePolicyError, match="does not match this release"):
            GrantStore(str(db))
    assert db.read_bytes() == before


def test_dual_workspace_dimensions_are_rejected(tmp_path):
    store = GrantStore(str(tmp_path / "app.db"))
    with pytest.raises(ValueError):
        store.add(
            "edit",
            "*",
            owner="alice",
            workspace="/work",
            workspace_id="workspace-a",
        )


def test_concurrent_schema_initialization_is_serialized(tmp_path):
    db = str(tmp_path / "app.db")
    with sqlite3.connect(db) as connection:
        connection.executescript(
            """
            CREATE TABLE permission_grants (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner TEXT NOT NULL DEFAULT '',
                session_id TEXT NOT NULL DEFAULT '',
                permission_type TEXT NOT NULL,
                pattern TEXT NOT NULL,
                workspace TEXT NOT NULL DEFAULT '',
                resource TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                expires_at TEXT,
                revoked_at TEXT,
                UNIQUE(owner,session_id,permission_type,pattern,workspace,resource)
            );
            INSERT INTO permission_grants
                (owner,session_id,permission_type,pattern,workspace)
            VALUES ('alice','chat-a','edit','*','/work');
            """
        )
    def open_old(_):
        with pytest.raises(FilePolicyError, match="does not match this release"):
            GrantStore(db)

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as executor:
        list(executor.map(open_old, range(24)))
        fresh = str(tmp_path / "current.db")
        stores = list(executor.map(lambda _: GrantStore(fresh), range(24)))
    assert all(store.list(owner="alice") == [] for store in stores)
    with sqlite3.connect(db) as connection:
        assert connection.execute("SELECT session_id FROM permission_grants").fetchall() == [("chat-a",)]


async def test_reset_scope_rejects_pending_requests():
    handler = PermissionHandler()
    chat_request = PermissionRequest("chat", {}, {}, [], "edit", odysseus_session_id="s1", workspace="/work")
    other_request = PermissionRequest("other", {}, {}, [], "edit", odysseus_session_id="s2", workspace="/work")
    handler.pending_requests.update({"chat": chat_request, "other": other_request})

    assert handler.reject_scope(session_id="s1") == 1
    assert chat_request._future.result() == "reject"
    assert not other_request._future.done()
    assert handler.reject_scope(workspace="/work") == 1
    assert other_request._future.result() == "reject"

    first = PermissionRequest("first", {}, {}, [], "edit", odysseus_session_id="s3", workspace="/a")
    second = PermissionRequest("second", {}, {}, [], "edit", odysseus_session_id="s4", workspace="/b")
    handler.pending_requests.update({"first": first, "second": second})
    assert handler.reject_scope(all_pending=True) == 2
    assert first._future.result() == second._future.result() == "reject"

    stable = PermissionRequest(
        "stable",
        {},
        {},
        [],
        "edit",
        odysseus_session_id="s5",
        workspace="/same",
        authority_workspace_id="workspace-a",
    )
    other_stable = PermissionRequest(
        "other-stable",
        {},
        {},
        [],
        "edit",
        odysseus_session_id="s6",
        workspace="/same",
        authority_workspace_id="workspace-b",
    )
    handler.pending_requests.update(
        {"stable": stable, "other-stable": other_stable}
    )
    assert handler.reject_scope(authority_workspace_id="workspace-a") == 1
    assert stable._future.result() == "reject"
    assert not other_stable._future.done()


async def test_workspace_reset_uses_owned_stable_id_and_all_pending_domains(
    monkeypatch,
):
    import routes.chat_routes as chat_routes
    import src.agent_tools.filesystem_tools as file_tools
    import src.shell_policy as shell_policy

    revoked = []
    rejected = []

    class Store:
        def revoke_scope(self, **scope):
            revoked.append(scope)
            return 2

    class Handler:
        def reject_scope(self, **scope):
            rejected.append(("acp", scope))
            return 1

    class Supervisor:
        def grant_store_for(self, _owner):
            return Store()

        def permission_handler_for(self, _owner):
            return Handler()

    class Repository:
        def get_workspace(self, workspace_id):
            assert workspace_id == "workspace-a"
            return SimpleNamespace(
                id=workspace_id,
                owner_subject_id="account-alice",
                location_id="location-a",
                relative_folder="nested",
                archived=True,
            )

        def get_location(self, location_id):
            assert location_id == "location-a"
            return SimpleNamespace(canonical_path="/host")

    class Request:
        app = SimpleNamespace(state=SimpleNamespace(
            auth_manager=SimpleNamespace(
                account_id=lambda owner: "account-alice" if owner == "alice" else None
            ),
            mimo_supervisor=Supervisor(),
        ))

        async def json(self):
            return {"scope": "workspace", "workspace_id": "workspace-a"}

    monkeypatch.setattr(chat_routes, "effective_user", lambda _request: "alice")
    monkeypatch.setattr(chat_routes, "FilePolicyRepository", Repository)
    monkeypatch.setattr(
        file_tools,
        "reject_file_approval_scope",
        lambda **scope: rejected.append(("file", scope)) or 3,
    )
    monkeypatch.setattr(
        shell_policy,
        "reject_shell_approval_scope",
        lambda **scope: rejected.append(("shell", scope)) or 4,
    )
    router = chat_routes.setup_chat_routes(
        None, None, None, None, None, None
    )
    endpoint = _route_handler(
        router, "/api/mimo/permission-grants/reset", "POST"
    )
    result = await endpoint(Request())

    assert result["revoked"] == 2
    assert result["pending_rejected"] == 8
    assert revoked == [{
        "owner": "alice",
        "workspace": "/host/nested",
        "workspace_id": "workspace-a",
    }]
    assert rejected == [
        ("acp", {
            "workspace": "/host/nested",
            "authority_workspace_id": "workspace-a",
        }),
        ("file", {
            "owner": "alice",
            "workspace": "/host/nested",
            "authority_workspace_id": "workspace-a",
        }),
        ("shell", {
            "owner": "alice",
            "workspace": "/host/nested",
            "authority_workspace_id": "workspace-a",
        }),
    ]


async def test_workspace_reset_hides_foreign_stable_id(monkeypatch):
    import routes.chat_routes as chat_routes
    from fastapi import HTTPException

    class Repository:
        def get_workspace(self, _workspace_id):
            return SimpleNamespace(
                owner_subject_id="account-bob",
                location_id="location-b",
                relative_folder="",
            )

    class Request:
        app = SimpleNamespace(state=SimpleNamespace(
            auth_manager=SimpleNamespace(account_id=lambda _owner: "account-alice"),
            mimo_supervisor=SimpleNamespace(
                grant_store_for=lambda _owner: SimpleNamespace()
            ),
        ))

        async def json(self):
            return {"scope": "workspace", "workspace_id": "workspace-b"}

    monkeypatch.setattr(chat_routes, "effective_user", lambda _request: "alice")
    monkeypatch.setattr(chat_routes, "FilePolicyRepository", Repository)
    endpoint = _route_handler(
        chat_routes.setup_chat_routes(None, None, None, None, None, None),
        "/api/mimo/permission-grants/reset",
        "POST",
    )
    with pytest.raises(HTTPException) as denied:
        await endpoint(Request())
    assert denied.value.status_code == 404


def test_grants_are_owner_scoped_expirable_and_revocable(grants):
    store, path, _ = grants
    store.add("read", path, owner="alice")
    assert store.match("read", owner="alice", filepath=path)
    assert not store.match("read", owner="bob", filepath=path)
    record = store.list_records(owner="alice")[0]
    assert store.revoke(record["id"], owner="alice")
    assert not store.match("read", owner="alice", filepath=path)
    store.add("edit", path, owner="alice", expires_at="2000-01-01T00:00:00+00:00")
    assert not store.match("edit", owner="alice", filepath=path)


async def test_incognito_and_foreign_owner_permissions_fail_closed(tmp_path):
    store = GrantStore(str(tmp_path / "app.db"))
    with pytest.raises(ValueError):
        store.add("bash", "*", owner="alice", workspace="/work")
    handler = PermissionHandler(grant_store=store)
    contexts = {
        "incog": {"owner": "alice", "workspace": "/work", "incognito": True, "is_admin": True},
        "bob": {"owner": "bob", "workspace": "/work", "incognito": False, "is_admin": False},
    }
    handler.set_context_resolver(lambda session_id: contexts[session_id])

    incognito = await handler.handle(_params(title="bash", session_id="incog"))
    foreign = await handler.handle(_params(title="bash", session_id="bob"))
    assert incognito["outcome"]["optionId"] == "reject"
    assert foreign["outcome"]["optionId"] == "reject"


# ── PermissionHandler flow ──


async def test_safe_dirs_and_unbound_grants_cannot_auto_approve(tmp_path):
    store = GrantStore(str(tmp_path / "app.db"))
    with pytest.raises(ValueError):
        store.add("external_directory", "/home/x/proj")
    handler = PermissionHandler(safe_dirs=["/home/x/proj"], grant_store=store)
    result = await handler.handle(_params(raw_input={"filepath": "/home/x/proj/notes.md"}))
    assert result["outcome"]["optionId"] == "reject"
    assert not handler.pending_requests


async def test_selected_workspace_does_not_auto_approve_operation(tmp_path):
    handler = PermissionHandler(
        safe_dirs=["/home/x/work"],
        grant_store=GrantStore(str(tmp_path / "a.db")),
    )
    surfaced = []
    handler.set_context_resolver(lambda _session_id: {
        "owner": "alice",
        "odysseus_session_id": "chat-a",
        "workspace": "/home/x/work",
        "authority_workspace_id": "workspace-a",
        "is_admin": True,
        "incognito": True,
    })

    async def on_request(request):
        surfaced.append(request)
        request.resolve("reject")

    handler.on_request(on_request)
    result = await handler.handle(_params(
        raw_input={"filepath": "/home/x/work/file.txt"}
    ))
    assert result["outcome"]["optionId"] == "reject"
    assert len(surfaced) == 1


async def test_prompt_once_resolves_and_writes_no_grant(tmp_path):
    store = GrantStore(str(tmp_path / "app.db"))
    handler = PermissionHandler(grant_store=store)
    surfaced: list[PermissionRequest] = []

    async def on_req(req):
        surfaced.append(req)

    handler.on_request(on_req)
    task = asyncio.ensure_future(
        handler.handle(_params(raw_input={"filepath": "/home/x/proj/f.txt"}))
    )
    while not surfaced:
        await asyncio.sleep(0.01)

    assert handler.resolve(surfaced[0].request_id, "once")
    result = await task
    assert result["outcome"]["optionId"] == "once"
    assert store.list() == []


async def test_permission_request_offers_scoped_choices_and_resolves_once(tmp_path):
    folder = tmp_path / "proj"
    request = PermissionRequest(
        "edit-request", {}, {"filepath": str(folder / "f.txt")}, _params()["options"], "edit",
        odysseus_session_id="chat-a", authority_workspace_id="workspace-a", remember=True,
    )
    assert request.choices == [
        {"id": "once"},
        {"id": "chat", "scope": f"edit · {folder / 'f.txt'}"},
        {"id": "workspace", "scope": f"edit · {folder / 'f.txt'}"},
        {"id": "always", "scope": f"edit · {folder / 'f.txt'}"},
        {"id": "reject"},
    ]
    assert request.resolve("workspace")
    assert not request.resolve("reject")
    assert await request.wait() == "workspace"


async def test_prompt_rejects_remembered_wildcard_approval(tmp_path):
    store = GrantStore(str(tmp_path / "app.db"))
    handler = PermissionHandler(grant_store=store)
    surfaced = []

    async def on_req(req):
        surfaced.append(req)

    handler.on_request(on_req)
    task = asyncio.ensure_future(
        handler.handle(_params(title="bash", raw_input={"command": "ls -la"}))
    )
    while not surfaced:
        await asyncio.sleep(0.01)
    assert not handler.resolve(surfaced[0].request_id, "always")
    assert handler.resolve(surfaced[0].request_id, "once")
    assert (await task)["outcome"]["optionId"] == "once"
    assert not store.match("bash")


async def test_prompt_reject_writes_no_grant(tmp_path):
    store = GrantStore(str(tmp_path / "app.db"))
    handler = PermissionHandler(grant_store=store)
    surfaced = []

    async def on_req(req):
        surfaced.append(req)

    handler.on_request(on_req)
    task = asyncio.ensure_future(
        handler.handle(_params(title="bash", raw_input={"command": "rm -rf /"}))
    )
    while not surfaced:
        await asyncio.sleep(0.01)
    handler.resolve(surfaced[0].request_id, "reject")
    result = await task
    assert result["outcome"]["optionId"] == "reject"
    assert store.list() == []


async def test_prompt_waits_with_no_timeout():
    """e's ruling: no auto-reject. The wait default must be None (forever),
    and a pending request must still be pending after a real delay."""
    assert inspect.signature(PermissionRequest.wait).parameters["timeout"].default is None

    handler = PermissionHandler()
    surfaced = []

    async def on_req(req):
        surfaced.append(req)

    handler.on_request(on_req)
    task = asyncio.ensure_future(handler.handle(_params(title="bash")))
    while not surfaced:
        await asyncio.sleep(0.01)
    await asyncio.sleep(0.3)
    assert not task.done()
    assert surfaced[0].request_id in handler.pending_requests

    handler.resolve(surfaced[0].request_id, "reject")
    await task


async def test_unsurfaceable_request_fails_safe_to_reject():
    """No UI callback registered -> reject immediately instead of hanging
    forever on a prompt nobody can see."""
    handler = PermissionHandler()
    result = await handler.handle(_params(title="bash"))
    assert result["outcome"]["optionId"] == "reject"


async def test_surface_callback_error_fails_safe_to_reject():
    handler = PermissionHandler()

    async def broken(req):
        raise RuntimeError("no active turn")

    handler.on_request(broken)
    result = await handler.handle(_params(title="bash"))
    assert result["outcome"]["optionId"] == "reject"
    assert not handler.pending_requests


# ── Bridge surfacing: permission request rides the turn's SSE stream ──


async def test_bridge_emits_permission_request_sse(tmp_path):
    import json
    from src.openclank.acp_bridge import ACPBridge, _TurnState

    handler = PermissionHandler(grant_store=GrantStore(str(tmp_path / "a.db")))
    bridge = ACPBridge.__new__(ACPBridge)
    handler.on_request(bridge._surface_permission)

    # simulate an active turn for the mimo session
    q: asyncio.Queue = asyncio.Queue()
    bridge._queues = {"mimo_sess_1": q}

    task = asyncio.ensure_future(
        handler.handle(_params(raw_input={"filepath": "/home/x/proj/f.txt",
                                         "command": "AUTH_TOKEN=sample-test-secret printf hi"}))
    )
    update = await asyncio.wait_for(q.get(), timeout=2.0)

    chunks = bridge._process_update("mimo_sess_1", update, _TurnState())
    assert len(chunks) == 1
    payload = json.loads(chunks[0][len("data: "):])
    assert payload["type"] == "permission_request"
    data = payload["data"]
    assert data["permission_type"] == "external_directory"
    assert data["request_id"]
    assert data["always_pattern"] == "/home/x/proj"
    assert {o["optionId"] for o in data["options"]} == {"once", "always", "reject"}
    assert data["choices"] == [{"id": "once"}, {"id": "reject"}]
    assert data["detail"]["command"] == "AUTH_TOKEN=<redacted> printf hi"

    handler.resolve(data["request_id"], "reject")
    await task
