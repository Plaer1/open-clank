"""Live metadata index of private sidecars in the account's workspaces."""

import base64
import binascii

from services.graph_disk_cache import workspace_sidecar
from src.auth_helpers import copal_owner_for_user
from src.openclank.copal_loose import LooseCopalRepository
from src.openclank.workspace_policy_service import (
    WorkspacePolicyServiceError,
    resolve_owned_workspace,
)

_AREAS = ("futures", "robonotes", "references", "artifacts", "archive", "hexes", "graphs")


def list_sidecars(owner, auth, repository, bridge):
    items = []

    def inspect(root, workspace, name, kind):
        try:
            folder = workspace_sidecar(root)
            if folder is None or not folder.is_dir():
                return
            areas = [
                area for area in _AREAS
                if not (folder / area).is_symlink() and (folder / area).is_dir()
            ]
        except (OSError, RuntimeError):
            return
        items.append({"workspace": workspace, "name": name, "kind": kind, "areas": areas})

    account = auth.account_id(owner) if auth else None
    if account and repository is not None:
        for workspace in repository.list_workspaces(owner_subject_id=account):
            try:
                binding = resolve_owned_workspace(
                    repository, workspace_id=workspace.id, owner_username=owner,
                    auth_manager=auth, purpose="app_folder", observation_only=True,
                )
            except WorkspacePolicyServiceError:
                continue
            inspect(binding.path, workspace.id, workspace.name, "workspace")

    if isinstance(bridge, LooseCopalRepository):
        owner_root = bridge.data_dir / bridge._segment(copal_owner_for_user(owner))
        try:
            vaults = list(owner_root.iterdir()) if not owner_root.is_symlink() else []
        except OSError:
            vaults = []
        for vault in vaults:
            try:
                workspace = base64.urlsafe_b64decode(vault.name + "=" * (-len(vault.name) % 4)).decode()
            except (UnicodeError, binascii.Error, ValueError):
                continue
            if not workspace or bridge._segment(workspace) != vault.name:
                continue
            inspect(vault, workspace, workspace, "journal")

    return sorted(items, key=lambda item: (item["kind"], item["name"].casefold(), item["workspace"]))
