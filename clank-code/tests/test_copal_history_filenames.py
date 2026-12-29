"""History identifiers must survive filesystem naming differences and restarts."""

import json
import os

import pytest

from src.openclank.copal_loose import LooseCopalBridge


def call(bridge, operation, **args):
    return bridge._call_sync(operation, {"owner": "alice", "workspace_id": "home", **args})


@pytest.fixture
def revisions(tmp_path):
    bridge = LooseCopalBridge(tmp_path)
    first = call(bridge, "create", name="Journal.md", content="café\r\n")["doc"]
    call(bridge, "checkpoint", id=first["id"], message="original")
    second = call(bridge, "write", id=first["id"], base=first["head"], content="edited\n")["doc"]
    directory = bridge._vault("alice", "home") / ".copal" / "history" / first["id"]
    return LooseCopalBridge(tmp_path), first, second, directory


def test_write_diff_and_restore_preserve_public_heads(revisions):
    bridge, first, second, directory = revisions
    head = first["head"]
    assert head.startswith("sha256:") and head.endswith(":7")
    stem = head.replace(":", "-") if os.name == "nt" else head
    snapshot = json.loads((directory / f"{stem}.json").read_text(encoding="utf-8"))
    assert snapshot["commit"] == snapshot["head"] == head
    changes = call(bridge, "history", id=first["id"])["changes"]
    assert [row["commit"] for row in changes].count(head) == 1
    diff = call(bridge, "diff", **{"id": first["id"], "from": head, "to": second["head"]})
    assert "-café" in diff["diff"] and "+edited" in diff["diff"]
    restored = call(bridge, "restore", id=first["id"], commit=head)["doc"]
    assert restored["head"] == head and restored["text"] == "café\r\n"
    undone = call(bridge, "restore", id=first["id"], commit=second["head"])["doc"]
    assert undone["text"] == "edited\n"


def test_checkpoint_filename_remains_restorable(revisions):
    bridge, first, _, directory = revisions
    checkpoint, = directory.glob("checkpoint-*.json")
    restored = call(bridge, "restore", id=first["id"], commit=checkpoint.stem)["doc"]
    assert restored["head"] == first["head"]
    assert restored["text"] == "café\r\n"


@pytest.mark.skipif(os.name == "nt", reason="Legacy colon filenames require a POSIX filesystem")
def test_posix_reads_portable_windows_history_without_duplicating_it(revisions):
    bridge, first, _, directory = revisions
    head = first["head"]
    legacy = directory / f"{head}.json"
    portable = directory / (head.replace(":", "-") + ".json")
    legacy.rename(portable)
    restored = call(bridge, "restore", id=first["id"], commit=head)["doc"]
    assert restored["text"] == "café\r\n"
    call(bridge, "write", id=first["id"], base=head, content="next")
    assert portable.is_file() and not legacy.exists()
