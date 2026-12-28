"""Exercise managed ACP approvals against a disposable canonical ledger."""

import asyncio
import json

import pytest

from src import permission_mode
from src.openclank import operation_approvals, transcript_projection
from src.openclank.acp_bridge import PermissionHandler, PermissionRequest, register_client_callbacks
from src.openclank.file_policy import FilePolicyRepository


@pytest.fixture
def acp(monkeypatch, tmp_path):
    auth = tmp_path / "auth.json"
    auth.write_text(json.dumps({"users": {"alice": {"account_id": "alice-id", "is_admin": True}}}))
    db = tmp_path / "app.db"
    monkeypatch.setenv("OPEN_CLANK_AUTHORITY_AUTH_PATH", str(auth))
    monkeypatch.setenv("OPEN_CLANK_AUTHORITY_DB_PATH", str(db))
    root = tmp_path / "work"
    root.mkdir()
    repo = FilePolicyRepository(db)
    loc = repo.create_location(actor_subject_id="admin-id", path=str(root), kind="directory",
                               capabilities=("read", "write"))
    ws = repo.create_workspace(actor_subject_id="alice-id", owner_subject_id="alice-id",
                               location_id=loc.id, name="Test")
    ctx = dict(owner="alice", account_id="alice-id", odysseus_session_id="chat",
               workspace=str(root), authority_workspace_id=ws.id, is_admin=True)
    projection = dict(active_turn_id="turn", transcript_revision=1, mimo_session_id="mimo")
    monkeypatch.setattr(transcript_projection, "get_projection", lambda *a, **kw: dict(projection))
    overrides = {}
    monkeypatch.setattr(permission_mode, "_load_review", lambda owner: (
        {"profile": "routine", "overrides": overrides}, "manual"))
    handler = PermissionHandler()
    handler.set_context_resolver(lambda sid: ctx)
    return handler, repo, overrides, ctx, projection


def ask(handler, title="webfetch", **detail):
    return asyncio.run(handler.handle({"sessionId": "mimo",
        "toolCall": {"title": title, "rawInput": detail or {"url": "https://example.org/"}},
        "options": [{"optionId": "yes", "kind": "allow_once"},
                    {"optionId": "remember", "kind": "allow_always"},
                    {"optionId": "no", "kind": "reject_once"}]}))["outcome"]["optionId"]


@pytest.mark.parametrize("lifetime", ["chat", "workspace", "always"])
def test_host_reuses_approval_but_engine_only_gets_once(acp, lifetime):
    handler, repo, overrides, ctx, projection = acp
    cards = []

    async def reply(req):
        cards.append(req)
        assert [i["id"] for i in req.payload()["choices"]] == ["once", "chat", "workspace", "always", "reject"]
        assert not req.resolve("remember")
        assert handler.resolve_for(req.request_id, lifetime, owner="alice", session_id=ctx["odysseus_session_id"])
        assert not req.resolve("once")

    handler.on_request(reply)
    assert ask(handler) == "yes"
    assert cards[0].settled.result() == lifetime
    assert ask(handler) == "yes"
    assert len(cards) == 1
    assert ask(handler, url="https://example.org/different") == "yes"
    assert len(cards) == 2
    ctx["odysseus_session_id"] = "fork"
    assert ask(handler) == "yes"
    assert len(cards) == (3 if lifetime == "chat" else 2)
    overrides["network_read"] = "deny"
    assert ask(handler) == "no"
    assert len(repo.list_bindings(binding_class="operation")) == len(cards)


@pytest.mark.parametrize("change", ["revision", "stop", "policy", "owner", "save"])
def test_stale_answers_and_save_failures_cannot_grant(acp, monkeypatch, change):
    handler, repo, overrides, ctx, projection = acp
    prompts = []

    async def reply(req):
        prompts.append(req)
        assert req.resolve("always")
        if change == "revision":
            projection["transcript_revision"] += 1
        elif change == "stop":
            handler.reject_scope(session_id="chat")
        elif change == "policy":
            overrides["network_read"] = "ask"
        elif change == "owner":
            ctx["owner"] = "bob"
        else:
            monkeypatch.setattr(operation_approvals, "record_exact_approval", lambda **kw: False)

    handler.on_request(reply)
    assert ask(handler) == "no"
    assert prompts[0].settled.result() == ""
    assert not repo.list_bindings(binding_class="operation")


def test_direct_filesystem_checks_one_path_and_policy(acp):
    handler, repo, overrides, ctx, _ = acp
    callbacks = {}
    register_client_callbacks(type("Client", (), {"register_callback": callbacks.__setitem__})(), handler)
    path = ctx["workspace"] + "/note.txt"
    cards = []

    async def answer(req):
        cards.append(req)
        assert req.resolve("chat" if len(cards) == 1 else "reject")

    handler.on_request(answer)

    def write(target):
        return asyncio.run(callbacks["fs/write_text_file"]({"sessionId": "mimo", "path": target, "content": "hello"}))

    assert write(path) == {}
    assert write(path) == {}
    assert len(cards) == 1
    assert cards[0].choices[1]["scope"] == "write · " + path
    with pytest.raises(PermissionError):
        write(path + ".different")
    overrides["file_overwrite"] = "deny"
    with pytest.raises(PermissionError):
        write(path)
    assert len(cards) == 2


def test_provider_limits_and_sensitive_grep(acp):
    handler, _, overrides, _, _ = acp
    prompts = []

    async def reply(req):
        prompts.append(req)
        assert not req.resolve("always")
        assert req.resolve("once")

    handler.on_request(reply)
    assert ask(handler, "grep", filepath="/tmp/not-a-secret") == "yes"
    overrides["file_sensitive"] = "deny"
    assert ask(handler, "grep", filepath="/tmp/not-a-secret") == "no"
    overrides["network_read"] = "ask"
    assert ask(handler) == "yes"
    overrides["network_read"] = "allow"
    assert ask(handler) == "yes"
    params = {"sessionId": "mimo", "toolCall": {"title": "webfetch", "rawInput": {"url": "x"}},
              "options": ["always", "reject"]}
    assert asyncio.run(handler.handle(params))["outcome"]["optionId"] == "reject"
    overrides["network_read"] = "scoped"
    params["options"] = ["once", "reject"]
    assert asyncio.run(handler.handle(params))["outcome"]["optionId"] == "once"
    assert len(prompts) == 3


@pytest.mark.parametrize("prefix", ["shell_perm_", "file_perm_"])
async def test_managed_card_relays_bound_options(prefix):
    req = PermissionRequest(prefix + "test", {}, {"binding": "a"*64},
                            ["once", "chat", "always", "reject"], "action · exact " + "a"*12)
    assert [item["id"] for item in req.payload()["choices"]] == ["once", "chat", "always", "reject"]
    assert not req.resolve("workspace")


def test_capture_rechecks_consent_and_device_at_consumption(acp, monkeypatch):
    from src.openclank import native_desktop_worker as desktop
    from src.openclank.computer_control import protocol

    handler, _, overrides, _, _ = acp
    tool = "lifetools_scope_capture_desktop"
    args = {"action": "capture", "target": "portal"}
    digest = protocol.args_digest(args)
    active = {"capture": True}
    monkeypatch.setattr(desktop, "settings", lambda owner: active)
    registry = protocol.REGISTRY
    prompts = []

    async def remember(req):
        prompts.append(req)
        assert req.resolve("chat")

    handler.on_request(remember)
    assert ask(handler, tool, args=args) == "yes"
    assert not prompts
    active["capture"] = False
    assert not registry.consume("alice", "mimo", digest)
    assert ask(handler, tool, args=args) == "yes"
    assert registry.consume("alice", "mimo", digest, enabled=False, capability="capture")
    assert ask(handler, tool, args=args) == "yes"
    assert len(prompts) == 1
    overrides["desktop_observe"] = "deny"
    assert not registry.consume("alice", "mimo", digest, enabled=False, capability="capture")
    assert ask(handler, tool, args=args) == "no"


def test_scoped_engine_mcp_and_desktop_observation_deny(acp):
    handler, _, overrides, _, _ = acp
    prompts = []

    async def remember(req):
        prompts.append(req)
        assert req.resolve("workspace")

    handler.on_request(remember)
    data = {"openclankMcp": True, "openclankReviewAction": "scoped",
            "openclankReviewCategory": "mcp_call", "openclankArgumentDigest": "a" * 64}
    assert ask(handler, "mcp_custom", **data) == "yes"
    assert ask(handler, "mcp_custom", **data) == "yes"
    data["openclankArgumentDigest"] = "b" * 64
    assert ask(handler, "mcp_custom", **data) == "yes"
    assert len(prompts) == 2
    overrides["desktop_observe"] = "deny"
    element = {"action": "click_element", "snapshot_id": "a" * 16, "element": "0",
               "target": {"app": "Demo", "window": "Main", "role": "push button", "name": "Send"}}
    assert ask(handler, "lifetools_scope_control_desktop", args=element) == "no"


def test_glob_approval_binds_directory_and_pattern(acp):
    handler, repo, overrides, ctx, projection = acp
    overrides["file_list"] = "scoped"
    cards = []

    async def reply(req):
        cards.append(req)
        assert req.resolve("chat")

    handler.on_request(reply)
    for pattern in ("*.md", "*.md", "*.txt"):
        assert ask(handler, "glob", filepath=ctx["workspace"], pattern=pattern) == "yes"
    assert len(cards) == 2
    assert len(repo.list_bindings(binding_class="operation")) == 2
