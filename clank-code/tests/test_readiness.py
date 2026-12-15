"""Tests for the readiness / integrity self-check (src/readiness.py)."""

from types import SimpleNamespace

from src.readiness import check_readiness


def test_readiness_reports_core_subsystems():
    result = check_readiness(
        engine_verifier=lambda: SimpleNamespace(
            ok=True,
            version="test",
            target="test-target",
            source_sha256="0" * 64,
            errors=(),
        ),
        supervisor=SimpleNamespace(readiness=lambda: {"ok": True}),
    )

    assert {"ready", "version", "checks", "timestamp"}.issubset(result.keys())
    checks = result["checks"]
    for name in ("database", "data_dir", "local_first", "engine", "engine_supervisor"):
        assert name in checks, f"missing check: {name}"

    # In the dev/test environment the local SQLite DB and data dir are present,
    # so the critical checks must pass and overall readiness must be True.
    assert checks["database"]["ok"] is True, checks["database"]
    assert checks["data_dir"]["ok"] is True, checks["data_dir"]
    assert result["ready"] is True, result


def test_local_first_check_is_informational_never_fatal():
    result = check_readiness(
        engine_verifier=lambda: SimpleNamespace(ok=True, errors=()),
        supervisor=SimpleNamespace(readiness=lambda: {"ok": True}),
    )
    lf = result["checks"]["local_first"]
    # local_first reports whether storage stays on-host but must never gate
    # readiness — a remote database is a valid deployment.
    assert lf["ok"] is True
    assert "local" in lf


def test_missing_engine_or_supervisor_fails_readiness():
    result = check_readiness(
        engine_verifier=lambda: SimpleNamespace(ok=False, errors=("missing",)),
    )
    assert result["ready"] is False
    assert result["checks"]["engine"]["ok"] is False
    assert result["checks"]["engine_supervisor"]["ok"] is False


def test_guarded_chat_readiness_tracks_startup_and_driver_shutdown():
    supervisor = SimpleNamespace(readiness=lambda: {"ok": True})
    options = dict(supervisor=supervisor, engine_verifier=lambda: SimpleNamespace(ok=True, errors=()))
    failed = check_readiness(**options, native_foreground_error="reconciliation pending")
    assert not failed["ready"]
    assert failed["checks"]["native_foreground"]["error"] == "reconciliation pending"

    health = {"ok": True, "transport": True}
    supervisor.guarded_native_foreground = SimpleNamespace(
        native=SimpleNamespace(readiness=lambda: dict(health))
    )
    assert check_readiness(**options)["ready"]
    health.update(ok=False, transport=False)
    stopped = check_readiness(**options)
    assert not stopped["ready"]
    assert stopped["checks"]["engine_supervisor"]["ok"]
    assert "disconnected" in stopped["checks"]["native_foreground"]["error"]


def test_legacy_chat_secondary_readiness_tracks_driver_shutdown():
    health = {"ok": True, "transport": True}
    options = dict(
        supervisor=SimpleNamespace(readiness=lambda: {"ok": True}),
        engine_verifier=lambda: SimpleNamespace(ok=True, errors=()),
        native_foreground_process=SimpleNamespace(supervisor=SimpleNamespace(readiness=lambda: dict(health))),
    )
    assert check_readiness(**options)["checks"]["native_foreground"] == health
    health.update(ok=False, transport=False)
    assert not check_readiness(**options)["ready"]
