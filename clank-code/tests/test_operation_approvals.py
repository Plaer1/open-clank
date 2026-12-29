"""Canonical OperationApproval cutover (S09) contract tests.

Covers the runtime write/read lane in ``src/openclank/operation_approvals.py``:
typed ``operation`` PolicyBindings replace new compatibility ``permission_grants``
rows whenever the immutable owner subject and a containing enabled Location are
resolvable, and degrade to the measured compatibility fallback otherwise.
"""

import hashlib
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from src.openclank.file_policy import FilePolicyRepository
from src.openclank.operation_approvals import (
    ReadOnlyAuthSnapshot,
    approval_resource_ref,
    capability_for_permission,
    exact_approval_choices,
    exact_approval_digest,
    match_exact_approval,
    match_operation_approval,
    record_exact_approval,
    record_operation_approval,
)


@pytest.fixture()
def authority(tmp_path):
    authority_dir = tmp_path / "authority"
    authority_dir.mkdir()
    auth_path = authority_dir / "auth.json"
    auth_path.write_text(
        json.dumps(
            {
                "users": {
                    "alice": {"account_id": "alice-id", "is_admin": False},
                    "bob": {"account_id": "bob-id", "is_admin": False},
                }
            }
        ),
        encoding="utf-8",
    )
    repository = FilePolicyRepository(authority_dir / "app.db")
    root = tmp_path / "root"
    root.mkdir()
    location = repository.create_location(
        actor_subject_id="admin-id",
        path=str(root),
        kind="directory",
        capabilities=("read", "write"),
    )
    workspace = repository.create_workspace(
        actor_subject_id="alice-id",
        owner_subject_id="alice-id",
        location_id=location.id,
        name="Trusted workspace",
    )
    auth = ReadOnlyAuthSnapshot(str(auth_path))
    return repository, location, workspace, auth, root


def test_exact_approvals_recheck_account_action_scope_and_lifetime(authority):
    repo, _, ws, auth, root = authority
    context = dict(owner="alice", account_id="alice-id", session_id="chat1", workspace_id=ws.id,
                   repository=repo, auth=auth)
    assert exact_approval_choices(**context) == ("once", "chat", "workspace", "always", "reject")
    assert exact_approval_choices(**dict(context, session_id="", workspace_id="")) == ("once", "always", "reject")
    digest = exact_approval_digest("desktop.click", {"device": "abc", "target": "xyz"})
    assert digest == exact_approval_digest("desktop.click", {"target": "xyz", "device": "abc"})
    request = dict(context, action="desktop.click", digest=digest)
    for changes in (dict(incognito=True), dict(account_id="bob-id"), dict(workspace_id="missing")):
        assert exact_approval_choices(**dict(context, **changes)) == ("once", "reject")
        assert not record_exact_approval(**dict(request, **changes), lifetime="always")
    for lifetime in ("once", "reject", "other"):
        assert not record_exact_approval(**request, lifetime=lifetime)
    assert not record_exact_approval(**request, lifetime="chat", expires_at=int(time.time()*1000)-1)
    with ThreadPoolExecutor(max_workers=3) as pool:
        assert all(pool.map(lambda _: record_exact_approval(**request, lifetime="chat", label="Click"), range(3)))
    binding, = repo.list_bindings(binding_class="operation")
    assert repo.approval_details(binding.id)["pattern"] == "Click"
    request["repository"] = FilePolicyRepository(root.parent / "authority" / "app.db")
    assert match_exact_approval(**request)
    for changes in (dict(incognito=True), dict(account_id="bob-id"), dict(session_id="fork"),
                    dict(workspace_id=""), dict(action="desktop.type"), dict(digest="a"*64)):
        assert not match_exact_approval(**dict(request, **changes))
    from src.openclank.permission_grants import GrantStore
    store = GrantStore(str(root.parent / "authority" / "app.db"))
    assert not store.revoke(binding.id, owner="bob")
    assert store.revoke_scope(owner="alice", session_id="chat1") == 1
    assert not match_exact_approval(**request)
    assert record_exact_approval(**request, lifetime="workspace")
    repo.update_workspace(ws.id, actor_subject_id="alice-id", name="New name")
    assert match_exact_approval(**dict(request, session_id="other"))
    assert not match_exact_approval(**dict(request, workspace_id=""))
    assert record_exact_approval(**request, lifetime="always")
    assert match_exact_approval(**dict(request, workspace_id="", session_id="other"))
    assert not match_exact_approval(**dict(request, workspace_id="", owner="bob", account_id="bob-id"))


def test_approval_details_rollback_and_chat_deletion(authority):
    repo, _, _, auth, _ = authority
    request = dict(owner="alice", session_id="chat1", repository=repo, auth=auth,
                   action="web.search", digest=exact_approval_digest("web.search", {"domain": "abc"}))
    with repo._connect() as conn:
        conn.execute("""CREATE TRIGGER fail_details BEFORE INSERT ON file_policy_approval_details
                        BEGIN SELECT RAISE(ABORT, 'write failure'); END""")
    assert not record_exact_approval(**request, lifetime="chat")
    assert not repo.list_bindings(binding_class="operation")
    with repo._connect() as conn:
        conn.execute("DROP TRIGGER fail_details")
    assert record_exact_approval(**request, lifetime="chat")
    assert record_exact_approval(**dict(request, owner="bob"), lifetime="chat")
    with repo._connect() as conn:
        repo._begin(conn)
        assert repo.erase_chat_approvals(conn, subject_id="alice-id", chat_id="chat1") == 1
        conn.commit()
    assert not match_exact_approval(**request)
    assert match_exact_approval(**dict(request, owner="bob"))


def test_shell_consent_needs_an_exact_execution_tuple_without_location(authority):
    repo, _, _, auth, root = authority
    digest = hashlib.sha256(b"execution tuple").hexdigest()
    request = dict(owner="alice", permission_type="native-shell-destructive",
                   repository=repo, auth=auth, resource=digest)
    assert record_operation_approval(**request, lifetime="always", target_path=str(root), pattern="*")
    assert match_operation_approval(**request)
    assert not match_operation_approval(**dict(request, resource="0"*64))


def test_exact_expiry_and_reactivation_require_current_access(authority):
    repo, _, ws, auth, _ = authority
    request = dict(owner="alice", workspace_id=ws.id, repository=repo, auth=auth,
                   action="web.search", digest=exact_approval_digest("web.search", {"domain": "abc"}))
    assert record_exact_approval(**request, lifetime="workspace")
    binding, = repo.list_bindings(binding_class="operation")
    repo.update_binding(binding.id, actor_subject_id="alice-id", expires_unix_ms=int(time.time()*1000)-1)
    assert not match_exact_approval(**request)
    assert record_exact_approval(**request, lifetime="workspace")
    repo.update_workspace(ws.id, actor_subject_id="alice-id", archived=True)
    assert not match_exact_approval(**request)
    assert not record_exact_approval(**request, lifetime="workspace")


def test_grant_cannot_escape_through_path_alias(authority):
    repo, _, _, auth, root = authority
    approved = root / "approved"
    approved.mkdir()
    other = root / "other"
    other.mkdir()
    (approved / "outside").symlink_to(other, target_is_directory=True)
    context = dict(owner="alice", permission_type="write", repository=repo, auth=auth)
    assert record_operation_approval(**context, lifetime="always", pattern=str(approved), target_path=str(approved))
    for alias in (approved / "outside", approved / ".." / "other"):
        assert not match_operation_approval(**context, filepath=str(alias / "file"))


def test_resource_ref_matches_migration_digest_scheme():
    permission_type = "write"
    pattern = "/tmp/work"
    resource = "abc"
    expected = hashlib.sha256(
        (permission_type + "\0" + pattern + "\0" + resource).encode("utf-8")
    ).hexdigest()
    assert approval_resource_ref(permission_type, pattern, resource) == (
        f"legacy-resource-{expected}"
    )


def test_capability_mapping_covers_the_three_lanes():
    assert capability_for_permission("native-file-mutation") == "write"
    assert capability_for_permission("native-shell-destructive") == "execute"
    assert capability_for_permission("write") == "write"
    assert capability_for_permission("read_file") == "read"
    assert capability_for_permission("mystery-permission") is None


def test_chat_round_trip_and_cross_chat_isolation(authority):
    repository, _, _, auth, root = authority
    assert record_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        pattern="*",
        resource="binding-1",
        lifetime="chat",
        session_id="chat-1",
        target_path=str(root),
        repository=repository,
        auth=auth,
    )
    assert match_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        resource="binding-1",
        session_id="chat-1",
        workspace_path=str(root),
        repository=repository,
        auth=auth,
    )
    # A different chat must not inherit the approval.
    assert not match_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        resource="binding-1",
        session_id="chat-2",
        workspace_path=str(root),
        repository=repository,
        auth=auth,
    )
    # A different exact operation is not covered.
    assert not match_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        resource="binding-2",
        session_id="chat-1",
        workspace_path=str(root),
        repository=repository,
        auth=auth,
    )


def test_workspace_round_trip_requires_stable_workspace(authority):
    repository, _, workspace, auth, root = authority
    other = repository.create_workspace(
        actor_subject_id="alice-id",
        owner_subject_id="alice-id",
        location_id=workspace.location_id,
        name="Other workspace",
        relative_folder="other",
    )
    assert record_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        pattern="*",
        resource="binding-ws",
        lifetime="workspace",
        workspace_id=workspace.id,
        repository=repository,
        auth=auth,
    )
    assert match_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        resource="binding-ws",
        session_id="any-chat",
        workspace_id=workspace.id,
        repository=repository,
        auth=auth,
    )
    assert not match_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        resource="binding-ws",
        session_id="any-chat",
        workspace_id=other.id,
        repository=repository,
        auth=auth,
    )
    # Workspace lifetime degrades to Once without a stable ID: nothing durable.
    assert not record_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        pattern="*",
        resource="binding-ws-2",
        lifetime="workspace",
        target_path=str(root),
        repository=repository,
        auth=auth,
    )


def test_always_carries_no_hidden_scope(authority):
    repository, _, workspace, auth, root = authority
    assert record_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        pattern="*",
        resource="binding-always",
        lifetime="always",
        session_id="chat-1",
        workspace_id=workspace.id,
        target_path=str(root),
        repository=repository,
        auth=auth,
    )
    binding = repository.list_bindings(
        subject_id="alice-id", binding_class="operation"
    )[-1]
    assert binding.lifetime == "always"
    assert binding.chat_id is None
    assert binding.workspace_id is None
    # Works from any chat and any workspace inside the same Location.
    assert match_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        resource="binding-always",
        session_id="chat-99",
        workspace_path=str(root),
        repository=repository,
        auth=auth,
    )


def test_acp_directory_pattern_matches_descendants_not_siblings(authority):
    repository, location, _, auth, root = authority
    sub = root / "sub"
    sub.mkdir()
    target = sub / "file.txt"
    target.write_text("x", encoding="utf-8")
    pattern = os.path.dirname(str(target))
    assert record_operation_approval(
        owner="alice",
        permission_type="write",
        pattern=pattern,
        lifetime="always",
        target_path=str(root),
        repository=repository,
        auth=auth,
    )
    # Exact directory and its descendants match.
    assert match_operation_approval(
        owner="alice",
        permission_type="write",
        filepath=str(target),
        repository=repository,
        auth=auth,
    )
    nested = sub / "deep" / "deeper.txt"
    nested.parent.mkdir()
    nested.write_text("x", encoding="utf-8")
    assert match_operation_approval(
        owner="alice",
        permission_type="write",
        filepath=str(nested),
        repository=repository,
        auth=auth,
    )
    # Siblings outside the approved directory do not.
    sibling = root / "other.txt"
    sibling.write_text("x", encoding="utf-8")
    assert not match_operation_approval(
        owner="alice",
        permission_type="write",
        filepath=str(sibling),
        repository=repository,
        auth=auth,
    )


def test_unresolvable_contexts_fall_back_without_writing(authority):
    repository, _, _, auth, root = authority
    # Unknown owner: no immutable subject, no canonical write.
    assert not record_operation_approval(
        owner="mallory",
        permission_type="native-file-mutation",
        pattern="*",
        resource="binding-x",
        lifetime="always",
        target_path=str(root),
        repository=repository,
        auth=auth,
    )
    # Path outside every Location: no canonical write.
    outside = root.parent / "elsewhere"
    outside.mkdir()
    assert not record_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        pattern="*",
        resource="binding-x",
        lifetime="always",
        target_path=str(outside),
        repository=repository,
        auth=auth,
    )
    assert not match_operation_approval(
        owner="mallory",
        permission_type="native-file-mutation",
        resource="binding-x",
        workspace_path=str(root),
        repository=repository,
        auth=auth,
    )
    assert repository.list_bindings(binding_class="operation") == []


def test_unresolved_execution_workspace_does_not_create_unbound_grant(authority):
    repository, _, workspace, auth, _ = authority
    for workspace_id in (workspace.id, "missing-workspace"):
        assert not record_operation_approval(
            owner="alice",
            permission_type="native-shell-destructive",
            pattern="*",
            resource="binding-shell",
            lifetime="workspace",
            workspace_id=workspace_id,
            repository=repository,
            auth=auth,
        )
    assert not repository.list_bindings(subject_id="alice-id", binding_class="operation")


def test_shell_approval_requires_execute_capability(authority):
    repository, _, _, auth, root = authority
    # The fixture Location grants read/write only; a shell approval must
    # refuse the canonical lane rather than escalate.
    assert not record_operation_approval(
        owner="alice",
        permission_type="native-shell-destructive",
        pattern="*",
        resource="binding-shell",
        lifetime="always",
        target_path=str(root),
        repository=repository,
        auth=auth,
    )
    execute_location = repository.create_location(
        actor_subject_id="admin-id",
        path=str(root / "exec"),
        kind="directory",
        capabilities=("read", "write", "execute"),
    )
    (root / "exec").mkdir(exist_ok=True)
    assert record_operation_approval(
        owner="alice",
        permission_type="native-shell-destructive",
        pattern="*",
        resource="binding-shell",
        lifetime="always",
        target_path=str(root / "exec"),
        repository=repository,
        auth=auth,
    )
    binding = repository.list_bindings(
        subject_id="alice-id", binding_class="operation"
    )[-1]
    assert binding.location_id == execute_location.id
    assert match_operation_approval(
        owner="alice",
        permission_type="native-shell-destructive",
        resource="binding-shell",
        workspace_path=str(root / "exec"),
        repository=repository,
        auth=auth,
    )


def test_expired_approval_never_matches(authority):
    repository, _, _, auth, root = authority
    assert record_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        pattern="*",
        resource="binding-exp",
        lifetime="always",
        target_path=str(root),
        expires_at="2000-01-01T00:00:00+00:00",
        repository=repository,
        auth=auth,
    )
    assert not match_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        resource="binding-exp",
        workspace_path=str(root),
        repository=repository,
        auth=auth,
    )


def test_reset_scopes_revoke_canonical_operation_approvals(authority):
    repository, location, workspace, auth, root = authority
    record_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        pattern="*",
        resource="binding-chat",
        lifetime="chat",
        session_id="chat-1",
        target_path=str(root),
        repository=repository,
        auth=auth,
    )
    record_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        pattern="*",
        resource="binding-ws",
        lifetime="workspace",
        workspace_id=workspace.id,
        repository=repository,
        auth=auth,
    )
    summary = repository.reset_agent_permissions(
        actor_subject_id="alice-id",
        subject_id="alice-id",
        scope="chat",
        chat_id="chat-1",
    )
    assert summary["matched"] == 1
    assert not match_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        resource="binding-chat",
        session_id="chat-1",
        workspace_path=str(root),
        repository=repository,
        auth=auth,
    )
    # The workspace-scoped approval survived the chat reset...
    assert match_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        resource="binding-ws",
        workspace_id=workspace.id,
        repository=repository,
        auth=auth,
    )
    # ...and falls to the location reset.
    summary = repository.reset_agent_permissions(
        actor_subject_id="alice-id",
        subject_id="alice-id",
        scope="location",
        location_id=location.id,
    )
    assert summary["matched"] == 1
    assert not match_operation_approval(
        owner="alice",
        permission_type="native-file-mutation",
        resource="binding-ws",
        workspace_id=workspace.id,
        repository=repository,
        auth=auth,
    )

def test_exact_shell_rejects_failed_target_and_workspace_lookups(authority):
    repo, _, ws, auth, root = authority
    request = dict(owner="alice", permission_type="native-shell-destructive",
                   repository=repo, auth=auth, resource="c" * 64, pattern="*")
    assert not record_operation_approval(**request, lifetime="always", target_path=str(root.parent))
    assert not record_operation_approval(**request, lifetime="always", target_path=str(root / "missing"))
    assert not record_operation_approval(**request, lifetime="workspace", workspace_id="missing")
    assert not record_operation_approval(**request, lifetime="workspace", workspace_id=ws.id,
                                         target_path=str(root.parent))
    repo.create_location(actor_subject_id="alice-id", path=str(root / "exec"), kind="directory",
                         capabilities=("read", "write", "execute"))
    assert not record_operation_approval(**request, lifetime="always", target_path=str(root / "exec" / "missing"))
    assert not repo.list_bindings(binding_class="operation")
    assert record_operation_approval(**request, lifetime="always")


def test_windows_directory_checks_supplied_and_resolved_targets():
    from src.openclank.file_policy_compat import _windows_path_matches

    root = r"C:\Work"
    child = root + r"\file"
    assert _windows_path_matches(root, "C:/Work/sub/../file", child)
    assert _windows_path_matches(root, root, root, exact=True)
    assert not _windows_path_matches(root, child, child, exact=True)
    for other in ("C:/work/file", "C:/Work-old/file", "D:/Work/file", "C:/Work/../elsewhere/file"):
        assert not _windows_path_matches(root, child, other)
        assert not _windows_path_matches(root, other, child)
