import pytest

from src.openclank.routine_search import search_review_category


@pytest.mark.parametrize("tool,args", [
    ("grep", {"pattern": "needle"}),
    ("grep", {"path": "src", "glob": "*.py"}),
    ("search_code", {"query": "needle"}),
    ("search_code", {"read": {"rel_path": "src/file.py", "start_byte": 0, "length": 16}}),
])
def test_bounded_search_needs_a_workspace(tool, args, tmp_path):
    assert search_review_category(tool, args, workspace=str(tmp_path)) == "file_read"
    assert search_review_category(tool, args) == "file_sensitive"


@pytest.mark.parametrize("tool,args", [
    ("grep", {"include_hidden": True}),
    ("grep", {"glob": "**/*.key"}),
    ("grep", {"path": "../outside"}),
    ("grep", {"path": "dir/credentials"}),
    ("grep", {"path": "link"}),
    ("search_code", {"channels": ["raw"], "query": "needle"}),
    ("search_code", {"filter": {"rel_path": "cert.PEM"}}),
    ("search_code", {"read": {"rel_path": ".env", "start_byte": 0, "length": 16}}),
    ("search_code", {"read": {"rel_path": "link", "start_byte": 0, "length": 16}}),
])
def test_search_keeps_sensitive_and_unverified_targets_separate(tool, args, tmp_path):
    (tmp_path / "link").symlink_to(tmp_path / "credentials.json")
    assert search_review_category(tool, args, workspace=str(tmp_path)) == "file_sensitive"


@pytest.mark.asyncio
async def test_native_authorized_skill_load_does_not_grant_its_action():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from src.openclank.native_permission_handler import NativePermissionHandler

    client = SimpleNamespace(resolve_native_permission=AsyncMock(return_value=True))
    runtime = SimpleNamespace(owner="alice", identity={}, supervisor=SimpleNamespace(client=client),
                              is_alive=lambda owner: owner == "alice")
    turn = SimpleNamespace(session=SimpleNamespace(session_id="chat"))
    authority = SimpleNamespace(permission_current=AsyncMock(return_value=True))
    handler = NativePermissionHandler(runtime)
    event = dict(tool_name="skill", permission="skill", patterns=["compose.verify"],
                 permission_id="load", receipt_id="authorized")
    assert await handler.present(turn, event, authority) == {}
    client.resolve_native_permission.assert_awaited_once_with(
        turn=turn, permission_id="load", receipt_id="authorized", allow=True,
    )
    action = dict(event, tool_name="bash", permission="bash_delete", patterns=["rm file"],
                  permission_id="delete", receipt_id="effect")
    card = await handler.present(turn, action, authority)
    assert card["permission_type"] == "bash_delete"
    assert client.resolve_native_permission.await_count == 1
    authority.permission_current.return_value = False
    assert await handler.present(turn, event, authority) is None
    assert client.resolve_native_permission.await_count == 1
