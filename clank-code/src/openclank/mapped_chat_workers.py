"""Observe live mapped executions and stop only the workers admitted by this chat."""
from urllib.parse import quote

import httpx
from fastapi import HTTPException

from src.openclank.orchestration_projection import session_http_path


async def mapped_chat_workers(request, chat, owner, *, stop=False, current=lambda: True,
                              root_operation_id=None, before_stop=None):
    """Return active count on read, or number of confirmed cancellations on Stop."""
    from src.openclank.learning_runtime import active_learning_workers
    state = request.app.state
    auth = getattr(state, "auth_manager", None)
    account = auth.account_id(owner) if auth else None
    if account and (not current() or auth.username_for_account_id(account) != owner):
        raise HTTPException(409, "Chat worker selection changed")
    learning = active_learning_workers(account, chat, stop=stop, current=current)
    supervisor = getattr(state, "mimo_supervisor", None)
    if getattr(supervisor, "backend_name", None) != "acp":
        if stop and before_stop is not None:
            await before_stop({root_operation_id} if root_operation_id else set())
        return learning
    pool = supervisor.owner_lifecycle_pool()
    worker = pool.worker_for_owner(owner)
    bridge = getattr(worker, "_bridge", None)
    if not bridge or bridge._owner != owner or not worker.is_alive():
        if stop and before_stop is not None:
            await before_stop({root_operation_id} if root_operation_id else set())
        return learning
    holder = bridge._managed_provider_generation
    process = worker._proc

    def validate():
        if (not account or auth.username_for_account_id(account) != owner or auth.account_id(owner) != account
                or state.auth_manager is not auth or state.mimo_supervisor is not supervisor
                or pool.worker_for_owner(owner) is not worker or worker._proc is not process
                or not worker.is_alive() or worker._bridge is not bridge
                or bridge._managed_provider_generation != holder or not current()):
            raise HTTPException(409, "Chat worker selection changed")

    def workers():
        # Entries were bound by resolve_managed_actor_execution to the actual
        # registry ancestry, including peers and isolated child sessions.
        return [entry for entry in bridge._managed_actor_executions.values()
                if entry.get("state") == "active" and entry.get("stableChatID") == chat
                and entry.get("holderID") == holder and entry.get("owner") == owner
                and (entry.get("ownerAccountID") or entry.get("ownerAdmissionAccount")) == account
                and entry.get("actorID") != "main"]

    if not holder:
        if stop and before_stop is not None:
            await before_stop({root_operation_id} if root_operation_id else set())
        return learning
    async with bridge._managed_execution_lock:
        validate()
        targets = workers()
        if stop:
            # Same lock as final managed turn admission. Register the main
            # operation even if its first child has not reached the host yet.
            roots = {entry["rootOperationID"] for entry in targets}
            if root_operation_id:
                roots.add(root_operation_id)
            bridge._stopped_chat_roots.update((holder, chat, root_id) for root_id in roots)
            if before_stop is not None:
                await before_stop(roots)
    if not stop or not targets:
        return learning + len(targets)

    root = bridge.mapped_sessions(owner=owner).get(chat)
    if not root or any(entry.get("rootSessionID") != root for entry in targets):
        raise HTTPException(409, "Chat worker mapping changed")
    directory = bridge.mapped_session_workspace(chat)
    stopped = 0
    try:
        seen = set()
        async with worker.internal_http_client(timeout=20.0) as client:
            while targets:
                for entry in targets:
                    validate()
                    if bridge.mapped_sessions(owner=owner).get(chat) != root or entry["rootSessionID"] != root:
                        raise HTTPException(409, "Chat worker mapping changed")
                    suffix = "actors/" + quote(entry["actorID"], safe="") + "/stop"
                    response = await client.post(session_http_path(entry["sessionID"], suffix, directory),
                                                 json={"executionRevision": entry["executionRevision"]})
                    response.raise_for_status()
                    result = response.json()
                    if type(result) is not dict or type(result.get("stopped")) is not bool:
                        raise ValueError("Invalid worker stop acknowledgement")
                    stopped += int(result["stopped"])
                    seen.add((entry["sessionID"], entry["actorID"], entry["executionRevision"]))
                async with bridge._managed_execution_lock:
                    validate()
                    targets = [entry for entry in workers() if entry["rootOperationID"] in roots and
                               (entry["sessionID"], entry["actorID"], entry["executionRevision"]) not in seen]
    except (ValueError, httpx.HTTPError) as exc:
        raise HTTPException(503, "Could not confirm that every mapped worker stopped") from exc
    return learning + stopped
