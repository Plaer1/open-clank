"""Host-owned dispatch ingress for native API-key routes."""

from __future__ import annotations

import base64
import asyncio
import hashlib
import json
import re
import secrets
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable
from urllib.parse import urlsplit

from src.openclank.driver_credential_callback import CredentialCallbackRequest, _canonical, valid_codex_oauth
from src.openclank.mimo_projection import build_projection_snapshot
from src.openclank.provider_callbacks import ManagedProviderCallbackError, ManagedProviderCallbacks
from src.openclank.provider_store import MIMO_TOKEN_PLAN_ENDPOINTS, RefreshLeaseInvalid, ShareDenied, supports_native_local_chat


_CODEX_METHOD = "openai.chatgpt_subscription"
_CODEX_URL = "https://chatgpt.com/backend-api/codex"
_CLAUDE_METHOD = "anthropic.claude_subscription"
_CLAUDE_URL = "https://api.anthropic.com/v1"
_MAX_TOOL_CONTINUATIONS = 4
_CHAT_COMPLETIONS_ADAPTERS = frozenset({"openai-chat", "models-dev-openai-compatible"})
_METERED_TOOL_ADAPTERS = _CHAT_COMPLETIONS_ADAPTERS | {"anthropic-messages", "models-dev-anthropic"}


_CATALOG_ONLY_SETTINGS = frozenset({"model_refresh_mode", "model_refresh_interval", "model_refresh_timeout"})


def _api_tool_transport(family, adapter, lane):
    if (family, adapter) == ("xiaomi", "mimo-native"):
        return lane in {"metered_api", "subscription"}
    return lane == "metered_api" and adapter in _METERED_TOOL_ADAPTERS


def _model_tools(capabilities, family, adapter, lane, catalog):
    # Account discovery in older engines omitted the tool flag for Codex models.
    # Never infer support for arbitrary API endpoints or override explicit denials.
    if "tool_call" in capabilities:
        return capabilities["tool_call"] is True
    return ((family, adapter, lane, catalog) ==
            ("openai", "openai-responses", "subscription", "codex-account-models")
            and capabilities.get("subscription") is True
            and capabilities.get("tools", True) is True)


def _stored_model_tools(stored, route, projection):
    return _model_tools(stored.capabilities, route.provider_id, projection["adapter_id"],
                        route.billing_lane, (getattr(stored, "provenance", None) or {}).get("catalog"))


def supports_foreground_route(route, *, tools=False, guarded_recall=False, owner=None) -> bool:
    """Admission preflight from public route metadata. The broker rechecks exact authority."""
    if ("chat.stream" not in route.operations or
            (tools and not _model_tools(route.capabilities, route.family_id, route.adapter_id,
                                       route.billing_lane, getattr(route, "catalog_source", None)))):
        return False
    if route.billing_lane == "local" and supports_native_local_chat(route.connection_kind, route.family_id, route.adapter_id, route.billing_lane):
        return True
    if route.billing_lane == "metered_api":
        return _api_tool_transport(route.family_id, route.adapter_id, route.billing_lane)
    if route.billing_lane != "subscription" or route.connection_kind != "subscription":
        return False
    if (route.family_id, route.adapter_id) == ("anthropic", "anthropic-messages"):
        if owner is None:
            return False
        # The broker checks the credential owner’s method-policy proof on shared routes.
        if route.provider_grant_id:
            return True
        from src.openclank.provider_method_policy import ProviderMethodPolicyError, require_enabled

        try:
            require_enabled(owner)
        except ProviderMethodPolicyError:
            return False
        return True
    return ((route.family_id, route.adapter_id) == ("openai", "openai-responses")
            or _api_tool_transport(route.family_id, route.adapter_id, route.billing_lane))


@dataclass
class NativeDispatch:
    ingress_id: str
    session_id: str
    engine_session_id: str
    root_operation_id: str
    execution_revision: int
    runtime_model: str
    closure: str
    projection_revision: tuple[int, int, int]
    grant_id: str | None
    projection: dict
    binding: Any
    live: Callable[[], bool]
    record_primary_fallback_terminal: Callable[[str], Awaitable[bool]] | None = field(default=None, repr=False)
    fallback_terminal_started: bool = False
    fallback_admission: Any = field(default=None, repr=False)
    fallback_attempt: dict | None = field(default=None, repr=False)
    fallback_receipt: dict | None = field(default=None, repr=False)
    fallback_alternative: NativeDispatch | None = field(default=None, repr=False)
    check_recall: Callable[[], Awaitable[bool]] | None = field(default=None, repr=False)
    confirm_recall: Callable[[dict], Awaitable[bool]] | None = field(default=None, repr=False)
    recall_body_hash: str | None = None
    recall_confirm_started: bool = False
    fenced: bool = False
    started: bool = False
    redeemed: bool = False
    committed: bool = False
    committed_revision: int | None = None
    question_id: str | None = None
    question_approved: bool = False
    file_read_id: str | None = None
    file_read_authority: Callable[[], bool] | None = field(default=None, repr=False)
    continuation_started: bool = False
    continuation_redeemed: bool = False
    used_tool_result_ids: set[str] = field(default_factory=set)
    used_file_authorities: list[Callable[[], bool]] = field(default_factory=list, repr=False)
    invoke_chat_tool: Callable | None = field(default=None, repr=False)
    tool_policy_current: Callable[[], bool] | None = field(default=None, repr=False)
    host_tool_pending: bool = False
    host_tool_id: str | None = None
    host_tool_authority: Callable[[], bool] | None = field(default=None, repr=False)
    requested_host_tools: set[str] = field(default_factory=set)
    o08_turn: object | None = field(default=None, repr=False)
    foreground_input: bytes | None = field(default=None, repr=False)
    foreground_input_offset: int = 0
    history: object | None = field(default=None, repr=False)
    installed_skills: object | None = field(default=None, repr=False)
    memory_tool: object | None = field(default=None, repr=False)
    enroll_worker: Callable | None = field(default=None, repr=False)
    release_worker: Callable | None = field(default=None, repr=False)
    method_policy: dict | None = field(default=None, repr=False)
    oauth_stage: str = "initial"
    current_credential_revision: int = 0
    oauth_account_id: str | None = None
    refresh_handle: str | None = field(default=None, repr=False)
    refresh_token: str | None = field(default=None, repr=False)

    @property
    def actor_id(self):
        return self.binding.actor_id

    @property
    def admission_slot(self):
        return self.session_id if self.actor_id == "main" else (self.session_id, self.engine_session_id, self.actor_id)

    def codex_policy(self) -> dict:
        return {
            "methodID": _CODEX_METHOD, "bindingRevision": self.binding.binding_revision,
            "connectionRevision": self.projection_revision[0], "routeRevision": self.projection_revision[1],
            **({"grantRevision": self.projection_revision[2]} if self.grant_id else {}),
        }

    def to_wire(self) -> dict:
        return {
            "ingress_id": self.ingress_id,
            "engine_session_id": self.engine_session_id,
            "root_operation_id": self.root_operation_id,
            "actor_id": self.actor_id,
            "execution_revision": self.execution_revision,
            "connection_id": self.binding.connection_id,
            "model_route_id": self.binding.model_route_id,
            "model_id": self.binding.model_id,
            "binding_id": self.binding.binding_id,
            "binding_revision": self.binding.binding_revision,
            **({"account_id": self.binding.account_id, "credential_revision": self.binding.credential_version}
               if self.binding.account_id is not None else {}),
            **self.projection,
        }

    def wire_sha256(self) -> str:
        return hashlib.sha256(_canonical(self.to_wire())).hexdigest()


class NativeManagedProvider:
    def __init__(self, *, owner: str, subject_id: str, callbacks: ManagedProviderCallbacks) -> None:
        self._owner = owner
        self._subject_id = subject_id
        self._callbacks = callbacks
        self._store = callbacks._store
        self._pending: dict[str, NativeDispatch] = {}
        self._active_sessions: set[str | tuple[str, str, str]] = set()
        self._closed = False
        callbacks.set_actor_execution_context_resolver(self._resolve_actor)

    @classmethod
    def create(cls, *, owner: str, subject_id: str, store=None) -> NativeManagedProvider:
        return cls(owner=owner, subject_id=subject_id, callbacks=ManagedProviderCallbacks(
            owner=owner, holder_id="pwg_" + secrets.token_hex(16), store=store,
        ))

    def _projection(self, runtime_model: str, route_id: str, grant_id: str | None) -> tuple[str, tuple[int, int, int], dict]:
        provider_id, model_id = runtime_model.split("/", 1)

        def revisions() -> tuple[int, int, int]:
            owner, grant_revision = self._owner, 0
            if grant_id:
                scope = self._share_scope(grant_id)
                if scope.connection_id != provider_id or route_id not in scope.model_route_ids:
                    raise ManagedProviderCallbackError("Native managed provider grant changed")
                owner, grant_revision = scope.owner, scope.revision
            connection = self._store.get_connection(owner=owner, connection_id=provider_id)
            route = self._store.get_model_route(owner=owner, model_route_id=route_id)
            return connection.revision, route.revision, grant_revision

        revision = revisions()
        snapshot = build_projection_snapshot(self._owner)
        provider = snapshot.providers.get(provider_id, {})
        model = provider.get("models", {}).get(model_id, {})
        package = model.get("provider", {}).get("npm")
        endpoint = model.get("provider", {}).get("api")
        options = model.get("options", {})
        family = options.get("_openclankFamilyID")
        adapter = options.get("_openclankAdapterID")
        billing_lane = options.get("_openclankBillingLane")
        limits = model.get("limit") or {}
        context, output = limits.get("context"), limits.get("output")
        closure = snapshot.run_closure(provider_id, model_id)
        parsed = urlsplit(endpoint) if isinstance(endpoint, str) else None
        adapters = {
            "@ai-sdk/openai-compatible": {"openai-chat", "models-dev-openai-compatible", "mimo-native"},
            "@ai-sdk/anthropic": {"anthropic-messages", "models-dev-anthropic"},
            "@ai-sdk/openai": {"openai-responses"},
        }
        codex = (family, adapter, billing_lane, endpoint) == (
            "openai", "openai-responses", "subscription", _CODEX_URL,
        )
        claude = (family, adapter, billing_lane, endpoint) == (
            "anthropic", "anthropic-messages", "subscription", _CLAUDE_URL,
        )
        local = package == "@ai-sdk/openai-compatible" and supports_native_local_chat(
            provider.get("options", {}).get("_openclankConnectionKind"), family, adapter, billing_lane
        )
        deferred_gateway = (
            (family, adapter, billing_lane) == ("xiaomi", "mimo-native", "subscription")
            and provider.get("options", {}).get("baseURL") is None
            and endpoint == "https://api.xiaomimimo.com/v1"
        )
        if local:
            # Local catalogs can omit limits. Match the bundled MiMo provider defaults,
            # reserving room for input when the server only supplied a context limit.
            if context is None:
                context = 1_000_000
            if output is None and type(context) is int:
                output = min(128_000, context - 1)
        if (
            not closure or snapshot.source_connections.get(provider_id) != provider_id
            or (not local and adapter not in adapters.get(package, ())) or parsed is None
            or (not local and billing_lane not in {"metered_api", "subscription"})
            or (package == "@ai-sdk/openai" and not codex)
            or (billing_lane == "subscription" and not (codex or claude) and (
                family != "xiaomi" or adapter != "mimo-native" or (not deferred_gateway and endpoint not in MIMO_TOKEN_PLAN_ENDPOINTS)
            ))
            or (adapter == "mimo-native" and billing_lane == "metered_api"
                and (family != "xiaomi" or endpoint != "https://api.xiaomimimo.com/v1"))
            or parsed.scheme not in ({"https", "http"} if local else {"https"}) or not parsed.hostname
            or parsed.username is not None or parsed.password is not None
            or parsed.query or parsed.fragment
            or (not deferred_gateway and provider.get("options", {}).get("baseURL") != endpoint)
            # Catalog refresh preferences never change a generation request.
            # Keep rejecting SDK overrides the native driver cannot honor.
            or not set(provider.get("options", {}).get("_openclankSettings") or {}).issubset(_CATALOG_ONLY_SETTINGS)
            or not isinstance(family, str) or not family
            or options.get("_openclankModelRouteID") != route_id
            or "chat.stream" not in options.get("_openclankOperations", ())
            or type(context) is not int or type(output) is not int or not 0 < output < context
            or revision != revisions()
        ):
            raise ManagedProviderCallbackError("Native managed provider projection is unavailable")
        return hashlib.sha256(closure.encode()).hexdigest(), revision, {
            "endpoint": None if deferred_gateway else endpoint, "npm": package, "family_id": family, "adapter_id": adapter,
            "context_limit": context, "output_limit": output,
            **({"temperature_supported": model["temperature"]} if type(model.get("temperature")) is bool else {}),
            **({"billing_lane": billing_lane} if billing_lane != "metered_api" else {}),
            **({"oauth_method": _CODEX_METHOD} if codex else {}),
            **({"oauth_method": _CLAUDE_METHOD} if claude else {}),
        }

    async def _actor_callback(self, parent, method, raw):
        from src.openclank.native_o08_turn import _unique
        from src.openclank.workflow_delegation import AdmissionError

        try:
            payload = json.loads(raw, object_pairs_hook=_unique)
        except (ValueError, TypeError):
            return {"accepted": False}
        if type(payload) is not dict:
            return {"accepted": False}
        if method == "actor_register" and set(payload) == {"child", "verifyAssignment"}:
            turn = parent.o08_turn
            if not (payload["verifyAssignment"] is True and turn and turn._planned_record
                    and turn.identity == payload["child"] and self._is_current(parent)):
                return {"accepted": False}
            try:
                planned = await turn._planned_binding.workflow.planned_scope(turn._planned["path"], turn._current)
            except (AttributeError, KeyError, OSError, RuntimeError, ValueError):
                return {"accepted": False}
            return {"accepted": bool(planned and planned[1] == turn._planned["scope"] and self._is_current(parent))}
        if method == "actor_retire":
            if set(payload) != {"childIngressID", "child"} or type(payload["childIngressID"]) is not str:
                return {"accepted": False}
            child = self._pending.get(payload["childIngressID"])
            if (child is None or child.o08_turn is None or child.o08_turn.identity != payload["child"]
                    or not (parent is child or parent.o08_turn.owns_child(child.o08_turn)) or child.actor_id == "main"):
                return {"accepted": False}
            child.o08_turn.retire_actor()
            for entry in tuple(self._pending.values()):
                if (entry.session_id == parent.session_id and entry.root_operation_id == parent.root_operation_id
                        and entry.o08_turn is not None and entry.o08_turn._retired):
                    await self._retire_entry(entry)
            return {"accepted": True}
        if set(payload) == {"childIngressID", "child", "taskRef"}:
            child = self._pending.get(payload["childIngressID"]) if isinstance(payload["childIngressID"], str) else None
            if (child is None or child.o08_turn is None or child.o08_turn.identity != payload["child"]
                    or not parent.o08_turn.owns_child(child.o08_turn) or not self._is_current(child)):
                return {"accepted": False, "reason": "Planned dispatch is unavailable"}
            try:
                assignment = await child.o08_turn.start_planned_assignment(payload["taskRef"])
            except (KeyError, OSError, RuntimeError, ValueError) as exc:
                reason = str(exc) if isinstance(exc, AdmissionError) else "Planned assignment is unavailable"
                return {"accepted": False, "reason": reason}
            return {"accepted": True, "assignment": assignment}
        if (set(payload) != {"parentCall", "child", "tools", "effectiveModel"}
                or type(payload["effectiveModel"]) is not str or not 1 <= len(payload["effectiveModel"]) <= 512 or type(payload["tools"]) is not list
                or len(payload["tools"]) > 256 or any(type(tool) is not str for tool in payload["tools"])):
            return {"accepted": False}
        try:
            child = await self.prepare_child(parent, payload["parentCall"], payload["child"],
                                             allowed_tools=frozenset(payload["tools"]), cancel=None, runtime_model=payload["effectiveModel"])
        except AdmissionError as exc:
            return {"accepted": False, "reason": str(exc)}
        return {"accepted": True, "ingress": child.to_wire(), **({"planned": True} if child.o08_turn._planned else {})}

    def _is_bound(self, entry: NativeDispatch) -> bool:
        return not self._closed and self._pending.get(entry.ingress_id) is entry and entry.live()

    def _is_current(self, entry: NativeDispatch) -> bool:
        return not entry.fenced and self._is_bound(entry)

    def _share_scope(self, grant_id):
        try:
            return self._store.resolve_share_scope(recipient=self._owner, grant_id=grant_id)
        except ShareDenied as exc:
            raise ManagedProviderCallbackError("Native managed provider grant changed") from exc

    async def _require_grant_current(self, entry: NativeDispatch) -> None:
        if entry.grant_id:
            scope = await asyncio.to_thread(self._share_scope, entry.grant_id)
            if scope.revision != entry.projection_revision[2] or entry.binding.model_route_id not in scope.model_route_ids:
                raise ManagedProviderCallbackError("Native managed provider grant changed")

    def _resolve_actor(self, *, session_id: str, root_operation_id: str, actor_id: str, execution_revision: int) -> dict:
        for entry in self._pending.values():
            if (
                entry.engine_session_id == session_id and entry.root_operation_id == root_operation_id
                and actor_id == entry.actor_id and execution_revision == entry.execution_revision and entry.started
                and (not entry.redeemed or (entry.continuation_started and not entry.continuation_redeemed))
                and self._is_current(entry)
            ):
                connection, model = entry.runtime_model.split("/", 1)
                return {
                    "owner": self._owner, "sessionID": session_id, "rootOperationID": root_operation_id,
                    "actorID": actor_id, "executionRevision": execution_revision,
                    "effectiveModel": {"providerID": connection, "modelID": model},
                }
        raise ManagedProviderCallbackError("Native actor is unavailable")

    async def prepare_child(self, parent, parent_call, identity, *, allowed_tools, cancel, runtime_model=None):
        """Issue a separate account binding for a worker admitted by this owner's parent turn."""
        if not self._is_current(parent) or parent.o08_turn is None or not parent.redeemed:
            raise ManagedProviderCallbackError("Native parent actor is unavailable")
        child = await parent.o08_turn.register_child(parent_call, identity, allowed_tools, cancel)
        if child is None:
            raise ManagedProviderCallbackError("Native child actor was not admitted")
        release = None
        try:
            operation = json.loads(parent_call["arguments"])["operation"]
            model = runtime_model or parent.runtime_model
            if parent.grant_id and model != parent.runtime_model:
                raise ManagedProviderCallbackError("A shared worker must use the admitted model route")
            if (model != parent.runtime_model and operation.get("model") not in (
                    model, model.partition("/")[2] if model.partition("/")[0] == parent.binding.connection_id else "")):
                raise ManagedProviderCallbackError("Native child model differs from the requested route")
            detached = operation["action"] == "spawn"
            if detached:
                if parent.enroll_worker is None or parent.actor_id != "main" or any(
                        schema.get("name", "").startswith("browser_") for schema in child.host_schemas):
                    raise ManagedProviderCallbackError("Detached worker authority unavailable")
                current, release = await parent.enroll_worker(child, model.partition("/")[0])
                if not self._is_current(parent) or child._retired:
                    raise ManagedProviderCallbackError("Native parent actor stopped during enrollment")
                child._detached = True
                child._current = lambda: not child._retired and current()
            if child._planned:
                from time import time
                from src.openclank.workflow_delegation import current_scope

                reserved = child._planned["reservation"]
                deadline = reserved[1] if reserved else None
                original = child._current
                child._current = lambda: (original() and (deadline is None or time() * 1000 < deadline)
                    and current_scope(child._planned_binding, child._planned["scope"], child._planned_record))
            entry = await self.prepare(
                session_id=parent.session_id, engine_session_id=identity["sessionID"],
                root_operation_id=parent.root_operation_id, execution_revision=identity["executionRevision"],
                runtime_model=model, grant_id=parent.grant_id, live=lambda: child._current() and (detached or self._is_current(parent)),
                o08_turn=child, o08_permissions=bool(not detached and parent.projection.get("o08_permissions") and
                    (child.registry_tools or any(t.get("permission") for t in child.host_schemas))), _parent=parent,
            )
            entry.release_worker = release
            return entry
        except BaseException:
            if release is not None:
                await release()
            child.retire_actor()
            raise

    async def _checkpoint_callback(self, parent, method, raw):
        from src.openclank.native_o08_turn import _unique

        turn = parent.o08_turn
        if turn is None or parent.actor_id != "main" or not self._is_current(parent):
            return {"accepted": False}
        if method == "workflow_snapshot":
            return await turn.workflow_snapshot(raw)
        try:
            payload = json.loads(raw, object_pairs_hook=_unique)
        except (ValueError, TypeError):
            return {"accepted": False}
        if (type(payload) is not dict or set(payload) != {"source", "child", "expectedRevision", "effectiveModel"}
                or payload["effectiveModel"] != parent.runtime_model):
            return {"accepted": False}
        child = await turn.register_checkpoint(payload["source"], payload["child"], payload["expectedRevision"])
        if child is None:
            return {"accepted": False}
        identity = child.identity
        try:
            entry = await self.prepare(
                session_id=parent.session_id, engine_session_id=identity["sessionID"],
                root_operation_id=parent.root_operation_id, execution_revision=identity["executionRevision"],
                runtime_model=parent.runtime_model, grant_id=parent.grant_id, live=lambda: child._current() and self._is_current(parent),
                o08_turn=child, o08_permissions=bool(parent.projection.get("o08_permissions")), _parent=parent,
            )
        except BaseException:
            child.retire_actor()
            raise
        return {"accepted": True, "ingress": entry.to_wire(), "ownerAccountID": self._subject_id}

    async def prepare(
        self, *, session_id: str, engine_session_id: str, root_operation_id: str,
        execution_revision: int, runtime_model: str, live: Callable[[], bool], grant_id: str | None = None,
        manual_question: bool = False,
        workspace_read: bool = False,
        model_options: dict | None = None, temperature: float | None = None,
        host_tools: list[dict] | None = None,
        invoke_chat_tool: Callable | None = None,
        tool_policy_current: Callable[[], bool] | None = None,
        max_tool_calls: int = 0,
        guarded_context: dict | None = None,
        check_recall: Callable[[], Awaitable[bool]] | None = None,
        confirm_recall: Callable[[dict], Awaitable[bool]] | None = None,
        o08_turn=None,
        o08_permissions: bool = False,
        skill_user_text: str = "",
        foreground_media: frozenset[str] = frozenset(),
        memory_tool=None,
        fallback_selection=None,
        fallback_foreground=None,
        fallback_generation=None,
        _parent: NativeDispatch | None = None,
        enroll_worker=None,
        interaction_mode: str = "chat",
        pinned_route_id: str | None = None,
    ) -> NativeDispatch:
        if (interaction_mode not in ("chat", "agent", "plan") or (_parent is not None and interaction_mode != "chat")
                or (interaction_mode == "plan" and o08_turn is None)
                or (interaction_mode != "chat" and (manual_question or workspace_read or host_tools or fallback_selection))):
            raise ManagedProviderCallbackError("Native interaction mode is unavailable")
        actor_id = "main" if _parent is None else o08_turn.identity["actorID"]
        slot = session_id if _parent is None else (session_id, engine_session_id, actor_id)
        if _parent is not None and (not self._is_current(_parent)
                or not _parent.o08_turn.owns_child(o08_turn) or not await o08_turn.delegation_current()):
            raise ManagedProviderCallbackError("Native child actor is unavailable")
        if self._closed or not live() or slot in self._active_sessions:
            raise ManagedProviderCallbackError("Native managed turn admission is unavailable")
        self._active_sessions.add(slot)
        try:
            route = await self._callbacks.resolve_route_context(runtime_model, grant_id=grant_id)
            local = supports_native_local_chat(route.connection_kind, route.provider_id, route.adapter_id, route.billing_lane)
            if (
                route.connection_id + "/" + route.model_id != runtime_model
                or route.grant_id != grant_id
                or (pinned_route_id is not None and route.model_route_id != pinned_route_id)
                or (not local and route.billing_lane != "metered_api" and not (
                    route.billing_lane == "subscription" and route.connection_kind == "subscription"
                    and ((route.provider_id, route.adapter_id) == ("xiaomi", "mimo-native")
                         or (route.provider_id, route.adapter_id) == ("openai", "openai-responses")
                         or (route.provider_id, route.adapter_id) == ("anthropic", "anthropic-messages"))
                ))
            ):
                raise ManagedProviderCallbackError("Native managed provider route is unavailable")
            closure, revision, projection = await asyncio.to_thread(
                self._projection, runtime_model, route.model_route_id, grant_id,
            )
            if self._closed or not live() or revision[2] != (route.grant_revision or 0):
                raise ManagedProviderCallbackError("Native managed actor binding is unavailable")
            if model_options is not None:
                from src.openclank.provider_request_options import native_dispatch_options
                overrides = await asyncio.to_thread(native_dispatch_options, store=self._store, owner=self._owner,
                    route=route, grant_id=grant_id, selection=model_options, temperature=temperature)
                if overrides:
                    projection["request_options"] = overrides
            if interaction_mode != "chat":
                projection["interaction_mode"] = interaction_mode
            if foreground_media:
                capabilities = route.option_capabilities or {}
                modalities = capabilities.get("modalities")
                configured = modalities.get("input") if isinstance(modalities, dict) else None
                inputs = set(configured) if isinstance(configured, list) and all(isinstance(item, str) for item in configured) else set()
                if capabilities.get("vision") is True:
                    inputs.add("image")
                if (not foreground_media <= {"image", "audio", "pdf"} or not foreground_media <= inputs
                        or ("audio" in foreground_media and projection["npm"] != "@ai-sdk/openai-compatible")
                        or ("pdf" in foreground_media and projection["adapter_id"] not in {"anthropic-messages", "openai-responses"})):
                    raise ManagedProviderCallbackError("The selected model cannot receive these native Chat attachments")
                projection["foreground_media"] = sorted(foreground_media)
            if o08_turn is not None:
                from src.openclank.native_o08_turn import NativeO08Turn, gcf_session_view_revision

                supported_o08_route = (
                    (local or _api_tool_transport(route.provider_id, projection["adapter_id"], route.billing_lane))
                    or (route.billing_lane == "subscription" and projection.get("oauth_method") in {_CLAUDE_METHOD, _CODEX_METHOD})
                )
                if (type(o08_turn) is not NativeO08Turn or manual_question or workspace_read or host_tools
                        or not supported_o08_route
                        or o08_turn.identity != dict(
                            sessionID=engine_session_id, rootOperationID=root_operation_id, actorID=actor_id,
                            executionRevision=execution_revision, innerTurnID=(o08_turn.identity["innerTurnID"] if _parent is not None else root_operation_id),
                        )):
                    raise ManagedProviderCallbackError("Native O08 root binding is unavailable")
                route_owner = self._owner
                if grant_id:
                    scope = await asyncio.to_thread(self._share_scope, grant_id)
                    if (scope.revision != revision[2] or scope.connection_id != route.connection_id
                            or route.model_route_id not in scope.model_route_ids):
                        raise ManagedProviderCallbackError("Native managed provider grant changed")
                    route_owner = scope.owner
                stored_route = await asyncio.to_thread(self._store.get_model_route, owner=route_owner,
                                                       model_route_id=route.model_route_id)
                if stored_route.revision != revision[1] or not _stored_model_tools(stored_route, route, projection):
                    raise ManagedProviderCallbackError("Native O08 model tools are unavailable")
                if any(tool.get("image_results") for tool in o08_turn.host_schemas):
                    from src.openclank.native_chat_tools import browser_image_route
                    if not browser_image_route(projection["adapter_id"], stored_route.capabilities):
                        raise ManagedProviderCallbackError("Native Browser image continuation is unavailable")
                projection["o08_tool_policy"] = o08_turn.projection()
                projection["o08_registry_tools"] = sorted(o08_turn.registry_tools)
                if "gcf_preview" in o08_turn.registry_tools:
                    gcf_revision = await asyncio.to_thread(gcf_session_view_revision, self._owner)
                    if gcf_revision is not None:
                        projection["gcf_session_view_revision"] = gcf_revision
                if o08_turn.registry_revision is not None:
                    projection["o08_registry_revision"] = o08_turn.registry_revision
                if o08_turn.mcp_schemas:
                    projection["o08_mcp_tools"] = o08_turn.mcp_schemas
                if o08_turn.host_schemas:
                    projection["o08_host_tools"] = o08_turn.host_schemas
                projection["tool_step_limit"] = o08_turn.tool_limit
                if o08_permissions:
                    projection["o08_permissions"] = True
            if any(value is not None for value in (guarded_context, check_recall, confirm_recall)):
                ids = ("attestationID", "contextPartID", "dispatchID")
                if (not isinstance(guarded_context, dict) or set(guarded_context) != {*ids, "textSHA256"}
                    or any(type(guarded_context[key]) is not str or not re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", guarded_context[key]) for key in ids)
                    or type(guarded_context["textSHA256"]) is not str or not re.fullmatch(r"[0-9a-f]{64}", guarded_context["textSHA256"])
                    or not callable(check_recall) or not callable(confirm_recall)
                    or host_tools or (grant_id and (manual_question or workspace_read))
                    or not (local or _api_tool_transport(route.provider_id, projection["adapter_id"], route.billing_lane)
                            or projection.get("oauth_method") in {_CODEX_METHOD, _CLAUDE_METHOD})):
                    raise ManagedProviderCallbackError("Native guarded context binding is unavailable")
                projection["guarded_context"] = dict(guarded_context)
            if manual_question or workspace_read or host_tools:
                if type(max_tool_calls) is not int or max_tool_calls < 0:
                    raise ManagedProviderCallbackError("Native managed tool budget is invalid")
                stored_route = await asyncio.to_thread(self._store.get_model_route, owner=self._owner,
                                                       model_route_id=route.model_route_id)
                supported_tools = (local or _api_tool_transport(route.provider_id, projection["adapter_id"], route.billing_lane)
                                   or projection.get("oauth_method") in {_CODEX_METHOD, _CLAUDE_METHOD})
                if (grant_id or not supported_tools
                    or stored_route.revision != revision[1] or not _stored_model_tools(stored_route, route, projection)):
                    raise ManagedProviderCallbackError("Native managed tools require an owned metered model with tools")
                if manual_question:
                    projection["question_continuation"] = True
                if workspace_read:
                    projection["file_read_continuation"] = True
                if host_tools and callable(invoke_chat_tool):
                    projection["host_tools"] = host_tools
                projection["tool_step_limit"] = min(max_tool_calls or _MAX_TOOL_CONTINUATIONS, _MAX_TOOL_CONTINUATIONS)
            from .conversation_archive import ArchiveUnavailableError, ConversationArchive, get_conversation_archive
            from .native_history_publisher import NativeHistoryPublisher

            history = None
            try:
                archive = await asyncio.to_thread(get_conversation_archive)
                if type(archive) is ConversationArchive and archive.resolve_owner(self._owner) == self._subject_id:
                    history = NativeHistoryPublisher(archive, owner=self._owner, account=self._subject_id, chat=session_id,
                        generation=f"native-mimo:{root_operation_id}:{execution_revision}", identity={
                            "engine_session_id": engine_session_id, "root_operation_id": root_operation_id,
                            "actor_id": actor_id, "execution_revision": execution_revision,
                        })
                    projection["history_source"] = True
            except (ArchiveUnavailableError, ValueError, OSError):
                pass
            if o08_turn and "history" in o08_turn.registry_tools and history is None:
                raise ManagedProviderCallbackError("Native History archive is unavailable")
            if history is None:
                projection.pop("gcf_session_view_revision", None)
            method_policy = route.method_policy.to_wire() if route.method_policy else None
            if (projection.get("oauth_method") == _CLAUDE_METHOD) != (method_policy is not None):
                raise ManagedProviderCallbackError("Native Claude method policy unavailable")
            fallback_admission = None
            fresh = None
            trusted_options = None
            if fallback_selection is not None:
                from src.openclank.native_provider_fallback import NativeFreshFallbackBinding, NativeProviderFallbackAdmission, _encode
                from src.openclank.provider_human_policy import CapturedProviderPolicy

                if (type(fallback_selection) is not CapturedProviderPolicy or not fallback_generation
                        or actor_id != "main" or grant_id or method_policy or o08_turn or foreground_media
                        or manual_question or workspace_read or host_tools or guarded_context or memory_tool
                        or (route.provider_id, route.adapter_id, route.billing_lane, projection.get("endpoint")) != (
                            "anthropic", "anthropic-messages", "metered_api", "https://api.anthropic.com/v1")
                        or fallback_selection.route_id != route.model_route_id
                        or fallback_selection.connection_id != route.connection_id or fallback_selection.model_id != route.model_id
                        or _encode(model_options) != fallback_selection.candidate_json):
                    raise ManagedProviderCallbackError("Native provider fallback admission unavailable")
                trusted_options = {
                    "model": {"providerID": route.connection_id, "modelID": route.model_id},
                    "routeID": route.model_route_id, "optionRouteID": model_options["route_id"],
                    "catalogRevision": model_options["catalog_revision"], "options": model_options["options"],
                }
                fallback_admission = NativeProviderFallbackAdmission(
                    fallback_foreground, fallback_selection, self._callbacks, live, engine_session_id,
                    execution_revision, *fallback_generation, _encode(trusted_options),
                )
                if (fallback_admission.chat_id, fallback_admission.root_id, fallback_admission.account_id) != (
                        session_id, root_operation_id, self._subject_id):
                    raise ManagedProviderCallbackError("Native provider fallback root changed")
                fresh = NativeFreshFallbackBinding(fallback_admission, _encode({
                    "executionRevision": execution_revision, "modelRouteID": route.model_route_id,
                    "connectionID": route.connection_id, "modelID": route.model_id, "providerID": route.provider_id,
                    "billingLane": route.billing_lane, "modelRequestOptions": trusted_options,
                }))
                projection["primary_fallback_attempt"] = secrets.token_hex(32)
            binding = await asyncio.to_thread(
                self._store.bind_account, owner=self._owner, root_operation_id=root_operation_id,
                scope_kind="actor_execution", session_id=engine_session_id, actor_id=actor_id,
                execution_revision=execution_revision,
                connection_id=route.connection_id, provider_id=route.provider_id, billing_lane=route.billing_lane,
                model_id=route.model_id, model_route_id=route.model_route_id, grant_id=grant_id, method_policy=method_policy,
                **({"trusted_options": trusted_options, "_fresh": fresh} if fresh is not None else {}),
            )
            keyless = local and binding.source == "keyless" and binding.account_id is None and binding.credential_version is None
            if self._closed or not live() or binding.committed or (not keyless and (not binding.account_id or not binding.credential_version)):
                raise ManagedProviderCallbackError("Native managed actor binding is unavailable")
            if projection["endpoint"] is None:
                projection["endpoint"] = await asyncio.to_thread(
                    self._store.native_mimo_token_plan_gateway, owner=self._owner, selection=binding,
                    projection_revision=revision,
                )
                if self._closed or not live():
                    raise ManagedProviderCallbackError("Native managed actor binding is unavailable")
            if _parent is not None and not self._is_current(_parent):
                raise ManagedProviderCallbackError("Native parent actor stopped during provider binding")
            entry = NativeDispatch(
                secrets.token_urlsafe(32), session_id, engine_session_id, root_operation_id, execution_revision,
                runtime_model, closure, revision, grant_id, projection, binding, live,
                check_recall=check_recall, confirm_recall=confirm_recall,
            )
            entry.method_policy = method_policy
            if fallback_admission is not None:
                entry.fallback_admission = fallback_admission

                async def record_terminal(_attempt_id):
                    receipt = await self._control_fallback_primary(entry, terminal=True)
                    if receipt.get("state") != "auth_no_output_closed":
                        return False
                    entry.fallback_alternative = await self._prepare_fallback_alternative(entry, receipt)
                    return True

                entry.record_primary_fallback_terminal = record_terminal
            entry.invoke_chat_tool = invoke_chat_tool
            entry.tool_policy_current = tool_policy_current
            entry.o08_turn = o08_turn
            entry.history = history
            entry.enroll_worker = enroll_worker
            entry.memory_tool = memory_tool
            if o08_turn and {"skill", "skill_search"} & set(o08_turn.registry_tools):
                from src.constants import DATA_DIR
                from .native_installed_skills import NativeInstalledSkills

                entry.installed_skills = NativeInstalledSkills(
                    DATA_DIR, self._owner, skill_user_text, memory_tool,
                    observation_scope={
                        "chat_id": session_id, "root_id": root_operation_id,
                        "engine_id": engine_session_id, "account_id": self._subject_id,
                    } if actor_id == "main" else None,
                )
                projection["skills_source"] = True
            if _parent is not None and projection.get("oauth_method"):
                self._store._admit_native_oauth_child(binding)
            self._pending[entry.ingress_id] = entry
            return entry
        except BaseException:
            self._active_sessions.discard(slot)
            raise

    async def redeem(self, request: CredentialCallbackRequest):
        entry = self._pending.get(request.lease_id)
        if (
            request.owner_subject_id != self._subject_id
            or entry is None or not self._is_current(entry)
            or request.ingress_sha256 != entry.wire_sha256()
        ):
            raise ManagedProviderCallbackError("Native managed ingress is unavailable")
        if entry.grant_id:
            await self._require_grant_current(entry)
            if not self._is_current(entry):
                raise ManagedProviderCallbackError("Native managed ingress was retired")
        if entry.actor_id != "main" and not await entry.o08_turn.delegation_current():
            raise ManagedProviderCallbackError("Native actor delegation changed")
        if entry.tool_policy_current is not None and (not await asyncio.to_thread(entry.tool_policy_current)
                                                      or not self._is_current(entry)):
            raise ManagedProviderCallbackError("Native Chat tool policy changed")
        if request.operation == "provider.cross_model.primary_terminal":
            return await self._record_primary_fallback_terminal(entry, request.fallback_attempt_id)
        if entry.fallback_terminal_started:
            raise ManagedProviderCallbackError("Native primary provider attempt is retired")
        oauth = entry.projection.get("oauth_method") in {_CODEX_METHOD, _CLAUDE_METHOD}
        guarded = entry.projection.get("guarded_context")
        if request.operation == "chat.input.chunk":
            source = entry.foreground_input
            if source is None or entry.redeemed or entry.actor_id != "main":
                raise ManagedProviderCallbackError("Native Chat input is unavailable")
            offset = entry.foreground_input_offset
            chunk = source[offset:offset + 32 * 1024]
            entry.foreground_input_offset += len(chunk)
            if entry.foreground_input_offset == len(source):
                entry.foreground_input = None
            return self._oauth_reply(entry, {"offset": offset, "data": base64.b64encode(chunk).decode("ascii")})
        if request.operation == "history.native.publish":
            if entry.history is None or not entry.redeemed:
                raise ManagedProviderCallbackError("Native History source is unavailable")
            accepted = await entry.history.publish(request.history_payload, current=lambda: self._is_current(entry),
                tool_receipt=entry.o08_turn.source_tool_receipt if entry.o08_turn else None)
            return self._oauth_reply(entry, {"accepted": accepted})
        if request.operation == "history.native.query":
            if entry.history is None or entry.o08_turn is None or not entry.redeemed:
                raise ManagedProviderCallbackError("Native History query is unavailable")
            query = json.loads(request.history_payload)
            if type(query) is not dict or query.keys() != {"callID", "receiptID", "operation", "arguments"}:
                raise ManagedProviderCallbackError("Native History query is unavailable")
            async def admitted():
                return self._is_current(entry) and await entry.o08_turn.history_query_current(query["callID"], query["receiptID"])
            if not await admitted():
                raise ManagedProviderCallbackError("Native History tool receipt is unavailable")
            result = await entry.history.query(query["operation"], query["arguments"],
                inner_turn=entry.o08_turn.identity["innerTurnID"], current=lambda: self._is_current(entry))
            return self._oauth_reply(entry, {"accepted": True, "result": result} if result is not None and await admitted() else {"accepted": False})
        if request.operation == "skill.native.use":
            if entry.installed_skills is None or entry.o08_turn is None or not entry.redeemed:
                raise ManagedProviderCallbackError("Native skill source is unavailable")
            skill = json.loads(request.skill_payload)
            if type(skill) is not dict or skill.keys() != {"callID", "receiptID", "action", "arguments"}:
                raise ManagedProviderCallbackError("Native skill source is unavailable")
            load = skill["action"] == "load"
            async def permitted():
                return self._is_current(entry) and await entry.o08_turn.installed_skill_current(
                    skill["callID"], skill["receiptID"], load=load)

            if not await permitted():
                raise ManagedProviderCallbackError("Native skill receipt is unavailable")
            result = await entry.installed_skills.use(skill["action"], skill["arguments"], call_id=skill["callID"],
                current=lambda: self._is_current(entry), permitted=permitted)
            accepted = result is not None and await permitted()
            if accepted and (observation := result.pop("skillUse", None)) is not None:
                entry.o08_turn.capture_installed_skill_observation(skill["callID"], skill["receiptID"], observation)
            return self._oauth_reply(entry, {"accepted": True, "result": result} if accepted else {"accepted": False})
        if request.operation == "tool.chat.o08":
            if request.o08_method in {"workflow_snapshot", "checkpoint_register"}:
                reply = await self._checkpoint_callback(entry, request.o08_method, request.o08_payload)
                if not self._is_current(entry):
                    raise ManagedProviderCallbackError("Native checkpoint source changed")
                return self._oauth_reply(entry, reply)
            if request.o08_method == "actor_retire" and entry.actor_id != "main" and entry.o08_turn:
                payload = json.loads(request.o08_payload)
                if isinstance(payload, dict) and payload.get("childIngressID") == entry.ingress_id:
                    return self._oauth_reply(entry, await self._actor_callback(entry, "actor_retire", request.o08_payload))
            if entry.o08_turn is None or not entry.redeemed:
                raise ManagedProviderCallbackError("Native O08 tool authority is unavailable")
            if not entry.committed:
                await self.commit(entry)
            closure, revision, _ = await asyncio.to_thread(
                self._projection, entry.runtime_model, entry.binding.model_route_id, entry.grant_id,
            )
            if (closure, revision) != (entry.closure, entry.projection_revision) or not self._is_current(entry):
                raise ManagedProviderCallbackError("Native O08 provider binding changed")
            if request.o08_method in {"actor_register", "actor_retire"}:
                reply = await self._actor_callback(entry, request.o08_method, request.o08_payload)
            elif request.o08_method == "gcf":
                from .mimo_supervisor import managed_engine_binary
                from .native_o08_turn import gcf_session_view_revision

                reply = {"accepted": False}
                if await entry.o08_turn.gcf_current(request.o08_payload):
                    revision = entry.projection.get("gcf_session_view_revision")
                    view_current = revision is not None and await asyncio.to_thread(gcf_session_view_revision, self._owner) == revision
                    payload = json.loads(request.o08_payload)
                    if "source" in payload:
                        if view_current and entry.history is not None:
                            source = await entry.history.gcf_source(payload["source"], current=lambda: self._is_current(entry))
                            if source is not None and await asyncio.to_thread(gcf_session_view_revision, self._owner) == revision:
                                async def source_current():
                                    fresh = await entry.history.gcf_source(payload["source"], current=lambda: self._is_current(entry))
                                    return fresh == source and await asyncio.to_thread(gcf_session_view_revision, self._owner) == revision

                                key = (source["messageID"], source["partID"], source["revision"], source["contentHash"])
                                if entry.o08_turn.bind_gcf_source(payload["toolCallID"], key, source_current):
                                    reply = {"accepted": True, "source": source}
                    else:
                        try:
                            verification = await asyncio.to_thread(managed_engine_binary, with_verification=True)
                        except (OSError, RuntimeError, ValueError):
                            verification = None
                        if verification is not None and verification.addon is not None:
                            view = {"accountID": self._subject_id, "settingsRevision": revision} if view_current else None
                            reply = {"accepted": True, "artifact": dict(verification.addon), **({"view": view} if view else {})}
                    if not await entry.o08_turn.gcf_current(request.o08_payload):
                        reply = {"accepted": False}
            else:
                reply = await entry.o08_turn.handle(request.o08_method, request.o08_payload, memory_tool=entry.memory_tool,
                    gcf_sources=entry.projection.get("gcf_session_view_revision") is not None)
            if not self._is_current(entry):
                raise ManagedProviderCallbackError("Native O08 tool authority changed")
            return self._oauth_reply(entry, reply)
        if request.operation == "provider.context.admitted":
            if not (guarded and entry.redeemed and entry.recall_body_hash
                    and entry.recall_body_hash == request.body_sha256 and not entry.recall_confirm_started):
                raise ManagedProviderCallbackError("Native guarded context receipt is unavailable")
            entry.recall_confirm_started = True
            await self._require_grant_current(entry)
            if not self._is_current(entry):
                raise ManagedProviderCallbackError("Native guarded context is no longer current")
            recorded = await entry.confirm_recall({**guarded, "bodySHA256": request.body_sha256})
            return self._oauth_reply(entry, {"confirmed": recorded is True})
        if request.operation == "tool.chat.invoke":
            if entry.invoke_chat_tool is not None and entry.redeemed and not entry.committed:
                await self.commit(entry)
            if (entry.invoke_chat_tool is None or not self.can_admit_tool(entry)
                or request.tool_result_id in entry.requested_host_tools
                or len(entry.requested_host_tools) >= entry.projection.get("tool_step_limit", 0)
                or not any(schema["name"] == request.tool_name for schema in entry.projection.get("host_tools", ()))):
                raise ManagedProviderCallbackError("Native Chat tool is unavailable")
            arguments = json.loads(request.tool_arguments)
            if not isinstance(arguments, dict):
                raise ManagedProviderCallbackError("Native Chat tool arguments are unavailable")
            entry.requested_host_tools.add(request.tool_result_id)
            entry.host_tool_pending = True
            try:
                reply = await entry.invoke_chat_tool(request.tool_name, arguments)
                if entry.tool_policy_current is not None and not await asyncio.to_thread(entry.tool_policy_current):
                    raise ManagedProviderCallbackError("Native Chat tool policy changed")
            finally:
                entry.host_tool_pending = False
            if reply is None or not self.can_admit_tool(entry):
                raise ManagedProviderCallbackError("Native Chat tool authority changed")
            output, entry.host_tool_authority = reply
            entry.host_tool_id = request.tool_result_id
            return self._oauth_reply(entry, {"tool_output": output})
        oauth_o08_continuation = request.operation == "provider.oauth.o08_continue"
        oauth_continuation = oauth and (request.operation == "provider.oauth.tool_continue" or oauth_o08_continuation)
        if oauth and not oauth_continuation and request.operation != "provider.oauth.begin":
            return await self._oauth_stage(entry, request)
        continuation_ids = {
            "provider.http.question_continue": entry.question_id if entry.question_approved else None,
            "provider.http.file_read_continue": entry.file_read_id,
            "provider.http.host_tool_continue": entry.host_tool_id,
        }
        o08_continuation = request.operation == "provider.http.o08_continue" or oauth_o08_continuation
        continuation = o08_continuation or oauth_continuation or request.operation in continuation_ids
        file_continuation = request.operation == "provider.http.file_read_continue" or (
            oauth_continuation and request.tool_result_id == entry.file_read_id and entry.file_read_authority is not None
        )
        host_tool_continuation = request.operation == "provider.http.host_tool_continue" or (
            oauth_continuation and request.tool_result_id == entry.host_tool_id and entry.host_tool_authority is not None
        )
        if o08_continuation:
            if (entry.o08_turn is None or bool(oauth) != oauth_o08_continuation or not entry.redeemed
                    or entry.committed_revision is None or entry.continuation_started
                    or (oauth_o08_continuation and (request.credential_revision != entry.current_credential_revision
                                                  or entry.oauth_stage != "dispatched"))):
                raise ManagedProviderCallbackError("Native O08 continuation is unavailable")
            entry.continuation_started = True
            entry.continuation_redeemed = False
        elif continuation:
            approved_id = (entry.file_read_id if file_continuation else entry.host_tool_id if host_tool_continuation else continuation_ids["provider.http.question_continue"]
                           ) if oauth_continuation else continuation_ids[request.operation]
            if (not approved_id or request.tool_result_id != approved_id or not entry.redeemed or entry.committed_revision is None
                or entry.continuation_started or approved_id in entry.used_tool_result_ids
                or len(entry.used_tool_result_ids) >= entry.projection.get("tool_step_limit", 0)
                or (oauth_continuation and (request.credential_revision != entry.current_credential_revision or entry.oauth_stage != "dispatched"))
                or (oauth and not oauth_continuation)):
                raise ManagedProviderCallbackError("Native managed question continuation is unavailable")
            entry.continuation_started = True
            entry.continuation_redeemed = False
            entry.used_tool_result_ids.add(approved_id)
        else:
            initial = "provider.oauth.begin" if oauth else "provider.http.guarded_recall" if guarded else "provider.http"
            if guarded and not oauth and (not isinstance(request.body_sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", request.body_sha256)):
                raise ManagedProviderCallbackError("Native guarded context body is unavailable")
            if entry.started or request.operation != initial:
                raise ManagedProviderCallbackError("Native managed ingress is unavailable")
            # Claim each step before its first await to fence ambiguous callbacks.
            entry.started = True
            entry.recall_body_hash = request.body_sha256 if guarded else None
        closure, revision, _ = await asyncio.to_thread(
            self._projection, entry.runtime_model, entry.binding.model_route_id, entry.grant_id,
        )
        if (closure, revision) != (entry.closure, entry.projection_revision) or not self._is_current(entry):
            raise ManagedProviderCallbackError("Native managed projection changed")
        binding = entry.binding
        keyless = binding.source == "keyless" and entry.projection.get("billing_lane") == "local"
        if entry.fallback_receipt is not None:
            if continuation:
                raise ManagedProviderCallbackError("Native alternative provider attempt cannot continue")
            grant = await self._control_fallback_alternative(entry, commit=False)
        elif entry.fallback_admission is not None:
            if continuation:
                raise ManagedProviderCallbackError("Native primary fallback attempt cannot continue")
            grant, entry.fallback_attempt = await asyncio.to_thread(
                self._store.issue_first_cross_model_credential, entry.fallback_admission, self._callbacks,
                binding.binding_id, binding.binding_revision, binding.credential_version, 1,
                driver_projection=entry.projection_revision,
            )
        elif keyless:
            current_binding = await asyncio.to_thread(
                self._store.bind_account, owner=self._owner, root_operation_id=entry.root_operation_id,
                scope_kind="actor_execution", session_id=entry.engine_session_id, actor_id=entry.actor_id,
                execution_revision=entry.execution_revision, connection_id=binding.connection_id,
                provider_id=binding.provider_id, billing_lane="local", model_id=binding.model_id,
                model_route_id=binding.model_route_id, grant_id=entry.grant_id,
            )
            if (current_binding.binding_id != binding.binding_id or current_binding.source != "keyless"
                    or current_binding.binding_revision != (entry.committed_revision if continuation else binding.binding_revision)):
                raise ManagedProviderCallbackError("Native local provider binding changed")
            grant = self._oauth_reply(entry, {"type": "keyless"})
        else:
            token = await self._callbacks.issue_driver_credential_lease(
                binding_id=binding.binding_id, session_id=entry.engine_session_id,
                root_operation_id=entry.root_operation_id, actor_id=entry.actor_id, execution_revision=entry.execution_revision,
                binding_revision=entry.committed_revision if continuation else binding.binding_revision,
                credential_revision=entry.current_credential_revision if oauth_continuation else binding.credential_version,
                projection_revision=entry.projection_revision, grant_id=entry.grant_id,
            )
            scope = {"owner": self._owner, "holder_id": self._callbacks.holder_id, "lease_id": token}
            try:
                if not self._is_current(entry):
                    raise ManagedProviderCallbackError("Native managed ingress was retired")
                grant = await asyncio.to_thread(self._store.consume_credential_lease, **scope)
            except BaseException:
                # Consumption deletes the lease in its transaction. A concurrent
                # cancellation or failed consumption must also retire it.
                await asyncio.to_thread(self._store.discard_driver_credential_lease, **scope)
                raise
        await self._require_grant_current(entry)
        if guarded and not await entry.check_recall():
            raise ManagedProviderCallbackError("Native guarded context changed")
        if entry.o08_turn is not None and not await entry.o08_turn.catalog_current():
            raise ManagedProviderCallbackError("Native O08 tool authority changed")
        if entry.installed_skills is not None and not await entry.installed_skills.revalidate_sources():
            raise ManagedProviderCallbackError("Native skill source changed")
        if o08_continuation and not await entry.o08_turn.consume_results(request.o08_payload):
            raise ManagedProviderCallbackError("Native O08 continuation receipts changed")
        if entry.tool_policy_current is not None and not await asyncio.to_thread(entry.tool_policy_current):
            raise ManagedProviderCallbackError("Native Chat tool policy changed")
        if continuation:
            file_authorities = tuple(entry.used_file_authorities)
            if file_continuation:
                file_authorities += (entry.file_read_authority,)
            if host_tool_continuation:
                file_authorities += (entry.host_tool_authority,)
            if file_authorities and not await asyncio.to_thread(lambda: all(check is not None and check() for check in file_authorities)):
                raise ManagedProviderCallbackError("Native managed Files authority changed")
        if not self._is_current(entry):
            raise ManagedProviderCallbackError("Native managed ingress was retired")
        if oauth and not oauth_continuation:
            if not valid_codex_oauth(grant.credentials):
                raise ManagedProviderCallbackError("Native provider OAuth credential is unavailable")
            entry.current_credential_revision = grant.credential_revision
            entry.oauth_account_id = grant.credentials.get("accountId")
            entry.oauth_stage = "open"
            return self._oauth_reply(entry, {"credential_revision": grant.credential_revision, "auth": grant.credentials})
        if oauth_continuation:
            from src.openclank.provider_store import _epoch_milliseconds

            if (not valid_codex_oauth(grant.credentials) or grant.credentials.get("accountId") != entry.oauth_account_id
                or grant.credentials["expires"] <= _epoch_milliseconds(datetime.now(timezone.utc))):
                raise ManagedProviderCallbackError("Native provider OAuth continuation credential is unavailable")
        elif not keyless and grant.credentials.get("type") not in {"api", "api_key"}:
            raise ManagedProviderCallbackError("Native managed API key is unavailable")
        if entry.projection["adapter_id"] == "mimo-native":
            metadata = grant.credentials.get("metadata")
            if metadata is not None and not isinstance(metadata, dict):
                raise ManagedProviderCallbackError("Native managed Xiaomi credential metadata is unavailable")
            pin = (metadata or {}).get("base_url")
            if pin not in (None, "") and (type(pin) is not str or pin.rstrip("/") != entry.projection["endpoint"]):
                raise ManagedProviderCallbackError("Native managed Xiaomi credential endpoint changed")
        entry.redeemed = True
        if continuation:
            entry.continuation_redeemed = True
            entry.continuation_started = False
            if file_continuation and entry.file_read_authority is not None:
                entry.used_file_authorities.append(entry.file_read_authority)
            if host_tool_continuation and entry.host_tool_authority is not None:
                entry.used_file_authorities.append(entry.host_tool_authority)
            entry.question_id = entry.file_read_id = None
            entry.host_tool_id = entry.host_tool_authority = None
            entry.question_approved = False
            entry.file_read_authority = None
        if oauth_continuation:
            return self._oauth_reply(entry, {"credential_revision": grant.credential_revision, "auth": grant.credentials})
        return replace(grant, lease_id=entry.ingress_id)

    def can_admit_tool(self, entry: NativeDispatch) -> bool:
        return (self._is_current(entry) and entry.redeemed and entry.committed and not entry.continuation_started
                and not entry.host_tool_pending and entry.host_tool_id is None and entry.question_id is None and entry.file_read_id is None
                and len(entry.used_tool_result_ids) < entry.projection.get("tool_step_limit", 0))

    def arm_question(self, entry: NativeDispatch, question_id: str) -> bool:
        if (not entry.projection.get("question_continuation") or not self.can_admit_tool(entry)
            or question_id in entry.used_tool_result_ids):
            return False
        entry.question_id = question_id
        return True

    def approve_question(self, session_id: str, turn_id: str, question_id: str) -> NativeDispatch | None:
        for entry in self._pending.values():
            if (entry.session_id == session_id and entry.root_operation_id == turn_id
                and entry.question_id == question_id and not entry.question_approved and self._is_current(entry)):
                entry.question_approved = True
                return entry
        return None

    def authorize_file_read(self, entry: NativeDispatch, file_read_id: str, current: Callable[[], bool]) -> bool:
        if (not entry.projection.get("file_read_continuation") or not self.can_admit_tool(entry)
            or file_read_id in entry.used_tool_result_ids):
            return False
        entry.file_read_id = file_read_id
        entry.file_read_authority = current
        return True

    @staticmethod
    def _oauth_reply(entry: NativeDispatch, body: dict):
        from src.openclank.provider_store import CredentialLeaseGrant

        return CredentialLeaseGrant(
            entry.ingress_id, entry.binding.connection_id, entry.binding.account_id,
            entry.current_credential_revision, datetime.now(timezone.utc) + timedelta(seconds=10), body,
        )

    async def _record_primary_fallback_terminal(self, entry: NativeDispatch, attempt_id: str | None):
        witness = entry.record_primary_fallback_terminal
        projection = entry.projection
        if (entry.actor_id != "main" or entry.grant_id or not self._is_current(entry)
                or not entry.redeemed or entry.committed or entry.continuation_started
                or entry.fallback_terminal_started or not witness or not attempt_id
                or projection.get("oauth_method") or projection.get("billing_lane", "metered_api") != "metered_api"
                or (projection.get("family_id"), projection.get("adapter_id"), projection.get("endpoint")) != (
                    "anthropic", "anthropic-messages", "https://api.anthropic.com/v1")
                or attempt_id != projection.get("primary_fallback_attempt")):
            raise ManagedProviderCallbackError("Native primary fallback attempt is unavailable")
        entry.fallback_terminal_started = True
        if not await witness(attempt_id) or not self._is_current(entry):
            raise ManagedProviderCallbackError("Native primary fallback terminal is unconfirmed")
        alternative = entry.fallback_alternative
        return self._oauth_reply(entry, {
            "accepted": True, **({"alternative": alternative.to_wire()} if alternative else {}),
        })

    async def _control_fallback_primary(self, entry: NativeDispatch, *, terminal: bool):
        attempt = entry.fallback_attempt
        if attempt is None or entry.fallback_admission is None:
            raise ManagedProviderCallbackError("Native primary provider receipt unavailable")
        return await asyncio.to_thread(
            self._store.control_cross_model_attempt, entry.fallback_admission, self._callbacks,
            entry.binding.binding_id, entry.binding.binding_revision, attempt["attemptNonce"],
            attempt["attemptGeneration"], attempt["coordinatorRevision"],
            **({"terminal_profile": "anthropic.messages.401-auth-no-output.v1"} if terminal
               else {"account_id": entry.binding.account_id}),
        )

    async def _prepare_fallback_alternative(self, entry: NativeDispatch, terminal: dict):
        from src.openclank.provider_store import AccountSelection

        _, receipt, binding, route = await asyncio.to_thread(
            self._store.issue_explicit_cross_model_alternative, entry.fallback_admission, self._callbacks,
            entry.binding.binding_id, terminal["bindingRevision"], terminal["coordinatorRevision"], terminal["attemptID"],
            expected_credential_revision=entry.binding.credential_version,
        )
        runtime_model = f'{binding["connectionID"]}/{binding["modelID"]}'
        closure, revision, projection = await asyncio.to_thread(self._projection, runtime_model, route["route_id"], None)
        if (not self._is_current(entry) or revision != (route["connection_revision"], route["route_revision"], 0)
                or projection.get("endpoint") != "https://api.anthropic.com/v1" or projection.get("oauth_method")):
            raise ManagedProviderCallbackError("Native alternative provider projection changed")
        options = route["options"]["options"]
        if options:
            projection["request_options"] = {key: str(value) for key, value in options.items()}
        if entry.history is not None:
            projection["history_source"] = True
        selection = AccountSelection(
            binding["bindingID"], binding["bindingRevision"], self._owner, entry.root_operation_id,
            binding["connectionID"], binding["providerID"], binding["billingLane"], binding["modelID"],
            binding["accountID"], None, binding["credentialRevision"], binding["source"],
            binding["attempt"], False, False, False, None, "actor_execution",
            session_id=entry.engine_session_id, actor_id="main", execution_revision=entry.execution_revision,
            model_route_id=route["route_id"],
        )
        alternative = NativeDispatch(
            secrets.token_urlsafe(32), entry.session_id, entry.engine_session_id, entry.root_operation_id,
            entry.execution_revision, runtime_model, closure, revision, None, projection, selection, entry.live,
            fallback_admission=entry.fallback_admission, fallback_receipt=receipt, history=entry.history,
        )
        self._pending[alternative.ingress_id] = alternative
        return alternative

    async def _control_fallback_alternative(self, entry: NativeDispatch, *, commit: bool):
        receipt = entry.fallback_receipt
        if receipt is None or entry.fallback_admission is None:
            raise ManagedProviderCallbackError("Native alternative provider receipt unavailable")
        operation = (self._store.commit_explicit_cross_model_alternative if commit
                     else self._store.check_explicit_cross_model_dispatch)
        return await asyncio.to_thread(
            operation, entry.fallback_admission, self._callbacks,
            receipt["primaryBindingID"], receipt["primaryBindingRevision"], receipt["coordinatorRevision"],
            receipt["alternativeBindingID"], receipt["alternativeBindingRevision"], receipt["attemptID"],
            **({} if commit else {"reveal_native_credential": True}),
        )

    async def _oauth_stage(self, entry: NativeDispatch, request: CredentialCallbackRequest):
        from src.openclank.provider_store import _epoch_milliseconds

        verb = request.operation
        revision = entry.current_credential_revision
        if request.credential_revision != revision:
            raise ManagedProviderCallbackError("Native Codex credential revision changed")
        owned = {"owner": self._owner, "account_id": entry.binding.account_id}
        claude = entry.projection.get("oauth_method") == _CLAUDE_METHOD
        proof = entry.method_policy if claude else entry.codex_policy()
        if verb == "provider.oauth.guarded_wire":
            if (not entry.check_recall or not entry.redeemed or entry.oauth_stage != "dispatched"
                    or entry.recall_body_hash is not None or not request.body_sha256):
                raise ManagedProviderCallbackError("Native guarded OAuth dispatch is unavailable")
            # Consume before any await, so reconnects cannot send a second request.
            entry.recall_body_hash = request.body_sha256
            assert_dispatch = self._store.assert_native_claude_dispatch if claude else self._store.assert_native_codex_dispatch
            await asyncio.to_thread(assert_dispatch, **owned, binding_id=entry.binding.binding_id,
                                    credential_revision=revision, proof=proof,
                                    **({"projection_revision": entry.projection_revision} if claude else {}))
            if not await entry.check_recall() or not self._is_current(entry):
                raise ManagedProviderCallbackError("Native guarded OAuth context changed")
            return self._oauth_reply(entry, {"admitted": True})
        if verb == "provider.oauth.dispatch" and entry.oauth_stage in {"open", "rotated"}:
            entry.oauth_stage = "dispatching"
            assert_dispatch = self._store.assert_native_claude_dispatch if claude else self._store.assert_native_codex_dispatch
            await asyncio.to_thread(assert_dispatch, **owned,
                                    binding_id=entry.binding.binding_id, credential_revision=revision, proof=proof,
                                    **({"projection_revision": entry.projection_revision} if claude else {}))
            if not self._is_current(entry):
                raise ManagedProviderCallbackError("Native Codex dispatch was retired")
            entry.redeemed = True
            entry.oauth_stage = "dispatched"
            return self._oauth_reply(entry, {"admitted": True})
        if verb == "provider.oauth.refresh.acquire" and entry.oauth_stage == "open":
            entry.oauth_stage = "acquiring"
            lease = await asyncio.to_thread(
                self._store.acquire_refresh_lease, **owned, holder_id=self._callbacks.holder_id,
                connection_id=entry.binding.connection_id, expected_credential_revision=revision,
                binding_id=entry.binding.binding_id, method_policy=proof,
                **({"native_claude_projection": entry.projection_revision} if claude else {}),
            )
            if not self._is_current(entry):
                await asyncio.to_thread(self._store.abort_refresh, **owned, token=lease.token)
                raise ManagedProviderCallbackError("Native Codex refresh was retired")
            entry.refresh_token = lease.token
            entry.refresh_handle = secrets.token_urlsafe(32)
            entry.oauth_stage = "leased"
            return self._oauth_reply(entry, {"refresh_lease_id": entry.refresh_handle, "expires_unix_ms": _epoch_milliseconds(lease.expires_at)})
        if (entry.oauth_stage != "leased" or entry.refresh_token is None
            or request.refresh_lease_id != entry.refresh_handle):
            raise ManagedProviderCallbackError("Native Codex refresh lease is unavailable")
        token = entry.refresh_token
        auth = request.refresh_credential
        if verb == "provider.oauth.refresh.commit" and (
            not valid_codex_oauth(auth)
            or (entry.oauth_account_id is not None and auth.get("accountId") != entry.oauth_account_id)
            or auth["expires"] <= _epoch_milliseconds(datetime.now(timezone.utc))
        ):
            raise ManagedProviderCallbackError("Native Codex OAuth refresh result is unavailable")
        entry.oauth_stage = "settling"
        if verb == "provider.oauth.refresh.renew":
            try:
                lease = await asyncio.to_thread(self._store.renew_refresh_lease, **owned, token=token,
                                               binding_id=entry.binding.binding_id, method_policy=proof)
            finally:
                entry.oauth_stage = "leased"
            if not self._is_current(entry):
                raise ManagedProviderCallbackError("Native Codex refresh was retired")
            entry.oauth_stage = "leased"
            return self._oauth_reply(entry, {"refresh_lease_id": entry.refresh_handle, "expires_unix_ms": _epoch_milliseconds(lease.expires_at)})
        if verb == "provider.oauth.refresh.abort":
            await asyncio.to_thread(self._store.abort_refresh, **owned, token=token)
            entry.refresh_token = None
            entry.oauth_stage = "aborted"
            return self._oauth_reply(entry, {"released": True})
        if verb != "provider.oauth.refresh.commit":
            entry.oauth_stage = "leased"
            raise ManagedProviderCallbackError("Native Codex refresh operation is unavailable")
        try:
            account = await asyncio.to_thread(
                self._store.commit_refresh, **owned, token=token, expected_credential_revision=revision,
                credentials=auth, binding_id=entry.binding.binding_id, method_policy=proof,
                expected_connection_id=entry.binding.connection_id,
            )
        except BaseException:
            entry.oauth_stage = "leased"
            raise
        entry.refresh_token = None
        entry.current_credential_revision = account.credential_version
        entry.oauth_stage = "rotated"
        if not self._is_current(entry) or entry.current_credential_revision != revision + 1:
            raise ManagedProviderCallbackError("Native Codex refresh commit is unavailable")
        return self._oauth_reply(entry, {"credential_revision": entry.current_credential_revision, "auth": auth})

    async def commit(self, entry: NativeDispatch) -> None:
        if entry.fallback_alternative is not None:
            await self.commit(entry.fallback_alternative)
            return
        if not self._is_bound(entry) or not entry.redeemed or entry.fallback_terminal_started:
            raise ManagedProviderCallbackError("Native managed dispatch is unproved")
        await self._require_grant_current(entry)
        if not entry.committed:
            if entry.fallback_receipt is not None:
                committed = await self._control_fallback_alternative(entry, commit=True)
                entry.committed_revision = committed["alternativeBindingRevision"]
            elif entry.fallback_admission is not None:
                committed = await self._control_fallback_primary(entry, terminal=False)
                entry.committed_revision = committed["bindingRevision"]
            else:
                committed = await asyncio.to_thread(
                    self._store.commit_account_binding, owner=self._owner,
                    binding_id=entry.binding.binding_id, expected_revision=entry.binding.binding_revision,
                )
                entry.committed_revision = committed.binding_revision
            entry.committed = True
        if not self._is_bound(entry):
            raise ManagedProviderCallbackError("Native managed dispatch was retired")

    def chat_workers(self, session_id: str):
        # Include fenced entries until the exact cancellation is acknowledged.
        return tuple(entry for entry in self._pending.values()
                     if entry.session_id == session_id and entry.actor_id != "main" and entry.o08_turn is not None
                     and entry.o08_turn._checkpoint is None)

    def fence(self, session_id: str, root_operation_id: str) -> None:
        # The actual terminal can still arrive after the credential has been fenced.
        for entry in self._pending.values():
            if entry.session_id == session_id and entry.root_operation_id == root_operation_id:
                self.fence_entry(entry)

    def fence_entry(self, entry):
        self._store._forget_native_oauth_child(entry.binding.binding_id)
        entry.fenced = True
        if entry.o08_turn is not None:
            entry.o08_turn.retire_actor()

    async def retire(self, session_id: str, root_operation_id: str, *, keep_detached=False) -> None:
        for key, entry in tuple(self._pending.items()):
            if entry.session_id == session_id and entry.root_operation_id == root_operation_id:
                if not (keep_detached and entry.release_worker is not None):
                    await self._retire_entry(entry, keep_detached=keep_detached)

    async def _retire_entry(self, entry, *, keep_detached=False):
        if self._pending.pop(entry.ingress_id, None) is not entry:
            return
        self._store._forget_native_oauth_child(entry.binding.binding_id)
        self._active_sessions.discard(entry.admission_slot)
        if entry.o08_turn is not None:
            entry.o08_turn.retire_actor(keep_detached=keep_detached)
            await entry.o08_turn.drain_invocations()
        if entry.release_worker is not None:
            await entry.release_worker()
            entry.release_worker = None
        if token := entry.refresh_token:
            entry.refresh_token = None
            try:
                await asyncio.to_thread(self._store.abort_refresh, owner=self._owner,
                                        account_id=entry.binding.account_id, token=token)
            except RefreshLeaseInvalid:
                pass

    async def close(self) -> None:
        self._closed = True
        for entry in tuple(self._pending.values()):
            await self._retire_entry(entry)
        self._pending.clear()
        self._active_sessions.clear()
        await asyncio.to_thread(self._callbacks.close_provider_generation)
