"""Native handle lifetime and filename checks for the Windows Files importer."""

import os

import pytest

from src.openclank import copal_loose_import as importer
from src.openclank.copal_errors import CopalBridgeError


pytestmark = pytest.mark.skipif(os.name != "nt", reason="Requires Windows file sharing semantics")


def test_windows_import_rejects_junctions_before_read_or_publication(tmp_path):
    import _winapi

    outside, root = tmp_path / "outside", tmp_path / "archive"
    outside.mkdir()
    root.mkdir()
    link = root / "alias"
    _winapi.CreateJunction(str(outside), str(link))
    with pytest.raises(CopalBridgeError):
        importer._collect(link)
    with pytest.raises(CopalBridgeError):
        importer._collect(root)
    with pytest.raises(CopalBridgeError):
        with importer._parent(root, "alias/new/entry.md", create=True):
            pytest.fail("junction accepted")
    assert not list(outside.iterdir())


def test_import_stage_requires_private_acl_even_with_valid_name_and_marker(tmp_path):
    from src.openclank.windows_import_stage import create_stage, is_private_stage

    stage = create_stage(tmp_path)
    assert is_private_stage(stage)
    ordinary = tmp_path / (".copal-import-" + "a" * 32)
    ordinary.mkdir()
    (ordinary / "owner.json").write_text(importer._json({"version": 1, "transaction": ordinary.name}))
    assert not is_private_stage(ordinary)
    importer._reclaim_orphans(type("Repo", (), {
        "data_dir": tmp_path,
        "_fsync_directory": staticmethod(lambda path: None),
    })())
    assert not stage.exists()
    assert (ordinary / "owner.json").exists()


def test_import_pins_parent_chain_only_during_publication(tmp_path):
    root = tmp_path / "vault"
    root.mkdir()
    relative = "notes/daily/Journal.md"
    with importer._parent(root, relative, create=True) as (parent, name):
        assert parent == root / "notes" / "daily"
        assert name == "Journal.md"
        for directory in (root, root / "notes", parent):
            with pytest.raises(PermissionError):
                directory.rename(directory.with_name("moved"))
        (parent / name).write_bytes(b"entry")

    parent.rename(parent.with_name("released"))
    (root / "notes").rename(root / "journal")
    root.rename(tmp_path / "moved")
    assert (tmp_path / "moved/journal/released/Journal.md").read_bytes() == b"entry"


def test_regular_import_read_blocks_replacement_and_releases_on_error(tmp_path):
    source = tmp_path / "entry.md"
    source.write_bytes(b"entry\r\n")
    replacement = tmp_path / "new.md"
    replacement.write_bytes(b"replacement")
    with pytest.raises(RuntimeError, match="interrupted"):
        with importer._regular(tmp_path, source.name) as stream:
            with pytest.raises(PermissionError):
                replacement.replace(source)
            assert stream.read() == b"entry\r\n"
            raise RuntimeError("interrupted")
    replacement.replace(source)
    assert source.read_bytes() == b"replacement"


def test_wrong_resource_types_cannot_be_opened_for_import(tmp_path):
    (tmp_path / "folder").mkdir()
    (tmp_path / "entry.md").write_bytes(b"entry")
    with pytest.raises(CopalBridgeError, match="unsafe import directory"):
        with importer._parent(tmp_path, "entry.md/nested.md", create=True):
            pytest.fail("regular file used as an import directory")
    with pytest.raises(CopalBridgeError, match="regular files"):
        with importer._regular(tmp_path, "folder"):
            pytest.fail("directory used as an import source file")
    assert (tmp_path / "entry.md").read_bytes() == b"entry"


@pytest.mark.parametrize("relative", [
    "notes/CON.txt", "notes/prn.md", "notes/aux", "notes/NUL.txt", "notes/com1.md",
    "notes/LPT9.txt", "notes/nul/file.md", "notes/entry.md:stream", "notes/alias./entry.md",
    "notes/trailing ", "notes/bad?name", "notes/bad\x1fname",
])
def test_invalid_import_name_rejected_before_parent_creation(tmp_path, relative):
    with pytest.raises(CopalBridgeError, match="invalid import relative path"):
        with importer._parent(tmp_path, relative, create=True):
            pytest.fail("invalid import path yielded a destination")
    assert not (tmp_path / "notes").exists()
