"""Host-held account and ingress proof for foreground provider requests."""

from __future__ import annotations

import asyncio
import json
import re
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any, Callable, Mapping

from src.openclank.agent_supervisor import AgentSupervisorAdmissionError


def foreground_account_context(owner: str | None, context: Any) -> tuple:
    if not owner or type(context) is not tuple or len(context) != 4:
        raise _occupancy_unavailable()
    account, auth, barrier, admission = context
    if not account or auth is None or barrier is None or admission is None:
        raise _occupancy_unavailable()
    return account, auth, barrier, admission


def _occupancy_unavailable() -> AgentSupervisorAdmissionError:
    return AgentSupervisorAdmissionError(
        "OCCUPANCY_UNAVAILABLE", "Foreground account admission unavailable",
        phase="admission", retryable=True,
    )


async def assert_foreground_account(
    owner: str, account: str, auth: Any, barrier: Any, admission: Any,
    *, changed: bool = False,
) -> None:
    if (
        auth.account_id(owner) != account
        or auth.username_for_account_id(account) != owner
        or not await barrier.is_live(owner, admission)
    ):
        if changed:
            raise AgentSupervisorAdmissionError(
                "OCCUPANCY_UNAVAILABLE", "Foreground account admission changed",
                phase="admission", retryable=True,
            )
        raise _occupancy_unavailable()


def assert_foreground_credential(
    *, owner: str, account: str, auth: Any, barrier: Any, admission: Any,
    credential_current: Callable[[], bool],
) -> None:
    barrier.assert_live_admission(owner, admission)
    if (
        auth.account_id(owner) != account
        or auth.username_for_account_id(account) != owner
        or not callable(credential_current)
        or credential_current() is not True
    ):
        raise _occupancy_unavailable()


def native_foreground_supervisor(state):
    """Return the published native owner for browser Chat and recovery."""
    primary = getattr(state, "mimo_supervisor", None) or getattr(state, "agent_supervisor", None)
    lane = getattr(primary, "guarded_native_foreground", None)
    if lane is not None:
        return lane.native
    process = getattr(state, "native_foreground_process", None)
    return process.supervisor if process is not None else primary


NATIVE_FOREGROUND_MODE = {"chat": 1, "plan": 2, "agent": 3}


def native_turn_mode(envelope: Mapping[str, Any]) -> str | None:
    mode = envelope.get("mode")
    if mode == "chat":
        return mode
    if mode in ("agent", "plan") and envelope.get("_private_native_mode") == mode:
        return mode
    return None


def native_plain_chat(
    envelope: Mapping[str, Any], *, model_supports_tools: bool | None = None,
    allow_manual_question: bool = False, allow_shared: bool = False, guarded: bool = False,
    legacy_foreground: bool = False,
) -> bool:
    grant = envelope.get("provider_grant_id")
    return bool(
        native_turn_mode(envelope) is not None
        and ((envelope.get("no_memory") is True and envelope.get("memory_read_allowed") is False)
             or ((guarded or legacy_foreground) and envelope.get("_private_personal_context_allowed") is False
                 and not envelope.get("_native_recall_requested")))
        and not any(envelope.get(key) for key in (
            "incognito", "compare_mode", "forced_tools",
            "model_request_options",
        ))
        and (grant is None or (allow_shared and type(grant) is str and 1 <= len(grant) <= 128 and grant == grant.strip()))
        and (
            (
                not envelope.get("native_manual_question")
                and (envelope.get("allowed_tools") == []
                    or (model_supports_tools is False and envelope.get("allowed_tools") is None))
            )
            or (
                allow_manual_question and envelope.get("mode") == "chat"
                and grant is None and model_supports_tools is not False
                and envelope.get("native_manual_question") is True
                and envelope.get("allowed_tools") == ["question"]
            )
        )
    )


def native_managed_chat_tools(envelope: Mapping[str, Any], *, guarded_recall: bool = False) -> bool:
    from src.openclank.native_chat_tools import NATIVE_HOST_CHAT_TOOLS

    tools = envelope.get("allowed_tools")
    denied = set(envelope.get("disabled_tools") or ()) | set(envelope.get("hidden_tools") or ())
    if guarded_recall:
        from src.openclank.native_chat_memory import native_recall_chat

        memory_eligible = (
            isinstance(tools, list) and all(isinstance(name, str) and name in {"question", "read_file"} for name in tools)
            and native_recall_chat({**envelope, "allowed_tools": []})
        )
    else:
        memory_eligible = envelope.get("no_memory") is True and envelope.get("memory_read_allowed") is False
    return bool(
        envelope.get("_native_chat_tools") is True and envelope.get("mode") == "chat"
        and memory_eligible
        and isinstance(tools, list) and tools and all(isinstance(name, str) for name in tools)
        and tools == sorted(set(tools)) and set(tools) <= {"question", "read_file", *NATIVE_HOST_CHAT_TOOLS}
        and not ({"*", *tools} & denied)
        and ("question" not in tools or "ask_user" not in denied)
        and not any(envelope.get(key) for key in (
            "incognito", "compare_mode", "provider_grant_id", "forced_tools", "model_request_options",
        ))
        and envelope.get("interaction_policy") != "fail_on_interaction"
        and (not guarded_recall or "read_file" not in tools or envelope.get("authority_workspace_id"))
        and (set(tools) & {"read_file", "ls", "glob", "grep"} <= set(envelope.get("brokered_file_tools") or ()))
    )


def native_workspace_read(envelope: Mapping[str, Any]) -> bool:
    return bool(
        envelope.get("mode") in {"chat", "agent"}
        and envelope.get("no_memory") is True
        and envelope.get("memory_read_allowed") is False
        and envelope.get("native_files_read") is True
        and envelope.get("allowed_tools") == ["read_file"]
        and "read_file" in (envelope.get("brokered_file_tools") or ())
        and "read_file" not in (envelope.get("disabled_tools") or ())
        and envelope.get("authority_workspace_id")
        and not any(envelope.get(key) for key in (
            "incognito", "compare_mode", "provider_grant_id", "forced_tools",
            "model_request_options", "native_manual_question",
        ))
        and envelope.get("interaction_policy") != "fail_on_interaction"
    )


_ISSUER = object()


@dataclass(frozen=True, init=False)
class NativeForegroundProof:
    owner: str
    account_id: str
    chat_id: str
    root_operation_id: str
    _auth: Any
    _barrier: Any
    _admission: Any
    _credential_current: Callable[[], bool]
    _fresh_browser_runtime: Any

    def __init__(
        self, issuer: object, *, owner: str, account_id: str, chat_id: str,
        root_operation_id: str, auth: Any, barrier: Any, admission: Any,
        credential_current: Callable[[], bool], fresh_browser_runtime=None,
    ) -> None:
        if issuer is not _ISSUER:
            raise ValueError("Host-issued foreground proof required")
        object.__setattr__(self, "owner", owner)
        object.__setattr__(self, "account_id", account_id)
        object.__setattr__(self, "chat_id", chat_id)
        object.__setattr__(self, "root_operation_id", root_operation_id)
        object.__setattr__(self, "_auth", auth)
        object.__setattr__(self, "_barrier", barrier)
        object.__setattr__(self, "_admission", admission)
        object.__setattr__(self, "_credential_current", credential_current)
        object.__setattr__(self, "_fresh_browser_runtime", fresh_browser_runtime)

    def current(self, owner: str, chat_id: str, root_operation_id: str) -> bool:
        if (owner, chat_id, root_operation_id) != (self.owner, self.chat_id, self.root_operation_id):
            return False
        try:
            assert_foreground_credential(
                owner=self.owner, account=self.account_id, auth=self._auth,
                barrier=self._barrier, admission=self._admission,
                credential_current=self._credential_current,
            )
            return True
        except Exception:
            return False

    async def retain_legacy_worker(self, *, owner_current, stop):
        """Give a detached native child its own live browser account admission."""
        if not self.current(self.owner, self.chat_id, self.root_operation_id) or not owner_current():
            raise _occupancy_unavailable()
        admission = await self._barrier.acquire(self.owner)

        def current():
            try:
                if admission.stop.is_set() or not owner_current():
                    return False
                assert_foreground_credential(owner=self.owner, account=self.account_id, auth=self._auth,
                    barrier=self._barrier, admission=admission, credential_current=self._credential_current)
                return True
            except (RuntimeError, ValueError, PermissionError):
                return False

        if not self.current(self.owner, self.chat_id, self.root_operation_id) or not current():
            await self._barrier.release(admission)
            raise _occupancy_unavailable()
        admission.passive = True

        async def watch():
            await admission.stop.wait()
            await stop()

        watcher = asyncio.create_task(watch())

        async def release():
            if not watcher.done() and watcher is not asyncio.current_task():
                watcher.cancel()
            await self._barrier.release(admission)

        return current, release


async def _issue_native_foreground_proof(
    *, owner: str | None, chat_id: str, envelope: Mapping[str, Any], context: Any,
) -> NativeForegroundProof:
    from src.openclank.account_request_barrier import AccountRequestBarrier
    from src.openclank.transcript_projection import verify_current_input_owner_receipt

    account, auth, barrier, admission = foreground_account_context(owner, context)
    root = envelope.get("root_operation_id")
    credential_current = envelope.get("_private_original_credential_current")
    if (
        type(barrier) is not AccountRequestBarrier or not callable(credential_current)
        or not isinstance(root, str) or not root
        or verify_current_input_owner_receipt(
            envelope.get("_host_current_input_owner"), owner=owner, chat_id=chat_id, root_operation_id=root,
        ) != account
    ):
        raise _occupancy_unavailable()
    await assert_foreground_account(owner, account, auth, barrier, admission)
    proof = NativeForegroundProof(
        _ISSUER, owner=owner, account_id=account, chat_id=chat_id, root_operation_id=root,
        auth=auth, barrier=barrier, admission=admission, credential_current=credential_current,
        fresh_browser_runtime=envelope.get("_private_fresh_browser_runtime"),
    )
    if not proof.current(owner, chat_id, root):
        raise _occupancy_unavailable()
    return proof


_GENERATED_ISSUER = object()


class NativeBoundCompletionProof:
    """One active Host-owned dispatch for an issued background completion."""

    def __init__(self, issuer, *, owner, account, chat, root, auth, barrier, admission,
                 run, session, job, attempt, claim, engine, workspace_id, workspace, route_id, model):
        if issuer is not _GENERATED_ISSUER:
            raise ValueError("Host-issued completion proof required")
        self.owner, self.account_id, self.chat_id, self.root_operation_id = owner, account, chat, root
        self._auth, self._barrier, self._admission, self._run = auth, barrier, admission, run
        self._session = session
        self._job, self._attempt, self._claim = job, attempt, claim
        self.engine_session_id, self.workspace_id, self.workspace = engine, workspace_id, workspace
        self.route_id, self.model = route_id, model
        self._active = True
        self._opened = False
        self.settled = False

    def _snapshot(self, *, read_result=False):
        from src.bg_jobs import native_bound_followup_current

        return native_bound_followup_current(self._job, self._attempt, self._claim,
            owner=self.owner, account_id=self.account_id, session_id=self.chat_id,
            workspace_id=self.workspace_id, workspace=self.workspace, engine_session_id=self.engine_session_id,
            route_id=self.route_id, runtime_model=self.model, read_result=read_result)

    def scope_current(self, owner, chat_id, root_operation_id):
        from core.models import get_session_manager_instance
        from src import agent_runs

        manager = get_session_manager_instance()
        if (not self._active or (owner, chat_id, root_operation_id) != (
                self.owner, self.chat_id, self.root_operation_id)
                or agent_runs.get_run(chat_id) is not self._run or self._run.status != "running"
                or self._run.root_operation_id != root_operation_id or self._admission.stop.is_set()
                or manager is None or manager.sessions.get(chat_id) is not self._session
                or self._session.owner != owner or self._session.workspace_id != self.workspace_id
                or self._session.provider_model_route_id != self.route_id
                or self._session.archived or getattr(self._session, "incognito", False)):
            return False
        try:
            assert_foreground_credential(owner=owner, account=self.account_id, auth=self._auth,
                barrier=self._barrier, admission=self._admission, credential_current=lambda: not self._auth.is_account_lifecycle_fenced(owner))
            return True
        except Exception:
            return False

    def current(self, owner, chat_id, root_operation_id):
        from core.models import get_session_manager_instance

        try:
            manager = get_session_manager_instance()
            return (self.scope_current(owner, chat_id, root_operation_id)
                    and manager.get_session(chat_id) is self._session
                    and self.scope_current(owner, chat_id, root_operation_id)
                    and self._snapshot() is True)
        except Exception:
            return False

    def open_input(self):
        if self._opened or not self.current(self.owner, self.chat_id, self.root_operation_id):
            raise _occupancy_unavailable()
        snapshot = self._snapshot(read_result=True)
        if (type(snapshot) is not dict or type(snapshot.get("exit_code")) is not int
                or type(snapshot.get("shell_output")) is not str
                or len(snapshot["shell_output"].encode("utf-8")) > 262144):
            raise _occupancy_unavailable()
        self._opened = True
        result = json.dumps({"origin": "host_background_job", "job_id": self._job,
            "exit_code": snapshot["exit_code"], "output": snapshot["shell_output"],
            "outputRef": {"kind": "bound_shell", "jobID": self._job}}, ensure_ascii=False)
        return result, snapshot.get("model_options"), snapshot.get("grant_id")

    def revoke(self):
        self._active = False


async def _issue_native_bound_completion(*, owner, chat_id, envelope, context, completion, model, workspace):
    from core.models import get_session_manager_instance
    from src import agent_runs
    from src.openclank.account_request_barrier import AccountRequestBarrier

    account, auth, barrier, admission = foreground_account_context(owner, context)
    if type(completion) is not tuple or len(completion) != 4 or type(barrier) is not AccountRequestBarrier:
        raise _occupancy_unavailable()
    job, attempt, claim, engine = completion
    root = f"bg-followup:{job}:{attempt}"
    run = agent_runs.get_run(chat_id)
    manager = get_session_manager_instance()
    session = manager.get_session(chat_id) if manager else None
    if (not all(type(key) is str and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", key) for key in completion)
            or not engine.startswith("ses_") or envelope.get("root_operation_id") != root
            or run is None or run.owner != owner or run.root_operation_id != root or session is None
            or envelope.get("mode") != "chat" or envelope.get("allowed_tools") != []
            or envelope.get("interaction_policy") != "fail_on_interaction"
            or envelope.get("no_memory") is not True or envelope.get("memory_read_allowed") is not False
            or not workspace or not envelope.get("authority_workspace_id") or not envelope.get("provider_model_route_id")):
        raise _occupancy_unavailable()
    await assert_foreground_account(owner, account, auth, barrier, admission)
    proof = NativeBoundCompletionProof(_GENERATED_ISSUER, owner=owner, account=account, chat=chat_id,
        root=root, auth=auth, barrier=barrier, admission=admission, run=run, session=session, job=job, attempt=attempt, claim=claim,
        engine=engine, workspace_id=envelope["authority_workspace_id"], workspace=workspace,
        route_id=envelope["provider_model_route_id"], model=model)
    if not proof.current(owner, chat_id, root):
        raise _occupancy_unavailable()
    return proof



class GuardedNativeForeground:
    """A native foreground lane of one already-qualified guarded Host."""

    def __init__(self, state: Any, native: Any, *, s06_ready=None) -> None:
        self.state = state
        self.native = native
        self.primary = state.mimo_supervisor
        self.runtime = self.primary._s05_foreground_runtime
        self.provider = self.runtime.provider
        self.s06_ready = s06_ready
        self._assert_current(require_published=False)

    def _assert_current(self, *, require_published: bool = True) -> None:
        from src.model_dispatch import get_agent_supervisor
        from src.openclank.agent_supervisor_factory import guarded_source_lifecycle
        from src.openclank.chat_source_bridge import canonical_source_provider
        from src.openclank.memory_job_admission import ForegroundRuntime
        from src.openclank.rust_supervisor_adapter import RustSupervisorAdapter

        if (
            type(self.native) is not RustSupervisorAdapter or not self.native._managed_provider
            or not self.native.is_alive() or type(self.runtime) is not ForegroundRuntime
            or self.state.mimo_supervisor is not self.primary or get_agent_supervisor() is not self.primary
            or self.state.s05_profile is not self.runtime.profile
            or self.primary._s05_foreground_runtime is not self.runtime
            or canonical_source_provider(self.state) is not self.provider
            or guarded_source_lifecycle(self.primary).canonical_source_provider() is not self.provider
            or (require_published and (
                getattr(self.primary, "guarded_native_foreground", None) is not self
                or self.native._guarded_foreground is not self
            ))
        ):
            raise _occupancy_unavailable()
        self.runtime.profile.assert_current()

    def recall_source_supported(self, owner: str, workspace_id: str) -> bool:
        """Check the installed source route before adopting the chat."""
        from src.memery_database import GuardedStorePreparation
        from src.openclank.workspace_policy_service import resolve_owned_workspace

        try:
            if workspace_id:
                binding = resolve_owned_workspace(
                    self.state.files_policy_repository, workspace_id=workspace_id, owner_username=owner,
                    auth_manager=self.state.auth_manager, purpose="app_folder", observation_only=True,
                )
                return binding.workspace.id == workspace_id
            preparation = getattr(self.provider, "_guarded_preparation", None)
            if type(preparation) is not GuardedStorePreparation:
                return False
            preparation.assert_account_chat()
        except (AttributeError, OSError, RuntimeError, ValueError):
            return False
        return True

    @asynccontextmanager
    async def admit(self, *, proof: NativeForegroundProof, owner: str, chat: str, root: str, connection: str):
        from src.openclank.chat_source_bridge import guarded_source_mutation

        self._assert_current()
        if type(proof) not in (NativeForegroundProof, NativeBoundCompletionProof) or not proof.current(owner, chat, root):
            raise _occupancy_unavailable()
        async with guarded_source_mutation(state=self.state, owner=owner, chat_id=chat) as fence:
            if fence is None or fence.account != proof.account_id or not proof.current(owner, chat, root):
                raise _occupancy_unavailable()
            self._assert_current()
            fence.validate(provider=self.provider, owner=owner, chat_id=chat)
            if type(proof) is NativeBoundCompletionProof:
                from src.memory_scope import memory_owner

                handle = self.runtime.enter(owner=memory_owner(owner), account_id=proof.account_id, connection_id=connection)
            else:
                handle = self.runtime.enter_browser(proof, owner=owner, chat=chat, root=root, connection_id=connection)
            admission = _GuardedNativeTurn(self, fence, proof, owner, chat, root)
            try:
                yield admission
            finally:
                if not admission.issued or admission.terminal:
                    self.runtime.leave(handle)


@dataclass
class _GuardedNativeTurn:
    lane: GuardedNativeForeground
    fence: Any
    proof: NativeForegroundProof
    owner: str
    chat: str
    root: str
    issued: bool = False
    terminal: bool = False

    def open_o08(self, *, policy, engine_session_id, revision, current):
        from src.openclank.native_o08_turn import NativeO08Policy, NativeO08Turn

        if (type(policy) is not NativeO08Policy or (policy.owner, policy.chat, policy.root) != (
                self.owner, self.chat, self.root) or not self.current()):
            raise _occupancy_unavailable()
        return NativeO08Turn(
            session_id=engine_session_id, root=self.root, revision=revision, current=lambda: (
                self.issued and not self.terminal and self.current() and current()
            ),
            initial_policy=policy.initial, resolve_policy=policy.resolve, tool_limit=policy.tool_limit,
            known_tools=policy.known_tools, mcp_tools=policy.mcp_tools, registry_revision=policy.registry_revision,
            host_tools=policy.host_tools, cron=policy.cron,
        )

    async def enroll_worker(self, *, connection, worker_identity, owner_current, stop):
        """Acquire a separate account admission and occupancy handle before the turn ends."""
        from src.memory_scope import memory_owner

        proof = self.proof
        if not self.issued or self.terminal or not self.current():
            raise _occupancy_unavailable()
        admission = await proof._barrier.acquire(self.owner)
        try:
            if not self.current() or not owner_current():
                raise _occupancy_unavailable()
            import hashlib
            import json

            if worker_identity.get("rootOperationID") != self.root:
                raise _occupancy_unavailable()
            digest = hashlib.sha256(json.dumps(worker_identity, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
            handle = self.lane.runtime.enter_child(owner=memory_owner(self.owner), account_id=proof.account_id,
                connection_id=connection, root=self.root, operation_id="actor:" + digest)
        except BaseException:
            await proof._barrier.release(admission)
            raise
        def current():
            try:
                if admission.stop.is_set() or not owner_current():
                    return False
                self.lane._assert_current()
                assert_foreground_credential(owner=self.owner, account=proof.account_id, auth=proof._auth,
                    barrier=proof._barrier, admission=admission, credential_current=proof._credential_current)
                return True
            except (RuntimeError, ValueError, PermissionError):
                return False

        # A lifecycle drain signals this owned operation and waits for its release.
        admission.passive = True
        async def watch():
            await admission.stop.wait()
            await stop()
        watcher = asyncio.create_task(watch())
        async def release():
            if not watcher.done() and watcher is not asyncio.current_task():
                watcher.cancel()
            try:
                self.lane.runtime.leave(handle)
            finally:
                await proof._barrier.release(admission)
        return current, release

    def current(self) -> bool:
        try:
            self.lane._assert_current()
            self.fence.validate(provider=self.lane.provider, owner=self.owner, chat_id=self.chat)
            if type(self.proof) is NativeBoundCompletionProof:
                return self.proof.scope_current(self.owner, self.chat, self.root)
            return self.proof.current(self.owner, self.chat, self.root)
        except (ValueError, RuntimeError, PermissionError):
            return False
