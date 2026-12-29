import json
from types import SimpleNamespace
import pytest

from fastapi import FastAPI
from fastapi.testclient import TestClient

import routes.prefs_routes as prefs_routes


@pytest.mark.parametrize("role,marker,mode,origin,profile", [
    ("owner", 1, None, "inherited", "routine"),
    ("admin", 1, None, "inherited", "routine"),
    ("admin", None, None, "legacy", "legacy"),
    ("admin", True, None, "legacy", "legacy"),
    ("admin", 1, "manual", "mode", "legacy"),
    ("owner", None, "yolo", "mode", "legacy"),
    ("member", 1, None, "legacy", "legacy"),
])
def test_review_origin_switch_and_undo(tmp_path, monkeypatch, role, marker, mode, origin, profile):
    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(tmp_path / "prefs.json"))
    monkeypatch.setattr(prefs_routes, "binder_owner", lambda _request: ("alice", "account-a"))
    app = FastAPI()
    app.state.auth_manager = SimpleNamespace(
        users={"alice": {"review_preference_version": marker}},
        login_theme_owner=lambda: "alice" if role == "owner" else None,
        is_admin=lambda _: role == "admin",
        get_privileges=lambda _: {"can_use_agent": role != "member"},
        is_account_lifecycle_fenced=lambda _: False,
    )
    app.include_router(prefs_routes.setup_prefs_routes())
    prior = {"permission_mode": mode} if mode else {}
    prefs_routes._save_for_user_unlocked("alice", prior)
    url = "/api/prefs/permission_review"
    client = TestClient(app)
    state = client.get(url).json()
    assert state["role"] == role and state["agent_enabled"] is (role != "member")
    assert state["origin"] == origin and state["value"]["profile"] == profile
    assert "elevation" not in state["scoped_categories"]
    assert "desktop_input" not in state["allow_categories"]

    def change(expected, value):
        return client.put(url, json={
            "expected_account_id": "account-a", "value": value,
            "expected_review": {key: expected[key] for key in ("origin", "value", "legacy_mode")},
        })

    custom = {"version": 1, "profile": "strict",
              "overrides": {"file_edit": "allow", "git_remote": "scoped", "file_delete": "deny"}}
    saved = change(state, custom).json()
    assert saved["origin"] == "saved" and TestClient(app).get(url).json()["value"] == custom
    assert change(state, None).status_code == 409
    routine = change(saved, {**custom, "profile": "routine"}).json()
    assert routine["value"]["overrides"] == custom["overrides"]
    assert change(routine, custom).json()["value"] == custom
    assert change(saved, None).json()["origin"] == origin
    assert prefs_routes._load_for_user("alice") == prior
    prefs_routes._save_for_user_unlocked("alice", {"permission_review": {"version": 0}})
    assert client.get(url).status_code == 422


def test_shell_review_preview_compares_saved_and_draft_without_running(tmp_path, monkeypatch):
    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(tmp_path / "prefs.json"))
    monkeypatch.setattr(prefs_routes, "binder_owner", lambda _request: ("alice", "account-a"))
    monkeypatch.setenv("OPEN_CLANK_SHELL", "/bin/bash")
    app = FastAPI()
    app.state.auth_manager = SimpleNamespace(users={"alice": {}}, is_admin=lambda _: True,
                                             is_account_lifecycle_fenced=lambda _: False)
    app.include_router(prefs_routes.setup_prefs_routes())
    client = TestClient(app)
    url = "/api/prefs/permission-review/preview"
    saved = {"version": 1, "profile": "routine", "overrides": {}}
    assert client.put("/api/prefs/permission_review",
                      json={"value": saved, "expected_account_id": "account-a"}).status_code == 200
    draft = {"version": 1, "profile": "strict", "overrides": {}}
    data = {"command": "command -v grep", "value": draft, "expected_account_id": "account-a"}

    response = client.post(url, json=data)
    assert response.status_code == 200
    outcome = response.json()
    assert (outcome["saved"]["action"], outcome["saved"]["rule"]) == ("allow", "routine-allow")
    assert (outcome["draft"]["action"], outcome["draft"]["rule"]) == ("ask", "strict-review")

    marker = tmp_path / "preview-must-not-delete"
    marker.write_text("untouched")
    draft["overrides"] = {"file_delete": "deny"}
    response = client.post(url, json={**data, "command": f"command -v rm && rm '{marker}'"})
    assert response.status_code == 200
    outcome = response.json()
    assert outcome["draft"]["action"] == "deny" and outcome["draft"]["rule"] == "override-deny"
    assert outcome["draft"]["matched_categories"]
    assert any(effect["stage"] == 2 and effect["action"] == "remove" for effect in outcome["effects"])
    assert str(marker) not in response.text
    assert marker.read_text() == "untouched"
    assert prefs_routes._load_for_user("alice")["permission_review"] == saved
    assert client.post(url, json={**data, "expected_account_id": "other"}).status_code == 409
    assert client.post(url, json={**data, "value": {**draft, "version": 42}}).status_code == 422


def test_account_theme_migration_and_public_login_projection(tmp_path, monkeypatch):
    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(tmp_path / "prefs.json"))
    active = {"user": "alice", "account": "install-owner"}
    monkeypatch.setattr(prefs_routes, "binder_owner", lambda _request: (active["user"], active["account"]))
    app = FastAPI()
    manager = app.state.auth_manager = SimpleNamespace(
        users={"alice": {}, "bob": {}},
        login_theme_owner=lambda: "alice",
        is_account_lifecycle_fenced=lambda _user: False,
    )
    app.include_router(prefs_routes.setup_prefs_routes())
    http = TestClient(app)
    theme = {"name": "clanker-light", "accountId": "install-owner", "colors": {"bg": "url(https://outside.test)", "red": "#aabbcc"},
             "background": {"pattern": "dots", "effectColor": "#abcDEF", "effectIntensity": 0.3,
                            "effectSize": 9000, "controls": {"image": "data:private"}},
             "profile": {"username": "alice", "css": "<script>"}}
    assert prefs_routes.public_login_theme(manager) is None
    assert http.put("/api/prefs/theme", json={"value": theme, "expected_account_id": "stale"}).status_code == 409
    expected = {"expected_account_id": "install-owner"}
    assert http.put("/api/prefs/theme", json={**expected, "value": theme, "initialize": True}).status_code == 200
    assert http.put("/api/prefs/theme", json={**expected, "value": {"name": "paper"}, "initialize": True}).json()["value"] == theme
    assert http.get("/api/prefs/theme").json()["can_publish_login"] is True
    assert prefs_routes.public_login_theme(manager) == {"name": "clanker-light", "colors": {"red": "#AABBCC"},
        "pattern": "dots", "effectColor": "#ABCDEF", "effectIntensity": 0.3}
    assert http.put("/api/prefs/publish_login_theme", json={**expected, "value": False}).status_code == 200
    assert prefs_routes.public_login_theme(manager) is None

    active.update(user="bob", account="other-account")
    other = {"expected_account_id": "other-account"}
    assert http.get("/api/prefs/theme").json()["value"] is None
    assert http.put("/api/prefs/theme", json={**other, "value": {"name": "terminal"}}).status_code == 200
    assert http.put("/api/prefs/publish_login_theme", json={**other, "value": True}).status_code == 403
    assert prefs_routes.public_login_theme(manager) is None

    active.update(user="alice", account="install-owner")
    assert http.put("/api/prefs/publish_login_theme", json={**expected, "value": True}).status_code == 200
    prefs_routes._save_for_user("alice", {"theme": {"name": "personal name", "bgPattern": "url(https://outside.test)", "bgEffectColor": "red"}})
    assert prefs_routes.public_login_theme(manager) == {"name": "clanker-dark"}
    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(tmp_path / "unavailable.json"))
    assert prefs_routes.public_login_theme(manager) is None


def test_public_login_theme_exposes_only_rendered_fields_of_the_selected_effect():
    theme = {
        "name": "private theme title", "accountId": "secret", "motion": {"reduced": True},
        "typography": {"font": "private-font", "density": "compact"},
        "layout": {"edgeHardness": 70}, "overrides": {"advanced": {"inputBg": "#abc", "private label": "#fff"}},
        "background": {"frosted": False, "pattern": "clanker-emoji-rain", "controls": {
            "clanker-emoji-rain": {"splashRainSpeed": 0.33, "splashRainDown": False, "splashRainWaves": 1,
                                  "splashRainFlicker": 7, "splashMinOpacity": True, "private": "secret"},
            "clanker-routefield": {"speed": 75},
        }},
    }
    assert prefs_routes._project_login_theme(theme) == {
        "name": "clanker-dark", "pattern": "clanker-emoji-rain", "density": "compact",
        "edgeHardness": 70, "frosted": False, "advanced": {"inputBg": "#ABC"},
        "controls": {"clanker-emoji-rain": {"splashRainSpeed": 0.33, "splashRainDown": False}},
    }


def test_public_starfield_theme_carries_only_bounded_visual_controls():
    controls = {"speed": 0, "folds": 12, "twist": -0.5, "noise": 0.2, "center": "hole",
                "symmetry": "kaleidoscope", "colorMode": "white", "animateSymmetry": True,
                "density": 2, "trailLength": 5, "thickness": 1.5, "orientation": -165, "direction": "inward",
                "whiteTips": False, "centerX": 0.25, "centerY": 0.8, "radialSpread": 2,
                "projection": "parallel", "heading": 345, "flightTilt": -85, "tunnelBackground": "rings"}
    background = {"pattern": "clanker-starfield", "controls": {"clanker-starfield": {**controls, "private": "secret",
                  "animateNoise": "true"}, "other": {"private": "other"}}}
    result = prefs_routes._project_login_theme({"background": background})
    assert result["pattern"] == "clanker-starfield"
    assert result["controls"] == {"clanker-starfield": controls}
    background["controls"]["clanker-starfield"] = {"speed": -1, "folds": 300, "center": "private",
                                                      "heading": 360, "flightTilt": 95, "orientation": 14, "whiteTips": "false",
                                                      "centerX": 42, "thickness": 99, "projection": "secret"}
    assert "controls" not in prefs_routes._project_login_theme({"background": background})


def test_background_allow_list_and_bounds_come_from_the_browser_registry():
    """The server refuses what the registry does not define; it keeps no list of its own."""
    import json
    from src import background_registry

    with open(background_registry.REGISTRY_FILE, encoding="utf-8") as handle:
        patterns = json.load(handle)["patterns"]
    ids = {pattern["id"] for pattern in patterns}
    assert {"clanker-starfield", "clanker-lcars", "dots", "embers"} <= ids
    assert prefs_routes._LOGIN_PATTERNS == ids | {"none"}
    assert set(prefs_routes._LOGIN_CONTROLS) == {pattern["id"] for pattern in patterns if pattern["controls"]}
    for pattern in patterns:
        assert set(prefs_routes._LOGIN_CONTROLS.get(pattern["id"], {})) == set(pattern["controls"])

    project = prefs_routes._project_login_theme
    assert "pattern" not in project({"background": {"pattern": "clanker-warp"}})
    assert "pattern" not in project({"background": {"pattern": "../embers"}})
    for pattern in ids:
        assert project({"background": {"pattern": pattern}})["pattern"] == pattern

    def kept(pattern, **controls):
        result = project({"background": {"pattern": pattern, "controls": {pattern: controls}}})
        return result.get("controls", {}).get(pattern, {})

    # Range ends are inclusive; one step outside is refused. Whole-step controls refuse values between steps.
    assert kept("clanker-routefield", gridDensity=50, speed=250) == {"gridDensity": 50, "speed": 250}
    assert kept("clanker-routefield", gridDensity=49.9, speed=250.1, activity="100") == {}
    assert kept("clanker-starfield", heading=345, flightTilt=-90, orientation=180) == {"heading": 345, "flightTilt": -90, "orientation": 180}
    assert kept("clanker-starfield", heading=350, flightTilt=-92, orientation=7.5) == {"heading": 350}
    assert kept("clanker-starfield", heading=359) == {"heading": 359}
    assert kept("clanker-starfield", heading=360) == {}
    assert kept("clanker-lcars", visualMode="status-sweep", statusSweepDirection="rtl") == {"visualMode": "status-sweep", "statusSweepDirection": "rtl"}
    assert kept("clanker-lcars", visualMode="classic ", showReadouts=1) == {}
    assert kept("clanker-emoji-drift", driftSpeed=0, useOneEmojiPool=False) == {"driftSpeed": 0, "useOneEmojiPool": False}
    assert kept("clanker-gem-drift", driftSpeed=0) == {}
    assert kept("embers", anything=1) == {}


def test_agent_theme_patterns_follow_the_registry():
    from src import background_registry

    assert background_registry.LISTED_PATTERN_IDS[0] == "none"
    assert set(background_registry.LISTED_PATTERN_IDS) <= background_registry.SELECTABLE_PATTERN_IDS <= background_registry.PATTERN_IDS
    # Retired patterns stay valid for saved themes but are not offered to the agent.
    assert {"clanker-lcars", "clanker-gem-drift"} <= background_registry.PATTERN_IDS - background_registry.SELECTABLE_PATTERN_IDS
    # CSS-only extras are accepted but not advertised.
    assert {"clanker-sweep", "clanker-blueprint"} <= background_registry.SELECTABLE_PATTERN_IDS - set(background_registry.LISTED_PATTERN_IDS)


def test_load_refuses_non_object_prefs_file(tmp_path, monkeypatch):
    prefs_file = tmp_path / "user_prefs.json"
    prefs_file.write_text(json.dumps(["not", "a", "prefs", "object"]), encoding="utf-8")
    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(prefs_file))

    original = prefs_file.read_bytes()
    with pytest.raises(ValueError, match="Invalid preference store"):
        prefs_routes._load()
    with pytest.raises(ValueError, match="Invalid preference store"):
        prefs_routes._load_for_user("alice")
    with pytest.raises(ValueError, match="Invalid preference store"):
        prefs_routes._update_for_user("alice", {"prefer_cheapest_provider_account": True})
    assert prefs_file.read_bytes() == original


def test_flat_prefs_require_explicit_migration_for_authenticated_user(tmp_path, monkeypatch):
    prefs_file = tmp_path / "user_prefs.json"
    prefs_file.write_text(json.dumps({"theme": "dark"}), encoding="utf-8")
    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(prefs_file))

    before = prefs_file.read_bytes()
    assert prefs_routes._load_for_user(None) == {"theme": "dark"}
    with pytest.raises(ValueError, match="Legacy preferences require"):
        prefs_routes._load_for_user("alice")
    assert prefs_file.read_bytes() == before


def test_load_current_prefs_keeps_only_authenticated_owners_values(tmp_path, monkeypatch):
    prefs_file = tmp_path / "user_prefs.json"
    prefs_file.write_text(json.dumps({"_users": {
        "alice": {"theme": "dark"}, "bob": {"theme": "light"},
    }}), encoding="utf-8")
    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(prefs_file))
    before = prefs_file.read_bytes()
    assert prefs_routes._load_for_user("alice") == {"theme": "dark"}
    assert prefs_routes._load_for_user("bob") == {"theme": "light"}
    assert prefs_routes._load_for_user("missing") == {}
    assert prefs_file.read_bytes() == before


def test_permission_mode_route_is_strict_normalized_and_owner_scoped(tmp_path, monkeypatch):
    current = {"user": "alice"}
    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(tmp_path / "user_prefs.json"))
    monkeypatch.setattr(prefs_routes, "get_current_user", lambda request=None: current["user"])
    app = FastAPI()
    app.include_router(prefs_routes.setup_prefs_routes())
    http = TestClient(app)

    assert http.get("/api/prefs/permission_mode").json()["value"] == "manual"
    assert http.put("/api/prefs/permission_mode", json={"value": "YOLO"}).json() == {
        "key": "permission_mode",
        "value": "yolo",
    }
    assert http.put("/api/prefs/permission_mode", json={"value": "not-a-mode"}).status_code == 422

    current["user"] = "bob"
    assert http.get("/api/prefs/permission_mode").json()["value"] == "manual"


def test_memory_trust_preferences_require_real_booleans(tmp_path, monkeypatch):
    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(tmp_path / "user_prefs.json"))
    monkeypatch.setattr(prefs_routes, "get_current_user", lambda request=None: "alice")
    app = FastAPI()
    app.include_router(prefs_routes.setup_prefs_routes())
    http = TestClient(app)

    assert http.put("/api/prefs/memory_trust_auto", json={"value": "false"}).status_code == 422
    assert http.put(
        "/api/prefs/memory_trust_auto_kinds",
        json={"value": {"fact": "true"}},
    ).status_code == 422
    assert http.put(
        "/api/prefs/memory_trust_auto_kinds",
        json={"value": {"fact": True}},
    ).json()["value"] == {"fact": True}


def test_vibe_check_prefs_are_strict_and_account_scoped(tmp_path, monkeypatch):
    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(tmp_path / "prefs.json"))
    active = {"user": "alice", "account": "alice-id", "fenced": False}
    monkeypatch.setattr(prefs_routes, "binder_owner", lambda _request: (active["user"], active["account"]))
    app = FastAPI()
    app.state.auth_manager = SimpleNamespace(is_account_lifecycle_fenced=lambda _user: active["fenced"])
    app.include_router(prefs_routes.setup_prefs_routes())
    http = TestClient(app)

    def read(key):
        response = http.get(f"/api/prefs/vibe_check_{key}")
        assert response.status_code == 200
        assert response.json()["account_id"] == active["account"]
        return response.json()["value"]

    def save(key, value, account="alice-id"):
        return http.put(f"/api/prefs/vibe_check_{key}", json={"value": value, "expected_account_id": account})

    assert http.get("/api/prefs/vibe_check_enabled").status_code == 404
    assert read("phrases") is False
    assert read("suggest") is False
    assert read("intensity") == "roast"
    assert not (tmp_path / "prefs.json").exists()
    prefs_routes._update_for_user("alice", {"vibe_check_enabled": "true", "vibe_check_intensity": []})
    assert http.get("/api/prefs/vibe_check_enabled").status_code == 404
    assert read("intensity") == "roast"
    assert save("phrases", 1).status_code == 422
    assert save("intensity", {}).status_code == 422
    assert save("phrases", True).status_code == 200
    assert save("suggest", True).status_code == 200
    assert save("intensity", "direct").status_code == 200
    assert save("enabled", False).status_code == 404
    assert read("phrases") is True
    assert read("suggest") is True

    active.update(user="bob", account="bob-id")
    assert http.get("/api/prefs/vibe_check_enabled").status_code == 404
    assert read("intensity") == "roast"
    assert save("intensity", "light").status_code == 409
    active["fenced"] = True
    assert save("suggest", True, "bob-id").status_code == 409
    active.update(user="alice", account="alice-id", fenced=False)
    assert read("intensity") == "direct"


def test_price_order_is_opt_in_and_account_bound(tmp_path, monkeypatch):
    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(tmp_path / "prefs.json"))
    user = "alice"
    monkeypatch.setattr(prefs_routes, "binder_owner", lambda _: (user, user + "-id"))
    app = FastAPI()
    app.include_router(prefs_routes.setup_prefs_routes())
    client = TestClient(app)
    path = "/api/prefs/prefer_cheapest_provider_account"

    def save(value):
        return client.put(path, json={"value": value, "expected_account_id": "alice-id"})

    assert client.get(path).json()["value"] is False
    assert save("true").status_code == 422
    assert save(True).status_code == 200
    assert client.get(path).json()["value"] is True
    user = "bob"
    assert save(False).status_code == 409
    assert client.get(path).json()["value"] is False
    user = "alice"
    assert client.get(path).json()["value"] is True


def test_clankshop_den_mode_preference():
    expected = {**prefs_routes.CLANKSHOP_DEFAULT, "mode": "den"}
    assert prefs_routes._clankshop_pref(expected) == expected
    with pytest.raises(ValueError):
        prefs_routes._clankshop_pref({**expected, "mode": "unknown"})
