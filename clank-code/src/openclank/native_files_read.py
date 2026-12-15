"""Host-owned text reads for one explicitly admitted native Files tool."""

from __future__ import annotations

import os
from pathlib import Path
from collections.abc import Callable


MAX_BYTES = 16 * 1024


def _workspace_relative_path(workspace: str, relative_path: str) -> str | None:
    if (
        not isinstance(relative_path, str)
        or not relative_path
        or len(relative_path.encode("utf-8", "surrogatepass")) > 1024
        or any(part in {"", ".", ".."} for part in relative_path.split("/"))
        or any(char in "\\:" or ord(char) < 32 or ord(char) == 127 for char in relative_path)
    ):
        return None
    return str(Path(workspace).joinpath(*relative_path.split("/")))


def _chat_workspace_current(owner: str, chat_id: str, workspace_id: str) -> bool:
    from core.database import Session, SessionLocal

    with SessionLocal() as db:
        chat = db.query(Session.workspace_id, Session.mimo_state).filter_by(id=chat_id, owner=owner).first()
        return bool(chat is not None and (chat.workspace_id or "") == (workspace_id or "")
                    and "directory_retired_by" not in (chat.mimo_state or {}))


async def read_workspace_text(
    *, owner: str, account_id: str, chat_id: str, workspace: str,
    workspace_id: str, relative_path: str, current: Callable[[], bool],
    retain_authority: Callable[[Callable[[], bool]], None] | None = None,
) -> tuple[str | None, bool]:
    from sqlalchemy.exc import SQLAlchemyError

    from src.openclank.file_policy import FilePolicyError
    from src.openclank.files_service_client import AgentFilesClient, FilesServiceError
    from src.openclank.filesystem_registry import FilesystemRegistryError, FilesystemRootRegistry
    from src.openclank.operation_approvals import _authority_context

    denied = (None, False)
    if not workspace_id or not os.path.isabs(workspace) or not current():
        return denied
    path = _workspace_relative_path(workspace, relative_path)
    if path is None:
        return denied
    registry_path = os.environ.get("OPEN_CLANK_FILES_REGISTRY")
    def grant_current() -> bool:
        try:
            return registry.generation() == scope["generation"] and _chat_workspace_current(owner, chat_id, workspace_id)
        except (FilePolicyError, FilesystemRegistryError, SQLAlchemyError, OSError, ValueError):
            return False

    try:
        if not _chat_workspace_current(owner, chat_id, workspace_id):
            return denied
        registry = FilesystemRootRegistry(registry_path) if registry_path else FilesystemRootRegistry()
        authority = _authority_context(owner, repository=registry.repository)
        if authority is None or authority[1] != account_id:
            return denied
        scope = registry.agent_scope(
            owner, workspace, workspace_id=workspace_id, chat_id=chat_id, registered_only=True,
        )
        folder = scope.get("active_folder") or {}
        if (
            folder.get("canonical_path") != workspace
            or "read" not in (folder.get("capabilities") or ())
            or not current()
        ):
            return denied
        client = AgentFilesClient(
            owner, workspace, workspace_id=workspace_id, chat_id=chat_id,
            policy_generation=scope["generation"], registered_only=True,
        )
        try:
            data = (await client.request("read_text_preview", path, {"max_bytes": MAX_BYTES})).get("data")
        finally:
            client.close()
        if not grant_current() or not current():
            return denied
    except (FilePolicyError, FilesServiceError, FilesystemRegistryError, SQLAlchemyError, OSError, ValueError):
        return denied
    if not isinstance(data, dict) or type(data.get("truncated")) is not bool:
        return denied
    text = data.get("text")
    if not isinstance(text, str) or "\0" in text:
        return denied
    encoded = text.encode("utf-8")
    if retain_authority is not None:
        retain_authority(grant_current)
    return encoded[:MAX_BYTES].decode("utf-8", "ignore"), data["truncated"] or len(encoded) > MAX_BYTES
