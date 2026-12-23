"""Canonical Chat tool schemas and authority for the native foreground bridge."""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import os
from collections.abc import Callable
from dataclasses import dataclass, field
from src.openclank.native_agent_intercepts import NATIVE_AGENT_INTERCEPTS


NATIVE_HOST_CHAT_TOOLS = frozenset({"get_workspace", "read_file", "ls", "glob", "grep", "list_models", "list_sessions"})
NATIVE_O08_LIFETOOLS = NATIVE_HOST_CHAT_TOOLS | {
    "web_search", "ask_teacher", "browser_observe", "browser_status", "chat_with_model", "list_cached_models", "list_cookbook_servers", "list_downloads",
    "list_email_accounts", "list_emails", "list_serve_presets", "list_served_models", "read_copal",
    "read_email", "resolve_contact", "scan_email_unsubscribes", "search_chats", "search_code", "search_hf_models",
}
NATIVE_CONTROL_TOOLS = frozenset({"browser_control", "capture_desktop", "publish_file", "control_desktop", "inspect_desktop", "control_desktop_status"})
# These first-party functions dispatch through the session-scoped LifetoolsCallScope.
# Names requiring a distinct execution/approval service have separate bindings above.
NATIVE_AGENT_LIFETOOLS = NATIVE_O08_LIFETOOLS | NATIVE_CONTROL_TOOLS | NATIVE_AGENT_INTERCEPTS | {
    "host_application", "adopt_served_model", "api_call", "app_api", "archive_email", "bulk_email", "cancel_download",
    "create_document", "create_session", "delete_email", "download_model", "edit_document", "edit_file",
    "edit_image", "manage_bg_jobs", "manage_calendar", "manage_contact", "manage_copal", "manage_documents",
    "manage_endpoints", "manage_files", "manage_mcp", "manage_notes", "manage_session", "manage_settings",
    "manage_skills", "manage_tasks", "manage_tokens", "manage_webhooks", "mark_email_read", "pipeline",
    "reply_to_email", "send_email", "send_to_session", "serve_model", "serve_preset", "stop_served_model",
    "suggest_document", "tail_serve_output", "todowrite", "trigger_research", "ui_control", "unsubscribe_email",
    "update_document", "write_file",
}


def _native_lifetools(mode):
    return NATIVE_AGENT_LIFETOOLS if mode == "agent" else NATIVE_O08_LIFETOOLS


_WORKSPACE_TOOLS = frozenset({"get_workspace", "read_file", "ls", "glob", "grep", "search_code", "write_file", "edit_file", "manage_files"})


def browser_image_route(adapter_id, capabilities):
    modalities = capabilities.get("modalities")
    supported = modalities.get("input") if isinstance(modalities, dict) else None
    return adapter_id in {"anthropic-messages", "openai-chat"} and isinstance(supported, list) and "image" in supported


@dataclass(frozen=True)
class NativeBrowserToolAuthority:
    service: object
    scope: dict
    account: str
    current: Callable[[], bool]
    screenshot: bool = False
    mutations: bool = False
    _lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def can_observe(self):
        if self.screenshot:
            return True
        readback = self.service.connection_readback(**self.scope)
        if readback.get("connected") is False:
            return True
        observed = readback.get("adapter", {}).get("observationActions", ())
        return bool(observed) and "screenshot" not in observed

    def permits(self, tool):
        if tool == "browser_control":
            return self.mutations and self.current()
        return self.current() and (tool == "browser_status" or tool == "browser_observe" and self.can_observe())

    def result_current(self, result):
        fields = ("targetId", "connectionGeneration", "navigationGeneration", "origin")
        selected = self.service.connection_readback(**self.scope).get("selectedTarget") or {}
        return self.current() and all(key in result and selected.get(key) == result[key] for key in fields)

    async def invoke(self, tool, arguments, identity, turn_current):
        from src.openclank.browser_control_service import BrowserControlRejected

        def current():
            return self.permits(tool)

        async with self._lock:
            if identity is None or not current() or not turn_current():
                raise BrowserControlRejected("Browser execution is no longer active")
            self.service.publish_managed_turn_policy(
                **self.scope, identity=identity, envelope={"mode": "agent" if self.mutations else "chat", "allowed_tools": [tool]},
            )
            try:
                return await self.service.call(
                    **self.scope, tool_name=tool, arguments=arguments, managed_identity=identity,
                    require_active_policy=True, control_capability=self.mutations, managed_account_id=self.account,
                    binding_is_current=current, managed_turn_is_current=turn_current,
                )
            finally:
                self.service.clear_managed_turn_policy(**self.scope, identity=identity)

    def retire(self, root):
        self.service.retire_managed_root(owner=self.scope["owner"], host_session_id=self.scope["host_session_id"],
                                         root_operation_id=root)


@dataclass(frozen=True)
class NativeHostToolBinding:
    name: str
    owner: str
    account: str
    chat: str
    root: str
    workspace: str | None
    workspace_id: str
    disabled: frozenset[str]
    current_owner: Callable[[], bool]
    copal_workspace: str | None = None
    permission_name: str | None = None
    browser: object = None
    plan_draft: object = None
    workflow: object = None
    workflow_role: str | None = None
    intercepts: object = None
    mode: str = "chat"
    desktop_opener: object = None
    background_route: object = None
    paired: object = None

    def descriptor(self):
        if self.paired is not None:
            return {**self.paired.descriptor(self.name), "permission": self.permission_name}
        if self.name == "workflow_artifact" and self.workflow is not None:
            from src.openclank.native_plan_draft import workflow_tool_descriptor

            return {**workflow_tool_descriptor(delegated_role=self.workflow_role), "permission": self.permission_name}
        if self.name == "update_plan" and self.plan_draft is not None:
            from src.openclank.native_plan_draft import PLAN_UPDATE_DESCRIPTOR

            return {**PLAN_UPDATE_DESCRIPTOR, "permission": self.permission_name}
        descriptor = chat_tool_schemas((self.name,), canonical=True, mode=self.mode)[0]
        if self.name == "browser_observe" and (not self.browser or not self.browser.screenshot):
            # Match only the text-only observation surface of the bound adapter.
            schema = descriptor["parameters"]
            descriptor.update(description="Read the selected Browser tab using snapshot, console or network observations.",
                              parameters={**schema, "oneOf": [option for option in schema["oneOf"]
                                     if option["properties"]["action"]["const"] != "screenshot"]})
        if self.permission_name:
            descriptor["permission"] = self.permission_name
        if self.name == "browser_observe" and self.browser and self.browser.screenshot:
            descriptor["image_results"] = True
        return descriptor

    async def current(self):
        if self.paired is not None:
            return self.current_owner() and await asyncio.to_thread(self.paired.permits, self.name)
        return self.current_owner() and (self.browser is None or self.browser.permits(self.name))

    async def invoke(self, arguments, *, turn_current, identity=None, qualify_gcf=False, tool_source=None,
                     retain_authority=None, workflow_source=None, workflow_message=None,
                     checkpoint_source=None, checkpoint_revision=None, checkpoint_plan=None):
        current = lambda: self.current_owner() and turn_current()
        if self.paired is not None:
            if self.name in self.disabled or not self.permission_name:
                return None
            return await self.paired.invoke(self.name, arguments, identity, current)
        if self.name == "host_application":
            from src.tool_security import owner_regular_agent_enabled
            from src.settings import get_setting
            from src.openclank.host_applications import operate
            from jsonschema import Draft7Validator

            def entitled():
                disabled = get_setting("disabled_tools", []) or ()
                return current() and owner_regular_agent_enabled(self.owner) and not {"*", "bash", self.name}.intersection(disabled)

            if self.mode != "agent" or not self.permission_name or not entitled():
                return None
            if not Draft7Validator(self.descriptor()["parameters"]).is_valid(arguments):
                return None
            try:
                result = await operate(arguments, entitled)
            except (OSError, TimeoutError):
                result = {"error": "host_application_service_unavailable"}
            return json.dumps(result), entitled
        if self.name == "workflow_artifact" and self.workflow is not None:
            return await self.workflow.invoke(arguments, identity, current, retain_authority=retain_authority,
                                              task_ref=workflow_source, message_id=workflow_message,
                                              checkpoint_source=checkpoint_source, checkpoint_revision=checkpoint_revision,
                                              checkpoint_plan=checkpoint_plan)
        if self.name == "update_plan" and self.plan_draft is not None:
            return await self.plan_draft.invoke(arguments, identity, current)
        if self.name in NATIVE_AGENT_INTERCEPTS:
            if self.intercepts is None or not tool_source or not current():
                return None
            from jsonschema import Draft7Validator

            schema = self.descriptor()["parameters"]
            if "properties" in schema:
                schema = {**schema, "additionalProperties": False}
            if not Draft7Validator(schema).is_valid(arguments):
                return None
            try:
                reply = await self.intercepts.invoke(self.name, arguments, identity=identity, **tool_source)
            except (ValueError, RuntimeError, OSError):
                return None
            if reply is None:
                return None
            output = json.dumps(reply, ensure_ascii=False, allow_nan=False)
            if len(output.encode("utf-8")) > 24 * 1024:
                result = reply.get("result") if self.name == "shared_text" else None
                if isinstance(result, dict) and "operation_id" in result and "client_digest" in result:
                    # Keep the canonical mutation receipt when its optional content exceeds the bus limit.
                    reply = {**reply, "result": {key: value for key, value in result.items() if key not in {"text", "current"}}}
                else:
                    reply = {"error": "The tool result exceeds the native transport limit.", "exit_code": 1}
                output = json.dumps(reply, ensure_ascii=False, allow_nan=False)
                if len(output.encode("utf-8")) > 24 * 1024:
                    return None
            return output, current
        return await run_chat_tool(
            name=self.name, arguments=arguments, owner=self.owner, account=self.account,
            chat=self.chat, root=self.root, workspace=self.workspace, workspace_id=self.workspace_id,
            disabled=self.disabled, current=current, canonical=True, mode=self.mode,
            copal_workspace=self.copal_workspace, browser=self.browser, identity=identity, qualify_gcf=qualify_gcf,
            background_route=self.background_route,
        )


def chat_tool_schemas(names, *, canonical=False, mode="chat"):
    from src import agent_tools  # noqa: F401  # initializes the tool registry
    from src.tool_schemas import FUNCTION_TOOL_SCHEMAS

    selected = set(names) & (_native_lifetools(mode) if canonical else NATIVE_HOST_CHAT_TOOLS)
    descriptors = [
        {"name": tool["name"], "description": tool.get("description", ""), "parameters": tool["parameters"]}
        for schema in FUNCTION_TOOL_SCHEMAS if (tool := schema.get("function", {})).get("name") in selected
    ]
    for tool in descriptors:
        if tool["name"] == "bash":
            tool["description"] += (
                " Batch related shell commands in one multiline command. In interactive legacy Auto and YOLO "
                "on Linux, the foreground shell can retain its working directory and exported variables "
                "between calls for 15 minutes after last use. With a workspace selected, put #!bg on its own "
                "first line for a build, server, or command expected to run longer than 30 seconds. After a "
                "background job starts, report it and end the turn. Completion can continue this chat."
            )
        if tool["name"] == "manage_bg_jobs":
            tool["parameters"] = {**tool["parameters"], "properties": {**tool["parameters"]["properties"],
                "watch_mode": {"type": "string", "enum": ["continue", "status_only"],
                               "description": "Completion behavior. Continue in this chat by default."}}}
    return descriptors


async def run_chat_tool(*, name, arguments, owner, account, chat, root, workspace, workspace_id, disabled, current,
                        canonical=False, mode="chat", copal_workspace=None, browser=None, identity=None, qualify_gcf=False,
                        background_route=None):
    from src.agent_tools import ToolBlock
    from src.openclank.filesystem_registry import FilesystemRootRegistry
    from src.openclank.native_files_read import _chat_workspace_current
    from src.settings import get_setting
    from src.tool_security import brokered_agent_file_tools
    from src.tool_execution import _copal_account_id, execute_tool_block

    registry_path = os.environ.get("OPEN_CLANK_FILES_REGISTRY")
    registry = FilesystemRootRegistry(registry_path) if name in _WORKSPACE_TOOLS else None
    generation = registry.generation() if registry else None
    browser_result = None
    gcf_source = False

    def authority_current():
        try:
            live_disabled = get_setting("disabled_tools", []) or ()
            if name == "manage_bg_jobs" and arguments.get("action") == "start":
                from core.models import get_session_manager_instance
                manager = get_session_manager_instance()
                auth = getattr(getattr(manager, "lifecycle_context", None), "auth_manager", None)
                if (auth is None or auth.account_id(owner) != account
                        or auth.get_privileges(owner).get("can_use_bash") is not True
                        or "bash" in disabled or "bash" in live_disabled):
                    return False
            return (name in (_native_lifetools(mode) if canonical else NATIVE_HOST_CHAT_TOOLS)
                    and name not in disabled and name not in live_disabled
                    and "*" not in live_disabled and _copal_account_id(owner)[1] == account
                    and (name not in {"capture_desktop", "manage_bg_jobs", "publish_file"} or _chat_workspace_current(owner, chat, workspace_id))
                    and (browser is None or browser.permits(name))
                    and (browser_result is None or browser.result_current(browser_result))
                    and (registry is None or (_chat_workspace_current(owner, chat, workspace_id)
                         and (name in {"get_workspace", "search_code"} or name in brokered_agent_file_tools(
                             owner, workspace, workspace_id=workspace_id, chat_id=chat,
                         )) and registry.generation() == generation)))
        except (RuntimeError, ValueError, OSError):
            return False

    if not current() or not authority_current():
        return None
    from jsonschema import Draft7Validator

    schemas = chat_tool_schemas((name,), canonical=canonical, mode=mode)
    if (name == "browser_control" and browser is None or len(schemas) != 1 or not Draft7Validator(schemas[0]["parameters"]).is_valid(arguments)
            or any(key.startswith(("_odysseus_", "_open_clank_")) for key in arguments)
            or (name == "browser_observe" and (browser is None or (arguments["action"] == "screenshot" and not browser.screenshot)))):
        return None
    if canonical:
        from src.openclank.lifetools_server import LifetoolsCallScope, call_tool
        from src.openclank.native_mcp_tools import gcf_complete_mcp_result

        async def call():
            return await call_tool(name, arguments, scope=LifetoolsCallScope(
                owner, chat, workspace, workspace_id, copal_workspace,
                root_operation_id=root, disabled_tools=disabled,
                browser_call=(lambda tool, args: browser.invoke(tool, args, identity, current)) if browser else None,
            ))

        if name == "manage_bg_jobs":
            from src.agent_tools.bg_job_tools import NATIVE_JOB_SOURCE, native_job_source

            if not workspace or not workspace_id or not identity:
                return json.dumps({"error": "Select an authorized workspace for background jobs.", "exit_code": 1}), authority_current
            source, scope = await native_job_source(owner=owner, account=account, chat=chat, workspace=workspace,
                                             workspace_id=workspace_id, identity=identity, model_route=background_route)
            token = NATIVE_JOB_SOURCE.set((lambda: current() and authority_current(), source, scope))
            try:
                reply = await call()
            finally:
                NATIVE_JOB_SOURCE.reset(token)
        else:
            reply = await call()
        parts = reply if isinstance(reply, list) else reply.content
        if (not isinstance(reply, list) and getattr(reply, "is_error", getattr(reply, "isError", False))
                or not parts or parts[0].type != "text"):
            return None
        gcf_source = qualify_gcf and len(parts) == 1 and (type(reply) is list or gcf_complete_mcp_result(reply))
        images = []
        if len(parts) > 1:
            if name != "browser_observe" or browser is None or not browser.screenshot or len(parts) > 5:
                return None
            for part in parts[1:]:
                mime = getattr(part, "mime_type", None) or getattr(part, "mimeType", None)
                if (part.type != "image" or mime not in {"image/png", "image/jpeg", "image/webp"}
                        or not part.data or len(part.data) > 12 * 1024 * 1024):
                    return None
                try:
                    decoded = base64.b64decode(part.data, validate=True)
                except (TypeError, binascii.Error):
                    return None
                if base64.b64encode(decoded).decode() != part.data:
                    return None
                images.append({"mime": mime, "data": part.data})
        output = parts[0].text
        result = json.loads(output)
        gcf_source = gcf_source and result.get("exit_code", 0) == 0 and "error" not in result
        if name == "browser_observe" and result.get("targetId"):
            if arguments["action"] == "screenshot" and not images:
                return None
            browser_result = result
        metadata = getattr(reply, "meta", None) or getattr(reply, "_meta", None) or {}
    else:
        _, result = await execute_tool_block(
            ToolBlock(tool_type=name, content=json.dumps(arguments)), session_id=chat, owner=owner,
            workspace=workspace, authority_workspace_id=workspace_id, root_operation_id=root, disabled_tools=disabled,
        )
        output = json.dumps(result, ensure_ascii=False, allow_nan=False)
        metadata = {}
        images = []
    if not current() or not authority_current():
        return None
    # A scoped tool can fail normally (missing file, denied target) without
    # invalidating its call. Settle that receipt so the next step sees the error.
    if len(output.encode("utf-8")) > 24 * 1024:
        return json.dumps({"error": "Tool output exceeded the response size limit. Narrow the request.", "exit_code": 1}), authority_current
    if result.get("blocked") is True or result.get("exit_code", 0) != 0:
        return output, authority_current
    if canonical and (metadata or images or gcf_source):
        sidecars = {key: metadata[key] for key in ("openclank.grep-links.v1", "openclank.source-outline.v1")
                    if key in metadata}
        if sidecars or images or gcf_source:
            if len(json.dumps(sidecars, allow_nan=False).encode("utf-8")) > 16 * 1024:
                return None
            return (output, authority_current, sidecars, images, True) if gcf_source else (output, authority_current, sidecars, images)
    return output, authority_current
