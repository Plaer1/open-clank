"""Temporary canonical owner and workspace for end-to-end approval callbacks."""
import json

from src.openclank.file_policy import FilePolicyRepository


def bind_test_workspace(monkeypatch, tmp_path, workspace):
    auth = tmp_path / "authority.json"
    auth.write_text(json.dumps({"users": {"alice": {"account_id": "alice-id", "is_admin": True}}}))
    db = tmp_path / "authority.db"
    monkeypatch.setenv("OPEN_CLANK_AUTHORITY_AUTH_PATH", str(auth))
    monkeypatch.setenv("OPEN_CLANK_AUTHORITY_DB_PATH", str(db))
    repo = FilePolicyRepository(db)
    location = repo.create_location(actor_subject_id="alice-id", path=str(workspace), kind="directory",
                                    capabilities=("read", "write"))
    repo.create_workspace(actor_subject_id="alice-id", owner_subject_id="alice-id",
                          location_id=location.id, name="Workspace A", workspace_id="workspace-a")
