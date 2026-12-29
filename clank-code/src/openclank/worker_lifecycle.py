"""Identify app-owned workers without initializing the server."""
from pathlib import Path


def _is_orphaned_open_clank_agent_worker(
    cmd: str,
    ppid: int,
    me: int,
    parent_cmd: str | None,
) -> bool:
    """Return whether this is an orphaned bundled Open Clank agent worker.

    Match both the repository-owned binary and its ``acp`` command. Personal
    ``mimo serve`` processes on the same PC are outside Open Clank's lifecycle
    and must never be touched.
    """
    bundled_binary = str((Path(__file__).resolve().parents[2] / "bin" / "mimo").resolve())
    argv = cmd.split()
    if len(argv) < 2 or argv[0] != bundled_binary or argv[1] != "acp":
        return False
    if ppid == me:
        return False
    if parent_cmd is not None and "app.py" in parent_cmd:
        return False
    return True
