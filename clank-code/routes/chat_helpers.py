"""Shared helpers for chat routes — context building, post-response tasks, auth resolution."""

import asyncio
import inspect
import logging
import os
import re
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from core.models import ChatMessage
from core.database import SessionLocal
from core.database import Session as DBSession
from src.context_compactor import maybe_compact, trim_for_context
from src.model_context import estimate_tokens
from src.auth_helpers import allowed_model_ids, effective_user
from src.prompt_security import untrusted_context_message
from src.memory_gate import capture_allowed
from src.tool_policy import tool_toggle_enabled
from src.attachment_refs import attachment_ref
from src.transcript_layout import build_transcript_layout, normalize_tool_events
from routes.prefs_routes import _load_for_user as load_prefs_for_user

from fastapi import HTTPException

logger = logging.getLogger(__name__)

_CASUAL_OPENING_RE = re.compile(
    r"^\s*(?:h+i+|hey+|hello+|yo+|sup+|what'?s up|wass?up|hiya|howdy|"
    r"lol|lmao|haha+|hehe+|thanks?|thank you|ty|idk|dunno|meh|bruh|bro)\b(?P<tail>.*)$",
    re.IGNORECASE,
)
_CASUAL_BLOCKLIST_RE = re.compile(
    r"\b(?:cookbook|serve|serving|launch|start|vllm|sglang|llama\.?cpp|ollama|"
    r"download|model|email|document|doc|note|calendar|task|search|web|research|"
    r"file|folder|repo|git|settings?|endpoint|api|token|mcp)\b",
    re.IGNORECASE,
)


def _is_casual_low_signal(text: str) -> bool:
    """Short greetings/slang should not pull memory, skills, RAG, or docs."""
    s = str(text or "").strip()
    m = _CASUAL_OPENING_RE.match(s)
    if not m:
        return False
    tail = m.group("tail") or ""
    if _CASUAL_BLOCKLIST_RE.search(tail):
        return False
    tail_words = re.findall(r"[A-Za-z0-9_'-]+", tail)
    return len(tail_words) <= 2


# Strong references to in-flight fire-and-forget tasks scheduled from this
# module. asyncio only keeps weak references to tasks created via
# create_task, so without this the GC can collect a task mid-execution and
# the background work (extraction, auto-naming) silently never runs.
# Mirrors WebhookManager._spawn_tracked from src/webhook_manager.py.
_BG_TASKS: set[asyncio.Task] = set()
_BG_TASK_OWNERS: dict[asyncio.Task, str] = {}
_INCOGNITO_CONTEXTS: dict[str, dict[str, Any]] = {}
_INCOGNITO_CONTEXT_TTL_SECONDS = 6 * 60 * 60
_INCOGNITO_CONTEXT_MAX_MESSAGES = 80


def _spawn_bg(coro, *, owner: str | None = None) -> asyncio.Task:
    """Schedule a background task and hold a strong reference until it finishes."""
    task = asyncio.create_task(coro)
    _BG_TASKS.add(task)
    owner_key = str(owner or "").strip().lower()
    if owner_key:
        _BG_TASK_OWNERS[task] = owner_key

    def _done(done: asyncio.Task) -> None:
        _BG_TASKS.discard(done)
        _BG_TASK_OWNERS.pop(done, None)

    task.add_done_callback(_done)
    return task


async def drain_owner_background_tasks(owner: str) -> dict[str, object]:
    """Wait until every post-response writer for one owner has completed."""

    owner_key = str(owner or "").strip().lower()
    drained: set[asyncio.Task] = set()
    while True:
        pending = {
            task
            for task, task_owner in list(_BG_TASK_OWNERS.items())
            if task_owner == owner_key and not task.done()
        }
        if not pending:
            return {"owner": owner_key, "drained": len(drained)}
        drained.update(pending)
        await asyncio.shield(asyncio.gather(*pending, return_exceptions=True))


def _prune_incognito_contexts(now: float | None = None):
    now = now or time.time()
    stale = [
        sid for sid, bundle in _INCOGNITO_CONTEXTS.items()
        if now - float(bundle.get("updated_at") or 0) > _INCOGNITO_CONTEXT_TTL_SECONDS
    ]
    for sid in stale:
        _INCOGNITO_CONTEXTS.pop(sid, None)


def _incognito_messages(session_id: str) -> list[dict[str, Any]]:
    _prune_incognito_contexts()
    bundle = _INCOGNITO_CONTEXTS.get(str(session_id or ""))
    if not bundle:
        return []
    return [dict(m) for m in bundle.get("messages", []) if isinstance(m, dict)]


def _append_incognito_message(session_id: str, role: str, content: Any, metadata: dict | None = None):
    sid = str(session_id or "").strip()
    if not sid:
        return
    _prune_incognito_contexts()
    bundle = _INCOGNITO_CONTEXTS.setdefault(sid, {"messages": [], "updated_at": time.time()})
    msg: dict[str, Any] = {"role": role, "content": content}
    if metadata:
        msg["metadata"] = dict(metadata)
    messages = bundle.setdefault("messages", [])
    messages.append(msg)
    if len(messages) > _INCOGNITO_CONTEXT_MAX_MESSAGES:
        del messages[:-_INCOGNITO_CONTEXT_MAX_MESSAGES]
    bundle["updated_at"] = time.time()


# ── Data containers ────────────────────────────────────────────────────── #

@dataclass
class PresetInfo:
    """Extracted preset parameters."""
    temperature: Optional[float]
    max_tokens: Optional[int]
    system_prompt: Optional[str]
    character_name: Optional[str]


@dataclass
class PreprocessedMessage:
    """Result of chat_handler.preprocess_message."""
    enhanced_message: str
    user_content: Any  # str or list (multimodal)
    text_for_context: str
    youtube_transcripts: list
    attachment_meta: list
    media_witnesses: list | None = None


@dataclass
class ChatContext:
    """Everything needed to call the LLM after context-building."""
    preface: list
    rag_sources: list
    web_sources: list
    used_memories: list
    messages: list
    context_length: int
    was_compacted: bool
    user: Optional[str]
    uprefs: dict
    preset: PresetInfo
    preprocessed: PreprocessedMessage
    context_trimmed: bool = False
    context_messages_before_trim: int = 0
    context_messages_after_trim: int = 0
    context_tokens_before_trim: int = 0
    context_tokens_after_trim: int = 0
    # Documents auto-created server-side during preprocess (e.g. when an
    # attached fillable PDF gets rendered into a markdown editor doc).
    # The chat route emits a doc_update SSE event for each before streaming
    # begins, so the editor pane switches to the new doc immediately.
    auto_opened_docs: list = field(default_factory=list)
    # Uploads attached to this user turn, resolved and owner-checked for the
    # agent's private context. This is not emitted to the browser.
    uploaded_files: list = field(default_factory=list)
    general_hex_snapshot: dict = field(default_factory=dict)
    foreground_context: list[str] = field(default_factory=list)
    web_lookup_prepared: bool = False


# ── Helpers ────────────────────────────────────────────────────────────── #

def _enforce_chat_privileges(request, sess) -> None:
    """Apply the per-user privilege gates (allowed_models + max_messages_per_day)
    that both /api/chat and /api/chat_stream must enforce BEFORE any LLM work.

    Raises HTTPException(403) if the session's model is not in the user's
    allowlist, or HTTPException(429) if the user has hit their daily message
    cap. No-op for unauthenticated callers or when auth_manager is absent
    (single-user mode). Admins receive ADMIN_PRIVILEGES from get_privileges,
    which means unrestricted allowed_models / zero cap -> no-op for them.
    """
    try:
        user = effective_user(request)
    except Exception:
        user = None
    if not user:
        return
    auth_manager = getattr(getattr(request.app, "state", None), "auth_manager", None)
    if not auth_manager:
        return

    privs = auth_manager.get_privileges(user) or {}

    allowed = allowed_model_ids(request, user)
    if allowed is not None and sess.model not in allowed and getattr(sess, "provider_model_route_id", None) not in allowed:
        raise HTTPException(403, f"Your account is not allowed to use model '{sess.model}'.")

    cap = int(privs.get("max_messages_per_day") or 0)
    if cap <= 0:
        return

    from datetime import datetime as _dt, timedelta as _td
    from core.database import Session as _DbSess, ChatMessage as _Cm
    db = SessionLocal()
    try:
        count = (
            db.query(_Cm)
            .join(_DbSess, _Cm.session_id == _DbSess.id)
            .filter(_DbSess.owner == user,
                    _Cm.role == "user",
                    _Cm.timestamp >= _dt.utcnow() - _td(days=1))
            .count()
        )
    finally:
        db.close()
    if count >= cap:
        raise HTTPException(429, f"Daily message limit reached ({cap}). Try again in 24 hours.")


def media_input_counts(attachment_meta) -> dict[str, int]:
    """Per-turn image-input counts from the attachment records' media-input receipts (Stats `mediaInputs*` metrics); {} without images."""
    receipts = [m.get("media_input") for m in (attachment_meta or []) if isinstance(m, dict) and isinstance(m.get("media_input"), dict)]
    if not receipts:
        return {}
    return {"mediaInputsEvaluated": len(receipts), "mediaInputsNotSent": sum(1 for r in receipts if r.get("sent") is False)}


def needs_auto_name(name: str) -> bool:
    """Check if a session still has its default/placeholder name."""
    if not name:
        return True
    if name.startswith("Chat:") or name == "Chat":
        return True
    # Default frontend name: "modelname HH:MM:SS AM/PM"
    if re.match(r"^.+ \d{1,2}:\d{2}:\d{2}(\s*(AM|PM))?$", name, re.IGNORECASE):
        return True
    return False


async def auto_name_session(session_manager, sess):
    """Generate a short title for a session from its first user message."""
    try:
        from src.openclank.modality_facade import complete_text

        # Find first user message
        first_msg = ""
        for msg in sess.history:
            if msg.role == "user":
                content = msg.content
                if isinstance(content, list):
                    content = next(
                        (i.get("text", "") for i in content if isinstance(i, dict) and i.get("type") == "text"),
                        "",
                    )
                first_msg = str(content)[:500]
                break

        if not first_msg:
            return

        owner = getattr(sess, "owner", None)
        root_operation_id = None
        mimo_state = getattr(sess, "mimo_state", None)
        if isinstance(mimo_state, dict):
            candidate = mimo_state.get("last_root_operation_id")
            if isinstance(candidate, str) and candidate:
                root_operation_id = candidate

        # max_tokens big enough that reasoning models (Minimax M2,
        # DeepSeek R1, QwQ, etc.) have headroom for <think>…</think>
        # plus the actual title — 200 used to clip them mid-reasoning
        # so strip_think left an empty string and no rename happened.
        # Timeout matches: 60s gives slow local reasoners room to finish.
        # Titles are user-visible, so they carry the default persona's voice
        # (identity ruling R15); the format instruction stays mechanical.
        try:
            from src.default_persona import get_default_persona
            _record = get_default_persona(owner or "")
            _voice = [{
                "role": "system",
                "content": f"You are {_record['name']}. {_record['system_prompt']}",
            }]
        except Exception:
            _voice = []
        title = await complete_text(
            owner=owner or "local-installation",
            purpose="utility",
            messages=_voice + [
                {"role": "system", "content": "Generate a short title (3-6 words, no quotes) for a conversation that starts with this message. Reply with ONLY the title, nothing else. Do NOT include any thinking, reasoning, or explanation — just the title."},
                {"role": "user", "content": first_msg},
            ],
            temperature=0.3,
            max_output_tokens=4096,
            root_operation_id=root_operation_id,
            idempotency_key=f"auto-name-session-{sess.id}",
        )

        title = title.strip().strip('"\'').strip()
        # Strip <think>/<thinking> blocks (closed, dangling, or stray tags)
        # via the central helper.
        from src.text_helpers import strip_think
        title = strip_think(title, prose=False, prompt_echo=False)
        if title and len(title) < 80:
            session_manager.update_session_name(sess.id, title)
            logger.info(f"Auto-named session {sess.id}: {title}")

    except Exception as e:
        import traceback
        logger.error(f"Auto-name failed for {sess.id}: {e}\n{traceback.format_exc()}")


def extract_preset(chat_handler, preset_id, owner: str = "") -> PresetInfo:
    """Extract preset parameters via chat_handler."""
    owned_resolver = getattr(chat_handler, '_validate_preset_with_factory_origin', None)
    if callable(owned_resolver):
        values, selection = owned_resolver(preset_id, owner=owner)
    else:
        values, selection = chat_handler.validate_and_extract_preset(preset_id, owner=owner), None
    temperature, max_tokens, system_prompt, char_name = values
    result = PresetInfo(temperature=temperature, max_tokens=max_tokens, system_prompt=system_prompt, character_name=char_name)
    if selection is not None:
        result._factory_selection = selection
        result._factory_owner = owner
    return result


def session_persona_override(session_id: str, preset: PresetInfo) -> PresetInfo:
    """Apply the chat's own persona, if one is attached to the session.

    Identity ruling (e, 2026-07-16): the in-chat persona menu is
    CHAT-SPECIFIC — a persona enabled there rides the session row and wins
    for that chat only; the global default persona covers branding and new
    chats. Fail-open: any error keeps the incoming preset.
    """
    # A reused preset must never retain an earlier successful DB observation.
    if hasattr(preset, '_factory_session'):
        del preset._factory_session
    try:
        import json as _json

        from core.database import Session as _DbSession, SessionLocal as _SL

        db = _SL()
        try:
            row = db.query(_DbSession.persona).filter(_DbSession.id == session_id).first()
        finally:
            db.close()
        if not row:
            return preset
        if not row.persona:
            from src.default_persona import bind_factory_session
            selection = getattr(preset, '_factory_selection', None)
            bound = bind_factory_session(selection, owner=getattr(preset, '_factory_owner', None), chat_id=session_id,
                system_prompt=preset.system_prompt, character_name=preset.character_name)
            if bound is not None:
                preset._factory_session = bound
            return preset
        record = _json.loads(row.persona)
        if not isinstance(record, dict):
            return preset
        name = str(record.get("character_name") or "").strip()
        prompt = str(record.get("system_prompt") or "").strip()
        if not name and not prompt:
            return preset
        if name:
            prompt = f"Your name is {name}. {prompt}".strip() if prompt else f"Your name is {name}."
        return PresetInfo(
            temperature=float(record.get("temperature", preset.temperature)),
            max_tokens=int(record.get("max_tokens", preset.max_tokens)),
            system_prompt=prompt or preset.system_prompt,
            character_name=name or preset.character_name,
        )
    except Exception:
        return preset


async def preprocess(
    chat_handler, message, att_ids, sess,
    auto_opened_docs: Optional[list] = None,
    allow_tool_preprocessing: bool = True,
    structured_resources: bool = False,
    native_document_mode: str | None = None,
    root_operation_id: Optional[str] = None,
    provider_grant_id: Optional[str] = None,
    auth_manager=None,
) -> PreprocessedMessage:
    """Run chat_handler.preprocess_message and wrap the result."""
    import inspect
    media_witnesses = []
    try:
        extra = {"media_witnesses": media_witnesses} if "media_witnesses" in inspect.signature(chat_handler.preprocess_message).parameters else {}
    except (TypeError, ValueError):
        extra = {}
    enhanced, user_content, text_ctx, yt_transcripts, att_meta = (
        await chat_handler.preprocess_message(
            message,
            att_ids,
            sess,
            auto_opened_docs=auto_opened_docs,
            allow_tool_preprocessing=allow_tool_preprocessing,
            structured_resources=structured_resources,
            root_operation_id=root_operation_id,
            provider_grant_id=provider_grant_id,
            auth_manager=auth_manager,
            **({"native_document_mode": native_document_mode} if native_document_mode else {}),
            **extra,
        )
    )
    return PreprocessedMessage(
        enhanced_message=enhanced,
        user_content=user_content,
        text_for_context=text_ctx,
        youtube_transcripts=yt_transcripts,
        attachment_meta=att_meta,
        media_witnesses=media_witnesses,
    )


def build_uploaded_file_manifest(att_ids: list, upload_handler, owner: Optional[str]) -> list[dict]:
    """Resolve current-turn upload IDs into a small tool-facing manifest.

    The chat UI already sends attachment ids, and preprocessing inlines as much
    text as fits. Agent mode still needs a discoverable bridge for files whose
    content was truncated/omitted or when the model chooses file tools. Only
    owner-authorized uploads are included, and paths must remain inside the
    configured upload directory.
    """
    if not att_ids or not upload_handler or not hasattr(upload_handler, "resolve_upload"):
        return []

    def _read_file_can_open(path: str) -> bool:
        try:
            from src.tool_execution import _resolve_tool_path

            return _resolve_tool_path(path) == os.path.realpath(path)
        except Exception:
            return False

    manifest: list[dict] = []
    for att_id in att_ids:
        try:
            info = upload_handler.resolve_upload(str(att_id), owner=owner)
        except Exception:
            logger.debug("Failed to resolve upload %r for agent manifest", att_id, exc_info=True)
            continue
        if not isinstance(info, dict):
            continue

        path = info.get("path")
        if path:
            try:
                inside = True
                if hasattr(upload_handler, "_inside_upload_dir"):
                    inside = bool(upload_handler._inside_upload_dir(path))
                elif hasattr(upload_handler, "inside_base_dir"):
                    inside = bool(upload_handler.inside_base_dir(path))
                if not inside or not os.path.exists(path) or not _read_file_can_open(path):
                    path = None
            except Exception:
                path = None

        ref = attachment_ref({**info, "id": info.get("id") or str(att_id)})
        ref.update({
            "id": ref["attachment_id"],
            "uri": f"odysseus://attachment/{ref['attachment_id']}",
            "read_policy": "owner_checked_upload",
            # Transitional compatibility: existing built-in tools can still use
            # this path, but only after owner, upload-root, and tool-root checks.
            "path": path,
        })
        manifest.append(ref)
    return manifest


def add_user_message(
    sess,
    chat_handler,
    preprocessed: PreprocessedMessage,
    incognito: bool = False,
    root_operation_id: Optional[str] = None,
    model_request_options: Optional[dict] = None,
    origin_admission=None,
    deliverable_appearance=None,
    connector_guard=None,
    channel_guard=None,
    tui_guard=None,
    buddy_help: str | None = None,
    client_turn_id: str | None = None,
):
    """Add user message to session history and update session name.
    Incognito messages must not mutate persistent session history, even in
    memory, because a later normal turn can persist the same session object."""
    if incognito:
        return
    user_meta = {"buddy_help": buddy_help} if buddy_help else {}
    if preprocessed.attachment_meta:
        user_meta["attachments"] = preprocessed.attachment_meta
    if root_operation_id:
        user_meta["root_operation_id"] = root_operation_id
        if client_turn_id:
            user_meta["client_turn_id"] = client_turn_id
    if model_request_options is not None:
        user_meta["model_request_options"] = dict(model_request_options)
    if deliverable_appearance is not None:
        user_meta["deliverable_appearance"] = deliverable_appearance
    sess.add_message(ChatMessage(
        "user",
        preprocessed.user_content,
        metadata=user_meta,
        persistence_id=root_operation_id,
    ), **({"origin_admission": origin_admission} if origin_admission is not None else {}),
       **({"connector_guard": connector_guard} if connector_guard is not None else {}),
       **({"tui_guard": tui_guard} if tui_guard is not None else {}),
       **({"channel_guard": channel_guard} if channel_guard is not None else {}))
    chat_handler.update_session_name_if_needed(sess, preprocessed.text_for_context)


def fire_message_event(request, webhook_manager, session_id: str, sess, message: str, compare_mode: bool = False):
    """Fire webhook and event_bus events for a new user message."""
    if webhook_manager and not compare_mode:
        webhook_manager.fire_and_forget("chat.message", {
            "session_id": session_id, "model": sess.model, "message": message[:2000],
        })
    from src.event_bus import fire_event
    user = effective_user(request)
    fire_event("message_sent", user)


def _session_is_research_spinoff(sess) -> bool:
    """True if this session was created via research "Discuss" spin-off.

    Detected by the primer system message the spin-off endpoint seeds into
    history (metadata ``research_spinoff_from``). Such sessions are grounded
    on the seeded report, so global memory + personal-doc RAG injection is
    suppressed for them (the report is the sole knowledge base). Handles both
    ChatMessage objects and plain dicts.
    """
    for m in getattr(sess, "history", []) or []:
        role = getattr(m, "role", None)
        if role is None and isinstance(m, dict):
            role = m.get("role")
        if role != "system":
            continue
        md = getattr(m, "metadata", None)
        if md is None and isinstance(m, dict):
            md = m.get("metadata")
        if (md or {}).get("research_spinoff_from"):
            return True
    return False


async def build_chat_context(
    sess,
    request,
    chat_handler,
    chat_processor,
    message: str,
    session_id: str,
    preset_id=None,
    att_ids: list = None,
    use_web=None,
    use_rag=None,
    use_research=None,
    time_filter=None,
    incognito: bool = False,
    no_memory: bool = False,
    search_context: str = None,
    compare_mode: bool = False,
    webhook_manager=None,
    use_enhanced_message: bool = False,
    agent_mode: bool = False,
    allow_tool_preprocessing: bool = True,
    structured_resources: bool = False,
    native_document_mode: str | None = None,
    root_operation_id: Optional[str] = None,
    origin_admission=None,
    model_request_options: Optional[dict] = None,
    provider_grant_id: Optional[str] = None,
    has_persistent_engine: bool = False,
    hex_workspace: str = "",
    hex_workspace_id: str = "",
    deliverable_appearance: Optional[dict] = None,
    connector_guard=None,
    channel_guard=None,
    tui_guard=None,
    buddy_help: str | None = None,
    client_turn_id: str | None = None,
    before_user_message: Callable[[], None] | None = None,
) -> ChatContext:
    """Build the full context (preface + messages) for an LLM call.

    This is the shared logic between /chat and /chat_stream — preset extraction,
    message preprocessing, memory/RAG/web injection, compaction, normalization.

    ``has_persistent_engine`` is the actual execution protocol/session binding
    (``model_target.transport == "acp"``), not the UI Agent/Chat label. When it
    is true, host pre-dispatch compaction is skipped so MiMo remains the single
    active compactor for that ACP session.
    """
    # Preset — owner-resolved so the default persona (R10) is the
    # requester's own, not another user's edit. A persona attached to THIS
    # chat then overrides both (chat-specific persona ruling).
    preset = extract_preset(
        chat_handler,
        preset_id,
        owner=effective_user(request) or getattr(sess, "owner", "") or "",
    )
    preset = session_persona_override(session_id, preset)

    # Preprocess message (CoT, YouTube, VL images, build content). The
    # auto_opened_docs collector captures any docs created server-side
    # (e.g. fillable PDF → markdown editor doc) so the chat route can
    # announce them to the frontend before streaming.
    auto_opened_docs: list = []
    preprocessed = await preprocess(
        chat_handler, message, att_ids or [], sess,
        auto_opened_docs=auto_opened_docs,
        allow_tool_preprocessing=allow_tool_preprocessing,
        structured_resources=structured_resources,
        native_document_mode=native_document_mode,
        root_operation_id=root_operation_id,
        provider_grant_id=provider_grant_id,
        auth_manager=getattr(getattr(getattr(request, "app", None), "state", None), "auth_manager", None),
    )

    if before_user_message is not None:
        before_user_message()

    # Add user message to history. Nobody/incognito uses a request-local
    # transcript store instead of session history so stale saved chats cannot
    # bleed into context and the turn is not persisted.
    if incognito:
        user_meta = {}
        if preprocessed.attachment_meta:
            user_meta["attachments"] = preprocessed.attachment_meta
        if root_operation_id:
            user_meta["root_operation_id"] = root_operation_id
        if model_request_options is not None:
            user_meta["model_request_options"] = dict(model_request_options)
        _append_incognito_message(session_id, "user", preprocessed.user_content, user_meta)
    else:
        if root_operation_id:
            add_user_message(
                sess,
                chat_handler,
                preprocessed,
                incognito=False,
                root_operation_id=root_operation_id,
                model_request_options=model_request_options,
                origin_admission=origin_admission,
                deliverable_appearance=deliverable_appearance,
                connector_guard=connector_guard,
                channel_guard=channel_guard,
                tui_guard=tui_guard,
                **({"buddy_help": buddy_help} if buddy_help else {}),
                **({"client_turn_id": client_turn_id} if client_turn_id else {}),
            )
        else:
            # Retain the long-standing helper call shape for non-chat callers
            # and test adapters that do not participate in managed operations.
            add_user_message(
                sess, chat_handler, preprocessed, incognito=False,
                **({"model_request_options": model_request_options} if model_request_options is not None else {}),
            )

    # Fire events
    if not incognito and not buddy_help:
        fire_message_event(request, webhook_manager, session_id, sess, message, compare_mode)

    # Resolve owner-scoped prefs/context. Browser requests keep the cookie user;
    # bearer-token chat requests use the token owner instead of the "api" sentinel.
    user = effective_user(request)
    uprefs = load_prefs_for_user(user)
    uploaded_files = build_uploaded_file_manifest(
        att_ids or [],
        getattr(chat_handler, "upload_handler", None),
        getattr(sess, "owner", None),
    )
    casual_low_signal = _is_casual_low_signal(message)

    # Memory enabled? The legacy boolean and the three-state mode are both
    # read gates. "Off" must suppress recall/context injection as well as
    # post-turn capture; otherwise the UI says memory is off while old
    # memories are still silently fed to Chat.
    from src.memory_gate import memory_mode

    mem_enabled = (
        not incognito
        and not no_memory
        and uprefs.get("memory_enabled", True)
        and memory_mode(uprefs) != "off"
    )
    # Skills injection respects its own enable toggle (mirrors memory_enabled).
    # When off, the "Available skills" index is not added to the prompt.
    skills_enabled = not incognito and uprefs.get("skills_enabled", True)
    if not allow_tool_preprocessing:
        mem_enabled = False
        skills_enabled = False
    if casual_low_signal:
        mem_enabled = False
        skills_enabled = False
    logger.debug(
        "Memory enabled=%s for user=%s (incognito=%s, no_memory=%s, pref=%s)",
        mem_enabled, user, incognito, no_memory, uprefs.get("memory_enabled", "NOT_SET"),
    )

    # Research-spinoff ("Discuss") sessions are grounded on the seeded report:
    # the primer system message IS the knowledge base. Injecting global memory
    # or personal-doc RAG on every turn pulls in keyword-matched but off-topic
    # facts ("wrong data") and competes with the report, so suppress both here.
    is_research_spinoff = _session_is_research_spinoff(sess)
    if is_research_spinoff:
        mem_enabled = False

    # Use RAG?
    use_rag_val = (str(use_rag).lower() != "false") if use_rag is not None else True
    if incognito or not allow_tool_preprocessing or is_research_spinoff or casual_low_signal:
        use_rag_val = False

    # If pre-fetched search context was provided (compare mode), skip live web search
    skip_web = bool(search_context) or not allow_tool_preprocessing or casual_low_signal

    # Build context preface
    # The stream path uses enhanced_message (with CoT/preprocessing applied),
    # the sync path uses text_for_context.
    _ctx_msg = preprocessed.enhanced_message if use_enhanced_message else preprocessed.text_for_context
    _preface_kwargs = dict(
        message=_ctx_msg,
        session=sess,
        use_web=tool_toggle_enabled(use_web) and not skip_web,
        use_memory=mem_enabled and not has_persistent_engine,
        time_filter=time_filter,
        preset_system_prompt=preset.system_prompt,
        owner=user,
        character_name=preset.character_name,
        agent_mode=agent_mode,
        incognito=incognito,
        use_skills=skills_enabled,
        root_operation_id=root_operation_id,
    )
    if use_rag is not None or not use_rag_val or is_research_spinoff or casual_low_signal:
        _preface_kwargs["use_rag"] = use_rag_val
    if use_rag_val:
        try:
            from src.auth_helpers import require_privilege
            if require_privilege(request,'can_use_documents')!=user:raise ValueError('document privilege unavailable')
        except Exception:
            use_rag_val=False
            _preface_kwargs['use_rag']=False
    if use_rag_val and not incognito and not compare_mode and not no_memory and origin_admission is not None:
        try:
            from src.openclank.document_vector_access import _issue_chat_document_search
            _document_authority=_issue_chat_document_search(request,origin_admission,owner=user,chat=session_id,
                root=root_operation_id,incognito=incognito,compare_mode=compare_mode,no_memory=no_memory)
            if _document_authority is not None:_preface_kwargs['document_vector_authority']=_document_authority
        except Exception:
            pass
    preface_result = chat_processor.build_context_preface(**_preface_kwargs)
    if inspect.isawaitable(preface_result):
        preface_result = await preface_result
    preface, rag_sources, web_sources = preface_result

    # Capture used memories immediately
    used_memories = getattr(chat_processor, '_last_used_memories', [])

    # Inject pre-fetched search context (compare mode)
    if search_context and allow_tool_preprocessing and not casual_low_signal:
        preface.append(untrusted_context_message("prefetched search context", search_context))

    # YouTube transcripts
    for transcript in preprocessed.youtube_transcripts:
        preface.append(untrusted_context_message("youtube transcript", transcript))

    # The normalized route stores the exact provider model ID.  Re-probing a
    # retired endpoint here would reintroduce a second model authority.
    sess.model = str(getattr(sess, "model", "") or "").strip()

    # Build messages. In Nobody/incognito mode, never read saved session
    # history: the session id may be a temporary wrapper or, in buggy clients, a
    # stale normal session id. Only the ephemeral incognito transcript is safe.
    foreground_context = [entry["content"] for entry in preface if entry.get("role") == "user"
                          and isinstance(entry.get("content"), str) and entry["content"].strip()]
    web_lookup_prepared = any(
        (entry.get("metadata") or {}).get("source") in {"web search results", "prefetched search context"}
        for entry in preface
    )
    messages = preface + (_incognito_messages(session_id) if incognito else sess.get_context_messages())

    # Current date/time — injected as a standalone *user*-role context message
    # placed immediately before the latest user turn, NOT folded into the
    # system prompt. Its text changes every minute, and local OpenAI-compatible
    # backends (llama.cpp / LM Studio) key their KV-cache prefix off the
    # system message byte-for-byte; mixing ever-changing timestamp text into
    # it would invalidate the cached prefix on every request (issue #2927).
    # Placing it at the tail also keeps it out of the stable
    # preface+history prefix, so that prefix stays byte-identical turn over
    # turn (modulo the genuinely new history entries) and the cache survives.
    if not agent_mode:
        try:
            from src.user_time import current_datetime_context_message
            _dt_msg = current_datetime_context_message()
            foreground_context.append(_dt_msg["content"])
            if messages and messages[-1].get("role") == "user":
                messages.insert(len(messages) - 1, _dt_msg)
            else:
                messages.append(_dt_msg)
        except Exception:
            logger.debug("Failed to add current date/time context", exc_info=True)

    # Auto-compact. One active compactor per execution context: ACP
    # persistent sessions compact in MiMo (protocol-bound); finite/plain
    # contexts keep the host projection compactor.
    messages, context_length, was_compacted = await maybe_compact(
        sess, sess.endpoint_url, sess.model, messages, sess.headers, owner=user,
        has_persistent_engine=has_persistent_engine,
    )
    _before_trim_messages = len(messages)
    _before_trim_tokens = estimate_tokens(messages)
    messages = trim_for_context(messages, context_length)
    _after_trim_messages = len(messages)
    _after_trim_tokens = estimate_tokens(messages)
    _context_trimmed = _after_trim_messages < _before_trim_messages or _after_trim_tokens < _before_trim_tokens

    # Pin saved defaults once per trusted operation. ACP adds this same
    # snapshot at its instruction seam, avoiding a second demoted rendering.
    general_hex_snapshot = {}
    if root_operation_id:
        from src.general_hex_runtime import turn_hex_snapshot
        from src.general_hex_composition import defaults_instruction
        from src.owner_identity import LOCAL_INSTALLATION_OWNER
        try:
            provider = getattr(request.app.state, "memory_provider", None)
            available_chars = max(0, (context_length - estimate_tokens(messages) - 1024) * 2)
            general_hex_snapshot = await asyncio.to_thread(
                turn_hex_snapshot, provider, owner_id=str(user or getattr(sess, "owner", "") or LOCAL_INSTALLATION_OWNER),
                boundary_id=root_operation_id, workspace=hex_workspace or None,
                workspace_id=hex_workspace_id or None, task_id=session_id,
                budget_chars=min(24000, available_chars), persist=not incognito,
            )
            if not has_persistent_engine:
                defaults = defaults_instruction(general_hex_snapshot)
                if defaults:
                    messages.insert(0, {"role": "system", "content": defaults,
                                        "metadata": {"general_hex_snapshot": general_hex_snapshot["snapshot_hash"]}})
        except (ValueError, OSError) as exc:
            general_hex_snapshot = {"state": "unavailable", "reason": str(exc)}
            logger.info("General Hex defaults unavailable for this boundary: %s", exc)

    if not has_persistent_engine and hasattr(chat_processor, "append_code_context"):
        messages = await chat_processor.append_code_context(messages, message=_ctx_msg, session=sess, owner=user,
            use_memory=mem_enabled, incognito=incognito, context_length=context_length,
            auth_manager=getattr(request.app.state, "auth_manager", None))

    return ChatContext(
        preface=preface,
        rag_sources=rag_sources,
        web_sources=web_sources,
        used_memories=used_memories,
        messages=messages,
        context_length=context_length,
        was_compacted=was_compacted,
        user=user,
        uprefs=uprefs,
        preset=preset,
        preprocessed=preprocessed,
        context_trimmed=_context_trimmed,
        context_messages_before_trim=_before_trim_messages,
        context_messages_after_trim=_after_trim_messages,
        context_tokens_before_trim=_before_trim_tokens,
        context_tokens_after_trim=_after_trim_tokens,
        auto_opened_docs=auto_opened_docs,
        uploaded_files=uploaded_files,
        general_hex_snapshot=general_hex_snapshot,
        foreground_context=foreground_context,
        web_lookup_prepared=web_lookup_prepared,
    )


def accumulate_token_usage(session_id: str, metrics: dict):
    """Add input/output token counts to the session's running totals."""
    in_t = metrics.get("input_tokens", 0)
    out_t = metrics.get("output_tokens", 0)
    if not (in_t or out_t):
        return
    db = SessionLocal()
    try:
        db_s = db.query(DBSession).filter(DBSession.id == session_id).first()
        if db_s:
            db_s.total_input_tokens = (db_s.total_input_tokens or 0) + in_t
            db_s.total_output_tokens = (db_s.total_output_tokens or 0) + out_t
            db.commit()
    except Exception:
        db.rollback()
    finally:
        db.close()


def _normalize_thinking(text: str) -> str:
    """Wrap inline thinking patterns in <think> tags so they persist on reload.

    Handles:
    - "Thinking Process:" (Qwen3.5)
    - Gemma-style inline reasoning ("The user said/asked...", "I should/need to...")
    - Garbled <think> tags (reasoning before the tag, unclosed tags)
    """
    import re
    if not text:
        return text
    from src.text_helpers import normalize_thinking_markup
    text = normalize_thinking_markup(text)
    reasoning_prefix_re = re.compile(
        r'^\s*(?:thinking(?:\s+process)?\s*:|the user |i need |i should |i will |they are |the question |i can )',
        re.IGNORECASE,
    )
    thinking_prefix_re = re.compile(r'^thinking(?:\s+process)?\s*:\s*', re.IGNORECASE)

    # Handle garbled <think> tags: reasoning text followed by <think> as separator
    # e.g. "The user said...I should respond.\n<think>Hey! What's up?"
    garbled = re.match(
        r'^([\s\S]+?)\n*<think(?:ing)?>\s*([\s\S]*?)(?:</think(?:ing)?>)?\s*$',
        text, re.IGNORECASE
    )
    if garbled:
        before = garbled.group(1).strip()
        after = garbled.group(2).strip()
        # Only treat as garbled if the part before <think> looks like reasoning
        reasoning_starts = (
            'The user ', 'I need ', 'I should ', 'I will ',
            'They are ', 'The question ', 'I can ',
            'Thinking Process', 'Thinking:',
        )
        stripped_before = before.lstrip()
        if any(stripped_before.startswith(p) for p in reasoning_starts) or reasoning_prefix_re.match(stripped_before):
            # Strip "Thinking:" prefix from the thinking content
            stripped_before = thinking_prefix_re.sub('', stripped_before)
            return '<think>' + stripped_before + '</think>\n' + after

    if '<think' in text.lower():
        return text  # already has proper think tags

    # Qwen3.5: "Thinking Process:" or "Thinking:" prefix
    if thinking_prefix_re.match(text.lstrip()):
        # Try clean boundary first
        m = re.match(
            r'^(Thinking(?:\s+Process)?:[\s\S]*?)(\n\n(?=[A-Z]|Hey|Yo|Hi|Sure|I |What|Here|Let|The |This |OK|Ok|Yes|No |So |Well |Thank|Alright|Of course|Absolutely|Great|Hello|As ))',
            text, re.IGNORECASE | re.MULTILINE
        )
        if m:
            think = thinking_prefix_re.sub('', m.group(1)).strip()
            return '<think>' + think + '</think>' + text[m.end()-2:]
        # Fallback: find last non-indented paragraph as reply
        parts = text.split('\n\n')
        for i in range(len(parts) - 1, 0, -1):
            line = parts[i].strip()
            if line and not re.match(r'^[\d*\-\s(]', line) and len(line) > 5:
                think = thinking_prefix_re.sub('', '\n\n'.join(parts[:i])).strip()
                reply = '\n\n'.join(parts[i:])
                return '<think>' + think + '</think>\n\n' + reply
        # Last resort: look for a quoted final response inside the thinking
        # Qwen often drafts the reply as "Option: ..." or * "reply text"
        last_quote = re.findall(r'["\u201c]([^"\u201d]{10,})["\u201d]', text)
        if last_quote:
            reply = last_quote[-1].strip()
            think = thinking_prefix_re.sub('', text).strip()
            return '<think>' + think + '</think>\n\n' + reply
        # Truly no reply found
        think = thinking_prefix_re.sub('', text).strip()
        return '<think>' + think + '</think>'

    # Gemma-style: starts with reasoning ("The user", "I need", "I should", etc.)
    stripped_text = text.lstrip()
    first_line = stripped_text.split('\n')[0].strip()
    reasoning_starts = (
        'The user ', 'I need ', 'I should ', 'I will ',
        'They are ', 'The question ', 'I can ',
    )
    reply_starts = (
        'Hey', 'Hi ', 'Hi!', 'Hello', 'Sure', 'Yes', 'No ', 'No,', 'Yo', 'OK',
        'Here', 'Absolutely', 'Of course', 'Great', 'Alright',
        'Thanks', 'Welcome', 'Good ', "I'm happy", "I'd be",
    )
    if any(first_line.startswith(p) for p in reasoning_starts):
        # Try line-by-line split first
        lines = stripped_text.split('\n')
        for i, line in enumerate(lines):
            stripped = line.strip()
            if not stripped:
                continue
            if i > 0 and any(stripped.startswith(p) for p in reply_starts):
                think = '\n'.join(lines[:i])
                reply = '\n'.join(lines[i:])
                return '<think>' + think + '</think>\n' + reply

        # Try within-line split — model mashed thinking + reply on one line
        # Look for reply pattern after a period or sentence end
        for p in reply_starts:
            # Match: "...reasoning text.Reply text" or "...reasoning text. Reply text"
            pattern = r'([.!?])\s*(' + re.escape(p) + r')'
            m = re.search(pattern, stripped_text)
            if m and m.start() > 20:  # at least 20 chars of reasoning before
                think = stripped_text[:m.start() + 1]  # include the period
                reply = stripped_text[m.start() + 1:].lstrip()
                return '<think>' + think + '</think>\n' + reply

        # Last resort: find last non-reasoning line
        for i in range(len(lines) - 1, 0, -1):
            stripped = lines[i].strip()
            if stripped and not any(stripped.startswith(p) for p in reasoning_starts) and not stripped.startswith('*') and len(stripped) > 3:
                think = '\n'.join(lines[:i])
                reply = '\n'.join(lines[i:])
                return '<think>' + think + '</think>\n' + reply

    return text


def _extract_thinking_meta(text: str) -> dict | None:
    """Extract thinking content into metadata, return {thinking, reply, time} or None."""
    import re
    if not text:
        return None
    from src.text_helpers import normalize_thinking_markup
    original_text = text
    text = normalize_thinking_markup(text)
    normalized_changed = text != original_text

    # Check for <think> tags (native or injected)
    time_match = re.search(r'<think(?:ing)?\s+time="([\d.]+)"', text)
    think_time = time_match.group(1) if time_match else None
    # Strip time attr for parsing
    clean = re.sub(r'<think(?:ing)?\s+time="[\d.]+"', '<think', text)

    think_match = re.match(r'^[\s]*<think(?:ing)?>([\s\S]*?)</think(?:ing)?>\s*([\s\S]*)', clean, re.IGNORECASE)
    if think_match:
        thinking = think_match.group(1).strip()
        reply = think_match.group(2).strip()
        # Only strip the thinking out into metadata when there's an actual reply
        # left over. If reply is empty (model hit max_tokens inside <think>, or
        # the turn was reasoning-only), keep the raw text as content — otherwise
        # the saved message has empty content and the bubble looks blank on
        # reload. The renderer's processWithThinking still extracts the <think>
        # block visually at display time, so nothing changes for the normal case.
        if thinking and reply:
            return {"thinking": thinking, "reply": reply, "time": think_time}

    # Detect Thinking Process: or Gemma-style reasoning
    normalized = _normalize_thinking(text)
    if '<think>' in normalized:
        think_match2 = re.match(r'^[\s]*<think(?:ing)?>([\s\S]*?)</think(?:ing)?>\s*([\s\S]*)', normalized, re.IGNORECASE)
        if think_match2:
            thinking = think_match2.group(1).strip()
            reply = think_match2.group(2).strip()
            if thinking and reply:
                return {"thinking": thinking, "reply": reply, "time": think_time}

    if normalized_changed and text.strip() and text.strip() != original_text.strip():
        return {"thinking": "", "reply": text.strip(), "time": think_time}

    return None


def clean_thinking_for_save(content: str, metadata: dict | None = None) -> tuple[str, dict]:
    """Extract thinking from content into metadata. Use for save paths that bypass save_assistant_response."""
    md = dict(metadata) if metadata else {}
    info = _extract_thinking_meta(content)
    if info:
        if info.get("thinking"):
            md["thinking"] = info["thinking"]
        if info.get("time"):
            md["thinking_time"] = info["time"]
        return info["reply"], md
    return content, md


def save_assistant_response(
    sess,
    session_manager,
    session_id: str,
    full_response: str,
    last_metrics: dict | None,
    *,
    character_name: str = None,
    web_sources: list = None,
    rag_sources: list = None,
    research_sources: list = None,
    used_memories: list = None,
    do_research: bool = False,
    tool_events: list = None,
    incognito: bool = False,
    native_reply=None,
    channel_guard=None,
):
    """Add assistant response to session history.

    Incognito responses are intentionally not added to the session object. The
    session may later be saved by a normal turn, so "in-memory only" is not
    private enough.
    """
    md = dict(last_metrics) if last_metrics else {}
    def _model_value(value) -> str:
        if value is None:
            return ""
        if not isinstance(value, str):
            value = str(value)
        return value.strip()

    requested_model = _model_value(md.get("requested_model") or md.get("selected_model") or getattr(sess, "model", ""))
    actual_model = _model_value(md.get("model") or md.get("actual_model") or requested_model)
    if requested_model:
        md["requested_model"] = requested_model
    if actual_model:
        md["model"] = actual_model
    if character_name:
        md["character_name"] = character_name
    if web_sources:
        md["web_sources"] = web_sources
    if rag_sources:
        md["rag_sources"] = rag_sources
    if research_sources:
        md["research_sources"] = research_sources
    if used_memories:
        md["memories_used"] = used_memories
    if do_research and not research_sources:
        md["research_clarification"] = True
    normalized_tools = normalize_tool_events(
        tool_events if tool_events is not None else md.get("tool_events")
    )
    if normalized_tools:
        md["tool_events"] = normalized_tools

    # Extract thinking into metadata (don't pollute message content with <think> tags)
    _think_info = _extract_thinking_meta(full_response)
    if _think_info:
        if _think_info.get("thinking"):
            md["thinking"] = _think_info["thinking"]
        if _think_info.get("time"):
            md["thinking_time"] = _think_info.get("time")
        _content = _think_info["reply"]
    else:
        _content = full_response
    md["transcript_v2"] = build_transcript_layout(
        _content,
        thinking=md.get("thinking") or "",
        tool_events=normalized_tools,
        status="interrupted" if md.get("stopped") else "complete",
        error=md.get("error"),
    )
    if incognito:
        _append_incognito_message(session_id, "assistant", _content, md)
        return None
    message = ChatMessage("assistant", _content, metadata=md)
    if native_reply is not None:
        sess.add_message(message, native_reply=native_reply)
    elif channel_guard is not None:
        sess.add_message(message, channel_guard=channel_guard)
    else:
        sess.add_message(message)

    from core.database import update_session_last_accessed
    update_session_last_accessed(session_id)
    session_manager.save_sessions()

    # Return the persisted message's DB id so the stream can wire it onto the
    # freshly-rendered bubble — lets the user edit/delete a just-streamed reply
    # without reloading.
    try:
        _last = sess.history[-1]
        _meta = getattr(_last, "metadata", None)
        if isinstance(_meta, dict):
            return _meta.get("_db_id")
    except (IndexError, AttributeError):
        pass
    return None


def _is_session_stream_active(session_id: str) -> bool:
    """Best-effort check for "is a chat completion currently streaming for
    this session?" — used to keep background extraction from overlapping a
    main completion and competing for the local backend's processing slots
    (issue #2927). Lazily imports the route module's live registry to avoid
    a circular import (chat_routes imports this module at load time)."""
    try:
        from routes import chat_routes as _cr
        return session_id in getattr(_cr, "_active_streams", {})
    except Exception:
        return False


async def _run_extraction_jobs_sequentially(session_id: str, jobs: list, max_wait_s: float = 120.0):
    """Run queued background-extraction coroutines one at a time, only once
    no chat completion is actively streaming for this session.

    As diagnosed in issue #2927, firing memory/skill extraction concurrently
    with the main chat completion (or with each other) makes them compete for
    the local backend's limited processing slots, evicting the main
    conversation's cached KV-cache checkpoint and forcing a full prompt
    re-evaluation on the next turn. Waiting for the stream to go idle and then
    running the jobs strictly in sequence keeps at most one "side" request in
    flight against the backend at any time, and never alongside the user's
    own conversation.
    """
    # Wait for the triggering turn's own stream to finish winding down (it
    # almost always already has by the time this task gets scheduled — this
    # is a small safety margin, not the primary mechanism).
    waited = 0.0
    poll = 0.25
    while _is_session_stream_active(session_id) and waited < max_wait_s:
        await asyncio.sleep(poll)
        waited += poll

    for name, job in jobs:
        # Re-check before each job: a fast follow-up message from the user
        # may have started a new stream for this session while we waited.
        waited = 0.0
        while _is_session_stream_active(session_id) and waited < max_wait_s:
            await asyncio.sleep(poll)
            waited += poll
        try:
            await job
        except Exception:
            logger.warning("[bg-extract] %s extraction job failed for session %s", name, session_id, exc_info=True)


def run_post_response_tasks(
    sess,
    session_manager,
    session_id: str,
    message: str,
    full_response: str,
    last_metrics: dict | None,
    uprefs: dict,
    memory_manager,
    memory_vector,
    webhook_manager,
    *,
    incognito: bool = False,
    compare_mode: bool = False,
    character_name: str = None,
    agent_rounds: int = 0,
    agent_tool_calls: int = 0,
    skills_manager=None,
    owner: str = None,
    extract_skills: bool = True,
    allow_background_extraction: bool = True,
    memory_provider=None,
    no_memory: bool = False,
    root_operation_id: str | None = None,
    user_body_candidate=None,
):
    """Fire background tasks after a completed response: memory extraction, webhooks, auto-name, skill extraction.

    Memory/skill extraction are queued to run *sequentially*, after the main
    completion stream for this session has fully wound down — never
    concurrently with it or with each other. As diagnosed in issue #2927,
    firing these "side" LLM calls in parallel with the main chat completion
    makes them compete for the local backend's limited processing slots
    (llama.cpp defaults to 4), evicting the main conversation's cached
    checkpoint and forcing a full prompt re-evaluation on the next turn. By
    the time this function runs the main response is already saved, but the
    extraction calls themselves are still async — queuing them through
    ``_queue_background_extraction`` keeps them from overlapping the *next*
    turn's request too.
    """
    _extraction_jobs: list = []
    # These consumers inspect a live history, but no current producer can yet
    # prove all contributing messages' immutable privacy or freeze that view.
    # Keep pair-only provider capture independent of this unavailable gate.
    history_source_coverage = False

    _provider_captures = (
        memory_provider is not None
        and getattr(memory_provider, "provider_id", "native") != "native"
        and hasattr(memory_provider, "capture")
    )
    # Guarded Memery admits completed turns through its S05 owner;
    # generic provider capture is deliberately unavailable on that profile.
    _guarded_memery = False
    if _provider_captures and getattr(memory_provider, "provider_id", None) == "memery":
        from src.memery_provider import MemeryProvider
        _guarded_memery = (isinstance(memory_provider, MemeryProvider)
                                  and memory_provider._guarded_v17 is True)
    if _provider_captures and not _guarded_memery:
        # Provider-backed capture, every turn, every transport — mimo is a
        # provider leg, not a separate memory system, and only this seam
        # knows the full policy context (incognito, compare, auto_memory).
        # Capture itself is heuristic (no LLM); when the turn is admitted as
        # a candidate, the same graph enrichment mimo used to run child-side
        # follows on the task endpoint.
        if (
            allow_background_extraction
            and not no_memory
            and capture_allowed(uprefs, incognito=incognito, compare_mode=compare_mode)
            and (message or full_response)
        ):
            from services.memory.graph_extractor import capture_turn_and_enrich
            from src.memory_gate import capture_mode
            _extraction_jobs.append(("memory", capture_turn_and_enrich(
                memory_provider,
                message or "",
                full_response or "",
                session_id=session_id,
                owner=owner,
                capture_mode=(
                    "review_only"
                    if capture_mode(uprefs) == "manual"
                    else "candidate"
                ),
                root_operation_id=root_operation_id,
            )))
    elif not _provider_captures:
        # Native-store extraction — only every 4th message pair to avoid
        # excess LLM calls
        _msg_count = len(sess.history) if hasattr(sess, 'history') else 0
        _should_extract = (_msg_count >= 4) and (_msg_count % 4 == 0)
        # S04 reference preparation is not S05 admission.  Do not hydrate or
        # dispatch native automatic learning until the durable gate exists.
        if allow_background_extraction and not no_memory and _should_extract:
            logger.info("native memory derivation unavailable for owner %s: admission and writer authority unavailable", owner)

    # Skill extraction from complex agent runs. Only when the user actually
    # chose agent mode — not a chat we auto-escalated for a notes/calendar
    # intent, and never in incognito/compare.
    auto_skills_enabled = bool(uprefs.get("auto_skills", True))
    # Quiet by default — full gate/dispatch/start trace runs at DEBUG so
    # users can re-enable diagnostics with LOG_LEVEL=DEBUG when something
    # silently breaks. INFO-level only shows the outcome inside
    # maybe_extract_skill (Auto-extracted / dropped / failed).
    logger.debug(
        "[skill-extract] gate: extract_skills=%s auto_skills=%s incognito=%s "
        "compare=%s rounds=%d tools=%d skills_manager=%s",
        extract_skills, auto_skills_enabled, incognito, compare_mode,
        agent_rounds, agent_tool_calls, "set" if skills_manager else "MISSING",
    )
    if (
        extract_skills
        and allow_background_extraction
        and auto_skills_enabled
        and not incognito
        and not no_memory
        and not compare_mode
        and history_source_coverage
        and (agent_rounds >= 2 or agent_tool_calls >= 2)
    ):
        if skills_manager is None:
            logger.warning(
                "[skill-extract] gate PASSED but skills_manager is None — "
                "extraction skipped. (Bug: caller didn't pass skills_manager.)"
            )
        else:
            from services.memory.skill_extractor import maybe_extract_skill
            logger.debug("[skill-extract] dispatching extractor via managed utility route")
            _extraction_jobs.append(("skill", maybe_extract_skill(
                sess, skills_manager,
                None, None, None,
                agent_rounds, agent_tool_calls,
                owner=owner,
                root_operation_id=root_operation_id,
            )))

    if (extract_skills and allow_background_extraction and auto_skills_enabled and not incognito
        and not no_memory and not compare_mode and (agent_rounds >= 2 or agent_tool_calls >= 2)
        and not history_source_coverage):
        logger.info("skill derivation unavailable for owner %s: history source coverage unavailable", owner)

    if _extraction_jobs:
        _spawn_bg(
            _run_extraction_jobs_sequentially(session_id, _extraction_jobs),
            owner=owner,
        )

    # Token accumulation
    if last_metrics:
        accumulate_token_usage(session_id, last_metrics)

    # Webhook
    if webhook_manager and not compare_mode:
        webhook_manager.fire_and_forget("chat.completed", {
            "session_id": session_id, "model": sess.model,
            "user_message": message, "response": full_response[:2000],
        })

    # Auto-name
    if needs_auto_name(sess.name):
        _spawn_bg(auto_name_session(session_manager, sess), owner=owner)
