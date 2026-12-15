"""Guarded invocation of the Host's existing administrator-configured MCP catalog."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from dataclasses import dataclass

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError
from sqlalchemy.exc import SQLAlchemyError


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


@dataclass(frozen=True)
class _ServerRevision:
    name: str
    transport: str
    command: str | None
    args: list
    env: dict
    url: str | None
    disabled: frozenset
    digest: str


def server_revision(server_id):
    """Return persisted connector and credential identity without retaining credentials."""
    from core.database import McpServer, SessionLocal

    try:
        with SessionLocal() as db:
            row = db.get(McpServer, server_id)
            # The legacy file-backed OAuth helper has no revocable revision witness.
            if row is None or row.is_enabled is not True or row.oauth_config:
                return None
            args = json.loads(row.args or "[]")
            env = json.loads(row.env or "{}")
            disabled = json.loads(row.disabled_tools or "[]")
            if (type(args) is not list or type(env) is not dict or type(disabled) is not list
                    or any(type(name) is not str for name in disabled)):
                return None
            digest = hashlib.sha256(_canonical(
                [row.id, row.name, row.transport, row.command, args, env, row.url, sorted(disabled), row.oauth_tokens]
            ).encode()).hexdigest()
            return _ServerRevision(row.name, row.transport, row.command, args, env, row.url, frozenset(disabled), digest)
    except (SQLAlchemyError, OSError, TypeError, ValueError):
        return None


@dataclass(frozen=True)
class McpBinding:
    manager: object
    server_id: str
    tool: str
    schema: str
    session: object
    generation: str
    revision: str
    current_owner: object

    def descriptor(self):
        return json.loads(self.schema)

    async def current(self):
        if not self.current_owner():
            return False
        live = self.manager.native_mcp_identity(self.server_id, self.tool)
        if live != (self.session, self.generation, self.revision, self.schema):
            return False
        revision = await asyncio.to_thread(server_revision, self.server_id)
        return bool(revision is not None and revision.digest == self.revision and self.tool not in revision.disabled
                    and self.current_owner() and self.manager.native_mcp_identity(self.server_id, self.tool) == live)

    async def invoke(self, arguments, *, turn_current, qualify_gcf=False):
        if (not Draft202012Validator(self.descriptor()["parameters"]).is_valid(arguments)
                or not await self.current() or not turn_current()):
            return None
        try:
            # Pin the exact session so a disconnect/reconnect cannot switch the target.
            result = await self.session.call_tool(self.tool, arguments)
        except Exception:
            return None
        if (not await self.current() or not turn_current() or not result.content
                or any(part.type != "text" or type(getattr(part, "text", None)) is not str for part in result.content)):
            return None
        output = "\n".join(part.text for part in result.content)
        if len(output.encode()) > 16 * 1024:
            return None
        if qualify_gcf:
            return output, gcf_complete_mcp_result(result)
        return output


def gcf_complete_mcp_result(result):
    return (getattr(result, "is_error", getattr(result, "isError", None)) is False
            and getattr(result, "structured_content", getattr(result, "structuredContent", None)) is None
            and getattr(result, "result_type", "complete") == "complete")


def owner_mcp_catalog(state, *, owner, account):
    """Snapshot live registered MCP tools that the current administrator can use."""
    from src.mcp_manager import McpManager

    manager, auth = getattr(state, "mcp_manager", None), getattr(state, "auth_manager", None)

    def current_owner():
        return bool(
            account and state.auth_manager is auth and getattr(state, "mcp_manager", None) is manager
            and auth.account_id(owner) == account and auth.username_for_account_id(account) == owner
            and auth.is_admin(owner) is True and auth.get_privileges(owner).get("can_use_agent") is True
        )

    if type(manager) is not McpManager or auth is None or not current_owner():
        return {}
    tools = {}
    revisions = {}
    for server_id, tool in manager.native_mcp_tool_names():
        live = manager.native_mcp_identity(server_id, tool)
        if live is None:
            continue
        session, generation, revision, schema = live
        if server_id not in revisions:
            revisions[server_id] = server_revision(server_id)
        configured = revisions[server_id]
        if configured is None or configured.digest != revision or tool in configured.disabled or not current_owner():
            continue
        binding = McpBinding(manager, server_id, tool, schema, session, generation, revision, current_owner)
        tools[binding.descriptor()["name"]] = binding
    return tools


def native_mcp_schema(server_id, tool):
    label = re.compile(r"[A-Za-z0-9_-]{1,64}")
    name = f"mcp__{server_id}__{tool['name']}"
    annotations = tool.get("annotations")
    if hasattr(annotations, "model_dump"):
        annotations = annotations.model_dump(by_alias=True)
    if (not label.fullmatch(name) or not isinstance(annotations, dict)
            or annotations.get("readOnlyHint") is not True or annotations.get("destructiveHint") is True):
        return None
    description, parameters = tool.get("description"), tool.get("input_schema")
    if (type(description) is not str or len(description) > 4096 or type(parameters) is not dict
            or parameters.get("type") != "object"):
        return None
    # A remote schema must not resolve external references when Python verifies arguments.
    def local_schema(value):
        if isinstance(value, dict):
            return not any(key in value for key in ("$ref", "$dynamicRef", "$recursiveRef", "$schema")) and all(
                local_schema(item) for item in value.values()
            )
        return not isinstance(value, list) or all(local_schema(item) for item in value)

    try:
        if not local_schema(parameters):
            return None
        Draft202012Validator.check_schema(parameters)
        encoded = _canonical(dict(name=name, description=description, parameters=parameters))
        return encoded if len(encoded.encode()) <= 16 * 1024 else None
    except (SchemaError, ValueError, TypeError, RecursionError):
        return None
