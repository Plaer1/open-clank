"""Backup routes — export/import user data (memories, presets, settings, skills, preferences)."""

import json
import hashlib
import logging
import os
import re
from datetime import datetime

from fastapi import APIRouter, HTTPException, Request, Response
from core.middleware import require_admin
from src.auth_helpers import get_current_user
from src.settings import load_settings, save_settings, load_features, save_features

logger = logging.getLogger(__name__)

_SECRET_EXPORT_KEY = re.compile(
    r"(?:^|_)(?:password|passwd|secret|credential|credentials|api_key|private_key|access_key|token)(?:$|_)",
    re.IGNORECASE,
)


def _sanitize_export(value, removed: list[str], path: str = ""):
    if isinstance(value, dict):
        clean = {}
        for key, item in value.items():
            key_text = str(key)
            key_path = f"{path}.{key_text}" if path else key_text
            if _SECRET_EXPORT_KEY.search(key_text) or (
                key_text.lower().endswith("_key") and isinstance(item, str)
            ):
                removed.append(key_path)
                continue
            clean[key] = _sanitize_export(item, removed, key_path)
        return clean
    if isinstance(value, list):
        return [_sanitize_export(item, removed, f"{path}[]") for item in value]
    return value


_PRESET_LISTS = ("user_templates", "group_presets")


def _validate_preset_restore(presets, user):
    if not isinstance(presets, dict):
        raise HTTPException(400, "The presets section of this backup must be a JSON object.")
    for key in _PRESET_LISTS:
        if key not in presets:
            continue
        if not isinstance(presets[key], list):
            raise HTTPException(400, "The backup must list user templates in an array." if key == "user_templates"
                                    else "The backup must list group presets in an array.")
        for item in presets[key]:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"].strip():
                raise HTTPException(400, "Each user template in the backup needs a text ID." if key == "user_templates"
                                        else "Each group preset in the backup needs a text ID.")

    if "default_personas" in presets:
        personas = presets["default_personas"]
        if not isinstance(personas, dict):
            raise HTTPException(400, "The default personas section of this backup must be a JSON object.")
        if user and user in personas:
            persona = personas[user]
            if not isinstance(persona, dict) or not all(isinstance(persona.get(field), str)
                                                        for field in ("name", "system_prompt")):
                raise HTTPException(400, "The default persona needs a name and a system prompt.")


def _merge_preset_list(saved, incoming):
    # Keep unidentifiable legacy entries. Duplicate IDs keep the first position
    # and the last value, including on repeated restores.
    merged, positions = [], {}
    for collection in (saved if isinstance(saved, list) else [], incoming):
        for item in collection:
            item_id = item.get("id") if isinstance(item, dict) else None
            if isinstance(item_id, str) and item_id.strip():
                if item_id in positions:
                    merged[positions[item_id]] = item
                    continue
                positions[item_id] = len(merged)
            merged.append(item)
    return merged


def setup_backup_routes(memory_manager, preset_manager, skills_manager, memory_provider=None) -> APIRouter:
    router = APIRouter(tags=["backup"])

    @router.get("/api/export")
    async def export_data(request: Request):
        """Export settings plus the owner's curated memories as JSON.

        Raw turns, pending/rejected candidates, quarantine, and independent
        graph overlays are engine data and are not represented by this
        portable account export.
        """
        require_admin(request)
        user = get_current_user(request)
        from src.memory_scope import memory_owner as resolve_memory_owner

        memory_owner = resolve_memory_owner(
            user
            or os.environ.get("OPEN_CLANK_MEMORY_OWNER")
        )

        # Memories (filtered by owner when auth is enabled)
        memories = []
        cursor = None
        while True:
            page, cursor = await memory_provider.list_page(
                owner=memory_owner, limit=1000, cursor=cursor
            )
            memories.extend({
                "id": record.id,
                "text": record.text,
                "category": record.category,
                "source": record.source,
                "source_type": record.source_type,
                "owner": record.owner,
                "session_id": record.session_id,
                "pinned": record.pinned,
                "metadata": record.metadata,
                "created_at": record.created_at,
                "updated_at": record.updated_at,
            } for record in page)
            if cursor is None:
                break
        memory_authority = getattr(memory_provider, "provider_id", "unknown")

        # Templates and groups are shared, but default personas are per account.
        presets = preset_manager.get_all()
        personas = presets.pop("default_personas", None)
        if user and isinstance(personas, dict) and user in personas:
            presets["default_personas"] = {user: personas[user]}

        # Skills (filtered by owner when auth is enabled)
        skills = skills_manager.load(owner=user)

        # Settings
        settings = load_settings()

        # Feature flags
        features = load_features()

        # User preferences
        from routes.prefs_routes import _LOGIN_THEME_KEY, _load_for_user
        preferences = _load_for_user(user)
        preferences.pop(_LOGIN_THEME_KEY, None)

        removed_secret_fields = []
        memories = _sanitize_export(memories, removed_secret_fields, "memories")
        presets = _sanitize_export(presets, removed_secret_fields, "presets")
        skills = _sanitize_export(skills, removed_secret_fields, "skills")
        settings = _sanitize_export(settings, removed_secret_fields, "settings")
        features = _sanitize_export(features, removed_secret_fields, "features")
        preferences = _sanitize_export(preferences, removed_secret_fields, "preferences")

        # S29: account-wide achievement ledger (lifetime awards, receipts,
        # predicate state, backfill cursors). Keyed by immutable account id.
        achievement_ledger = {"awards": [], "receipts": [], "predicateState": None, "backfillCursors": []}
        try:
            from src.openclank.copal_treehouse_repository import TreeHouseRepository
            from src.constants import DATA_DIR
            th_path = os.environ.get("TREEHOUSE_REPOSITORY_PATH") or os.path.join(str(DATA_DIR), "treehouse.sqlite3")
            th_repo = TreeHouseRepository(th_path)
            auth_manager = getattr(request.app.state, "auth_manager", None)
            account_id = auth_manager.account_id(user) if auth_manager is not None and hasattr(auth_manager, "account_id") else memory_owner
            if account_id:
                achievement_ledger = th_repo.export_achievement_ledger(str(account_id))
        except Exception:
            logger.exception("Failed to export TreeHouse achievement ledger")
        achievement_ledger = _sanitize_export(achievement_ledger, removed_secret_fields, "achievementLedger")

        export_data = {
            "version": 2,
            "exported_at": datetime.now().isoformat(),
            "exported_by": user,
            "memories": memories,
            "manifest": {
                "owner": memory_owner,
                "memory_authority": memory_authority,
                "memory_tiers": ["curated"],
                "memory_graph_included": False,
                "memory_count": len(memories),
                "memory_sha256": hashlib.sha256(
                    json.dumps(memories, sort_keys=True, separators=(",", ":")).encode("utf-8")
                ).hexdigest(),
                "secrets_included": False,
                "excluded_secret_fields": sorted(set(removed_secret_fields)),
            },
            "presets": presets,
            "skills": skills,
            "settings": settings,
            "features": features,
            "preferences": preferences,
            "achievementLedger": achievement_ledger,
        }

        filename = f"open-clank-backup-{datetime.now().strftime('%Y%m%d_%H%M%S')}.json"
        return Response(
            content=json.dumps(export_data, indent=2, ensure_ascii=False),
            media_type="application/json",
            headers={"Content-Disposition": f"attachment; filename={filename}"},
        )

    @router.post("/api/import")
    async def import_data(request: Request):
        """Import user data from a previously exported JSON file. Merges with existing data."""
        require_admin(request)
        user = get_current_user(request)
        from src.memory_scope import memory_owner as resolve_memory_owner

        memory_owner = resolve_memory_owner(
            user
            or os.environ.get("OPEN_CLANK_MEMORY_OWNER")
        )
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, "Invalid JSON")

        if not isinstance(body, dict):
            raise HTTPException(400, "Expected a JSON object")

        if "presets" in body:
            _validate_preset_restore(body["presets"], user)

        manifest = body.get("manifest") if isinstance(body.get("manifest"), dict) else {}
        expected_memory_hash = manifest.get("memory_sha256")
        if expected_memory_hash and isinstance(body.get("memories"), list):
            actual_memory_hash = hashlib.sha256(
                json.dumps(body["memories"], sort_keys=True, separators=(",", ":")).encode("utf-8")
            ).hexdigest()
            if actual_memory_hash != expected_memory_hash:
                raise HTTPException(400, "Backup memory checksum mismatch")

        imported = []
        # Imported annotations remain unverified assertions, never current scores.
        if "chat_ratings" in body:
            from src.auth_helpers import require_user, is_internal_tool_identity
            from src.openclank.chat_ratings import import_historical, RatingUnavailable, RatingConflict
            from core.database import SessionLocal
            from sqlalchemy import text
            import asyncio
            rating_user = require_user(request)
            auth = getattr(request.app.state, "auth_manager", None)
            barrier = getattr(request.app.state, "account_request_barrier", None)
            account = auth.account_id(rating_user) if auth and not is_internal_tool_identity(rating_user) else None
            if not account or auth.username_for_account_id(account) != rating_user or barrier is None:
                raise HTTPException(503, "Rating import unavailable")
            def import_ratings():
                if auth.account_id(rating_user) != account or auth.username_for_account_id(account) != rating_user:
                    raise RatingUnavailable("Rating import unavailable")
                db = SessionLocal()
                try:
                    db.execute(text("BEGIN IMMEDIATE"))
                    count = import_historical(db, account=account, bundle=body["chat_ratings"])
                    if auth.account_id(rating_user) != account or auth.username_for_account_id(account) != rating_user:
                        raise RatingUnavailable("Rating import unavailable")
                    db.commit()
                    return count
                except BaseException:
                    db.rollback()
                    raise
                finally:
                    db.close()
            try:
                async with barrier.admitted(rating_user):
                    task = asyncio.create_task(asyncio.to_thread(import_ratings))
                    try:
                        count = await asyncio.shield(task)
                    except asyncio.CancelledError:
                        while not task.done():
                            try:
                                await asyncio.shield(task)
                            except asyncio.CancelledError:
                                continue
                        raise
            except RatingConflict as exc:
                raise HTTPException(409, "Rating import conflict") from exc
            except RatingUnavailable as exc:
                raise HTTPException(503, "Rating import unavailable") from exc
            imported.append(f"{count['imported']} historical unverified ratings")

        # ── Memories ──
        if "memories" in body and isinstance(body["memories"], list):
            existing = []
            cursor = None
            while True:
                page, cursor = await memory_provider.list_page(
                    owner=memory_owner, limit=1000, cursor=cursor
                )
                existing.extend(page)
                if cursor is None:
                    break
            existing_texts = {record.text.strip().lower() for record in existing}
            added = 0
            for mem in body["memories"]:
                if not isinstance(mem, dict) or not str(mem.get("text") or "").strip():
                    continue
                text = str(mem["text"]).strip()
                if text.lower() in existing_texts:
                    continue
                metadata = dict(mem.get("metadata") or {})
                metadata["restored_from_backup"] = True
                metadata["original_created_at"] = mem.get("created_at")
                record = await memory_provider.remember(
                    text,
                    owner=memory_owner,
                    session_id=mem.get("session_id"),
                    category=mem.get("category") or "fact",
                    source=mem.get("source") or "backup_restore",
                    source_type=mem.get("source_type"),
                    metadata=metadata,
                )
                if mem.get("pinned"):
                    await memory_provider.pin(record.id, True, owner=memory_owner)
                existing_texts.add(text.lower())
                added += 1
            imported.append(f"{added} memories")

        # ── Skills ──
        if "skills" in body and isinstance(body["skills"], list):
            existing = skills_manager.load_all()
            # Dedup against THIS user's own skills only. Using every tenant's
            # rows (load_all) meant a skill whose id/name/title matched any
            # other user's was silently skipped, so the importing user lost
            # their own data — same cross-tenant bug fixed for memories above.
            # The full store is still saved back below.
            own = [s for s in existing if s.get("owner") == user]
            existing_names = {s.get("name") for s in own if s.get("name")}
            existing_ids = {s.get("id") for s in own if s.get("id")}
            existing_titles = {
                (s.get("title") or s.get("description") or "").strip().lower()
                for s in own
            }
            added = 0
            for skill in body["skills"]:
                if not isinstance(skill, dict):
                    continue
                title = (
                    skill.get("title") or skill.get("description")
                    or skill.get("name") or ""
                ).strip()
                if not title:
                    continue
                sid = skill.get("id") or skill.get("name")
                if sid and sid in existing_ids:
                    continue
                nm = skill.get("name")
                if nm and nm in existing_names:
                    continue
                if title.lower() in existing_titles:
                    continue
                # Skills live on disk as SKILL.md files; the old JSON-era
                # skills_manager.save() no longer exists. Write each new skill
                # via add_skill (source="user" skips auto-dedup — this is an
                # explicit backup restore).
                result = skills_manager.add_skill(
                    title=title,
                    name=skill.get("name"),
                    description=skill.get("description"),
                    problem=skill.get("problem", ""),
                    solution=skill.get("solution", ""),
                    steps=skill.get("steps"),
                    tags=skill.get("tags"),
                    source="user",
                    teacher_model=skill.get("teacher_model"),
                    confidence=skill.get("confidence", 0.8),
                    owner=user,
                    category=skill.get("category", "general"),
                    when_to_use=skill.get("when_to_use"),
                    procedure=skill.get("procedure"),
                    pitfalls=skill.get("pitfalls"),
                    verification=skill.get("verification"),
                    platforms=skill.get("platforms"),
                    requires_toolsets=skill.get("requires_toolsets"),
                    fallback_for_toolsets=skill.get("fallback_for_toolsets"),
                    status="draft",
                    version=skill.get("version", "1.0.0"),
                )
                if result.get("_deduped"):
                    continue
                if result.get("name"):
                    existing_names.add(result["name"])
                if result.get("id"):
                    existing_ids.add(result["id"])
                existing_titles.add(title.lower())
                added += 1
            imported.append(f"{added} skills")

        # ── Presets ──
        if "presets" in body:
            current = preset_manager.get_all()
            for key, value in body["presets"].items():
                if key == "default_personas":
                    continue
                if key in _PRESET_LISTS:
                    current[key] = _merge_preset_list(current.get(key), value)
                elif isinstance(value, (dict, list)):
                    current[key] = value
            if not preset_manager.save(current):
                raise HTTPException(500, "Could not save the restored presets.")
            personas = body["presets"].get("default_personas", {})
            if user and user in personas:
                from src.default_persona import set_default_persona
                persona = personas[user]
                set_default_persona(user, name=persona["name"], system_prompt=persona["system_prompt"],
                                    preset_manager=preset_manager)
            imported.append("presets")

        # ── Settings ──
        if "settings" in body and isinstance(body["settings"], dict):
            current = load_settings()
            current.update(body["settings"])
            save_settings(current, allow_memory_graph='memory_graph' in body['settings'])
            imported.append("settings")

        # ── Features ──
        if "features" in body and isinstance(body["features"], dict):
            current = load_features()
            current.update(body["features"])
            save_features(current)
            imported.append("features")

        # ── Preferences ──
        if "preferences" in body and isinstance(body["preferences"], dict):
            from routes.prefs_routes import _update_for_user
            _update_for_user(user, body["preferences"])
            imported.append("preferences")

        # ── S29 achievement ledger ──
        if "achievementLedger" in body and isinstance(body["achievementLedger"], dict):
            try:
                from src.openclank.copal_treehouse_repository import TreeHouseRepository
                from src.constants import DATA_DIR
                th_path = os.environ.get("TREEHOUSE_REPOSITORY_PATH") or os.path.join(str(DATA_DIR), "treehouse.sqlite3")
                th_repo = TreeHouseRepository(th_path)
                auth_manager = getattr(request.app.state, "auth_manager", None)
                account_id = auth_manager.account_id(user) if auth_manager is not None and hasattr(auth_manager, "account_id") else memory_owner
                if account_id:
                    counts = th_repo.restore_achievement_ledger(str(account_id), body["achievementLedger"])
                    imported.append(f"achievementLedger (+{counts.get('awards', 0)} awards)")
            except Exception:
                logger.exception("Failed to restore TreeHouse achievement ledger")

        if not imported:
            return {"ok": False, "message": "No recognized data found in the file"}

        return {"ok": True, "imported": imported, "message": f"Imported: {', '.join(imported)}"}

    return router
