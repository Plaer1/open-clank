"""Authenticated canonical file-policy state and scoped reset API."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from src.openclank.file_policy import FilePolicyError, FilePolicyRepository
from src.openclank.files_principal import files_principal
from src.openclank.files_service_client import close_all_clients, close_clients_for_owner
from src.openclank.filesystem_registry import FilesystemRegistryError, FilesystemRootRegistry
from src.openclank.media_attachment_targets import adopt_loose_media_for_workspace
from src.openclank.history_capture import trusted_tool_context
from src.openclank.workspace_policy_service import (
    WorkspacePolicyServiceError,
    bind_workspace_path,
    resolve_workspace_binding,
    workspace_view,
)


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ResetRequest(_StrictModel):
    scope: Literal["chat", "workspace", "location", "all_agent"]
    chat_id: str | None = Field(default=None, min_length=1, max_length=256)
    workspace_id: str | None = Field(default=None, min_length=1, max_length=256)
    location_id: str | None = Field(default=None, min_length=1, max_length=256)


class CreateLocationRequest(_StrictModel):
    path: str = Field(min_length=1, max_length=4096)
    kind: Literal["exact_file", "directory", "whole_root"]
    capabilities: list[Literal["read", "write"]] = Field(min_length=1, max_length=2)
    app_access: StrictBool = False
    agent_access: StrictBool = False


class FullFilesystemAccessRequest(_StrictModel):
    scope: Literal["human", "agent"]
    enabled: StrictBool


class PeopleAccessRequest(_StrictModel):
    subject_username: str = Field(min_length=1, max_length=128)
    location_id: str = Field(min_length=1, max_length=256)
    capabilities: list[Literal["read", "write"]] = Field(min_length=1, max_length=2)


class UpdatePeopleAccessRequest(_StrictModel):
    capabilities: list[Literal["read", "write"]] | None = Field(default=None, min_length=1, max_length=2)
    enabled: bool | None = None


class AgentAccessRequest(_StrictModel):
    location_id: str = Field(min_length=1, max_length=256)
    capabilities: list[Literal["read", "write"]] = Field(min_length=1, max_length=2)


class UpdateAgentAccessRequest(_StrictModel):
    capabilities: list[Literal["read", "write"]] | None = Field(default=None, min_length=1, max_length=2)
    enabled: bool | None = None


class WorkspacePathRequest(_StrictModel):
    path: str = Field(min_length=1, max_length=4096)
    purpose: Literal["app_folder", "agent_workspace"]
    name: str | None = Field(default=None, min_length=1, max_length=200)


class WorkspaceIndexRequest(_StrictModel):
    purpose: Literal["app_folder", "agent_workspace"] = "agent_workspace"
    subscriber_id: str = Field(min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9:_-]+$")
    session_id: str | None = Field(default=None, min_length=1, max_length=256)
    removal_confirmation: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    replace_stale_root: bool = False


class UpdateOperationApprovalRequest(_StrictModel):
    enabled: bool | None = None
    expires_unix_ms: int | None = Field(default=None, ge=0)


class UpdateWorkspaceRequest(_StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    archived: bool | None = None
    expected_revision: int | None = Field(default=None, ge=1)




def setup_file_policy_routes(
    *,
    repository: FilePolicyRepository | None = None,
    filesystem_registry: FilesystemRootRegistry | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/file-policy", tags=["file-policy"])
    policy = repository or FilePolicyRepository()
    registry = filesystem_registry or FilesystemRootRegistry(repository=policy)

    def principal(request: Request) -> tuple[str, str, bool]:
        return files_principal(request, repository=policy, management=True)

    def location_view(location) -> dict:
        return {
            "id": location.id,
            "kind": location.kind,
            "display_path": location.display_path,
            "canonical_path": location.canonical_path,
            "capabilities": list(location.capabilities),
            "availability": location.availability,
            "enabled": location.enabled,
            "generation": location.generation,
            "revision": location.revision,
        }

    def binding_view(binding) -> dict:
        return {
            "id": binding.id,
            "binding_class": binding.binding_class,
            "subject_kind": binding.subject_kind,
            "subject_id": binding.subject_id,
            "subject_username": policy.username_for_subject(binding.subject_id),
            "approval": policy.approval_details(binding.id) if binding.binding_class == "operation" else None,
            "location_id": binding.location_id,
            "workspace_id": binding.workspace_id,
            "chat_id": binding.chat_id,
            "operation": binding.operation,
            "capabilities": list(binding.capabilities),
            "lifetime": binding.lifetime,
            "status": binding.status,
            "remaining_uses": binding.remaining_uses,
            "expires_unix_ms": binding.expires_unix_ms,
            "generation": binding.generation,
            "revision": binding.revision,
            "imported": bool(binding.migration_source),
        }

    def effective_scope(subject_id, is_admin):
        rows = []
        for location in policy.list_locations():
            app_caps = []
            agent_caps = []
            for capability in location.capabilities:
                if policy.resolve(subject_id=subject_id, is_admin=is_admin, origin="app", location_id=location.id, capability=capability).allowed:
                    app_caps.append(capability)
                if policy.resolve(subject_id=subject_id, is_admin=is_admin, origin="agent", location_id=location.id, capability=capability).allowed:
                    agent_caps.append(capability)
            if app_caps or agent_caps:
                rows.append({"location_id": location.id, "app_capabilities": app_caps, "agent_capabilities": agent_caps})
        return {"host": is_admin, "generation": policy.generation(), "locations": rows}

    @router.get("/state")
    async def state(request: Request, include_inactive: bool = False):
        subject_id, username, is_admin = principal(request)
        auth = request.app.state.auth_manager
        eligible = auth.filesystem_access_eligible(username, subject_id)
        broad = policy.full_filesystem_access(subject_id) if eligible else {"human": False, "agent": False}
        bindings = policy.list_bindings(
            subject_id=None if is_admin else subject_id,
            include_inactive=bool(include_inactive),
        )
        if is_admin:
            # Admins manage shared filesystem authority. Private operation
            # approvals and their target descriptions belong to the approver.
            bindings = [b for b in bindings if b.binding_class != "operation" or b.subject_id == subject_id]
            locations = policy.list_locations(include_disabled=bool(include_inactive))
            workspaces = policy.list_workspaces(include_archived=bool(include_inactive))
        else:
            location_ids = {binding.location_id for binding in bindings if binding.location_id}
            locations = []
            for location_id in sorted(location_ids):
                try:
                    locations.append(policy.get_location(location_id))
                except FilePolicyError as error:
                    if error.code != "location_not_found":
                        raise
            workspaces = policy.list_workspaces(
                owner_subject_id=subject_id,
                include_archived=bool(include_inactive),
            )
        return {
            "version": 1,
            "generation": policy.generation(),
            "subject_id": subject_id,
            "is_admin": is_admin,
            "reset_scopes": ["chat", "workspace", "location", "all_agent"],
            "locations": [location_view(location) for location in locations],
            "workspaces": [
                {
                    "id": workspace.id,
                    "owner_subject_id": workspace.owner_subject_id,
                    "name": workspace.name,
                    "location_id": workspace.location_id,
                    "relative_folder": workspace.relative_folder,
                    "archived": workspace.archived,
                    "can_update": is_admin or workspace.owner_subject_id == subject_id,
                    "can_reset": workspace.owner_subject_id == subject_id,
                    "generation": workspace.generation,
                    "revision": workspace.revision,
                }
                for workspace in workspaces
            ],
            "bindings": [binding_view(binding) for binding in bindings],
            "operation_approvals": [binding_view(binding) for binding in bindings if binding.binding_class == "operation"],
            "effective_scope": {**effective_scope(subject_id, False), "host": broad["human"]},
            "full_filesystem_access": {"eligible": eligible, **broad},
        }

    @router.put("/full-filesystem-access")
    async def set_full_filesystem_access(body: FullFilesystemAccessRequest, request: Request):
        subject_id, username, _is_admin = principal(request)
        auth = request.app.state.auth_manager
        cookie = request.cookies.get("open_clank_session")
        if (getattr(request.state, "api_token", False) or getattr(request.state, "internal_tool_authenticated", False)
                or not cookie or auth.get_username_for_token(cookie) != username):
            raise HTTPException(401, "Browser session required")
        if request.headers.get("X-Openclank-Account") != subject_id:
            raise HTTPException(409, "The active account changed")
        result = auth.set_filesystem_access(
            username, subject_id, body.scope, body.enabled, repository=policy,
        )
        if result is None:
            raise HTTPException(403, "Only the signed-in owner or an administrator can change full filesystem access")
        broad, generation, changed = result
        if changed:
            close_clients_for_owner(username)
            if body.scope == "agent":
                from src.agent_tools.filesystem_tools import reject_file_approval_scope

                reject_file_approval_scope(owner=username, all_pending=True)
        return {"version": 1, "generation": generation, "full_filesystem_access": {"eligible": True, **broad}}

    @router.get("/location-presets")
    async def location_presets(request: Request):
        """Return admin-only host presets; final creation still revalidates."""

        _subject_id, _username, is_admin = principal(request)
        if not is_admin:
            raise HTTPException(403, "Only an administrator can inspect host Location presets")
        home = str(Path.home().expanduser().resolve(strict=False))
        roots: list[dict[str, str]] = []
        if os.name == "nt":
            list_drives = getattr(os, "listdrives", None)
            drives = list_drives() if callable(list_drives) else [
                f"{letter}:\\" for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ" if Path(f"{letter}:\\").is_dir()
            ]
            roots.extend({"name": str(drive), "path": str(Path(drive).resolve(strict=False))} for drive in drives)
        else:
            roots.append({"name": "Whole disk /", "path": "/"})
            if Path("/Volumes").is_dir():
                try:
                    roots.extend(
                        {"name": volume.name, "path": str(volume.resolve(strict=False))}
                        for volume in sorted(Path("/Volumes").iterdir(), key=lambda item: item.name.casefold())
                        if volume.is_dir()
                    )
                except OSError:
                    pass
        return {
            "version": 1,
            "home": home,
            "whole_roots": roots,
            "os_managed": True,
        }

    def reset_args(body: ResetRequest) -> dict:
        return {
            "scope": body.scope,
            "chat_id": body.chat_id,
            "workspace_id": body.workspace_id,
            "location_id": body.location_id,
        }

    def reset_workspace_ids(body: ResetRequest, subject_id: str):
        if body.scope == "workspace" and body.workspace_id:
            workspace = policy.get_workspace(str(body.workspace_id or ""))
            if workspace.owner_subject_id != subject_id:
                raise HTTPException(404, "Workspace was not found")
            return (workspace.id,)
        if body.scope == "location" and body.location_id:
            ids = tuple(workspace.id for workspace in policy.list_workspaces(owner_subject_id=subject_id, include_archived=True) if workspace.location_id == body.location_id)
            if not ids and not any(b.location_id == body.location_id for b in policy.list_bindings(subject_id=subject_id, include_inactive=True)):
                raise FilePolicyError("Location was not found", code="location_not_found")
            return ids
        return ()

    def raise_policy(error: FilePolicyError) -> None:
        status = 404 if error.code.endswith("_not_found") else 400
        raise HTTPException(status, detail={"code": error.code, "message": str(error)}) from error

    async def reject_native_pending(state, owner, session_id="", workspace_id=""):
        from src.openclank.foreground_admission import native_foreground_supervisor
        supervisor = native_foreground_supervisor(state)
        lookup = getattr(supervisor, "native_permission_handler_for", None)
        handler = lookup(owner) if callable(lookup) else None
        if handler is None:
            return 0
        if workspace_id:
            return await handler.reject_pending(owner=owner, workspace_id=workspace_id)
        return await handler.reject_pending(owner=owner, session_id=session_id)

    def raise_workspace(error: WorkspacePolicyServiceError, *, resolving: bool = False) -> None:
        if error.code == "workspace_denied":
            status = 403
        elif resolving or error.code == "workspace_missing":
            status = 404
        else:
            status = 400
        raise HTTPException(
            status,
            detail={"code": error.code, "message": str(error)},
        ) from error

    def update_people_binding_safely(*, actor_id, binding, subject_username, capabilities, enabled):
        return policy.update_binding(binding.id, actor_subject_id=actor_id, capabilities=capabilities, enabled=enabled)

    def update_agent_binding_safely(*, actor_id, binding, subject_username, capabilities, enabled):
        return policy.update_binding(binding.id, actor_subject_id=actor_id, capabilities=capabilities, enabled=enabled)

    def validate_agent_ceiling(subject_id: str, is_admin: bool, location_id: str, capabilities: set[str]):
        location = policy.get_location(location_id)
        ceiling = set(location.capabilities)
        if not is_admin:
            ceiling &= policy.people_capabilities(subject_id, location.id)
        if not capabilities or not capabilities.issubset(ceiling):
            raise HTTPException(
                403,
                detail={"code": "capability_escalation", "message": "Agent access must stay inside current People/Location access"},
            )
        return location

    @router.post("/locations")
    async def create_location(body: CreateLocationRequest, request: Request):
        subject_id, username, is_admin = principal(request)
        if not is_admin:
            raise HTTPException(403, "Only an administrator can register a host location")
        expected = request.headers.get("X-Openclank-Account")
        if expected is not None and expected != subject_id:
            raise HTTPException(409, "The active account changed")
        canonical = Path(body.path).expanduser().resolve(strict=False)
        try:
            metadata = canonical.stat()
        except (FileNotFoundError, PermissionError, OSError) as error:
            raise HTTPException(400, detail={"code": "location_unavailable", "message": "The OS cannot access that location"}) from error
        if body.kind == "exact_file" and not canonical.is_file():
            raise HTTPException(400, detail={"code": "not_file", "message": "The location is not a regular file"})
        if body.kind in {"directory", "whole_root"} and not canonical.is_dir():
            raise HTTPException(400, detail={"code": "not_directory", "message": "The location is not a directory"})
        if body.kind == "whole_root" and canonical != Path(canonical.anchor):
            raise HTTPException(400, detail={"code": "invalid_whole_root", "message": "Whole disk must name an OS filesystem root"})
        capabilities = tuple(sorted(set(body.capabilities)))
        if body.app_access and "read" not in capabilities:
            raise HTTPException(422, "Browsing the folder requires read access")
        platform_identity = {
            "device": getattr(metadata, "st_dev", None),
            "inode": getattr(metadata, "st_ino", None),
            "volume_id": str(getattr(metadata, "st_dev", "")) or None,
            "file_id": None,
            "case_sensitive": os.name != "nt",
        }
        try:
            location = policy.create_location(
                actor_subject_id=subject_id,
                path=str(canonical),
                kind=body.kind,
                capabilities=capabilities,
                display_path=body.path,
                platform_identity=platform_identity,
            )
            if not location.enabled:
                # Re-adding revives physical identity only.  The prior People,
                # Agent, Operation, and Workspace rows were revoked/archived by
                # removal and are deliberately not resurrected.
                location = policy.restore_location(
                    location.id,
                    actor_subject_id=subject_id,
                    capabilities=capabilities,
                    display_path=body.path,
                    platform_identity=platform_identity,
                )
        except FilePolicyError as error:
            raise_policy(error)

        app_binding_id = None
        agent_binding_id = None
        access_pending = []
        for requested, grant in ((body.app_access, "people"), (body.agent_access, "agent")):
            if not requested:
                continue
            try:
                current = canonical.stat()
                if (current.st_dev, current.st_ino) != (metadata.st_dev, metadata.st_ino):
                    raise FilePolicyError("The chosen folder changed", code="location_changed")
                if any(location.platform_identity.get(key) not in (None, platform_identity[key]) for key in ("device", "inode")):
                    raise FilePolicyError("The registered folder identity changed", code="location_changed")
                binding_id = policy.ensure_self_location_access(subject_id, location, capabilities, binding_class=grant)
                if grant == "people":
                    app_binding_id = binding_id
                else:
                    agent_binding_id = binding_id
            except (FilePolicyError, OSError):
                access_pending.append("app" if grant == "people" else "agent")

        if app_binding_id or agent_binding_id:
            close_clients_for_owner(username)
        app_access = policy.resolve(
            subject_id=subject_id, is_admin=False, origin="app", location_id=location.id,
            capability="read", observation_only=True,
        ).allowed
        agent_access = policy.resolve(
            subject_id=subject_id, is_admin=False, origin="agent", location_id=location.id,
            capability="read", observation_only=True,
        ).allowed
        return {
            "version": 1,
            "generation": policy.generation(),
            "location": location_view(location),
            "app_binding_id": app_binding_id,
            "app_access": app_access,
            "agent_binding_id": agent_binding_id,
            "agent_access": agent_access,
            "access_pending": access_pending,
            "compatibility_projected": True,
            "os_managed": body.kind == "whole_root",
        }

    @router.delete("/locations/{location_id}")
    async def remove_location(location_id: str, request: Request):
        actor_id, _username, is_admin = principal(request)
        if not is_admin:
            raise HTTPException(403, "Only an administrator can remove a host location")
        try:
            location = policy.get_location(location_id)
        except FilePolicyError as error:
            raise_policy(error)

        try:
            result = policy.disable_location(
                location.id,
                actor_subject_id=actor_id,
                reason_code="location_removed_by_admin",
            )
        except FilePolicyError as error:
            raise_policy(error)
        close_all_clients()
        return {
            "ok": True,
            "generation": result["generation"],
            "bindings_revoked": result["bindings_revoked"],
            "workspaces_archived": result["workspaces_archived"],
            "compatibility": {"derived": True},
        }

    @router.post("/workspaces/from-path")
    async def create_workspace_from_path(body: WorkspacePathRequest, request: Request):
        subject_id, _username, human_host = files_principal(request, repository=policy)
        broad_agent = body.purpose == "agent_workspace" and registry.full_filesystem_choices(_username, subject_id)["agent"]
        try:
            binding = bind_workspace_path(
                policy,
                actor_subject_id=subject_id,
                owner_subject_id=subject_id,
                is_admin=human_host if body.purpose == "app_folder" else False,
                agent_full_access=broad_agent,
                path=body.path,
                purpose=body.purpose,
                name=body.name,
                media_adoption=lambda *, workspace_root, workspace_id, owner_subject_id: adopt_loose_media_for_workspace(
                    operation_store=policy,
                    owner_subject_id=owner_subject_id,
                    workspace_root=workspace_root,
                    workspace_id=workspace_id,
                    history_context=trusted_tool_context(
                        actor_id=_username,
                        account_id=subject_id,
                        workspace_id=workspace_id,
                        workspace_root=workspace_root,
                    ),
                ),
                media_receipt=getattr(getattr(request, "state", None), "history_capture", None),
            )
        except WorkspacePolicyServiceError as error:
            raise_workspace(error)
        return {
            "version": 1,
            "generation": policy.generation(),
            "workspace": workspace_view(binding),
        }

    @router.get("/workspaces/{workspace_id}/resolve")
    async def resolve_workspace(workspace_id: str, request: Request, purpose: Literal["app_folder", "agent_workspace"]):
        subject_id, _username, human_host = files_principal(request, repository=policy)
        broad_agent = purpose == "agent_workspace" and registry.full_filesystem_choices(_username, subject_id)["agent"]
        try:
            workspace = policy.get_workspace(workspace_id)
        except FilePolicyError as error:
            raise_policy(error)
        if workspace.archived or workspace.owner_subject_id != subject_id:
            raise HTTPException(404, "Workspace was not found")
        try:
            binding = resolve_workspace_binding(
                policy,
                workspace,
                subject_id=subject_id,
                is_admin=human_host if purpose == "app_folder" else False,
                agent_full_access=broad_agent,
                purpose=purpose,
            )
        except WorkspacePolicyServiceError as error:
            raise_workspace(error, resolving=True)
        return {
            "version": 1,
            "generation": policy.generation(),
            "workspace": workspace_view(binding),
        }

    @router.get("/workspaces/{workspace_id}/index/watch")
    async def watch_workspace_index(workspace_id: str, request: Request):
        from src.openclank.code_index_lifecycle import workspace_index_changes
        subject_id, owner, _is_admin = principal(request)
        auth_manager = getattr(request.app.state, "auth_manager", None)
        session_token = request.cookies.get("open_clank_session")

        def session_current():
            return bool(session_token and auth_manager
                and auth_manager.get_username_for_token(session_token) == owner
                and auth_manager.account_id(owner) == subject_id)

        if not session_current():
            raise HTTPException(401, "Workspace watch requires a current browser session")
        try:
            changes = workspace_index_changes(
                repository=policy, auth_manager=auth_manager,
                owner=owner, workspace_id=workspace_id, session_current=session_current,
            )
        except WorkspacePolicyServiceError as error:
            raise_workspace(error, resolving=True)
        return StreamingResponse(changes, media_type="text/event-stream",
            headers={"Cache-Control": "private, no-store", "X-Accel-Buffering": "no"})

    @router.post("/workspaces/{workspace_id}/index/{event}")
    async def workspace_index_lifecycle(
        workspace_id: str, event: Literal["open", "status", "release", "cancel", "remove", "admit", "preview-removals", "confirm-removals"],
        body: WorkspaceIndexRequest, request: Request,
    ):
        from src.openclank.code_index_lifecycle import CodeIndexLifecycleError, workspace_index_event
        from src.memory_provider import MemoryRequestRejectedError, MemoryTransportError

        _subject_id, owner, _is_admin = principal(request)
        session = None
        if body.session_id:
            manager = getattr(request.app.state, "session_manager", None)
            try:
                session = manager.get_session(body.session_id) if manager is not None else None
            except KeyError:
                session = None
            if session is None or getattr(session, "owner", None) != owner:
                raise HTTPException(404, "Chat was not found")
        try:
            status = await workspace_index_event(
                repository=policy, provider=getattr(request.app.state, "memory_provider", None),
                auth_manager=getattr(request.app.state, "auth_manager", None), owner=owner,
                workspace_id=workspace_id, subscriber_id="view:" + body.subscriber_id,
                action="ensure" if event == "open" else event.replace("-", "_"), purpose=body.purpose, session=session,
                **({"removal_confirmation": body.removal_confirmation} if body.removal_confirmation is not None else {}),
                **({"replace_stale_root": True} if body.replace_stale_root else {}),
            )
        except WorkspacePolicyServiceError as error:
            raise_workspace(error, resolving=True)
        except CodeIndexLifecycleError as error:
            code = 403 if error.code in {"scope_denied", "incognito"} else 409 if error.code == "stale_binding" else 503
            raise HTTPException(code, detail={"code": error.code, "message": str(error)}) from error
        except MemoryRequestRejectedError as error:
            if error.code == "code_root_changed":
                raise HTTPException(409, detail={
                    "code": "code_root_changed",
                    "message": "The directory identity changed. Use File > Open folder to select it again.",
                }) from error
            raise HTTPException(409, detail={
                "code": "index_request_rejected",
                "message": "Code index request was rejected. Refresh Workspace access; erased indexes need explicit re-admission.",
            }) from error
        except MemoryTransportError as error:
            raise HTTPException(503, detail={"code": "index_unavailable", "message": "Code index owner is unavailable"}) from error
        return {"version": 1, "index": status}

    @router.post("/people")
    async def create_people_access(body: PeopleAccessRequest, request: Request):
        actor_id, _username, is_admin = principal(request)
        if not is_admin:
            raise HTTPException(403, "Only an administrator can change People access")
        auth_manager = getattr(getattr(request.app, "state", None), "auth_manager", None)
        subject_username = body.subject_username.strip().lower()
        subject_id = auth_manager.account_id(subject_username) if auth_manager and hasattr(auth_manager, "account_id") else None
        if not subject_id:
            raise HTTPException(404, "Account was not found")
        try:
            location = policy.get_location(body.location_id)
            capabilities = tuple(sorted(set(body.capabilities)))
            existing = next((
                item for item in policy.list_bindings(subject_id=str(subject_id), binding_class="people", include_inactive=True)
                if item.location_id == location.id
            ), None)
            binding = update_people_binding_safely(
                actor_id=actor_id,
                binding=existing,
                subject_username=subject_username,
                capabilities=capabilities,
                enabled=True,
            ) if existing else policy.create_binding(
                actor_subject_id=actor_id,
                binding_class="people",
                subject_id=str(subject_id),
                location_id=location.id,
                capabilities=capabilities,
                lifetime="always",
            )
        except FilePolicyError as error:
            raise_policy(error)
        close_all_clients()
        return {"version": 1, "generation": policy.generation(), "binding": binding_view(binding)}

    @router.post("/agent-access")
    async def create_agent_access(body: AgentAccessRequest, request: Request):
        subject_id, username, is_admin = principal(request)
        capabilities = set(body.capabilities)
        validate_agent_ceiling(subject_id, is_admin, body.location_id, capabilities)
        existing = next((
            item for item in policy.list_bindings(
                subject_id=subject_id,
                binding_class="agent",
                include_inactive=True,
            )
            if item.location_id == body.location_id and item.lifetime == "always"
        ), None)
        try:
            if existing:
                binding = update_agent_binding_safely(
                    actor_id=subject_id,
                    binding=existing,
                    subject_username=username,
                    capabilities=sorted(capabilities),
                    enabled=True,
                )
            else:
                binding = policy.create_binding(
                    actor_subject_id=subject_id,
                    binding_class="agent",
                    subject_id=subject_id,
                    location_id=body.location_id,
                    capabilities=tuple(sorted(capabilities)),
                    lifetime="always",
                )
        except FilePolicyError as error:
            raise_policy(error)
        close_all_clients()
        return {"version": 1, "generation": policy.generation(), "binding": binding_view(binding)}

    def own_agent_binding(binding_id: str, request: Request):
        subject_id, username, is_admin = principal(request)
        try:
            binding = policy.get_binding(binding_id)
        except FilePolicyError as error:
            raise_policy(error)
        if binding.binding_class != "agent" or binding.subject_id != subject_id:
            raise HTTPException(404, "Agent access was not found")
        return subject_id, username, is_admin, binding

    @router.patch("/agent-access/{binding_id}")
    async def update_agent_access(binding_id: str, body: UpdateAgentAccessRequest, request: Request):
        subject_id, username, is_admin, binding = own_agent_binding(binding_id, request)
        capabilities = set(body.capabilities or binding.capabilities)
        validate_agent_ceiling(subject_id, is_admin, str(binding.location_id), capabilities)
        try:
            updated = update_agent_binding_safely(
                actor_id=subject_id,
                binding=binding,
                subject_username=username,
                capabilities=sorted(capabilities),
                enabled=body.enabled,
            )
        except FilePolicyError as error:
            raise_policy(error)
        close_all_clients()
        return {"version": 1, "generation": policy.generation(), "binding": binding_view(updated)}

    @router.delete("/agent-access/{binding_id}")
    async def remove_agent_access(binding_id: str, request: Request):
        subject_id, username, _is_admin, binding = own_agent_binding(binding_id, request)
        try:
            policy.revoke_binding(
                binding.id,
                actor_subject_id=subject_id,
                reason_code="agent_access_removed",
            )
        except FilePolicyError as error:
            raise_policy(error)
        close_all_clients()
        return {"ok": True, "generation": policy.generation()}

    def people_binding(binding_id: str, request: Request):
        actor_id, _username, is_admin = principal(request)
        if not is_admin:
            raise HTTPException(403, "Only an administrator can change People access")
        try:
            binding = policy.get_binding(binding_id)
        except FilePolicyError as error:
            raise_policy(error)
        if binding.binding_class != "people":
            raise HTTPException(404, "People access was not found")
        return actor_id, binding

    @router.patch("/people/{binding_id}")
    async def update_people_access(binding_id: str, body: UpdatePeopleAccessRequest, request: Request):
        actor_id, binding = people_binding(binding_id, request)
        auth_manager = getattr(getattr(request.app, "state", None), "auth_manager", None)
        subject_username = auth_manager.username_for_account_id(binding.subject_id) if auth_manager and hasattr(auth_manager, "username_for_account_id") else None
        if not subject_username:
            raise HTTPException(404, "Account was not found")
        try:
            updated = update_people_binding_safely(
                actor_id=actor_id,
                binding=binding,
                subject_username=subject_username,
                capabilities=body.capabilities,
                enabled=body.enabled,
            )
        except FilePolicyError as error:
            raise_policy(error)
        close_all_clients()
        return {"version": 1, "generation": policy.generation(), "binding": binding_view(updated)}

    @router.delete("/people/{binding_id}")
    async def remove_people_access(binding_id: str, request: Request):
        actor_id, binding = people_binding(binding_id, request)
        auth_manager = getattr(getattr(request.app, "state", None), "auth_manager", None)
        subject_username = auth_manager.username_for_account_id(binding.subject_id) if auth_manager and hasattr(auth_manager, "username_for_account_id") else None
        if not subject_username:
            raise HTTPException(404, "Account was not found")
        policy.revoke_binding(binding.id, actor_subject_id=actor_id, reason_code="people_access_removed")
        close_all_clients()
        return {"ok": True, "generation": policy.generation()}

    @router.post("/resets/preview")
    async def preview_reset(body: ResetRequest, request: Request):
        subject_id, username, is_admin = principal(request)
        try:
            reset_workspace_ids(body, subject_id)
            result = policy.preview_agent_reset(
                subject_id=subject_id,
                **reset_args(body),
            )
        except FilePolicyError as error:
            raise_policy(error)
        result["total_matched"] = int(result["matched"])
        return result

    @router.post("/resets")
    async def reset(body: ResetRequest, request: Request):
        subject_id, username, is_admin = principal(request)
        try:
            location_workspace_ids = reset_workspace_ids(body, subject_id)
            result = policy.reset_agent_permissions(
                actor_subject_id=subject_id,
                subject_id=subject_id,
                **reset_args(body),
            )
        except FilePolicyError as error:
            raise_policy(error)
        result["total_revoked"] = int(result["matched"])
        supervisor = getattr(request.app.state, "mimo_supervisor", None)
        pending_rejected = await reject_native_pending(
            request.app.state, username, body.chat_id if body.scope == "chat" else "",
            workspace_id=body.workspace_id if body.scope == "workspace" else "",
        )
        task_cascade = {
            "selected": 0,
            "paused": 0,
            "runs_aborted": 0,
            "executions_cancelled": 0,
            "executing_cleared": 0,
            "chat_mapped": 0,
        }
        task_scheduler = getattr(
            getattr(request.app, "state", None), "task_scheduler", None
        )
        if task_scheduler and hasattr(task_scheduler, "reset_file_authority"):
            task_cascade = await task_scheduler.reset_file_authority(
                username,
                scope=body.scope,
                chat_id=body.chat_id,
                workspace_id=body.workspace_id,
                # Derived above from owned canonical Workspace records. Never
                # pass the compatibility raw Location path into task authority.
                location_workspace_ids=location_workspace_ids,
            )
        result["task_cascade"] = task_cascade
        if result["matched"]:
            # Compatibility Rust clients carry a generation-stamped scope and
            # must not survive a reset while the canonical projection lands.
            close_all_clients()
        handler = supervisor.permission_handler_for(username) if supervisor and hasattr(supervisor, "permission_handler_for") else None
        if handler and hasattr(handler, "reject_scope"):
            if body.scope == "chat":
                pending_rejected += handler.reject_scope(session_id=str(body.chat_id or ""))
            elif body.scope == "workspace":
                pending_rejected += handler.reject_scope(
                    authority_workspace_id=str(body.workspace_id or "")
                )
            else:
                # Location/All-agent resets cover multiple Workspaces. Reject
                # every compatibility prompt for this owner rather than risk a
                # just-approved request landing after the policy generation.
                pending_rejected += handler.reject_scope(all_pending=True)
        from src.agent_tools.filesystem_tools import reject_file_approval_scope
        from src.shell_policy import reject_shell_approval_scope

        if body.scope == "chat":
            pending_rejected += reject_file_approval_scope(
                owner=username, session_id=str(body.chat_id or "")
            )
            pending_rejected += reject_shell_approval_scope(
                owner=username, session_id=str(body.chat_id or "")
            )
        elif body.scope == "workspace":
            pending_rejected += reject_file_approval_scope(
                owner=username,
                authority_workspace_id=str(body.workspace_id or ""),
            )
            pending_rejected += reject_shell_approval_scope(
                owner=username,
                authority_workspace_id=str(body.workspace_id or ""),
            )
        else:
            pending_rejected += reject_file_approval_scope(
                owner=username, all_pending=True
            )
            pending_rejected += reject_shell_approval_scope(
                owner=username, all_pending=True
            )
        result["pending_rejected"] = int(pending_rejected)
        runtime_invalidated = False
        if (
            result["matched"]
            or pending_rejected
            or task_cascade["paused"]
            or task_cascade["executions_cancelled"]
        ) and supervisor and hasattr(supervisor, "invalidate_owner_projection"):
            # Stop the old child before this response announces success. The
            # next turn must materialize a current policy projection; warming a
            # replacement in parallel would leave a narrowing window.
            await supervisor.invalidate_owner_projection(username)
            runtime_invalidated = True
        result["runtime_invalidated"] = runtime_invalidated
        return result

    @router.patch("/workspaces/{workspace_id}")
    async def update_workspace(workspace_id: str, body: UpdateWorkspaceRequest, request: Request):
        actor_id, _username, is_admin = principal(request)
        try:
            workspace = policy.get_workspace(workspace_id)
            if workspace.owner_subject_id != actor_id and not is_admin:
                raise HTTPException(404, "Workspace was not found")
            updated = policy.update_workspace(workspace.id, actor_subject_id=actor_id, name=body.name,
                archived=body.archived, expected_revision=body.expected_revision)
        except FilePolicyError as error:
            status = 409 if error.code == "revision_conflict" else 404 if error.code.endswith("_not_found") else 400
            raise HTTPException(status, detail={"code": error.code, "message": str(error)}) from error
        close_all_clients()
        owner = policy.username_for_subject(workspace.owner_subject_id)
        supervisor = getattr(getattr(request.app, "state", None), "mimo_supervisor", None)
        if updated.archived and owner:
            await reject_native_pending(request.app.state, owner, workspace_id=workspace.id)
            scheduler = getattr(getattr(request.app, "state", None), "task_scheduler", None)
            if scheduler and hasattr(scheduler, "reset_file_authority"):
                await scheduler.reset_file_authority(owner, scope="workspace", workspace_id=workspace.id)
            handler = supervisor.permission_handler_for(owner) if supervisor and hasattr(supervisor, "permission_handler_for") else None
            if handler and hasattr(handler, "reject_scope"):
                handler.reject_scope(authority_workspace_id=workspace.id)
            from src.agent_tools.filesystem_tools import reject_file_approval_scope
            from src.shell_policy import reject_shell_approval_scope
            reject_file_approval_scope(owner=owner, authority_workspace_id=workspace.id)
            reject_shell_approval_scope(owner=owner, authority_workspace_id=workspace.id)
            if supervisor and hasattr(supervisor, "invalidate_owner_projection"):
                await supervisor.invalidate_owner_projection(owner)
        return {"ok": True, "generation": policy.generation(), "workspace": {
            "id": updated.id, "owner_subject_id": updated.owner_subject_id, "name": updated.name,
            "location_id": updated.location_id, "relative_folder": updated.relative_folder,
            "archived": updated.archived, "generation": updated.generation, "revision": updated.revision}}

    def own_operation(binding_id, request):
        subject_id, _username, _is_admin = principal(request)
        try:
            binding = policy.get_binding(binding_id)
        except FilePolicyError as error:
            raise_policy(error)
        if binding.binding_class != "operation" or binding.subject_id != subject_id:
            raise HTTPException(404, "Operation approval was not found")
        return subject_id, binding

    @router.patch("/operation-approvals/{binding_id}")
    async def update_operation_approval(binding_id: str, body: UpdateOperationApprovalRequest, request: Request):
        actor_id, binding = own_operation(binding_id, request)
        if body.enabled:
            if binding.lifetime == "once" and binding.remaining_uses != 1:
                raise HTTPException(409, detail={"code": "once_consumed", "message": "Consumed approvals cannot be reused"})
            if binding.location_id:
                location = policy.get_location(binding.location_id)
                if not location.enabled or location.availability != "available":
                    raise HTTPException(409, detail={"code": "location_unavailable", "message": "Restore the Location before enabling this approval"})
            if binding.workspace_id:
                workspace = policy.get_workspace(binding.workspace_id)
                if workspace.archived or workspace.owner_subject_id != binding.subject_id:
                    raise HTTPException(409, detail={"code": "workspace_unavailable", "message": "The approval's Workspace is unavailable"})
        try:
            changes = {"enabled": body.enabled}
            if "expires_unix_ms" in body.model_fields_set:
                changes["expires_unix_ms"] = body.expires_unix_ms
            updated = policy.update_binding(binding.id, actor_subject_id=actor_id, **changes)
        except FilePolicyError as error:
            raise_policy(error)
        close_all_clients()
        return {"ok": True, "generation": policy.generation(), "binding": binding_view(updated)}

    @router.delete("/operation-approvals/{binding_id}")
    async def remove_operation_approval(binding_id: str, request: Request):
        actor_id, binding = own_operation(binding_id, request)
        policy.revoke_binding(binding.id, actor_subject_id=actor_id, reason_code="approval_removed")
        close_all_clients()
        return {"ok": True, "generation": policy.generation()}






    return router


__all__ = ["setup_file_policy_routes"]
