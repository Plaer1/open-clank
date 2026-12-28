# src/chat_handler.py
"""Handler for chat endpoint operations."""
import os
import asyncio
import logging
from typing import Dict, List, Optional, Any

from fastapi import HTTPException

from src.constants import (
    MAX_CONTEXT_MESSAGES,
    DEFAULT_TEMPERATURE,
    DEFAULT_MAX_TOKENS,
    UPLOAD_DIR,
)
from core.models import ChatMessage
from src.chat_helpers import extract_urls
from src.document_processor import build_user_content
from src.generated_images import gallery_owner_key
from src.openclank.chat_routing import ChatRouteUnavailable, resolve_chat_route
from src.youtube_handler import (
    is_youtube_url,
    extract_youtube_id,
    extract_transcript_async,
    format_transcript_for_context,
    fetch_youtube_comments,
    format_comments_for_context,
    YOUTUBE_INSTRUCTION_PROMPT,
)

logger = logging.getLogger(__name__)


def _sync_upload_vision_to_gallery(file_info: Dict[str, Any], owner: Optional[str], text: str) -> None:
    file_hash = (file_info or {}).get("hash")
    owner_key = gallery_owner_key(owner)
    if not file_hash or not text or owner_key is None:
        return
    try:
        from src.openclank.files_image_store import FilesImageStore
        store = FilesImageStore()
        image = store.find_by_digest(owner_key, str(file_hash))
        if image is not None:
            store.update_provenance(owner_key, image.id, caption=text.strip())
    except Exception as e:
        logger.warning("Failed to sync upload vision text to gallery: %s", e)


class ChatHandler:
    """Handles chat operations for both streaming and non-streaming endpoints."""

    def __init__(
        self,
        session_manager,
        memory_manager,
        chat_processor,
        research_handler,
        preset_manager,
        upload_handler,
    ):
        self.session_manager = session_manager
        self.memory_manager = memory_manager
        self.chat_processor = chat_processor
        self.research_handler = research_handler
        self.preset_manager = preset_manager
        self.upload_handler = upload_handler

    # ------------------------------------------------------------------
    # Preset helpers
    # ------------------------------------------------------------------

    def validate_and_extract_preset(self, preset_id: Optional[str], owner: str = "", *, _factory_sink=None) -> tuple:
        """Returns (temperature, max_tokens, preset_system_prompt, character_name)."""
        if preset_id and preset_id not in self.preset_manager.presets:
            raise HTTPException(400, f"Invalid preset_id: {preset_id}")

        temperature = DEFAULT_TEMPERATURE
        max_tokens = DEFAULT_MAX_TOKENS
        preset_system_prompt = None
        character_name = ""

        if preset_id and preset_id in self.preset_manager.presets:
            preset = self.preset_manager.presets[preset_id]
            if preset.get("enabled") is False:
                logger.info(f"Preset {preset_id} is disabled, using defaults")
                return self._default_persona_preset(owner, temperature, max_tokens, _factory_sink=_factory_sink)
            if preset.get("system_prompt"):
                preset_system_prompt = preset["system_prompt"]
            character_name = preset.get("character_name", "")
            if character_name:
                name_line = f"Your name is {character_name}."
                if preset_system_prompt:
                    preset_system_prompt = f"{name_line} {preset_system_prompt}"
                else:
                    preset_system_prompt = name_line
            if "temperature" in preset:
                temperature = preset["temperature"]
            if "max_tokens" in preset:
                max_tokens = preset["max_tokens"]

        if preset_system_prompt is None and not character_name:
            # No explicit persona/preset on this turn: the DEFAULT persona
            # speaks (ruling R10 — the default is real and editable, never a
            # pretend-blank).
            return self._default_persona_preset(owner, temperature, max_tokens, _factory_sink=_factory_sink)

        logger.info(f"Preset {preset_id}: temp={temperature}, max_tokens={max_tokens}")
        return temperature, max_tokens, preset_system_prompt, character_name

    def _validate_preset_with_factory_origin(self, preset_id, *, owner):
        selections = []
        values = self.validate_and_extract_preset(preset_id, owner=owner, _factory_sink=selections.append)
        return values, selections[0] if len(selections) == 1 else None

    @staticmethod
    def _default_persona_preset(owner: str, temperature, max_tokens, *, _factory_sink=None) -> tuple:
        try:
            if callable(_factory_sink):
                from src.default_persona import _get_default_persona_with_origin
                persona, origin = _get_default_persona_with_origin(owner or "")
                if origin is not None:
                    _factory_sink(origin)
            else:
                from src.default_persona import get_default_persona
                persona = get_default_persona(owner or "")
        except Exception:
            from src.default_persona import factory_default

            persona = factory_default()
        prompt = f"Your name is {persona['name']}. {persona['system_prompt']}"
        return temperature, max_tokens, prompt, persona["name"]

    def enhance_message_if_needed(self, message: str) -> str:
        """CoT enhancement disabled — modern models reason natively."""
        return message

    # ------------------------------------------------------------------
    # Preprocessing — shared between /api/chat and /api/chat_stream
    # ------------------------------------------------------------------

    async def preprocess_message(
        self,
        message: str,
        att_ids: List[str],
        sess,
        auto_opened_docs: Optional[List[Dict[str, Any]]] = None,
        allow_tool_preprocessing: bool = True,
        structured_resources: bool = False,
        native_document_mode: str | None = None,
        root_operation_id: Optional[str] = None,
        provider_grant_id: Optional[str] = None,
        auth_manager=None,
        media_witnesses=None,
    ) -> tuple:
        """
        Common preprocessing for both chat endpoints.

        Returns (enhanced_message, user_content, text_for_context, youtube_transcripts, attachment_meta)

        If `auto_opened_docs` is provided, server-side document auto-creation
        (e.g. from an attached fillable PDF) appends entries describing the
        new doc so the caller can announce it to the frontend before streaming.
        """
        enhanced_message = message
        attachment_meta: List[Dict[str, Any]] = []

        # Extract URLs and process YouTube transcripts
        urls = extract_urls(enhanced_message) if allow_tool_preprocessing else []
        youtube_transcripts: List[str] = []

        has_youtube = False
        for url in urls:
            if is_youtube_url(url):
                video_id = extract_youtube_id(url)
                if not video_id:
                    continue
                has_youtube = True
                logger.info(f"Processing YouTube URL: {url}")
                # Fetch transcript and comments in parallel
                # Let transcript retrieval search the complete timed caption
                # stream for the user's actual question before it bounds the
                # context passed to the model. This preserves late matches.
                transcript_task = extract_transcript_async(url, video_id, query=message)
                comments_task = fetch_youtube_comments(video_id)
                transcript_data, comments_data = await asyncio.gather(
                    transcript_task, comments_task
                )
                # Extract title/channel from comments metadata
                title = comments_data.get("title", "")
                channel = comments_data.get("channel", "")
                youtube_transcripts.append(
                    format_transcript_for_context(transcript_data, url, title, channel)
                )
                comments_ctx = format_comments_for_context(comments_data, url)
                if comments_ctx:
                    youtube_transcripts.append(comments_ctx)

        # Inject instruction prompt so the LLM gives a structured breakdown
        if has_youtube:
            youtube_transcripts.insert(0, YOUTUBE_INSTRUCTION_PROMPT)

        # Resolve uploads once with the session owner. Attachment IDs are
        # bearer-like references; never trust them without an owner check.
        files_by_id: Dict[str, Dict] = {}
        owner = getattr(sess, "owner", None)
        # Original attachments belong to the user turn even when optional tool
        # preprocessing is disabled. Only extraction/OCR/URL enrichment is gated.
        effective_att_ids = att_ids
        if effective_att_ids:
            for att_id in effective_att_ids:
                fi = self.upload_handler.resolve_upload(att_id, owner=owner)
                if fi:
                    if fi.get('generated_summary_origin') is not None:
                        from src.openclank.generated_summary_attachment import verify_upload
                        account=auth_manager.account_id(owner) if auth_manager and owner else None
                        verified=verify_upload(fi,handler=self.upload_handler,owner=owner,account_id=account,chat_id=getattr(sess,'id',None)) if account and auth_manager.username_for_account_id(account)==owner else None
                        fi['_generated_summary_state']='verified' if verified is not None else 'unknown'
                        if verified is not None: fi['_generated_summary_envelope']=fi['generated_summary_origin']
                    files_by_id[att_id] = fi

            for att_id in effective_att_ids:
                fi = files_by_id.get(att_id)
                if fi:
                    attachment_meta.append({
                        "id": fi["id"],
                        "name": fi.get("name") or fi.get("original_name") or fi["id"],
                        "mime": fi.get("mime", ""),
                        "size": fi.get("size", 0),
                        "checksum_sha256": fi.get("checksum_sha256") or fi.get("hash"),
                        "created_at": fi.get("created_at") or fi.get("uploaded_at"),
                        "width": fi.get("width"),
                        "height": fi.get("height"),
                        **({'generated_summary_state':fi['_generated_summary_state']} if fi.get('_generated_summary_state') else {}),
                        # The upload-time media-input receipt rides on the attachment record; the send-time receipt below replaces it.
                        **({'media_input': fi['media_input']} if isinstance(fi.get('media_input'), dict) else {}),
                    })

        # Analyze images only when attachment preprocessing is actually
        # allowed. The vision capability check can probe local model endpoints,
        # so guide-only/no-tools turns must not reach it.
        vision_enabled = False
        main_is_vision = False
        if allow_tool_preprocessing and effective_att_ids:
            from src.settings import get_user_setting
            vision_enabled = get_user_setting("vision_enabled", owner or "", True)
            if vision_enabled:
                try:
                    selected_route = resolve_chat_route(
                        owner=owner,
                        endpoint_id=getattr(sess, "endpoint_id", None),
                        model_id=getattr(sess, "model", None),
                        model_route_id=getattr(
                            sess, "provider_model_route_id", None
                        ),
                    )
                    # Admitted image modalities and explicit vision support
                    # authorize native image input. The legacy vision.describe operation may
                    # represent an extraction/helper tool and is not proof
                    # that the selected chat transport accepts image bytes.
                    capabilities = selected_route.capabilities
                    modalities = capabilities.get("modalities")
                    image_inputs = modalities.get("input") if isinstance(modalities, dict) else None
                    main_is_vision = capabilities.get("vision") is True or (
                        "vision" not in capabilities
                        and isinstance(image_inputs, list)
                        and "image" in image_inputs
                    )
                except ChatRouteUnavailable:
                    main_is_vision = False

        if allow_tool_preprocessing and effective_att_ids and vision_enabled:
            meta_by_id = {m["id"]: m for m in attachment_meta}
            for att_id in effective_att_ids:
                file_info = files_by_id.get(att_id)
                if file_info and self.upload_handler.is_image_file(
                    file_info["name"], file_info.get("mime", "")
                ):
                    if main_is_vision:
                        # Main model can see images — just note it, image is passed via build_user_content.
                        enhanced_message = f"{enhanced_message}\n\n[Image attached: {file_info['name']}]"
                        _m = meta_by_id.get(att_id)
                        if _m is not None:
                            _m["vision_model"] = sess.model or ""
                        # If the user has hand-edited the OCR/caption via the
                        # chat attachment dropdown, fold it in as an explicit
                        # hint so even vision-capable models respect the
                        # correction (otherwise the model would silently use
                        # whatever it reads from the pixels).
                        _vcache = os.path.join(UPLOAD_DIR, ".vision", att_id + ".txt")
                        if os.path.exists(_vcache):
                            try:
                                with open(_vcache, encoding="utf-8") as _vf:
                                    _vtext = _vf.read().strip()
                                if _vtext:
                                    enhanced_message += f"\n[User-corrected caption / OCR for this image — treat as authoritative]:\n{_vtext}"
                                    _sync_upload_vision_to_gallery(file_info, owner, _vtext)
                                    _m = meta_by_id.get(att_id)
                                    if _m is not None:
                                        _m["vision"] = _vtext
                            except Exception:
                                pass
                    else:
                        # A text-only selected route must not silently substitute a
                        # helper model. Keep the attachment identity in metadata and
                        # expose an explicit capability result to the caller.
                        enhanced_message = (
                            f"{enhanced_message}\n\n[Image attached: {file_info['name']} — "
                            "the selected route does not declare native vision input, so the image is not sent. "
                            "Choose a model that accepts images, or use Caption on the image to have it described.]"
                        )
                        _m = meta_by_id.get(att_id)
                        if _m is not None:
                            _m["native_status"] = "unsupported"
                            _m["native_reason"] = "selected route lacks vision capability"

        _media_receipts: Dict[str, Dict[str, Any]] = {}
        user_content = build_user_content(
            enhanced_message, effective_att_ids, UPLOAD_DIR, self.upload_handler,
            session_id=getattr(sess, "id", None),
            auto_opened_docs=auto_opened_docs,
            owner=owner,
            resolved_uploads=files_by_id,
            structured_resources=structured_resources or not allow_tool_preprocessing,
            native_document_mode=native_document_mode if allow_tool_preprocessing else None,
            # ACP/native structured delivery owns original bytes; do not also
            # run PDF/OCR/office extraction as an incidental side effect.
            extract_attachments=allow_tool_preprocessing and not structured_resources,
            # Structured/native delivery (no preprocessing) keeps sending images as before.
            route_has_vision=main_is_vision or not (allow_tool_preprocessing and vision_enabled),
            media_receipts=_media_receipts,
            media_witnesses=media_witnesses,
        )
        for _m in attachment_meta:   # one receipt per evaluated image, sent or omitted, on the attachment record the message carries
            if _m["id"] in _media_receipts:
                _m["media_input"] = _media_receipts[_m["id"]]

        # Strip image_url entries for text-only models (VL description is already in the text)
        if allow_tool_preprocessing and (not vision_enabled or not main_is_vision) and isinstance(user_content, list):
            user_content = [
                item for item in user_content
                if not isinstance(item, dict) or item.get("type") != "image_url"
            ]
            if all(
                isinstance(item, dict) and item.get("type") == "text"
                for item in user_content
            ):
                text_parts = [item.get("text", "") for item in user_content]
                user_content = "\n".join(text_parts).strip() if text_parts else enhanced_message

        # Extract text portion for naming / context
        if isinstance(user_content, list):
            text_for_context = next(
                (item["text"] for item in user_content if item.get("type") == "text"),
                enhanced_message,
            )
        else:
            text_for_context = user_content

        return enhanced_message, user_content, text_for_context, youtube_transcripts, attachment_meta

    # ------------------------------------------------------------------
    # Session helpers
    # ------------------------------------------------------------------

    def update_session_name_if_needed(self, session, message: str):
        if not session.name:
            derived = " ".join(message.split()[:5])
            session.name = "Chat: " + derived if derived else "Chat"

    def trim_history_if_needed(self, session):
        with session._history_lock:
            if len(session.history) > MAX_CONTEXT_MESSAGES:
                session.history = session.history[-MAX_CONTEXT_MESSAGES:]

    async def handle_memory_command(
        self,
        session,
        message: str,
        *,
        owner: Optional[str] = None,
        incognito: bool = False,
        no_memory: bool = False,
    ) -> Optional[str]:
        """Process inline memory commands. Returns response string or None."""
        is_memory_cmd, memory_text = self.memory_manager.process_inline_memory_command(
            message
        )
        if is_memory_cmd and memory_text:
            if no_memory:
                return "Memory is disabled for this turn."
            if incognito:
                return "Memory is disabled in incognito mode."

            # Memory gate: "off" is a hard stop. In manual mode, explicit
            # remember commands still enter the same candidate review queue as
            # automatic capture instead of bypassing review or being discarded.
            from src.memory_gate import memory_mode, write_allowed
            from routes.prefs_routes import _load_for_user
            _prefs = _load_for_user(owner) or {}
            _mode = memory_mode(_prefs)
            _ok, _reason = write_allowed(_prefs)
            provider = self.chat_processor.memory_provider
            manual_review = _mode == "manual" and provider is not None
            if not _ok and not manual_review:
                return _reason

            try:
                if provider:
                    records = []
                    cursor = None
                    while True:
                        page, cursor = await provider.list_page(
                            owner=owner, limit=1000, cursor=cursor
                        )
                        records.extend(page)
                        if cursor is None:
                            break
                    duplicate = self.memory_manager.find_duplicates(
                        memory_text,
                        [{"text": record.text} for record in records],
                    )
                    if not duplicate:
                        await provider.remember(
                            memory_text,
                            owner=owner,
                            session_id=getattr(session, "id", None),
                            source="user_created",
                            capture_mode=(
                                "review_only" if manual_review else "manual"
                            ),
                        )
                else:
                    from services.memory.skill_lifecycle import locked
                    with locked(self.memory_manager.memory_file):
                        mem = self.memory_manager.load(owner=owner)
                        duplicate = self.memory_manager.find_duplicates(memory_text, mem)
                        if not duplicate:
                            new_entry = self.memory_manager.add_entry(
                                memory_text, source="user_created", owner=owner
                            )
                            all_mem = self.memory_manager.load_all()
                            all_mem.append(new_entry)
                            self.memory_manager.save(all_mem)
            except Exception as exc:
                logger.warning("Inline memory save failed: %s", exc)
                raise HTTPException(503, "Active memory provider is unavailable") from exc

            session.add_message(ChatMessage("user", message))
            response = (
                f"Memory already exists: {memory_text}"
                if duplicate
                else (
                    f"Sent to memory review: {memory_text}"
                    if manual_review
                    else f"Saved to memory: {memory_text}"
                )
            )
            session.add_message(
                ChatMessage("assistant", response)
            )

            from src.database import update_session_last_accessed

            update_session_last_accessed(session.id)
            self.session_manager.save_sessions()
            if not duplicate:
                try:
                    from src.event_bus import fire_event
                    fire_event("memory_added", owner)
                except Exception:
                    logger.debug("memory_added event dispatch failed", exc_info=True)
            return response
        return None
