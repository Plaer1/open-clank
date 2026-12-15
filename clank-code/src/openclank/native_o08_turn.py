"""Host authority for tool receipts on a guarded native Chat root."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import secrets
from dataclasses import dataclass, field, replace
from typing import Awaitable, Callable

from src.openclank import native_desktop_worker as desktop


_IDENTITY = {"sessionID", "rootOperationID", "actorID", "executionRevision", "innerTurnID"}
_CALL = _IDENTITY | {"toolCallID", "toolName"}
_SHA256 = re.compile(r"[0-9a-f]{64}")
_CALL_ID = re.compile(r"[A-Za-z0-9_.:-]{1,128}")
O08_QUALIFIED_TOOLS = frozenset({"actor", "cron", "gcf_preview", "history", "json_preview", "mcp_tool_search", "memory", "plan_exit", "question", "skill", "skill_search", "task", "toon_preview", "webfetch"})
O08_MAX_TOOL_LIMIT = (1 << 53) - 1


def gcf_session_view_revision(owner):
    from routes.prefs_routes import PREFERENCE_LOCK, _load_for_user
    from src.agent_settings import agent_settings_revision, validate_agent_settings

    with PREFERENCE_LOCK:
        settings = validate_agent_settings((_load_for_user(owner) or {}).get("agent_settings", {}))
        selected = settings.get("tokenomics", {})
        return (agent_settings_revision(settings) if selected.get("gcf_session_view") is True
                and selected.get("gcf_filtering") is True else None)


def _unique(items):
    result = dict(items)
    if len(result) != len(items):
        raise ValueError("Duplicate tool receipt field")
    return result


@dataclass
class _ToolReceipt:
    receipt_id: str
    tool: str
    arguments_sha256: str
    message_id: str | None = None
    output_sha256: str | None = None
    status: str | None = None
    used: bool = False
    invoking: bool = False
    invoked_output_sha256: str | None = None
    images_sha256: str | None = None
    desktop_summary: str | None = None
    desktop_digest: str | None = None
    desktop_approval: object = None
    desktop_epoch: int | None = None
    question_id: str | None = None
    question_answered: bool | None = None
    optional_question: bool = False
    delegated: bool = False
    result_current: Callable[[], bool] | None = None
    result_recheck: Callable[[], Awaitable[bool]] | None = None
    gcf_rechecks: list = field(default_factory=list, repr=False)
    memory_proposal: str | None = None
    gcf_source: bool = False
    invocation: asyncio.Task | None = None
    workflow_result: dict | None = None
    file_history: dict | None = None


@dataclass(frozen=True)
class NativeO08Policy:
    """Canonical browser policy supplied by the Host for a qualified registry."""

    owner: str
    chat: str
    root: str
    initial: dict
    resolve: Callable[[str], Awaitable[dict]]
    known_tools: frozenset[str]
    tool_limit: int
    mcp_tools: dict = field(default_factory=dict)
    registry_revision: str | None = None
    host_tools: dict = field(default_factory=dict)
    resolve_now: Callable[[], dict] | None = field(default=None, repr=False)
    cron: object = field(default=None, repr=False)
    mode: str = "chat"


def qualify_o08_roster(snapshot, *, required_host_tools, mcp_tools, permissions, host_tools=None):
    """A single uncovered enabled tool prevents adopting the whole turn."""
    if type(snapshot) is not dict or set(snapshot) != {"registry_revision", "tools"}:
        return None
    revision, rows = snapshot["registry_revision"], snapshot["tools"]
    if (type(revision) is not str or not _SHA256.fullmatch(revision)
            or not isinstance(rows, list) or len(rows) > 256):
        return None
    host_permissions = {binding.permission_name: name for name, binding in (host_tools or {}).items()
                        if binding.permission_name}
    names, eligible, inspected = set(), set(), set()
    for item in rows:
        if (type(item) is not dict or set(item) != {"name", "canonical_name", "action", "native_authority"}
                or not all(type(item.get(key)) is str and _CALL_ID.fullmatch(item[key])
                           for key in ("name", "canonical_name"))
                or item["name"] in names or item["action"] not in ("allow", "ask", "deny")
                or type(item["native_authority"]) is not bool):
            return None
        names.add(item["name"])
        if item["name"] in host_permissions:
            if (item["canonical_name"] != host_permissions[item["name"]] or not item["native_authority"]
                    or item["action"] == "deny" or (item["action"] == "ask" and not permissions)):
                return None
            inspected.add(item["name"])
            continue
        if item["action"] == "deny":
            continue
        if (not item["native_authority"] or item["canonical_name"] != item["name"]
                or item["name"] not in O08_QUALIFIED_TOOLS
                or (item["action"] == "ask" and not permissions)):
            return None
        eligible.add(item["name"])
    host_names = set(host_tools or {})
    if (inspected != host_permissions.keys() or not (eligible or mcp_tools or host_names)
            or (eligible & (mcp_tools.keys() | host_names))
            or (mcp_tools.keys() & host_names) or not required_host_tools <= (eligible | mcp_tools.keys() | host_names)):
        return None
    return frozenset(eligible), revision


def o08_tool_policy(initial, mcp_tools, host_tools=None):
    from src.openclank.acp_bridge import _mimo_tool_policy

    policy = _mimo_tool_policy({
        "allowed_tools": [] if initial["blockAllToolCalls"] else initial["allowedTools"],
        "disabled_tools": sorted(set(initial["disabledTools"]) | set(initial["hiddenTools"])),
        "hidden_tools": initial["hiddenTools"],
        "brokered_file_tools": initial.get("brokeredFileTools", ()),
        "authority_workspace_id": initial.get("authorityWorkspaceID"),
        "account_shell_enabled": initial.get("accountShellEnabled", False),
    })
    history_aliases = {"history", "search_chats"}
    if (history_aliases & (set(initial["disabledTools"]) | set(initial["hiddenTools"]))
            or initial["allowedTools"] is not None and history_aliases & set(initial["allowedTools"])):
        policy["history"] = NativeO08Turn._permits(initial, "history")
    host_tools = host_tools or {}
    for name in (*mcp_tools, *host_tools):
        policy[name] = NativeO08Turn._permits(initial, name)
    # The deferred dispatcher can invoke only a concrete binding in this turn.
    denied = set(initial["disabledTools"]) | set(initial["hiddenTools"])
    if (mcp_tools or any(binding.permission_name for binding in host_tools.values())) and "mcp_tool_use" not in denied:
        policy["mcp_tool_use"] = NativeO08Turn._permits(initial, "mcp_tool_search")
    for name, binding in host_tools.items():
        if binding.permission_name:
            policy[binding.permission_name] = policy[name] and policy.get(f"lifetools_*_{name}", True)
    return policy


def _freeze_projection(initial):
    return {key: tuple(value) if isinstance(value, (list, tuple)) else value for key, value in initial.items()}


class NativeO08Turn:
    def __init__(self, *, session_id, root, revision, current, initial_policy, resolve_policy, tool_limit, known_tools,
                 mcp_tools=None, registry_revision=None, host_tools=None, cron=None, _child=False):
        from src.openclank.native_mcp_tools import McpBinding
        from src.openclank.native_chat_tools import NativeHostToolBinding

        if type(tool_limit) is not int or not 0 <= tool_limit <= O08_MAX_TOOL_LIMIT:
            raise ValueError("Invalid native O08 tool budget")
        self._mcp_tools = dict(mcp_tools or {})
        self._host_tools = dict(host_tools or {})
        if (not (_child or known_tools or self._mcp_tools or self._host_tools) or not frozenset(known_tools) <= O08_QUALIFIED_TOOLS
                or len(self._mcp_tools) > 32 or any(
                    type(binding) is not McpBinding or binding.descriptor()["name"] != name
                    for name, binding in self._mcp_tools.items()
                )):
            raise ValueError("Native O08 tool registry is not qualified")
        if (len(self._host_tools) > 128 or self._host_tools.keys() & (self._mcp_tools.keys() | set(known_tools))
                or any(type(binding) is not NativeHostToolBinding or binding.name != name
                       for name, binding in self._host_tools.items())):
            raise ValueError("Native O08 Host tool registry is not qualified")
        self.identity = dict(sessionID=session_id, rootOperationID=root, actorID="main",
                             executionRevision=revision, innerTurnID=root)
        self.optional_question_changed = asyncio.Event() if "question" in known_tools else None
        self.workflow_changed = asyncio.Event() if {"workflow_artifact", "write_file", "edit_file"}.intersection(self._host_tools) else None
        self.workflow_results = []
        self._retired = False
        self._desktop_worker = None
        self._detached = False
        self._current = lambda: not self._retired and current()
        self._children: dict[tuple, NativeO08Turn] = {}
        self._actor_keys = {(session_id, "main", revision)}
        self._parent = None
        self._workflow_task = None
        self._workflow_assignment = None
        self._workflow_snapshot = None
        self._workflow_snapshot_delivered = False
        self._checkpoint = None
        self._checkpoint_writer = None
        self._checkpoint_write_started = False
        self._cancel = None
        self._cron = cron
        self._initial_policy = _freeze_projection(initial_policy)
        self._resolve_policy = resolve_policy
        self._catalog_policy = None
        self._tool_limit = tool_limit
        self._known_tools = frozenset(known_tools)
        self._calls: dict[str, _ToolReceipt] = {}
        if registry_revision is not None and (type(registry_revision) is not str or not _SHA256.fullmatch(registry_revision)):
            raise ValueError("Native O08 registry revision is invalid")
        self.registry_revision = registry_revision

    @staticmethod
    def _actor_key(identity):
        if (type(identity) is not dict or identity.keys() != _IDENTITY
                or type(identity["executionRevision"]) is not int or not 1 <= identity["executionRevision"] <= 2_147_483_647
                or any(type(identity[key]) is not str or not _CALL_ID.fullmatch(identity[key])
                       for key in _IDENTITY - {"executionRevision"})):
            return None
        return tuple(identity[key] for key in ("sessionID", "actorID", "executionRevision", "innerTurnID", "rootOperationID"))

    async def register_child(self, parent_call, child_identity, allowed_tools, cancel):
        """The engine adapter supplies the child's durable identity and effective tool whitelist."""
        child_key = self._actor_key(child_identity)
        if (child_key is None or child_identity["actorID"] == "main"
                or child_identity["rootOperationID"] != self.identity["rootOperationID"]
                or child_identity["sessionID"] != self.identity["sessionID"]
                or type(parent_call) is not dict or parent_call.keys() != _CALL | {"receiptID", "arguments"}
                or self._actor_key({k: parent_call[k] for k in _IDENTITY}) != self._actor_key(self.identity)
                or parent_call["toolName"] != "actor" or (cancel is not None and not callable(cancel))
                or not isinstance(allowed_tools, (set, frozenset)) or {"question", "memory"} & allowed_tools
                or not allowed_tools <= (self._known_tools | self._mcp_tools.keys() | self._host_tools.keys())
                or type(parent_call["toolCallID"]) is not str or type(parent_call["arguments"]) is not str):
            return None
        receipt = self._calls.get(parent_call["toolCallID"])
        if (receipt is None or receipt.tool != "actor" or receipt.receipt_id != parent_call["receiptID"]
                or hashlib.sha256(parent_call["arguments"].encode()).hexdigest() != receipt.arguments_sha256):
            return None
        try:
            arguments = json.loads(parent_call["arguments"], object_pairs_hook=_unique)
        except (ValueError, TypeError):
            return None
        operation = arguments.get("operation") if type(arguments) is dict else None
        if (type(operation) is not dict or operation.get("action") not in ("run", "spawn")
                or operation.get("actor_id") not in (None, child_identity["actorID"])
                or not await self._permitted("actor") or receipt.delegated or receipt.status is not None
                or child_key[:3] in self._actor_keys or len(self._actor_keys) >= 64):
            return None
        if "slice_path" in operation:
            from src.openclank.transcript_projection import get_mimo_state

            path = operation["slice_path"]
            match = re.fullmatch(r"\.clanker/futures/([a-z0-9-]{1,60})/([a-z0-9-]{1,60})\.md", path) if isinstance(path, str) else None
            binding = self._host_tools.get("workflow_artifact")
            if not match or not binding or not await binding.current():
                return None
            plan = get_mimo_state(binding.chat, owner=binding.owner).get("plan_state") or {}
            association = plan.get("artifact_association") or {}
            member = (association.get("members") or {}).get("slice:" + match[2]) or {}
            if (plan.get("status") == "cleared" or association.get("account_id") != binding.account
                    or association.get("workspace_id") != binding.workspace_id or member.get("relative_path") != path):
                return None
        task_id = operation.get("task_id")
        progress = ("workflow_artifact" in allowed_tools and type(task_id) is str
                    and len(task_id) <= 64 and re.fullmatch(r"T[0-9]+(?:\.[0-9]+)*", task_id))
        if "workflow_artifact" in allowed_tools and not progress:
            return None
        # Reissue each selected binding against the same owner/workspace/connector revision.
        # Child receipts and invocation tasks belong to the child turn itself.
        def child_bindings(bindings):
            return {name: replace(binding, current_owner=lambda b=binding: child._current() and b.current_owner(),
                                  **({"workflow_role": "progress"} if name == "workflow_artifact" else {}))
                    for name, binding in bindings.items() if name in allowed_tools}
        policy = {**self._initial_policy, "allowedTools": sorted(
            tool for tool in allowed_tools if self._permits(self._initial_policy, tool)
        )}

        async def child_policy(tool):
            if child._detached:
                if not self._permits(await self._resolve_policy("actor"), "actor"):
                    return {}
            elif not await self._permitted("actor"):
                return {}
            return await self._resolve_policy(tool)

        child = NativeO08Turn(session_id=child_identity["sessionID"], root=child_identity["rootOperationID"],
                              revision=child_identity["executionRevision"], current=self._current,
                              initial_policy=policy, resolve_policy=child_policy,
                              tool_limit=self._tool_limit, known_tools=allowed_tools & self._known_tools,
                              host_tools=child_bindings(self._host_tools), mcp_tools=child_bindings(self._mcp_tools), cron=self._cron, _child=True)
        child.identity = dict(child_identity)
        child._workflow_task = task_id if progress else None
        if self.registry_revision is not None or self._catalog_policy is not None:
            child._catalog_policy = self._catalog_policy or self._resolve_policy
        self._actor_keys.add(child_key[:3])
        child._actor_keys = self._actor_keys
        child._parent = self
        child._cancel = cancel
        self._children[child_key] = child
        receipt.delegated = True
        return child

    async def workflow_snapshot(self, raw):
        from src.openclank.driver_credential_callback import MAX_WORKFLOW_SNAPSHOT_BYTES

        try:
            identity = json.loads(raw, object_pairs_hook=_unique)
        except (TypeError, ValueError):
            return {"accepted": False}
        if (self._parent is not None or identity != self.identity or not self._actor_key(identity)
                or not await self._permitted("workflow_artifact")):
            return {"accepted": False}
        if self._workflow_snapshot is None:
            binding = self._host_tools["workflow_artifact"]
            self._workflow_snapshot = asyncio.create_task(binding.workflow.snapshot(
                self.identity, lambda: self._current() and binding.current_owner()))
            self._workflow_snapshot.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)
        pending = self._workflow_snapshot
        if not pending.done():
            return {"accepted": True, "pending": True}
        try:
            snapshot = pending.result()
        except (asyncio.CancelledError, OSError, RuntimeError, ValueError):
            self._workflow_snapshot = None
            self._workflow_snapshot_delivered = False
            return {"accepted": False}
        if ("checkpoint" not in snapshot or not await self._permitted("workflow_artifact")
                or self._workflow_snapshot is not pending):
            return {"accepted": False}
        reply = {"accepted": True, "snapshot": {key: value for key, value in snapshot.items() if key != "_plan"}}
        if len(json.dumps(reply, ensure_ascii=False, separators=(",", ":")).encode()) > MAX_WORKFLOW_SNAPSHOT_BYTES:
            return {"accepted": False}
        if snapshot["checkpoint"].get("state") not in {"found", "not_found"}:
            self._workflow_snapshot = None
            self._workflow_snapshot_delivered = False
        else:
            self._workflow_snapshot_delivered = True
        return reply

    async def register_checkpoint(self, source, identity, revision):
        source_key, child_key = self._actor_key(source), self._actor_key(identity)
        snapshot = self._workflow_snapshot
        if (self._parent is not None or source_key != self._actor_key(self.identity) or child_key is None
                or identity["sessionID"] == source["sessionID"] or identity["rootOperationID"] != source["rootOperationID"]
                or identity["actorID"] == "main" or identity["innerTurnID"] == source["innerTurnID"]
                or child_key[:3] in self._actor_keys or len(self._actor_keys) >= 64
                or (self._checkpoint_writer is not None and not self._checkpoint_writer._retired)
                or not self._workflow_snapshot_delivered
                or snapshot is None or not snapshot.done() or snapshot.cancelled()
                or not await self._permitted("workflow_artifact")):
            return None
        binding = self._host_tools["workflow_artifact"]
        try:
            observed = snapshot.result()
            prior = observed.get("checkpoint") or {}
            if (prior.get("state") not in {"found", "not_found"} or prior.get("operation") is not None
                    or revision != prior.get("revision")):
                return None
            plan = binding.workflow.checkpoint_baseline(revision)
        except (KeyError, OSError, RuntimeError, ValueError):
            return None
        if (plan is None or plan != observed.get("_plan") or not self._current() or self._workflow_snapshot is not snapshot
                or self._checkpoint_writer is not None and not self._checkpoint_writer._retired):
            return None
        child = NativeO08Turn(
            session_id=identity["sessionID"], root=identity["rootOperationID"], revision=identity["executionRevision"],
            current=self._current, initial_policy={**self._initial_policy, "allowedTools": ["workflow_artifact"]},
            resolve_policy=self._resolve_policy, tool_limit=self._tool_limit, known_tools=frozenset(),
            host_tools={"workflow_artifact": replace(binding, workflow_role="checkpoint")}, _child=True,
        )
        child.identity = dict(identity)
        child._checkpoint = (dict(source), revision, plan)
        child._parent = self
        child._catalog_policy = self._catalog_policy or self._resolve_policy
        child._actor_keys = self._actor_keys
        self._actor_keys.add(child_key[:3])
        self._children[child_key] = child
        self._checkpoint_writer = child
        return child

    def find_actor(self, identity):
        key = self._actor_key(identity)
        if key is None or not self._current():
            return None
        if key == self._actor_key(self.identity):
            return self
        for child in self._children.values():
            found = child.find_actor(identity)
            if found is not None:
                return found
        return None

    def owns_child(self, child):
        return self._children.get(self._actor_key(child.identity)) is child and child._current()

    async def delegation_current(self):
        if self._checkpoint is not None:
            return self._current() and await self._parent._permitted("workflow_artifact") and self._current()
        return (self._current() and (self._parent is None or (self._detached and self._permits(await self._resolve_policy("actor"), "actor")) or await self._parent._permitted("actor"))
                and self._current())

    def retire_actor(self, *, keep_detached=False):
        if self._retired:
            return
        self._retired = True
        if self._workflow_snapshot is not None:
            self._workflow_snapshot.cancel()
        if self._desktop_worker is not None:
            self._desktop_worker.close()
        children, self._children = self._children, {}
        for child in children.values():
            if not keep_detached or not child._detached:
                child.retire_actor()
        for receipt in self._calls.values():
            if receipt.invocation is not None:
                receipt.invocation.cancel()
        if self._parent is None:
            for binding in self._host_tools.values():
                if binding.browser is not None:
                    binding.browser.retire(self.identity["rootOperationID"])
        if self._cancel is not None:
            self._cancel()

    async def drain_invocations(self):
        tasks = tuple(receipt.invocation for receipt in self._calls.values() if receipt.invocation is not None)
        if not tasks:
            return
        joined = asyncio.gather(*tasks, return_exceptions=True)
        while not joined.done():
            try:
                await asyncio.shield(joined)
            except asyncio.CancelledError:
                continue

    def projection(self):
        return o08_tool_policy(self._initial_policy, self._mcp_tools, self._host_tools)

    @property
    def tool_limit(self):
        return self._tool_limit

    @property
    def registry_tools(self):
        return self._known_tools

    @property
    def mcp_schemas(self):
        return [self._mcp_tools[name].descriptor() for name in sorted(self._mcp_tools)]

    @property
    def host_schemas(self):
        return [self._host_tools[name].descriptor() for name in sorted(self._host_tools)]

    async def catalog_current(self):
        if not await self.delegation_current():
            return False
        if self.registry_revision is None and self._catalog_policy is None:
            for name in (*self._mcp_tools, *self._host_tools):
                if not await self._permitted(name):
                    return False
        else:
            # The inspected registry uses a complete policy projection. Verify
            # each binding and refresh that shared projection once per dispatch.
            for name, binding in (*self._mcp_tools.items(), *self._host_tools.items()):
                if (not self._current() or not self._permits(self._initial_policy, name)
                        or not await binding.current()):
                    return False
            if not self._current():
                return False
            fresh = await (self._catalog_policy or self._resolve_policy)("")
            if self.registry_revision is not None:
                if _freeze_projection(fresh) != self._initial_policy:
                    return False
            elif (not self._matches_inspected_parent(fresh)
                    or any(not self._permits(fresh, name)
                           for name in self._known_tools | self._mcp_tools.keys() | self._host_tools.keys())):
                return False
        if any(receipt.used and receipt.result_current is not None and not receipt.result_current()
               for receipt in self._calls.values()):
            return False
        for receipt in tuple(self._calls.values()):
            if receipt.used and not await self._result_authority_current(receipt):
                return False
        return self._current()

    def _matches_inspected_parent(self, fresh):
        parent = self._parent
        while parent is not None and parent.registry_revision is None:
            parent = parent._parent
        return parent is None or _freeze_projection(fresh) == parent._initial_policy

    async def question_current(self, event, *, presenting=False, answered=None, current=None):
        receipt = self._calls.get(event.get("tool_call_id"))
        question_id = event.get("question_id")
        if (not isinstance(question_id, str) or not question_id
                or receipt is None or receipt.tool != "question"
                or receipt.receipt_id != event.get("receipt_id")
                or receipt.arguments_sha256 != event.get("arguments_sha256")
                or not await self._permitted("question") or receipt.status is not None
                or (current is not None and not current())):
            return False
        if presenting and receipt.question_id is None:
            receipt.question_id = question_id
            return True
        if presenting or receipt.question_id != question_id or receipt.question_answered is not None:
            return False
        receipt.question_answered = answered
        return True

    def desktop_receipt(self, event):
        receipt = self._calls.get(event.get("tool_call_id"))
        if (receipt and self._current() and receipt.tool in desktop.CONFIRMED
                and receipt.receipt_id == event.get("receipt_id") and receipt.status is None
                and receipt.arguments_sha256 == event.get("arguments_sha256")):
            return receipt
        for child in self._children.values():
            found = child.desktop_receipt(event)
            if found:
                return found
        return None

    async def permission_current(self, event):
        tool, call = event.get("tool_name"), event.get("tool_call_id")
        receipt = self._calls.get(call)
        if not self._current():
            return False
        if receipt is None or receipt.receipt_id != event.get("receipt_id"):
            for child in tuple(self._children.values()):
                if await child.permission_current(event):
                    return True
            return False
        host_tool = self._host_tools.get(tool)
        permission = ("skill" if tool == "skill_search" else tool) if tool in self._known_tools else host_tool.permission_name if host_tool else None
        return (
            permission is not None and permission == event.get("permission")
            and receipt is not None and receipt.status is None
            and (receipt.tool, receipt.receipt_id, receipt.arguments_sha256) == (
                tool, event.get("receipt_id"), event.get("arguments_sha256"),
            )
            and (receipt.message_id is None or receipt.message_id == event.get("assistant_message_id"))
            and await self._permitted(tool) and receipt.status is None
        )

    def source_tool_receipt(self, part, state):
        receipt = self._calls.get(part.get("callID"))
        output = state.get("output")
        if receipt is None or receipt.status != "completed":
            return None
        if receipt.tool != part.get("tool"):
            host = self._host_tools.get(receipt.tool)
            catalog_name = host.permission_name if host is not None else (receipt.tool if receipt.tool in self._mcp_tools else None)
            given = state.get("input")
            if (part.get("tool") != "mcp_tool_use" or "mcp_tool_search" not in self._known_tools
                    or catalog_name is None or type(given) is not dict
                    or not {"name"} <= set(given) <= {"name", "arguments"} or given["name"] != catalog_name):
                return None
            try:
                arguments = json.dumps(given.get("arguments") or {}, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            except (TypeError, ValueError):
                return None
            if hashlib.sha256(arguments.encode()).hexdigest() != receipt.arguments_sha256:
                return None
        if (type(output) is str and receipt.output_sha256 == hashlib.sha256(output.encode("utf-8")).hexdigest()):
            metadata = state.get("metadata")
            return {"receiptID": receipt.receipt_id, "argumentsSHA256": receipt.arguments_sha256,
                    "outputSHA256": receipt.output_sha256,
                    **({"gcfSource": True} if receipt.gcf_source and type(metadata) is dict and "openclankGcfSource" in metadata else {})}

    async def history_query_current(self, call_id, receipt_id):
        if type(call_id) is not str or type(receipt_id) is not str:
            return False
        receipt = self._calls.get(call_id)
        return (receipt is not None and receipt.tool == "history" and receipt.receipt_id == receipt_id
                and receipt.status is None and await self._permitted("history") and receipt.status is None)

    async def gcf_current(self, raw):
        try:
            payload = json.loads(raw, object_pairs_hook=_unique)
        except (TypeError, ValueError):
            return False
        if (type(payload) is not dict or set(payload) not in (
                _CALL | {"receiptID", "argumentsSHA256"}, _CALL | {"receiptID", "argumentsSHA256", "source"})
                or type(payload["toolCallID"]) is not str or type(payload["executionRevision"]) is not int
                or any(payload[key] != value for key, value in self.identity.items())
                or payload["toolName"] != "gcf_preview"):
            return False
        receipt = self._calls.get(payload["toolCallID"])
        return (receipt is not None and receipt.status is None and receipt.tool == "gcf_preview"
                and receipt.receipt_id == payload["receiptID"] and receipt.arguments_sha256 == payload["argumentsSHA256"]
                and await self._permitted("gcf_preview") and receipt.status is None)

    def bind_gcf_source(self, call_id, key, current):
        receipt = self._calls.get(call_id)
        if receipt is None or receipt.tool != "gcf_preview" or receipt.status is not None:
            return False
        if any(previous == key for previous, _ in receipt.gcf_rechecks):
            return True
        if len(receipt.gcf_rechecks) >= 4:
            return False
        receipt.gcf_rechecks.append((key, current))
        return True

    @staticmethod
    async def _result_authority_current(receipt):
        if receipt.result_recheck is not None and not await receipt.result_recheck():
            return False
        for _, current in receipt.gcf_rechecks:
            if not await current():
                return False
        return True

    async def installed_skill_current(self, call_id, receipt_id, *, load=False):
        if type(call_id) is not str or type(receipt_id) is not str:
            return False
        receipt = self._calls.get(call_id)
        if (receipt is None or receipt.tool not in {"skill", "skill_search"} or receipt.receipt_id != receipt_id
                or receipt.status is not None or not await self._permitted(receipt.tool)):
            return False
        if load and receipt.tool == "skill_search":
            def denies_skill(policy):
                return "skill" in set(policy.get("disabledTools", ())) | set(policy.get("hiddenTools", ()))
            if denies_skill(self._initial_policy) or denies_skill(await self._resolve_policy("skill_search")):
                return False
        return self._current() and receipt.status is None

    @staticmethod
    def _permits(policy, tool):
        if type(policy) is not dict or policy.get("version") != 1 or policy.get("blockAllToolCalls") is not False:
            return False
        disabled = policy.get("disabledTools")
        hidden = policy.get("hiddenTools")
        allowed = policy.get("allowedTools")
        if not isinstance(disabled, (list, tuple)) or not isinstance(hidden, (list, tuple)):
            return False
        denied = set(disabled) | set(hidden)
        if tool == "memory":
            surfaces = {"manage_memory", "recall_memory"} - denied
            return not ({"*", "memory"} & denied) and (
                bool(surfaces) if allowed is None else isinstance(allowed, (list, tuple)) and bool(surfaces.intersection(allowed))
            )
        names = {tool}
        canonical = {"history": "search_chats", "question": "ask_user", "webfetch": "web_fetch"}.get(tool)
        if canonical:
            names.add(canonical)
        return "*" not in denied and names.isdisjoint(denied) and (
            allowed is None or isinstance(allowed, (list, tuple)) and bool(names.intersection(allowed))
        )

    async def _permitted(self, tool):
        binding = self._mcp_tools.get(tool) or self._host_tools.get(tool)
        if ((tool not in self._known_tools and binding is None)
                or not self._current() or not self._permits(self._initial_policy, tool)):
            return False
        try:
            fresh = await self._resolve_policy(tool)
        except (ValueError, RuntimeError, OSError):
            return False
        return self._permits(fresh, tool) and (binding is None or await binding.current()) and self._current()

    async def _invocation_result(self, receipt, output):
        if output is None or not await self._permitted(receipt.tool):
            return {"accepted": False}
        sidecars = None
        images = None
        if receipt.tool in self._mcp_tools and type(output) is tuple:
            output, receipt.gcf_source = output
        if receipt.tool in self._host_tools:
            output, receipt.result_current, *private = output
            sidecars = private[0] if private else None
            images = private[1] if len(private) > 1 else None
            receipt.gcf_source = len(private) > 2 and private[2] is True
            if receipt.tool in {"write_file", "edit_file"}:
                # Only the intercepted Files owner can return an applied receipt.
                result = json.loads(output)
                if result.get("state") == "applied" and isinstance(result.get("actionRef"), str):
                    receipt.file_history = {"managed_action_ref": result["actionRef"]}
                    if "lineCounts" in result:
                        receipt.file_history["line_counts"] = result["lineCounts"]

            if not receipt.result_current():
                return {"accepted": False}
        receipt.invoked_output_sha256 = hashlib.sha256(output.encode()).hexdigest()
        if images:
            canonical = json.dumps([[image["mime"], image["data"]] for image in images], separators=(",", ":"))
            receipt.images_sha256 = hashlib.sha256(canonical.encode()).hexdigest()
        return {"accepted": True, "output": output, **({"sidecars": sidecars} if sidecars else {}),
                **({"images": images} if images else {}), **({"gcfSource": True} if receipt.gcf_source else {})}

    async def handle(self, method, raw, *, memory_tool=None, gcf_sources=False):
        from src.openclank.native_agent_intercepts import NATIVE_AGENT_INTERCEPTS

        denied = {"allowed": False} if method == "admit" else {"accepted": False}
        fields = {
            "admit": _CALL | {"argumentsSHA256", "kind"},
            "invoke": _CALL | {"receiptID", "arguments"},
            "optional_question": _CALL | {"receiptID", "arguments", "questionID"},
            "memory": _CALL | {"receiptID", "arguments", "messageID", "writeAllowed", "phase", "operationID"},
            "status": _CALL | {"receiptID"},
            "settle": _CALL | {"receiptID", "outputSHA256", "status"},
        }.get(method)
        if fields is None or not self._current():
            return denied
        try:
            payload = json.loads(raw, object_pairs_hook=_unique)
        except (ValueError, TypeError):
            return denied
        intercept = (method in {"admit", "invoke"} and type(payload) is dict and type(payload.get("toolName")) is str
                     and payload["toolName"] in NATIVE_AGENT_INTERCEPTS)
        if type(payload) is dict and method == "admit" and type(payload.get("toolName")) is str and payload["toolName"] in desktop.CONFIRMED:
            fields = fields | {"arguments"}
        if intercept:
            fields = fields | {"messageID"}
        progress = (method == "invoke" and type(payload) is dict and payload.get("toolName") == "workflow_artifact"
                    and self._workflow_task is not None)
        if progress:
            fields |= {"messageID", "workflowSource"}
        checkpoint = (method == "invoke" and type(payload) is dict and payload.get("toolName") == "workflow_artifact"
                      and self._checkpoint is not None)
        checkpoint_source, checkpoint_revision, checkpoint_plan = self._checkpoint if checkpoint else (None, None, None)
        if checkpoint:
            fields |= {"workflowSource"}
        if (type(payload) is not dict or payload.keys() != fields
                or type(payload["executionRevision"]) is not int
                or any(payload[field] != value for field, value in self.identity.items())):
            return denied
        call_id, tool = payload["toolCallID"], payload["toolName"]
        if (type(call_id) is not str or not _CALL_ID.fullmatch(call_id)
                or type(tool) is not str or not _CALL_ID.fullmatch(tool)):
            return denied
        workflow_source = None
        if progress:
            source = payload["workflowSource"]
            if (type(source) is not dict or set(source) != {"kind", "sessionID", "taskID", "assignmentEventID"}
                    or source["kind"] != "native-task" or source["sessionID"] != self.identity["sessionID"]
                    or source["taskID"] != self._workflow_task or type(source["assignmentEventID"]) is not int
                    or not 0 < source["assignmentEventID"] <= 9007199254740991
                    or type(payload["messageID"]) is not str or not _CALL_ID.fullmatch(payload["messageID"])):
                return denied
            workflow_source = source
        if checkpoint and (not self._actor_key(payload["workflowSource"]) or payload["workflowSource"] != checkpoint_source):
            return denied
        existing = self._calls.get(call_id)
        if method == "admit":
            digest = payload["argumentsSHA256"]
            message_id = payload.get("messageID")
            kind = "mcp_tool" if tool in self._mcp_tools else "host_tool" if tool in self._host_tools else "tool"
            if (existing is not None or (self._tool_limit and len(self._calls) >= self._tool_limit) or payload["kind"] != kind
                    or (intercept and (kind != "host_tool" or type(message_id) is not str or not _CALL_ID.fullmatch(message_id)))
                    or type(digest) is not str or not _SHA256.fullmatch(digest)
                    or not await self._permitted(tool)):
                return denied
            # Other callbacks can enter while a fresh policy projection is being read.
            if call_id in self._calls or (self._tool_limit and len(self._calls) >= self._tool_limit):
                return denied
            receipt_id = secrets.token_hex(16)
            receipt = _ToolReceipt(receipt_id, tool, digest, message_id=message_id)
            if tool in desktop.CONFIRMED:
                from src.openclank.computer_control import protocol, hoststate

                owner = self._host_tools[tool].owner
                if not desktop.authorized_owner(owner, tool):
                    return denied
                data = payload.get("arguments")
                if type(data) is not str or len(data) > 64 * 1024 or hashlib.sha256(data.encode()).hexdigest() != digest:
                    return denied
                try:
                    args = json.loads(data, object_pairs_hook=_unique)
                    inspect = tool == "inspect_desktop"
                    call = protocol.parse_inspect(args) if inspect else protocol.parse_call(args)
                    receipt.desktop_summary = protocol.inspect_summary(call) if inspect else protocol.approval_summary(call)
                    receipt.desktop_digest = protocol.args_digest(args)
                    receipt.desktop_epoch = hoststate.STATE.epoch
                    receipt.desktop_approval = protocol.ApprovalRegistry(per_session=1)
                except (ValueError, TypeError):
                    return denied
            self._calls[call_id] = receipt
            return {"allowed": True, "receiptID": receipt_id}
        if method == "optional_question":
            arguments, question_id = payload["arguments"], payload["questionID"]
            if (tool != "question" or not existing or existing.tool != tool
                    or existing.receipt_id != payload["receiptID"] or existing.status is not None
                    or type(arguments) is not str or type(question_id) is not str
                    or not _CALL_ID.fullmatch(question_id)
                    or hashlib.sha256(arguments.encode()).hexdigest() != existing.arguments_sha256
                    or not await self._permitted("question")):
                return denied
            try:
                params = json.loads(arguments, object_pairs_hook=_unique)
            except ValueError:
                return denied
            if (type(params) is not dict or params.get("blocking") is not False
                    or existing.question_id not in (None, question_id) or not self._current()):
                return denied
            if not existing.optional_question and self.optional_question_changed:
                self.optional_question_changed.set()
            existing.optional_question, existing.question_id = True, question_id
            return {"accepted": True}
        if method == "status":
            if (existing is None or existing.tool != tool or existing.receipt_id != payload["receiptID"]
                    or existing.invocation is None):
                return denied
            if not existing.invocation.done():
                return {"accepted": True, "pending": True}
            invocation, existing.invocation = existing.invocation, None
            if invocation.cancelled():
                return denied
            return await self._invocation_result(existing, invocation.result())

        if method in {"invoke", "memory"}:
            binding = self._mcp_tools.get(tool) or self._host_tools.get(tool)
            local_memory = (method == "memory" and tool == "memory" and tool in self._known_tools and memory_tool is not None
                            and type(payload["messageID"]) is str and _CALL_ID.fullmatch(payload["messageID"])
                            and type(payload["writeAllowed"]) is bool and payload["phase"] in ("prepare", "execute")
                            and (payload["operationID"] is None or type(payload["operationID"]) is str))
            if method == "memory" and not local_memory:
                return denied
            raw_arguments = payload["arguments"]
            local_cron = method == "invoke" and tool == "cron" and self._cron is not None and tool in self._known_tools
            if ((binding is None and not local_memory and not local_cron) or existing is None or existing.tool != tool or existing.receipt_id != payload["receiptID"]
                    or existing.invoking or existing.status is not None or type(raw_arguments) is not str
                    or hashlib.sha256(raw_arguments.encode()).hexdigest() != existing.arguments_sha256
                    or not await self._permitted(tool) or existing.invoking or existing.status is not None):
                return denied
            try:
                arguments = json.loads(raw_arguments, object_pairs_hook=_unique)
            except (TypeError, ValueError):
                return denied
            if type(arguments) is not dict:
                return denied
            if checkpoint and arguments.get("operation") == "write":
                if self._checkpoint_write_started or arguments.get("expectedRevision") != checkpoint_revision:
                    return denied
                self._checkpoint_write_started = True
            if progress:
                assignment = workflow_source["assignmentEventID"]
                if self._workflow_assignment not in (None, assignment):
                    return denied
                self._workflow_assignment = assignment
            if local_cron:
                existing.invoking = True
                try:
                    result = self._cron.operate(arguments, self.identity, call_id, self._current,
                                                ceiling=self._initial_policy)
                except ValueError as exc:
                    result = str(exc)
                return await self._invocation_result(existing, result)
            if local_memory:
                surface = "manage_memory" if arguments.get("operation") in {"manage", "save"} else "recall_memory"
                require_skill = arguments.get("operation") in {"prepared_page", "prepared_hydrate", "snapshot_read"} and arguments.get("kind") == "skill"

                async def operation_current():
                    try:
                        fresh = await self._resolve_policy("memory")
                    except (ValueError, RuntimeError, OSError):
                        return False
                    return (self._current() and all(
                        self._permits(policy, "memory") and self._permits(policy, surface)
                        and (not require_skill or self._permits(policy, "manage_memory"))
                        for policy in (self._initial_policy, fresh)
                    ))

                if not await operation_current():
                    return denied
                memory_identity = {
                    **self.identity, "toolCallID": call_id, "messageID": payload["messageID"],
                }
                if payload["phase"] == "prepare":
                    operation_id = memory_tool.operation_id(arguments, memory_identity)
                    if operation_id is None or payload["operationID"] is not None or not payload["writeAllowed"]:
                        return denied
                    existing.memory_proposal = operation_id
                    return {"accepted": True, "operationID": operation_id}
                if arguments.get("operation") == "save" and payload["writeAllowed"]:
                    if (existing.memory_proposal is None or existing.memory_proposal != payload["operationID"]
                            or existing.memory_proposal != memory_tool.operation_id(arguments, memory_identity)):
                        return denied
                elif payload["operationID"] is not None:
                    return denied
                if existing.invoking or existing.status is not None:
                    return denied
                existing.invoking = True
                async def memory_result():
                    result = await memory_tool.execute(arguments, memory_identity, operation_current, write_allowed=payload["writeAllowed"])
                    if result is None or not await operation_current() or existing.status is not None:
                        return None
                    output, recheck = result

                    async def result_current():
                        return await operation_current() and await recheck()

                    existing.result_recheck = result_current
                    return output

                existing.invocation = asyncio.create_task(memory_result())
                existing.invocation.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)
                if arguments.get("operation") not in {"save", "status"} and arguments.get("operation") != "snapshot_read":
                    done, _ = await asyncio.wait((existing.invocation,), timeout=1.0)
                    if done:
                        invocation, existing.invocation = existing.invocation, None
                        if invocation is None or invocation.cancelled():
                            return denied
                        return await self._invocation_result(existing, invocation.result())
                return {"accepted": True, "pending": True}
            tool_source = None
            if intercept:
                message_id = payload["messageID"]
                if message_id != existing.message_id:
                    return denied

                async def source_current():
                    return (self._calls.get(call_id) is existing and existing.status != "rejected"
                            and await self._permitted(tool) and existing.status != "rejected")

                def retain_authority(recheck):
                    existing.result_recheck = recheck

                def source_current_sync():
                    return (self._calls.get(call_id) is existing and existing.status != "rejected"
                            and self._current() and binding.current_owner())

                tool_source = {"message_id": message_id, "call_id": call_id,
                               "arguments_sha256": existing.arguments_sha256, "current": source_current,
                               "current_sync": source_current_sync, "retain_authority": retain_authority}
            existing.invoking = True
            if tool in desktop.TOOLS and tool in self._host_tools:
                if binding.mode != "agent" or not binding.permission_name:
                    return denied
                if self._desktop_worker is None:
                    self._desktop_worker = desktop.NativeDesktopWorker(binding.owner, binding.account, self.identity,
                        lambda: self._current() and binding.current_owner())

                async def call_desktop():
                    async def live():
                        return (self._calls.get(call_id) is existing and existing.status is None
                                and await self._permitted(tool))

                    def consume(digest):
                        from src.openclank.computer_control.hoststate import STATE

                        allows = desktop.settings(binding.owner)
                        enabled = allows["accessibility" if tool == "inspect_desktop" else "control"]
                        return (enabled and desktop.authorized_owner(binding.owner, tool)
                                and existing.desktop_epoch == STATE.epoch and digest == existing.desktop_digest
                                and existing.desktop_approval.consume(binding.owner, existing.receipt_id, digest))

                    value = await self._desktop_worker.invoke(tool, arguments, live, consume, binding.desktop_opener)
                    if value is None:
                        return None
                    output = json.dumps(value, ensure_ascii=False, allow_nan=False)
                    if len(output.encode()) > 24 * 1024:
                        output = json.dumps({"exit_code": 1, "outcome": "result_too_large"})
                    return output, lambda: self._current() and binding.current_owner()

                invocation = call_desktop()
            else:
                def retain_workflow_authority(recheck, selector=None):
                    existing.result_recheck = recheck
                    existing.workflow_result = selector

                invocation = binding.invoke(arguments, turn_current=self._current,
                                            **({"identity": ({**self.identity, "toolCallID": call_id}
                         if tool in {"update_plan", "workflow_artifact"} else self.identity)}
                                               if tool in self._host_tools else {}),
                                            **({"tool_source": tool_source} if tool_source is not None else {}),
                    **({"retain_authority": retain_workflow_authority} if tool == "workflow_artifact" else {}),
                    **({"workflow_source": workflow_source, "workflow_message": payload["messageID"]} if progress else {}),
                    **({"checkpoint_source": checkpoint_source, "checkpoint_revision": checkpoint_revision,
                        "checkpoint_plan": checkpoint_plan} if checkpoint else {}),
                                            **({"qualify_gcf": True} if gcf_sources else {}))
            if tool in self._host_tools and binding.permission_name:
                existing.invocation = asyncio.create_task(invocation)
                existing.invocation.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)
                return {"accepted": True, "pending": True}
            return await self._invocation_result(existing, await invocation)
        digest, status = payload["outputSHA256"], payload["status"]
        if (existing is None or existing.tool != tool or existing.receipt_id != payload["receiptID"]
                or existing.status is not None or status not in ("completed", "rejected")
                or (tool == "question" and status == "completed" and existing.question_answered is not True and not existing.optional_question)
                or type(digest) is not str or not _SHA256.fullmatch(digest)
                or (tool in (self._mcp_tools.keys() | self._host_tools.keys() | {"memory", "cron"}) and existing.invoked_output_sha256 != digest)
                or not await self._permitted(tool) or existing.status is not None):
            return denied
        existing.output_sha256, existing.status = digest, status
        if (status == "completed" and self._parent is None and existing.file_history and self.workflow_changed is not None
                and self._current() and await self._result_authority_current(existing)):
            self.workflow_results.append({"type": "tool_output", "tool": tool, "id": call_id,
                "status": "completed", "exit_code": 0,
                "data": {"status": "completed", "rawOutput": {"metadata": {"history": existing.file_history}}}})
            self.workflow_changed.set()
        if (status == "completed" and existing.workflow_result is not None and self.workflow_changed is not None
                and self._current() and await self._result_authority_current(existing)):
            presentation_owner = self
            if self._checkpoint is not None and existing.workflow_result["role"] == "checkpoint":
                presentation_owner = self._parent
                presentation_owner._workflow_snapshot = None
                presentation_owner._workflow_snapshot_delivered = False
            presentation_owner.workflow_results.append({"type": "tool_output", "tool": tool, "id": call_id,
                "status": "completed", "exit_code": 0, "resourceResult": existing.workflow_result})
            if existing.workflow_result["role"] == "metaplan":
                from src.openclank.transcript_projection import get_mimo_state

                binding = self._host_tools[tool]
                try:
                    plan = get_mimo_state(binding.chat, owner=binding.owner).get("plan_state") or {}
                except (KeyError, OSError, RuntimeError, ValueError):
                    plan = {}
                if (plan.get("revision"), plan.get("digest")) == (
                        existing.workflow_result["planRevision"], existing.workflow_result["planDigest"]):
                    presentation_owner.workflow_results.append({"type": "plan_update", "data": plan})
            presentation_owner.workflow_changed.set()
        return {"accepted": True}

    async def consume_results(self, raw):
        try:
            results = json.loads(raw, object_pairs_hook=_unique)
        except (TypeError, ValueError):
            return False
        if type(results) is not list or not results or (self._tool_limit and len(results) > self._tool_limit):
            return False
        ids = set()
        for item in results:
            if (type(item) is not dict
                or not {"receiptID", "toolCallID", "toolName", "outputSHA256"} <= set(item)
                    <= {"receiptID", "toolCallID", "toolName", "outputSHA256", "imagesSHA256"}
                    or any(type(value) is not str for value in item.values())):
                return False
            call_id = item["toolCallID"]
            if call_id in ids:
                return False
            ids.add(call_id)
            receipt = self._calls.get(call_id)
            if (receipt is None or receipt.used or receipt.status not in ("completed", "rejected")
                    or receipt.images_sha256 != item.get("imagesSHA256")
                    or (receipt.receipt_id, receipt.tool, receipt.output_sha256)
                    != (item["receiptID"], item["toolName"], item["outputSHA256"])
                    or not await self._permitted(item["toolName"])
                    or (receipt.result_current is not None and not receipt.result_current())
                    or not await self._result_authority_current(receipt)):
                return False
        # Take the complete batch without awaiting again, including across racing callbacks.
        if not self._current() or ids != {call_id for call_id, receipt in self._calls.items() if not receipt.used}:
            return False
        for call_id in ids:
            self._calls[call_id].used = True
        return True
