"""Bind intercepted native Agent tools to their canonical Host owners."""

from __future__ import annotations

import asyncio
import hashlib
import json
from dataclasses import dataclass, field, replace
from typing import Any

from src.openclank.agent_media import create_agent_media_service, media_agent_dependencies, run_agent_media_action
from src.openclank.managed_protocol import validate_managed_method_result
from src.openclank.workspace_policy_service import resolve_owned_workspace

NATIVE_AGENT_FILE_MUTATORS = frozenset({"write_file", "edit_file", "manage_files"})
NATIVE_AGENT_INTERCEPTS = NATIVE_AGENT_FILE_MUTATORS | {"bash", "media_job", "shared_text", "theme_emoji_assets"}


@dataclass(frozen=True)
class NativeAgentIntercepts:
    state: Any
    auth: Any
    barrier: Any
    owner: str
    account: str
    chat: str
    workspace: str | None
    workspace_id: str
    progress_changed: asyncio.Event = field(default_factory=asyncio.Event, repr=False)
    progress_messages: list = field(default_factory=list, repr=False)
    interaction_policy: str = "interactive"
    background_route: Any = None
    private: bool = False

    def _workspace(self, repository):
        return resolve_owned_workspace(
            repository, workspace_id=self.workspace_id, owner_username=self.owner,
            auth_manager=self.auth, purpose="agent_workspace", observation_only=True,
        )

    async def invoke(self, tool, arguments, *, identity, message_id, call_id, arguments_sha256, current,
                     retain_authority, current_sync=None, interaction_policy=None):
        if not await current():
            return None
        scoped = replace(self, interaction_policy=interaction_policy or self.interaction_policy,
                         private=self.private or identity.get("actorID") != "main")
        async with self.barrier.admitted(self.owner):
            if tool == "theme_emoji_assets":
                from routes.theme_emoji_routes import managed_theme_emoji_call

                # The canonical offline service reports packaged status and
                # explicitly leaves discovery, download and cancel unavailable.
                reply = await managed_theme_emoji_call(
                    owner=self.owner, account_id=self.account, operation=arguments["operation"],
                    auth_manager=self.auth, account_barrier=self.barrier,
                    scheduler=getattr(self.state, "task_scheduler", None),
                )
                return validate_managed_method_result("_openclank/session/v1/theme-emoji/call", reply) if await current() else None
            repository = getattr(self.state, "files_policy_repository", None)
            if tool == "bash" and not self.workspace_id:
                from src.openclank.mimo_supervisor import personal_chat_directory

                return await scoped._bash(arguments, identity, current, str(personal_chat_directory(self.owner)), message_id, call_id)
            if tool in NATIVE_AGENT_FILE_MUTATORS:
                from src.openclank.mimo_supervisor import personal_chat_directory
                from src.openclank.native_agent_files import manage_files, write_or_edit
                from src.tool_security import brokered_agent_file_tools

                if repository is None:
                    return None
                workspace = self.workspace or str(personal_chat_directory(self.owner))
                generation = repository.generation()
                binding = await asyncio.to_thread(self._workspace, repository) if self.workspace_id else None
                if binding is not None and (binding.workspace.id != self.workspace_id or binding.path != workspace):
                    return None

                async def files_current():
                    if (not await current() or getattr(self.state, "files_policy_repository", None) is not repository
                            or repository.generation() != generation):
                        return False
                    allowed = await asyncio.to_thread(brokered_agent_file_tools, self.owner, workspace,
                                                       workspace_id=self.workspace_id, chat_id=self.chat)
                    return tool in allowed and repository.generation() == generation and await current()

                if not await files_current():
                    return None
                retain_authority(files_current)
                origin = {"version": 1, "host_chat_id": self.chat, "engine_session_id": identity["sessionID"],
                          "root_operation_id": identity["rootOperationID"], "actor_id": identity["actorID"],
                          "execution_revision": identity["executionRevision"], "inner_turn_id": identity["innerTurnID"],
                          "assistant_message_id": message_id, "tool_call_id": call_id}
                physical_scope = replace(scoped, workspace=workspace) if scoped.workspace is None else scoped
                if tool == "manage_files":
                    return await manage_files(physical_scope, arguments, origin=origin, current=files_current)
                return await write_or_edit(physical_scope, tool, arguments, origin=origin, digest=arguments_sha256,
                                           repository=repository, generation=generation, current=files_current,
                                           source_current_sync=current_sync)
            if repository is None or not self.workspace_id or not self.workspace:
                return {"error": "Select an authorized Workspace for this tool.", "exit_code": 1}
            generation = repository.generation()
            binding = await asyncio.to_thread(self._workspace, repository)
            if binding.workspace.id != self.workspace_id or binding.path != self.workspace:
                return None

            async def workspace_current():
                if not await current() or getattr(self.state, "files_policy_repository", None) is not repository:
                    return False
                try:
                    fresh = await asyncio.to_thread(self._workspace, repository)
                    return fresh == binding and repository.generation() == generation and await current()
                except (ValueError, RuntimeError, OSError):
                    return False

            if not await workspace_current():
                return None
            retain_authority(workspace_current)
            if tool == "bash":
                return await scoped._bash(
                    arguments, identity, workspace_current, binding.path, message_id, call_id,
                    policy_revision=generation,
                )
            if tool == "shared_text":
                reply = await self._shared(arguments, identity, message_id, call_id, arguments_sha256,
                                           repository, workspace_current)
                if reply is None or not await workspace_current():
                    return None
                return validate_managed_method_result("_openclank/session/v1/shared-text/call", {"ok": True, "result": reply})
            authority = {
                "account_id": self.account, "owner": self.owner, "session_id": self.chat,
                "workspace_id": self.workspace_id, "actor_id": identity["actorID"],
                "root_operation_id": identity["rootOperationID"], "turn_id": identity["innerTurnID"],
                "message_id": message_id, "tool_call_id": call_id, "policy_generation": generation,
                "execution_revision": identity["executionRevision"],
            }
            reply = await self._media(arguments, authority, workspace_current)
            if reply is None or not await workspace_current():
                return None
            return validate_managed_method_result("_openclank/session/v1/media-job/call", {"ok": True, **reply})

    async def _progress(self, payload, current):
        if not await current():
            raise ValueError("Tool approval changed")
        kind = payload.get("type")
        if kind not in {"permission_request", "tool_progress"}:
            return
        if kind == "tool_progress":
            if len(self.progress_messages) >= 96 or any(
                item.get("type") == kind and item.get("id") == payload.get("id")
                for item in self.progress_messages
            ):
                return
        if len(self.progress_messages) >= 128:
            raise ValueError("Tool approval queue is full")
        self.progress_messages.append(payload)
        self.progress_changed.set()

    async def _bash(self, arguments, identity, current, workspace, message_id, call_id, *, policy_revision=0):
        from src.agent_tools.subprocess_tools import BashTool
        from src.openclank.history_capture import trusted_tool_context
        from src.tool_execution import _active_workspace, _split_bg_marker

        async def shell_current():
            return self.auth.get_privileges(self.owner).get("can_use_bash") is True and await current()

        if not await shell_current():
            return None

        async def admin_current():
            return (identity["actorID"] == "main" and self.interaction_policy == "interactive"
                    and not self.private and self.auth.account_id(self.owner) == self.account
                    and self.auth.is_admin(self.owner) is True and await shell_current())

        async def progress(payload):
            if "tail" in payload and payload.get("type") is None:
                payload = {**payload, "type": "tool_progress", "tool": "bash", "id": call_id}
            await self._progress(payload, shell_current)

        context = {
            "owner": self.owner, "session_id": self.chat, "workspace": workspace,
            "authority_workspace_id": self.workspace_id, "approval_account_id": self.account,
            "shell_foreground_only": not self.workspace_id, "approval_once_only": self.private,
            "approval_current": shell_current, "execution_current": shell_current,
            "progress_cb": progress, "run_id": identity["rootOperationID"],
            "interaction_policy": self.interaction_policy,
            "history_context": trusted_tool_context(actor_id=self.owner, account_id=self.account,
                workspace_id=self.workspace_id or workspace, workspace_root=workspace, session_id=self.chat,
                run_id=identity["rootOperationID"], tool_id="bash"),
        }
        token = _active_workspace.set(workspace)
        try:
            background, command = _split_bg_marker(arguments["command"])
            if background or self.interaction_policy != "interactive":
                from src.shell_policy import destructive_actions
                if "privilege" in destructive_actions(command):
                    return {"exit_code": 126, "error": "Administrator commands require an interactive foreground chat."}
            if background and command:
                from src.agent_tools.bg_job_tools import ManageBgJobsTool, NATIVE_JOB_SOURCE, native_job_source

                if not self.workspace_id:
                    return {"error": "Select an authorized workspace for background jobs.", "exit_code": 1}
                source, scope = await native_job_source(owner=self.owner, account=self.account, chat=self.chat,
                                                 workspace=workspace, workspace_id=self.workspace_id,
                                                 identity={**identity, "messageID": message_id, "toolCallID": call_id},
                                                 model_route=self.background_route)
                job_token = NATIVE_JOB_SOURCE.set((shell_current, source, scope))
                try:
                    return await ManageBgJobsTool().execute(json.dumps({"action": "start", "command": command}), context)
                finally:
                    NATIVE_JOB_SOURCE.reset(job_token)
            if not background:
                context["admin_current"] = admin_current
                pool = getattr(self.state, "native_shell_pool", None)
                if pool is not None:
                    context["native_shell_pool"] = pool
                    context["native_shell_key"] = (
                        self.account, self.owner, self.chat, self.workspace_id or workspace, str(policy_revision),
                    )
            return await BashTool().execute(arguments["command"], context)
        finally:
            _active_workspace.reset(token)

    async def _shared(self, arguments, identity, message_id, call_id, arguments_sha256, repository, current):
        from core.database import SessionLocal
        from src.published_files import PublishedFileService
        from src.openclank.shared_slides_service import SharedSlidesService
        from src.openclank.shared_text_service import SharedTextService
        from src.openclank.shared_workbook_service import SharedWorkbookService

        factory = getattr(self.state, "files_facade_state_factory", None)
        if not callable(factory):
            return None

        def provider_for_owner(context):
            return factory(context.workspace_id)._providers.get("host")

        async def source_current():
            return getattr(self.state, "files_facade_state_factory", None) is factory and await current()

        format = arguments.get("format")
        service_type = {"workbook": SharedWorkbookService, "slides": SharedSlidesService}.get(format, SharedTextService)
        service = service_type(
            service=PublishedFileService(session_factory=SessionLocal), auth=self.auth, barrier=self.barrier,
            store=repository, provider_for_owner=provider_for_owner, original_current=source_current,
            verify_original_source=source_current,
        )
        target = {"recipient_account": self.account, "publication_id": arguments["publication_id"]}
        action = arguments["action"]
        if action == "read":
            return await service.read(**target)
        if action == "status":
            return await service.status(**target, operation_id=arguments["operation_id"],
                                        client_digest=arguments["client_digest"])
        initiator = {"version": 1, **identity, "messageID": message_id, "toolCallID": call_id,
                     "argsSHA256": arguments_sha256, "stableChatID": self.chat}
        encoded = json.dumps(initiator, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
        operation_id = "agent-" + hashlib.sha256(b"openclank.shared-text.managed.v1\0" + encoded).hexdigest()
        edits = {"workbook": "cells", "slides": "objects"}.get(format, "edits")
        return await service.commit(**target, operation_id=operation_id, base_text=arguments["base_text"],
                                    base_sha256=arguments["base_sha256"], client_digest=None,
                                    initiator=initiator, **{edits: arguments[edits]})

    async def _media(self, arguments, authority, current):
        store = getattr(self.state, "provider_store", None)
        factories = media_agent_dependencies(self.state)

        async def dispatch_current():
            return (getattr(self.state, "provider_store", None) is store
                    and all(value is getattr(self.state, name + "_agent_service_factory", None)
                            for name, value in factories.items()) and await current())

        async def session_current(candidate):
            return all(candidate.get(name) == authority[name]
                       for name in ("account_id", "session_id", "workspace_id")) and await dispatch_current()

        service = create_agent_media_service(state=self.state, workspace_id=self.workspace_id,
            current=dispatch_current, session_current=session_current)
        job_id = None

        def on_reserved(value):
            nonlocal job_id
            if not isinstance(value, str) or not value or len(value) > 256 or (job_id and job_id != value):
                raise ValueError("media reservation changed")
            job_id = value

        try:
            return await run_agent_media_action(service, arguments, authority, on_reserved=on_reserved)
        except (ValueError, RuntimeError, OSError):
            if arguments["action"] != "submit" or not job_id or not await dispatch_current():
                return None
            return await service.snapshot(authority=authority, job_id=job_id)
