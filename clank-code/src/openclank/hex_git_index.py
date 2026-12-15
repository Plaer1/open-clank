"""Host-side Git index projection for native Hex policy workers."""

import hashlib
import os
from pathlib import Path
import shutil
import subprocess


def git_index_projection(root: Path, read_index):
    """Snapshot index names, not private Git payloads, for contained checks."""
    if not any((parent / ".git").exists() or (parent / ".git").is_symlink()
               for parent in (root, *root.parents)):
        def verify_non_git():
            if any((parent / ".git").exists() or (parent / ".git").is_symlink()
                   for parent in (root, *root.parents)):
                raise ValueError("Git authority appeared during native policy validation")
        return "non-git", (), verify_non_git
    executable = shutil.which("git")
    if not executable:
        raise ValueError("native policy Git index authority is unavailable")
    prefix = [executable, "--no-optional-locks", "-c", "core.fsmonitor=false",
              "-c", "core.untrackedCache=false"]

    def query(arguments):
        result = subprocess.run(prefix + arguments, cwd=root, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                timeout=10, check=False)
        if result.returncode != 0 or len(result.stdout) > 16 * 1024 ** 2:
            raise ValueError("native policy Git index query failed or exceeded its bound")
        return result.stdout

    index = Path(os.fsdecode(query(["rev-parse", "--path-format=absolute", "--git-path", "index"]).rstrip(b"\r\n")))
    if not index.is_absolute():
        raise ValueError("native policy Git index locator was not absolute")

    def identity():
        try:
            before = index.lstat()
        except FileNotFoundError:
            return None
        payload = read_index(index)
        return (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns,
                before.st_ctime_ns, hashlib.sha256(payload).hexdigest())

    def cached_paths():
        paths = tuple(sorted({value.decode("utf-8", errors="surrogateescape")
                              for value in query(["--literal-pathspecs", "ls-files", "--cached", "-z"]).split(b"\0") if value}))
        if len(paths) > 100000:
            raise ValueError("native policy Git index exceeds the 100,000-path limit")
        return paths

    original = identity()
    paths = cached_paths()
    if len(paths) > 100000 or identity() != original:
        raise ValueError("native policy Git index changed while taking its projection")

    def verify():
        current_index = Path(os.fsdecode(query(["rev-parse", "--path-format=absolute", "--git-path", "index"]).rstrip(b"\r\n")))
        if current_index != index or identity() != original or cached_paths() != paths or identity() != original:
            raise ValueError("native policy Git index changed during validation")
    return "git", paths, verify
