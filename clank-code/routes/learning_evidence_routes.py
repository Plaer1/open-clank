"""Scoped, read-only learning projections. No untrusted file paths or supplied grades."""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from src.openclank.learning_evidence import digest, graph, observation, query


class Selection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ref: str = Field(min_length=1, max_length=8192)
    revision: dict[str, str | int] = Field(min_length=1, max_length=12)


def _chat_rows(scope):
    """Only completed host turns with a current, capture-eligible origin."""
    from sqlalchemy import text
    from core.database import get_db_session
    from src.openclank import chat_source_bridge as sources
    from src.openclank.conversation_archive import (
        ArchiveUnavailableError, TrustedOriginPart, get_conversation_archive,
    )
    from src.openclank.side_chat import public_text

    with get_db_session() as db:
        if not sources.origin_available(db):
            return []
        archive = get_conversation_archive()
        rows = db.execute(text("""SELECT i.message_id,i.content_hash,a.content,a.timestamp
            FROM host_source_delivery_intent i JOIN chat_messages a
            ON a.id=i.origin_assistant_id AND a.session_id=i.chat_id AND a.role='assistant'
            WHERE i.owner=:account AND i.chat_id=:chat AND i.part_id='body' AND i.revision=1
              AND i.origin_completed=1 AND i.origin_state='delivered'
              AND length(a.content) BETWEEN 1 AND 32768
            ORDER BY a.timestamp DESC,a.id DESC LIMIT 64"""),
            {"account": scope.account_id, "chat": scope.session_id}).all()
        output = []
        for message, fingerprint, content, stamp in reversed(rows):
            try:
                user = archive.hydrate_origin_part(owner=scope.account_id, chat_id=scope.session_id,
                    actor_id="main", part=TrustedOriginPart(message, "body", 1, fingerprint),
                    authorize=lambda account, chat: account == scope.account_id and chat == scope.session_id,
                    verify_host_source=lambda *args: sources.verify_current(db, archive, *args))
                if ((user.event_workspace or "") != scope.workspace_id or user.role != "user" or user.part_type != "text"
                        or not sources.verify_origin_assistant_component(db, archive, owner=scope.account_id,
                            chat_id=scope.session_id, message_id=message, content_hash=fingerprint)):
                    continue
                timestamp = int(datetime.fromisoformat(str(stamp)).replace(tzinfo=timezone.utc).timestamp() * 1000)
                for speaker, kind, body in (("user", "question", user.content), ("assistant", "exposure", content)):
                    clean = public_text(body)
                    if clean:
                        output.append(observation(source="chat", revision=digest(clean),
                            timestamp=user.time_created if speaker == "user" else timestamp,
                            speaker=speaker, target=message, attempt=message, text=clean, kind=kind))
            except (ArchiveUnavailableError, ValueError):
                continue
        return output


def _side_rows(session, scope, current):
    from src.openclank.side_chat import read_side_snapshot
    snapshot = read_side_snapshot(session, account_id=scope.account_id, current=current)
    rows = []
    for item in snapshot["observations"]:
        data = dict(item)
        identity = data.pop("id")
        delivered = data.pop("delivered")
        if data["speaker"] == "assistant" and (not delivered or data["status"] != "waiting"):
            continue
        try:
            row = observation(**data, kind="exposure" if data["speaker"] == "assistant" else "help")
        except ValueError:
            continue
        # Keep side-chat correction links addressable by their original identity.
        rows.append(dict(row, id=identity))
    return rows


async def _selected(request, selection, scope):
    from src.openclank.files_facade import ProviderContext
    from src.openclank.files_principal import files_principal
    from src.openclank.resource_refs import resolve_resource_ref

    state = request.app.state
    repo = state.files_policy_repository
    generation = repo.generation()
    account, owner, admin = files_principal(request, repository=repo)
    if account != scope.account_id:
        raise PermissionError("File owner changed")
    ref = resolve_resource_ref(selection.ref, expected_owner_subject_id=account,
                               current_policy_generation=generation)
    context = ProviderContext(account, owner, generation, admin, ref.workspace_id or "default")
    facade = state.files_facade_factory(request, context)
    resource = await facade.stat(context, resource_ref=selection.ref)
    if (resource.get("revision") != selection.revision or resource.get("id") != ref.stable_id
            or (resource.get("size") or 0) > 262144):
        raise ValueError("Source unavailable")
    opened = await facade.open_payload(context, resource_ref=selection.ref,
                                       expected_revision=selection.revision)
    payload, app = opened["payload"], opened["target"]["app"]
    image = payload.get("kind") == "host-image"
    body = "" if image else payload.get("text", payload.get("content"))
    if app not in {"editor", "copal_notes", "document_editor"} or not isinstance(body, str):
        raise ValueError("Choose a text file or note")
    source = ("note:" if app == "copal_notes" else "file:") + ref.stable_id
    row = observation(source=source, revision=digest(selection.revision), timestamp=resource.get("modified_unix_ms") or 0,
        speaker="source", target=ref.stable_id, attempt=ref.stable_id, text=body, image_only=image)

    async def verify():
        live = await facade.stat(context, resource_ref=selection.ref)
        if (repo.generation() != generation or live.get("revision") != selection.revision
                or live.get("id") != ref.stable_id):
            raise PermissionError("File authority changed")
    return row, verify


def install_learning_evidence(router):
    from src.openclank.agent_session_gateway import capture_identity, saved_learning_scope
    from src.openclank.memory_policy import STORE

    @router.get("/sessions/{session_id}/learning-evidence")
    @router.post("/sessions/{session_id}/learning-evidence")
    async def read_evidence(request: Request, session_id: str, selections: list[Selection] | None = None,
                            q: str = "", target: str = "", kind: str = "", source: str = "",
                            limit: int = 100, view: str = "history"):
        identity = capture_identity(request, "sessions:read")
        if identity.credential_kind == "api" and (
                selections or not identity.scopes.intersection({"memory:read", "memory:write"})):
            raise HTTPException(403, "Saved chat and memory read permissions required")
        if (len(selections or []) > 4 or len(q) > 512 or not 1 <= limit <= 500 or
                view not in {"history", "graph"} or (selections and request.method != "POST")):
            raise HTTPException(422, "Invalid evidence selection")
        scope, bound = saved_learning_scope(request, session_id, identity)
        state = request.app.state
        owner = identity.owner
        session = state.session_manager.get_session(session_id)

        def current():
            return bool(session and session.owner == owner and not session.incognito and bound()
                and state.auth_manager.account_id(owner) == scope.account_id
                and state.auth_manager.get_privileges(owner).get("can_manage_memory") is True
                and STORE.read_eligibility(owner, read_privilege=True, write_privilege=False,
                    incognito=False, no_memory=False, compare_mode=False).get("read_allowed") is True)

        if not current():
            raise HTTPException(403, "Learning evidence is disabled")
        from src.constants import DATA_DIR
        from src.openclank import vibe_check
        from src.openclank.files_facade import FilesFacadeError

        try:
            selected = [await _selected(request, item, scope) for item in selections or []]
            async def snapshot():
                rows = await asyncio.to_thread(_chat_rows, scope)
                rows.extend(_side_rows(session, scope, current))
                rows.extend(vibe_check.observations(chat=session_id, owner=owner, account=scope.account_id,
                                                   workspace=scope.workspace_id))
                rows.extend(row for row, _ in selected)
                rows.sort(key=lambda r: (r["timestamp"], r["id"]))
                return query(rows, q=q, target=target, kind=kind, source=source, limit=limit)

            rows = await snapshot()
            if not current():
                raise PermissionError
            result = {"version": 1, "items": rows, "limit": limit, "trust": "untrusted_excerpts"}
            if view == "graph":
                result["graph"] = await asyncio.to_thread(graph, rows,
                    ledger=Path(DATA_DIR) / "learning-coverage.sqlite",
                    namespace=digest([scope.account_id, scope.workspace_id, session_id]))
            for _, verify in selected:
                await verify()
            if (view == "graph" and await snapshot() != rows) or not current():
                raise PermissionError
            return JSONResponse(result, headers={"Cache-Control": "private, no-store"})
        except (ValueError, PermissionError, FilesFacadeError) as exc:
            raise HTTPException(409, "Learning source unavailable or changed") from exc
