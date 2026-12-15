"""Checked local reads of a file already selected by its managed provider."""

from __future__ import annotations

import os
import stat
from typing import BinaryIO

from src.openclank.files_facade import FilesFacadeError, ProviderContent


def open_provider_file(content: ProviderContent) -> tuple[BinaryIO, os.stat_result]:
    """Open once and transfer ownership of the verified descriptor to the caller."""
    def opener(path: str, flags: int) -> int:
        return os.open(path, flags | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))

    try:
        handle = open(content.path, "rb", opener=opener)
    except OSError as exc:
        raise FilesFacadeError("resource content is unavailable", code="resource_unavailable") from exc
    try:
        current = os.fstat(handle.fileno())
        identity = (current.st_dev, current.st_ino, current.st_size, current.st_mtime_ns)
        if not stat.S_ISREG(current.st_mode) or (
            content.expected_identity is not None and identity != content.expected_identity
        ):
            raise FilesFacadeError("resource changed before it could be opened", code="resource_changed")
        return handle, current
    except OSError as exc:
        handle.close()
        raise FilesFacadeError("resource content is unavailable", code="resource_unavailable") from exc
    except BaseException:
        handle.close()
        raise


def read_bounded_provider_file(content: ProviderContent, limit: int) -> bytes:
    handle, current = open_provider_file(content)
    with handle:
        if current.st_size > limit:
            raise FilesFacadeError("attachment exceeds the configured limit", code="upload_too_large")
        return handle.read(limit + 1)
