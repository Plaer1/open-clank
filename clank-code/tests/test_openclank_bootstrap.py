from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

from src.openclank.provider_startup import PROVIDER_ENV_AUTHORITIES


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "openclank_bootstrap.py"


def _module():
    spec = importlib.util.spec_from_file_location("openclank_bootstrap_test", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def test_bootstrap_import_does_not_load_normal_database_or_app():
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import sys; import scripts.openclank_bootstrap; "
                "assert 'app' not in sys.modules; "
                "assert 'core.database' not in sys.modules; "
                "assert 'src.constants' not in sys.modules; "
                "assert 'src.openclank.provider_cutover' not in sys.modules"
            ),
        ],
        cwd=SCRIPT.parents[1],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (" YES ", "true"),
        ("Off", "false"),
        ("release", None),
        ("", None),
    ],
)
def test_bootstrap_normalizes_only_legacy_boolean_debug_values(raw, expected):
    module = _module()
    environment = {"DEBUG": raw, "OPEN_CLANK_DEBUG": "true"}

    module._normalize_application_environment(environment)

    assert environment.get("DEBUG") == expected
    assert environment["OPEN_CLANK_DEBUG"] == "true"


class _Verification:
    version = "test"
    target = "darwin-arm64"
    source_sha256 = "a" * 64
    binary = Path("/verified/openclank-engine")

    def require(self):
        return self


def test_check_verifies_engine_without_importing_app(tmp_path, monkeypatch, capsys):
    module = _module()
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setattr(module, "ensure_engine_ready", lambda **_kwargs: _Verification())
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setattr(module, "load_source_environment", lambda: None)
    for name in PROVIDER_ENV_AUTHORITIES:
        monkeypatch.delenv(name, raising=False)
    assert module.main(["--data-dir", str(data), "check"]) == 0
    output = capsys.readouterr().out
    assert '"phase": "fresh"' in output


def test_serve_execs_only_after_engine_and_cutover(tmp_path, monkeypatch):
    module = _module()
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setattr(module, "ensure_engine_ready", lambda **_kwargs: _Verification())
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("DEBUG", "release")
    monkeypatch.setattr(module, "load_source_environment", lambda: None)
    for name in PROVIDER_ENV_AUTHORITIES:
        monkeypatch.delenv(name, raising=False)
    captured = {}

    def fake_exec(executable, argv, environment):
        captured.update(executable=executable, argv=argv, environment=environment)
        raise RuntimeError("exec-fenced")

    monkeypatch.setattr(module.os, "execvpe", fake_exec)
    with pytest.raises(RuntimeError, match="exec-fenced"):
        module.main(
            [
                "--data-dir",
                str(data),
                "serve",
                "--host",
                "127.0.0.1",
                "--port",
                "7788",
            ]
        )
    assert captured["argv"][-7:] == [
        "app:app",
        "--host",
        "127.0.0.1",
        "--port",
        "7788",
        "--timeout-graceful-shutdown",
        "10",
    ]
    assert captured["environment"]["OPEN_CLANK_ENGINE_BIN"] == str(
        _Verification.binary
    )
    assert captured["environment"]["APP_PORT"] == "7788"
    assert "DEBUG" not in captured["environment"]


@pytest.mark.parametrize("name", ["OPENAI_API_KEY", "LLM_HOST", "EMBEDDING_URL"])
def test_provider_environment_is_named_but_value_is_never_reported(
    tmp_path, monkeypatch, capsys, name
):
    module = _module()
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setattr(module, "ensure_engine_ready", lambda **_kwargs: _Verification())
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setattr(module, "load_source_environment", lambda: None)
    for name in PROVIDER_ENV_AUTHORITIES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(name, "never-print-this-value")
    assert module.main(["--data-dir", str(data), "check"]) == 1
    error = capsys.readouterr().err
    assert name in error
    assert "never-print-this-value" not in error


def test_runtime_command_reports_admitted_components(capsys):
    module = _module()
    assert module.main(["runtime", "--repo-root", str(SCRIPT.parents[1])]) == 0
    report = capsys.readouterr().out
    assert '"ok": true' in report
    assert '"kind": "python"' in report
    assert '"kind": "lifetools"' in report
    assert '"kind": "memery_worker"' in report


@pytest.mark.parametrize("flag", ["-testing", "--testing"])
def test_testing_serve_uses_private_profile_and_dedicated_loopback(tmp_path, monkeypatch, flag):
    from scripts import testing_environment, testing_profile
    module = _module()
    root = tmp_path / "open-clank-testing"
    data = root / "data"
    data.mkdir(parents=True)
    (data / testing_profile.MARKER).write_text('{"version":1,"source_id":"' + "a"*64 + '"}')
    events = []
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path))
    monkeypatch.setenv("DATABASE_URL", "sqlite:////live/app.db")
    monkeypatch.setattr(module, "load_source_environment", lambda: pytest.fail("loaded live dotenv"))
    monkeypatch.setattr(module, "verify_portable_payload", lambda: None)

    def seed(source, destination):
        pytest.fail("serving tried to read the live profile")

    def configure(private_root, data, app):
        events.append(("configure", private_root, data))
        monkeypatch.setenv("OPEN_CLANK_DATA_DIR", str(data))
        monkeypatch.setenv("OPEN_CLANK_ENGINE_BIN", "/test/engine")
        monkeypatch.setenv("OPEN_CLANK_TESTING", "1")
        monkeypatch.setenv("APP_BIND", "127.0.0.2")
        monkeypatch.delenv("DATABASE_URL")

    def prepare(data, *, testing):
        assert testing
        events.append(("admit", data))
        return data, {"complete": True}, _Verification()

    def exec_server(executable, argv, env):
        assert argv[argv.index("--host") + 1] == "127.0.0.2"
        assert argv[argv.index("--port") + 1] == "7787"
        assert env["OPEN_CLANK_DATA_DIR"] == str(root / "data")
        assert "DATABASE_URL" not in env
        module.os.close(int(env["OPEN_CLANK_TESTING_LAUNCH_FD"]))
        raise RuntimeError("service verified")

    monkeypatch.setattr(module, "_require_testing_service", lambda: None)
    monkeypatch.setattr(testing_profile, "prepare_testing_profile", seed)
    monkeypatch.setattr(testing_environment, "configure_testing_environment", configure)
    monkeypatch.setattr(module, "prepare_service", prepare)
    monkeypatch.setattr(module.os, "execvpe", exec_server)
    with pytest.raises(RuntimeError, match="service verified"):
        module.main(["--resume-testing", "--data-dir", str(data), "serve", flag])
    assert events == [("configure", root, root / "data"),
                      ("admit", root / "data")]


def test_unflagged_launch_cannot_resume_testing(tmp_path, monkeypatch):
    module = _module()
    (tmp_path / ".openclank-testing-profile.json").write_text("{}")
    for key in ("OPEN_CLANK_TESTING", "OPEN_CLANK_TESTING_LAUNCH_FD"):
        monkeypatch.setenv(key, "1")
    monkeypatch.setattr(module, "verify_portable_payload", lambda: None)
    assert module.main(["--data-dir", str(tmp_path), "check"]) == 1
    assert "OPEN_CLANK_TESTING" not in module.os.environ
    assert "OPEN_CLANK_TESTING_LAUNCH_FD" not in module.os.environ
