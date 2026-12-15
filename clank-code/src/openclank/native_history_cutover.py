"""Explicit migration of one idle ACP root under live account and worker authority."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import uuid

from src import agent_runs
from src.openclank.agent_supervisor import AgentSupervisorAdmissionError
from src.openclank.native_session_recovery import fresh_actor_instance_at, migrate_settled_acp_session, settled_acp_history_generation
from src.openclank.native_turn_state import native_history_owned
from src.openclank.transcript_projection import canonical_snapshot, get_managed_binding, managed_main_execution_floor


def _unavailable(message="The chat history could not be moved. Its current runtime was retained"):
    return AgentSupervisorAdmissionError("NATIVE_HISTORY_TRANSFER_UNAVAILABLE", message, phase="history", status=409)


def _normal_chat_current(chat, owner, route_id, current_turn_id=None):
    from core.database import ChatMessage, Session, SessionLocal

    with SessionLocal() as db:
        query = db.query(Session.id).filter_by(id=chat, owner=owner, archived=False, provider_model_route_id=route_id)
        mode_ok = Session.mode == "chat"
        if current_turn_id:
            # Old status polling could bind an unused session before its first
            # mode was saved. Never infer the mode of an existing transcript.
            previous = db.query(ChatMessage.id).filter(ChatMessage.session_id == Session.id,
                (ChatMessage.id != current_turn_id) | (ChatMessage.role != "user"))
            mode_ok |= Session.mode.is_(None) & ~previous.exists()
        return query.filter(mode_ok).first() is not None


async def _finish_fenced(awaitable):
    # HTTP disconnect must not release the account and engine fences during a
    # worker stop or SQLite import that has already been issued.
    task = asyncio.ensure_future(awaitable)
    cancelled = False
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            cancelled = True
    if cancelled:
        task.exception()
        raise asyncio.CancelledError
    return task.result()


async def _current_native_actor(runtime, profile, workspace, directory):
    from src.openclank.generated.openclank_agent_supervisor_v1_pb2 import SessionBinding
    from src.openclank.rust_supervisor_adapter import _response_error

    session_id = "history-catalog-" + uuid.uuid4().hex
    engine_id = "ses_" + uuid.uuid4().hex[:26]
    opened = await runtime.supervisor.client.open_session(
        **runtime.identity, runtime=runtime.binding, session_id=session_id, workspace_id=workspace,
        config_json=json.dumps({"workspace_directory": directory, "engine_session_id": engine_id}).encode(),
    )
    _response_error(opened)
    if not opened["session"] or opened["session"]["session_id"] != session_id:
        raise _unavailable()
    try:
        return await asyncio.to_thread(fresh_actor_instance_at, profile / "data/openclank.db", engine_id)
    finally:
        closed = await runtime.supervisor.client.close_session(
            **runtime.identity, session=SessionBinding(runtime=runtime.binding, session_id=session_id, workspace_id=workspace),
        )
        _response_error(closed)
        if not closed["closed"]:
            raise _unavailable()


async def cutover_idle_acp_chat(*, state, owner, account, chat, is_current, automatic=False, current_turn_id=None):
    return await _finish_fenced(_cutover_idle_acp_chat(
        state=state, owner=owner, account=account, chat=chat, is_current=is_current, automatic=automatic, current_turn_id=current_turn_id if automatic else None,
    ))


async def _cutover_idle_acp_chat(*, state, owner, account, chat, is_current, automatic, current_turn_id):
    from src.openclank.session_file_history import canonical_session_current
    from src.openclank.workspace_policy_service import resolve_owned_workspace
    from src.openclank.chat_routing import resolve_chat_route
    from src.openclank.native_managed_provider import supports_foreground_route
    from src.openclank.mimo_supervisor import personal_chat_directory
    from src.openclank.session_map import OwnerSessionMap

    if not automatic and os.getenv("OPEN_CLANK_ENABLE_ACP_HISTORY_CUTOVER") != "1":
        raise _unavailable("Chat history migration is disabled")
    acp = state.mimo_supervisor
    lane = getattr(acp, "guarded_native_foreground", None)
    process_attribute = "native_guarded_agent_process" if lane is not None else "native_foreground_process"
    native_process = getattr(state, process_attribute, None)
    manager = state.session_manager
    repository = state.files_policy_repository
    if getattr(acp, "backend_name", None) != "acp" or native_process is None or not is_current():
        raise _unavailable()
    native = native_process.supervisor

    def target_current():
        if (state.mimo_supervisor is not acp or getattr(state, process_attribute, None) is not native_process
                or getattr(acp, "guarded_native_foreground", None) is not lane):
            return False
        if lane is not None:
            return lane.native is native
        return (automatic and getattr(native, "_legacy_foreground", False) is True and native.is_alive()
                and getattr(state, "s05_profile", None) is None
                and getattr(state, "canonical_memory_provider", None) is None)

    if not target_current():
        raise _unavailable()
    if lane is not None:
        lane._assert_current()
    if await asyncio.to_thread(native_history_owned, owner=owner, session_id=chat):
        return
    binding = await asyncio.to_thread(get_managed_binding, chat, owner=owner)
    if not binding or binding.get("transition"):
        raise _unavailable()
    workspace = binding.get("authorityWorkspaceID") or ""
    directory = binding.get("physicalCwd")
    if not isinstance(directory, str) or not canonical_session_current(manager, sid=chat, owner=owner, workspace_id=workspace or None):
        raise _unavailable("The chat needs its original authorized directory")
    session = manager.sessions[chat]
    route = resolve_chat_route(owner=owner, endpoint_id=session.endpoint_id, model_id=session.model,
                               model_route_id=session.provider_model_route_id)
    if (route.provider_grant_id or not supports_foreground_route(route, owner=owner)
            or not await asyncio.to_thread(_normal_chat_current, chat, owner, route.model_route_id, current_turn_id)):
        raise _unavailable("The current chat model is unavailable in the native runtime")
    policy_generation = repository.generation() if workspace and repository else None
    if workspace:
        if not repository:
            raise _unavailable("The original Workspace authority is unavailable")
        selected = resolve_owned_workspace(repository, workspace_id=workspace, owner_username=owner,
            auth_manager=state.auth_manager, purpose="agent_workspace", observation_only=True)
        directory_current = selected.path == directory and repository.generation() == policy_generation
    else:
        directory_current = str(personal_chat_directory(owner).resolve()) == directory
    if not directory_current:
        raise _unavailable("The original Workspace directory changed")
    revision = (await asyncio.to_thread(canonical_snapshot, chat, owner)).revision
    pool = acp.owner_lifecycle_pool()
    runtime = await native.for_owner(owner)
    profile = native_process.profile / hashlib.sha256(account.encode()).hexdigest()
    if runtime.identity["subject_id"] != account:
        raise _unavailable()

    loop = asyncio.get_running_loop()

    async def original_ingress_current():
        return is_current()

    def current(authorized):
        return (
            authorized and runtime.is_alive(owner) and target_current()
            and (not workspace or (state.files_policy_repository is repository and repository.generation() == policy_generation))
            and canonical_session_current(manager, sid=chat, owner=owner, workspace_id=workspace or None)
            and manager.sessions.get(chat) is session and _normal_chat_current(chat, owner, route.model_route_id, current_turn_id)
        )

    async with runtime.session_lock(chat):
        if chat in runtime.sessions or not current(is_current()):
            raise _unavailable()
        async with pool._owner_lock(owner):
            worker = pool.worker_for_owner(owner)
            worker_state = pool._states.get(owner)
            process = getattr(worker, "_proc", None)
            if ((worker is not None and (worker_state is None or worker_state.active is not worker
                                       or process is None or not worker.is_alive()))
                    or (worker_state is not None and (worker_state.unleased_access or any(worker_state.in_flight.values())
                                                       or worker_state.active is not worker))
                    or owner in pool._owner_lifecycle_blocked or pool._host_directory_closes
                    or agent_runs.is_active(chat) or not current(is_current())):
                raise _unavailable("Wait for the original agent to finish before moving this chat")
            bridge = worker._bridge if worker else None
            epoch = pool._owner_lifecycle_epoch(owner)
            owner_root = pool._runtime_home(owner)
            mapping = getattr(bridge, "_durable_session_map", None) if worker else OwnerSessionMap(owner_root / "session-map.json", owner)
            if mapping is None or (worker and str(epoch) != str(worker._lifecycle_epoch)):
                raise _unavailable("The original engine generation could not be verified")
            async with mapping.async_chat_admission_lock(chat, blocking=False) as guard:
                if guard is None:
                    raise _unavailable("The chat is active in the original runtime")
                mapping.validate_chat_guard(chat, guard)
                entry = mapping.lookup(chat) or {}
                if (entry.get("current") != binding.get("engineSessionID") or entry.get("revision") != binding.get("mappingRevision")
                        or (bridge and (bridge.mapped_session_workspace(chat) != directory or any(bridge._turns)))
                        or agent_runs.is_active(chat)
                        or get_managed_binding(chat, owner=owner) != binding):
                    raise _unavailable("The original chat binding changed")
                host_floor = managed_main_execution_floor(chat, owner, binding["engineSessionID"])
                pool._owner_lifecycle_blocked.add(owner)
                confirmed = worker is None
                stopping = False
                try:
                    actor_instance = await _current_native_actor(runtime, profile, workspace, directory)
                    if not current(is_current()):
                        raise _unavailable()
                    if worker is not None:
                        stopping = True
                        stopped = await pool._quiesce_owner_locked(owner)
                        confirmed = any(stopped_worker is worker and stopped_process is process
                                        for stopped_worker, stopped_process in stopped)

                    def stopped_current(authorized):
                        return (confirmed and (process is None or process.returncode is not None) and current(authorized)
                                and pool._owner_lifecycle_epoch(owner) == epoch)

                    if not stopped_current(is_current()):
                        raise _unavailable("The original agent could not be verified as stopped")
                    generation = await asyncio.to_thread(settled_acp_history_generation, owner_root,
                        epoch=str(epoch), session=binding["engineSessionID"], cwd=directory)
                    def source_current():
                        # AccountRequestBarrier's admission lives on the
                        # original request loop, even during SQLite import.
                        authorized = asyncio.run_coroutine_threadsafe(original_ingress_current(), loop).result(timeout=5)
                        return stopped_current(authorized)

                    await asyncio.to_thread(
                        migrate_settled_acp_session, generation, native_process.profile, owner=owner, account=account,
                        chat=chat, binding=binding, transcript_revision=revision, binary=state.engine_verification.binary,
                        lifecycle_epoch=str(epoch), actor_instance=actor_instance, current=source_current, host_floor=host_floor,
                    )
                finally:
                    if confirmed or not stopping:
                        pool._unblock_owner_lifecycle(owner)
