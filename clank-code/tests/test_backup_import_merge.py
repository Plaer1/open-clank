from unittest.mock import AsyncMock, Mock

import pytest
import routes.prefs_routes as prefs_routes
from src import default_persona
from fastapi import FastAPI
from fastapi.testclient import TestClient

from routes import backup_routes as backup
from src.preset_manager import PresetManager


@pytest.fixture
def restore(tmp_path, monkeypatch):
    monkeypatch.setattr(backup, "require_admin", lambda request: None)
    monkeypatch.setattr(backup, "get_current_user", lambda request: "alice")
    presets = PresetManager(str(tmp_path))
    provider = AsyncMock()
    app = FastAPI()
    skills = Mock()
    skills.load.return_value = []
    app.include_router(backup.setup_backup_routes(None, presets, skills, provider))
    with TestClient(app) as client:
        yield client, presets, provider


@pytest.mark.parametrize("key", ["user_templates", "group_presets"])
def test_restore_merges_lists_in_place_and_retries_safely(restore, key):
    client, presets, _ = restore
    old = [{"id": "a", "name": "old"}, {"id": "b", "name": "old"},
           {"id": []}, {"id": "b", "name": "keep"}, "legacy"]
    assert presets.save({**presets.get_all(), key: old, "extra": {"name": "keep"}})
    body = {"presets": {key: [{"id": "a"}, {"id": "c"}, {"id": "c", "name": "last"}],
                        "custom": {"name": "restored"}}}
    for _ in range(2):
        assert client.post("/api/import", json=body).status_code == 200
        assert presets.get_all()[key] == [{"id": "a"}, {"id": "b", "name": "keep"}, {"id": []},
                                           "legacy", {"id": "c", "name": "last"}]
        assert presets.get("extra") == {"name": "keep"}
        assert presets.get("custom") == {"name": "restored"}


@pytest.mark.parametrize("bad", [None, {"group_presets": {}}, {"group_presets": [False]},
                                 {"user_templates": [{"id": []}]}, {"user_templates": [{"id": " "}]}])
def test_malformed_preset_fails_before_other_sections(restore, bad):
    client, presets, provider = restore
    original = presets.get_all()
    response = client.post("/api/import", json={"memories": [{"text": "skip"}], "presets": bad})
    assert response.status_code == 400
    assert presets.get_all() == original
    provider.list_page.assert_not_awaited()

def test_backup_personas_are_scoped_to_the_requesting_account(restore, tmp_path, monkeypatch):
    client, presets, provider = restore
    alice = {"name": "Alice", "system_prompt": "Keep my persona"}
    bob = {"name": "Bob", "system_prompt": "Private to Bob"}
    changed = {**alice, "system_prompt": "Imported"}
    assert presets.save({**presets.get_all(), "default_personas": {"alice": alice, "bob": bob}})
    sync = Mock()
    monkeypatch.setattr(default_persona, "_push_to_assistant", sync)
    response = client.post("/api/import", json={"presets": {"default_personas": {
        "alice": changed, "bob": changed, "mallory": bob,
    }}})
    assert response.status_code == 200
    sync.assert_called_once_with("alice", changed)
    assert presets.get("default_personas") == {"alice": changed, "bob": bob}

    provider.list_page.return_value = ([], None)
    provider.provider_id = "fixture"
    monkeypatch.setattr(backup, "load_settings", dict)
    monkeypatch.setattr(backup, "load_features", dict)
    monkeypatch.setattr(prefs_routes, "_load_for_user", lambda user: {})
    monkeypatch.setenv("TREEHOUSE_REPOSITORY_PATH", str(tmp_path / "treehouse.sqlite3"))
    export = client.get("/api/export")
    assert export.status_code == 200
    assert export.json()["presets"]["default_personas"] == {"alice": changed}
