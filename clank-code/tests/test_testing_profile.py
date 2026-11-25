import concurrent.futures
from contextlib import closing
import json
from pathlib import Path
import sqlite3

import pytest

pytest.importorskip("fcntl", reason="Linux testing launcher")
from scripts import testing_profile as profile


def test_open_testing_seeds_committed_wal_and_private_files_once(tmp_path):
    live = tmp_path / "live"
    live.mkdir()
    target = tmp_path / "test-profile" / "data"
    with closing(sqlite3.connect(live / "app.db")) as writer:
        writer.execute("PRAGMA journal_mode=WAL")
        writer.execute("PRAGMA wal_autocheckpoint=0")
        writer.execute("CREATE TABLE messages(text)")
        writer.execute("INSERT INTO messages VALUES('committed')")
        writer.commit()
        writer.execute("INSERT INTO messages VALUES('uncommitted')")
        (live / "settings.json").write_text('{"font":"Comic Clank"}')
        (live / "auth.json").write_text('{"users":{}}')
        (live / "sessions.json").write_text('{"live-token":{}}')
        (live / "outside-link").symlink_to(tmp_path)
        journal = live / "copal-vaults" / "journal"
        journal.mkdir(parents=True)
        (journal / "page.md").write_text("original")
        (journal / "memo-wal").write_text("ordinary file")
        (live / "peer").hardlink_to(journal / "page.md")

        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            runs = [pool.submit(profile.prepare_testing_profile, live, target) for _ in range(2)]
            assert all(run.result(timeout=15) == target for run in runs)

        with closing(sqlite3.connect(target / "app.db")) as test:
            assert test.execute("SELECT text FROM messages").fetchall() == [("committed",)]
            test.execute("INSERT INTO messages VALUES('testing')")
            test.commit()
        writer.rollback()
        assert writer.execute("SELECT text FROM messages").fetchall() == [("committed",)]

    assert not (target / "outside-link").exists()
    assert not (target / "sessions.json").exists()
    assert (target / "auth.json").read_text() == (live / "auth.json").read_text()
    assert json.loads((target / "settings.json").read_text())["font"] == "Comic Clank"
    assert (target / "copal-vaults/journal/memo-wal").read_text() == "ordinary file"
    (target / "peer").write_text("new content")
    assert (journal / "page.md").read_text() == "original"
    assert profile.prepare_testing_profile(live, target) == target
    assert (target / "peer").read_text() == "new content"
    assert target.stat().st_mode & 0o077 == 0


def test_root_grants_are_rebound_and_external_projects_disconnected(tmp_path):
    live = tmp_path / "live"
    live.mkdir()
    vault = live / "copal-vaults"
    vault.mkdir()
    target = tmp_path / "testing"
    with closing(sqlite3.connect(live / "app.db")) as db, db:
        db.execute("""CREATE TABLE file_policy_locations (
            id,canonical_path,canonical_key,display_path,platform_identity_json,availability,enabled)""")
        for key, path in [("external", tmp_path), ("internal", vault)]:
            db.execute("INSERT INTO file_policy_locations VALUES(?,?,?,?,?,?,1)",
                       (key, str(path), str(path), str(path), "{}", "available"))
        db.execute("CREATE TABLE file_policy_full_filesystem_access(subject_id,human,agent)")
        db.execute("INSERT INTO file_policy_full_filesystem_access VALUES ('owner',1,1)")
    profile.prepare_testing_profile(live, target)
    with closing(sqlite3.connect(target / "app.db")) as db:
        rows = {row[0]: row[1:] for row in db.execute(
            "SELECT id,canonical_path,enabled,platform_identity_json FROM file_policy_locations")}
        assert Path(rows["external"][0]).is_relative_to(target)
        assert rows["external"][1] == 0
        assert rows["internal"][:2] == (str(target / "copal-vaults"), 1)
        assert json.loads(rows["internal"][2])["inode"] == (target / "copal-vaults").stat().st_ino
        assert db.execute("SELECT human,agent FROM file_policy_full_filesystem_access").fetchone() == (0, 0)


def test_interrupted_snapshot_preserves_existing_live_and_retry(tmp_path):
    live = tmp_path / "live"
    live.mkdir()
    target = tmp_path / "testing"
    (live / "settings.json").write_text("malformed")
    with pytest.raises(ValueError):
        profile.prepare_testing_profile(live, target)
    assert not target.exists()
    assert not list(tmp_path.glob(".testing.seeding-*"))
    assert (live / "settings.json").read_text() == "malformed"
    (live / "settings.json").write_text("{}")
    profile.prepare_testing_profile(live, target)
    wrong = tmp_path / "different"
    wrong.mkdir()
    for source, dest in [(wrong, target), (live, live / "testing"), (target, tmp_path / "other")]:
        with pytest.raises(ValueError):
            profile.prepare_testing_profile(source, dest)


@pytest.mark.parametrize("readonly", [False, True])
def test_checkpointed_wal_and_copal_lock_leave_live_files_untouched(tmp_path, readonly):
    live = tmp_path / "live"
    live.mkdir()
    journal = live / "copal-vaults"
    journal.mkdir()
    lock = journal / ".copal-commit.lock"
    lock.touch(mode=0o400)
    database = live / "app.db"
    with closing(sqlite3.connect(database)) as db, db:
        assert db.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
        db.execute("CREATE TABLE journal_pages(title)")
        db.execute("INSERT INTO journal_pages VALUES ('test page')")
    assert not (live / "app.db-wal").exists()
    if readonly:
        live.chmod(0o500)
        database.chmod(0o400)
    try:
        target = profile.prepare_testing_profile(live, tmp_path / "test")
        with closing(sqlite3.connect(target / "app.db")) as copied:
            assert copied.execute("SELECT * FROM journal_pages").fetchall() == [("test page",)]
        assert not (live / "app.db-shm").exists()
    finally:
        live.chmod(0o700)
        database.chmod(0o600)


def test_test_instance_has_its_own_inbound_credentials(tmp_path):
    live = tmp_path / "live"
    live.mkdir()
    target = tmp_path / "testing"
    from core.auth import AuthManager

    original_auth = AuthManager(str(live / "auth.json"))
    assert original_auth.create_user("tester", "fixture-passphrase")
    original_cookie = original_auth.create_session("tester", "fixture-passphrase")
    assert original_cookie
    grants = ("api_tokens", "published_file_grants", "provider_refresh_leases", "provider_credential_leases")
    (live / "channels.json").write_text('{"token":"live-channel","channels":{"one":{}}}')
    with closing(sqlite3.connect(live / "app.db")) as db, db:
        for table in (*grants, "provider_accounts"):
            db.execute(f"CREATE TABLE {table}(id)")
            db.execute(f"INSERT INTO {table} VALUES ('live')")
    with closing(sqlite3.connect(live / "treehouse.sqlite3")) as db, db:
        db.execute("CREATE TABLE treehouse_grants(token_hash,recipient)")
        db.execute("INSERT INTO treehouse_grants VALUES('live-invite','learner')")
    profile.prepare_testing_profile(live, target)
    test_auth = AuthManager(str(target / "auth.json"))
    test_cookie = test_auth.create_session("tester", "fixture-passphrase")
    assert test_cookie and test_auth.validate_session(test_cookie)[0]
    assert original_auth.validate_session(original_cookie)[0]
    assert not test_auth.validate_session(original_cookie)[0]
    assert not original_auth.validate_session(test_cookie)[0]
    with closing(sqlite3.connect(target / "app.db")) as db, db:
        for table in grants:
            assert db.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,)
        db.execute("INSERT INTO api_tokens VALUES ('testing')")
        assert db.execute("SELECT id FROM provider_accounts").fetchall() == [("live",)]
    with closing(sqlite3.connect(live / "app.db")) as db:
        assert db.execute("SELECT id FROM api_tokens").fetchall() == [("live",)]
    assert json.loads((target / "channels.json").read_text()) == {"token": None, "channels": {"one": {}}}
    with closing(sqlite3.connect(target / "treehouse.sqlite3")) as db:
        digest, learner = db.execute("SELECT * FROM treehouse_grants").fetchone()
        assert digest != "live-invite" and learner == "learner"
