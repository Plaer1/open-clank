import json
import os

import pytest

from src.openclank.file_policy import FilePolicyRepository
from src.openclank.filesystem_registry import FilesystemRootRegistry
from src.openclank.native_files_read import read_workspace_text


def setup_workspace_grant(root, workspace, monkeypatch=None):
    def setting(name, value):
        if monkeypatch is not None:
            monkeypatch.setenv(name, str(value))
        else:
            os.environ[name] = str(value)

    users = {
        "admin": {"account_id": "fixture-admin", "is_admin": True},
        "alice": {"account_id": "fixture-account", "is_admin": False},
    }
    auth = root / "auth.json"
    auth.write_text(json.dumps({"users": users}))
    policy = root / "file-policy.db"
    setting("OPEN_CLANK_AUTHORITY_AUTH_PATH", auth)
    setting("OPEN_CLANK_AUTHORITY_DB_PATH", policy)
    setting("OPEN_CLANK_FILES_REGISTRY", root / "roots.json")
    repository = FilePolicyRepository(policy)
    repository.sync_subjects(users)
    registry = FilesystemRootRegistry(repository=repository)
    location = repository.create_location(
        actor_subject_id="fixture-admin", path=str(workspace), kind="directory",
        capabilities=["read"],
    )
    selected = repository.create_workspace(
        actor_subject_id="fixture-admin", owner_subject_id="fixture-account",
        location_id=location.id, name="Native fixture", workspace_id="fixture-workspace",
    )
    repository.create_binding(
        actor_subject_id="fixture-admin", binding_class="people", subject_id="fixture-account",
        location_id=location.id, capabilities=["read"],
    )
    registry.add("alice", str(workspace), "recursive_directory", ["read"])
    registered = registry.list("alice")[0]
    return repository, registered, selected


@pytest.mark.asyncio
async def test_workspace_text_enforces_real_grants_and_revocation(tmp_path, monkeypatch):
    service = os.getenv("OPEN_CLANK_FILES_SERVICE_BIN")
    if not service or not os.path.isfile(service):
        pytest.skip("Set OPEN_CLANK_FILES_SERVICE_BIN to a built odysseus-files-service")
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    (workspace / "allowed.txt").write_text("authorized contents")
    (tmp_path / "outside.txt").write_text("private contents")
    (workspace / "escape.txt").symlink_to(tmp_path / "outside.txt")
    repository, registered, selected = setup_workspace_grant(tmp_path, workspace, monkeypatch)
    from core.database import Session
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    db_engine = create_engine(f"sqlite:///{tmp_path / 'chat.db'}")
    Session.__table__.create(db_engine)
    session_factory = sessionmaker(bind=db_engine)
    monkeypatch.setattr("core.database.SessionLocal", session_factory)
    with session_factory() as db:
        db.add(Session(id="chat-a", owner="alice", name="Fixture", endpoint_url="", model="fixture",
                       workspace_id=selected.id))
        db.commit()
    kwargs = dict(
        owner="alice", account_id="fixture-account", chat_id="chat-a", workspace_id=selected.id,
        workspace=str(workspace), current=lambda: True,
    )
    authorities = []
    assert await read_workspace_text(**kwargs, relative_path="allowed.txt", retain_authority=authorities.append) == ("authorized contents", False)
    assert len(authorities) == 1 and authorities[0]()
    for invalid_path in ("../outside.txt", "escape.txt", "/outside.txt", "C:outside.txt"):
        assert await read_workspace_text(**kwargs, relative_path=invalid_path) == (None, False)
    assert await read_workspace_text(**{**kwargs, "account_id": "different"}, relative_path="allowed.txt") == (None, False)
    assert await read_workspace_text(**{**kwargs, "chat_id": "other-chat"}, relative_path="allowed.txt") == (None, False)
    registry = FilesystemRootRegistry(repository=repository)
    registry.update("alice", registered["id"], enabled=False)
    assert not authorities[0]()
    assert await read_workspace_text(**kwargs, relative_path="allowed.txt") == (None, False)
