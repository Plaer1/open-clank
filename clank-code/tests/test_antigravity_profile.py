import os

import pytest

from services.search import antigravity_profile as agy


@pytest.mark.skipif(not agy.sys.platform.startswith("linux"), reason="Linux-only profile")
def test_profile_enrollment_and_account_environment(tmp_path, monkeypatch):
    monkeypatch.setattr(agy, "DATA_DIR", str(tmp_path))
    monkeypatch.setattr(agy.shutil, "which", lambda _: "/opt/agy")
    monkeypatch.setenv("GEMINI_API_KEY", "sentinel")
    monkeypatch.setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/other/bus")
    assert not agy.research_available("account-a")
    home = agy._profile("account-a")
    home.parent.mkdir(mode=0o700)
    home.mkdir(mode=0o700)
    (home / "enrolled").touch(mode=0o600)
    cmd, env = agy.research_launch("account-a")
    assert cmd == ["/opt/agy"]
    assert env["HOME"] == str(home) and "GEMINI_API_KEY" not in env
    assert env["DBUS_SESSION_BUS_ADDRESS"] != os.environ["DBUS_SESSION_BUS_ADDRESS"]
    assert not agy.research_available("account-b")
    assert not agy.research_available("account-../../account-a")
    home.chmod(0o755)
    assert not agy.research_available("account-a")


@pytest.mark.skipif(not agy.sys.platform.startswith("linux"), reason="Linux-only profile")
def test_connect_checks_cli_auth_before_enrollment(tmp_path, monkeypatch):
    monkeypatch.setenv("SSH_CONNECTION", "host 1 remote 22")
    auth = tmp_path / "auth.json"
    auth.write_text('{"users":{"tester":{"account_id":"account-test"}}}')
    monkeypatch.setattr(agy, "AUTH_FILE", str(auth))
    monkeypatch.setattr(agy, "DATA_DIR", str(tmp_path))
    monkeypatch.setattr(agy.shutil, "which", lambda _: "/opt/agy")
    monkeypatch.setattr(agy.sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(agy.os, "ttyname", lambda _: "/dev/pts/2")
    from types import SimpleNamespace
    status = 1
    def cli(cmd, **options):
        assert options["cwd"] == tmp_path / "antigravity-research" / "account-test"
        assert options["env"]["DBUS_SESSION_BUS_ADDRESS"] == "unix:path=/dev/null"
        return SimpleNamespace(returncode=status if cmd[-1] == "models" else 0)
    monkeypatch.setattr(agy.subprocess, "run", cli)
    with pytest.raises(SystemExit):
        agy.main(["connect", "tester"])
    assert not agy.research_available("account-test")
    status = 0
    agy.main(["connect", "tester"])
    assert agy.research_available("account-test")
    agy.main(["disconnect", "tester"])
    assert not agy.research_available("account-test")
