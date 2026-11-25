import os
from pathlib import Path
import subprocess
import sqlite3
import sys

import pytest

from scripts.testing_environment import configure_testing_environment


def test_clone_is_the_authority_for_parent_and_child(tmp_path):
    # Run the actual import-time authorities in a fresh interpreter. The real
    # service starts with inherited overrides that would otherwise win.
    root = tmp_path / "testing"
    data = root / "data"
    data.mkdir(parents=True)
    with sqlite3.connect(data / "frankenmemory.db") as db:
        db.execute("PRAGMA user_version=18")
    app = tmp_path / "application"
    (app / "bin").mkdir(parents=True)
    (app / "bin/memery-worker").touch()
    ambient = dict(os.environ, DATABASE_URL="sqlite:////old.db", OPEN_CLANK_AGENT_HOME="/old",
                   OPEN_CLANK_MEMERY_DB_PATH="/old.db", DATA_SESSIONS_FILE="/old.json",
                   OPENCLANK_MEMORY_STORE_PROFILE="legacy-v16", HOME="/old", XDG_RUNTIME_DIR="/old/run", SSH_AUTH_SOCK="/old/sock",
                   DBUS_SESSION_BUS_ADDRESS="unix:path=/old", OPENCLANK_HISTORY_SOCKET="/old")
    subprocess.run([sys.executable, "-c", """
from pathlib import Path
import os, sys, tempfile
from scripts.testing_environment import configure_testing_environment
root, data, app = map(Path,sys.argv[1:])
configure_testing_environment(root, data, app)
from src import constants
assert os.environ['OPENCLANK_MEMORY_STORE_PROFILE'] == 'guarded-v18'
assert Path(constants.AUTH_FILE) == data / 'auth.json'
assert Path(constants.APP_DB) == data / 'app.db'
assert Path(constants.MEMERY_DB_PATH) == data / 'frankenmemory.db'
assert Path.home() == root / 'home'
assert Path(tempfile.gettempdir()) == root / 'tmp'
assert constants.internal_api_base() == 'http://127.0.0.2:7787'
assert os.environ['OPEN_CLANK_MEMERY_WORKER'] == str(app / 'bin/memery-worker')
assert os.environ['OPEN_CLANK_INPROCESS_TASKS'] == os.environ['OPEN_CLANK_INPROCESS_POLLERS'] == '0'
assert not any(v.startswith('/old') or '/old' in v for v in os.environ.values())
from subprocess import check_output
assert check_output([sys.executable, '-c', 'import os; print(os.environ["HOME"])'], text=True).strip() == str(root / 'home')
""", str(root), str(data), str(app)], env=ambient, cwd=Path(__file__).resolve().parents[1], check=True)


@pytest.mark.parametrize("target", ["data", "home/.config", "run"])
def test_symlink_to_live_authority_is_rejected(tmp_path, target):
    live = tmp_path / "live"
    live.mkdir()
    root = tmp_path / "testing"
    (root / "home").mkdir(parents=True)
    (root / target).symlink_to(live, target_is_directory=True)
    (root / "data").mkdir(exist_ok=True)
    with pytest.raises(ValueError, match="private"):
        configure_testing_environment(root, root / "data", tmp_path / "application")
    assert list(live.iterdir()) == []


def test_testing_brokers_admit_only_the_testing_listener(monkeypatch):
    import asyncio
    import httpx
    from src.openclank.broker_origin import is_instance_broker_url
    from src.openclank.browser_control_broker import (
        BrowserControlBrokerClient, browser_control_descriptor_env, clear_browser_control_broker,
        configure_browser_control_broker,
    )

    private = "http://127.0.0.2:7787/api/internal/browser-control/tool"
    live = private.replace("127.0.0.2:7787", "127.0.0.1:7777")
    monkeypatch.delenv("OPEN_CLANK_TESTING", raising=False)
    assert is_instance_broker_url(live)
    with pytest.raises(ValueError):
        configure_browser_control_broker(private, "master")
    monkeypatch.setattr("src.openclank.broker_origin.testing_server", lambda: True)
    try:
        configure_browser_control_broker(private, "master")
        for wrong in [live, private.replace(":7787", ":7777"), private.replace("127.0.0.2", "127.0.0.3"),
                      private.replace("http:", "https:"), private.replace("//", "//user@")]:
            assert not is_instance_broker_url(wrong)
        binding = browser_control_descriptor_env(broker_url=private, secret="master", owner="owner",
            host_session_id="session", authority_workspace_id="workspace", binding_revision=1, enabled=True)
        posted = []
        def respond(request):
            posted.append(str(request.url))
            return httpx.Response(200, json={"ok": True})
        client = BrowserControlBrokerClient({**binding, "OPEN_CLANK_TESTING_BROKERS": "1"},
                                           transport=httpx.MockTransport(respond))
        assert asyncio.run(client.call("browser_status", {})) == {"ok": True}
        assert posted == [private]
    finally:
        clear_browser_control_broker()


def test_mode_is_latched_from_explicit_bootstrap_across_exec(tmp_path):
    from src.openclank.instance_mode import pass_testing_launch
    data = tmp_path / "data"
    data.mkdir()
    (data / ".openclank-testing-profile.json").write_text("{}")
    env = dict(os.environ, OPEN_CLANK_DATA_DIR=str(data), OPEN_CLANK_TESTING="1",
               APP_BIND="127.0.0.2", APP_PORT="7787")
    cwd = Path(__file__).resolve().parents[1]

    def child(code, environment, **run_args):
        return subprocess.run([sys.executable, "-c",
            "from src.openclank.instance_mode import testing_server\nimport os\n"+code],
            env=environment, cwd=cwd, capture_output=True, **run_args)

    direct = child("testing_server()", env)
    assert direct.returncode != 0 and b"-testing launcher" in direct.stderr
    live_env = {key: value for key, value in env.items() if key not in ("OPEN_CLANK_DATA_DIR","OPEN_CLANK_TESTING")}
    child('assert not testing_server()\nos.environ["OPEN_CLANK_TESTING"]="1"\nassert not testing_server()', live_env, check=True)
    pass_testing_launch(env)
    fd = int(env["OPEN_CLANK_TESTING_LAUNCH_FD"])
    try:
        child('assert testing_server()\nos.environ.clear()\nassert testing_server()', env, pass_fds=[fd], check=True)
    finally:
        os.close(fd)
