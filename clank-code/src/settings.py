# src/settings.py
"""Centralized settings and features management.

Single source of truth for reading/writing data/settings.json and data/features.json.
All modules should import from here instead of accessing files directly.
"""

import json
import time
import logging
from contextlib import contextmanager
from threading import RLock
from typing import Any

from src.constants import SETTINGS_FILE, FEATURES_FILE
from src.openclank.code_index_settings import MANAGED_DEFAULTS, upgrade_unsaved_defaults

logger = logging.getLogger(__name__)
SETTINGS_LOCK = RLock()

# Tiny TTL cache for settings/features. get_setting() is called on hot paths
# (every chat, every preprocess); without this it re-parses the JSON each call.
# Picks up edits within _CACHE_TTL seconds, which is fine for human-edited config.
_CACHE_TTL = 2.0
_settings_cache: tuple[float, dict] | None = None
_features_cache: tuple[float, dict] | None = None

def _invalidate_caches():
    global _settings_cache, _features_cache
    _settings_cache = None
    _features_cache = None

# ── Default values ──

DEFAULT_SETTINGS = {
    **MANAGED_DEFAULTS,
    "code_index_settings_revision": 0,  # internal monotonic revision, not client writable
    "agent_settings": {"compaction": {"auto": True, "prune": True, "tail_turns": 2, "preserve_recent_tokens": None, "reserved": 20000, "max_context": None}, "checkpoint": {"reserved": 13000, "max_writer_failures": 3, "fork": False, "push_caps": {}}, "dream": {"auto": False, "interval_days": 7}, "distill": {"auto": False, "interval_days": 30}},
    # Agent email safety: when True, the MCP send_email / reply_to_email
    # tools don't SMTP directly. They stage the composed message into the
    # scheduled_emails table with status='agent_draft' and return a
    # pending_id + the rendered email so the user can review and approve
    # (or cancel) before it actually goes out. Default ON because models
    # have been observed inventing signatures and sending to real
    # recipients without confirmation.
    "agent_email_confirm": True,
    "image_gen_enabled": False,
    "image_model": "",
    "image_quality": "medium",
    "vision_model": "",
    "vision_enabled": True,
    # Desktop capture is a separate owner-scoped opt-in and is never model-controlled.
    "desktop_capture_enabled": False,
    # Real-desktop input is a second, separate opt-in; it does not depend on desktop_capture_enabled.
    "desktop_control_enabled": False,
    # Reading an application window's accessibility tree (names, roles, values) is a third, separate opt-in, Off by default.
    "desktop_accessibility_enabled": False,
    # Plain-text actions-only log of what the agent did in a control session (M2-P05): Off by default, nothing is written while Off.
    "desktop_action_log_enabled": False,
    # Independent opt-in: offering a bounded recording never starts one by itself.
    "desktop_control_recording_enabled": False,
    # More than one agent may control or read the same app at once; Off: a second agent is refused while another holds the app (C9 row 24).
    "desktop_multi_agent_same_app_enabled": False,
    # Chat channels (Telegram, Matrix): global switch, Off by default; each channel also has its own switch and secrets.
    "channels_enabled": False,
    # Ordered fallback chain for the Vision model (image analysis, OCR, tagging).
    "vision_model_fallbacks": [],
    # Public base URL used to build clickable deep-links in outgoing alerts
    # (e.g., urgency alert email). Example: "https://chat.example.com"
    "app_public_url": "",
    "tts_enabled": True,
    "tts_provider": "disabled",
    "tts_model": "tts-1",
    "tts_voice": "alloy",
    "tts_speed": "1",
    "stt_enabled": False,
    "stt_provider": "disabled",
    "stt_model": "base",
    "stt_language": "",
    "search_provider": "searxng",
    # Default fallback chain — when the primary provider fails or
    # rate-limits, we try DuckDuckGo next. Free, no API key required, so
    # safe to ship on by default for every user.
    "search_fallback_chain": ["duckduckgo"],
    "search_url": "",
    "search_result_count": 5,
    # SafeSearch level applied to every provider that exposes one.
    # "strict"   — apply the provider's strongest filtering level (default;
    #              keeps unrelated low-quality/spam recommendations out)
    # "moderate" — provider-default filtering behavior
    # "off"      — disable filtering entirely (advanced users only)
    #
    # Providers that honor this setting (translated to each provider's native
    # param in src/search/providers.py:_safesearch_for):
    #     SearXNG       safesearch=0/1/2 (JSON API, HTML scrape, news fallback)
    #     Brave Search  safesearch=off/moderate/strict
    #     DuckDuckGo    safesearch=off/moderate/on (library + HTML kp param)
    #     Google PSE    safe=active (omitted for "off"; PSE has no middle tier)
    #     Serper.dev    safe=active (omitted for "off"; proxies Google's `safe`)
    # Providers NOT touched: Tavily (no SafeSearch knob; filters at index time)
    # and any custom backend reached via search_url — they keep whatever the
    # backend itself decides, so operators stay in control of self-hosted /
    # niche search instances.
    "search_safesearch": "strict",
    "brave_api_key": "",
    "kagi_api_key": "",
    "google_pse_key": "",
    "google_pse_cx": "",
    "tavily_api_key": "",
    "serper_api_key": "",
    "research_endpoint_id": "",
    "research_model": "",
    "research_search_provider": "",
    "research_max_tokens": 16384,
    "research_extraction_timeout_seconds": 90,
    # Lightweight planning/query LLM calls happen before any search starts.
    # Keep them separately tunable so slow local backends are not capped by
    # the old 30s/60s per-call defaults.
    "research_planning_timeout_seconds": 90,
    "research_query_timeout_seconds": 90,
    "research_extraction_concurrency": 3,
    # Hard wall-clock cap on a single deep-research run. The previous 600s
    # (10 min) default cut off slow local / edge LLMs mid-synthesis; 1800s
    # (30 min) is comfortable for most local setups while still bounding
    # runaway jobs. Set to 0 to disable the cap entirely (unlimited) — only
    # for very long deep-research runs, since a stalled job then runs an
    # unbounded model/API bill. Other values are bounded to [60, 86400].
    # Tune via Settings or by editing data/settings.json.
    "research_run_timeout_seconds": 1800,
    "agent_max_tool_calls": 0,
    "agent_max_rounds": 20,  # per-message agent step cap (clamped 1..200)
    # Soft input-token budget for the agent loop. The DEFAULT value (6000) is the
    # "auto" sentinel: it means "scale the budget to the model's context window"
    # (#1230) — so long-context models aren't capped at 6000. Set ANY OTHER value
    # to enforce an explicit cap (clamped to the window only — hard_max does not
    # apply to explicit budgets, #1230); set 0 to disable soft-trimming. The
    # default is treated as auto because the settings-save path materializes
    # defaults, so a persisted 6000 can't be told apart from a deliberate 6000 —
    # to pin a budget near the default, use a nearby value (e.g. 5999).
    "agent_input_token_budget": 6000,
    # Ceiling on the *auto-derived* input budget; a configurable setting since #1273
    # (the merged #1230 left it a module constant). No effect on an explicit budget
    # — a deliberate value is honoured (#1230). Default matches
    # `src.context_budget.DEFAULT_HARD_MAX`; lower this for
    # cost-paranoid setups, raise it on premium APIs with very large windows you
    # want to actually use (e.g. 900_000 to fill a 1M-context model). See
    # `compute_input_token_budget`.
    "agent_input_token_hard_max": 200_000,
    "agent_stream_timeout_seconds": 300,
    # Extra directory roots that read_file / write_file may access, in
    # addition to the built-in project data/ and system temp dirs. Each
    # entry is an absolute path. Sensitive subpaths (.ssh, .gnupg, shell
    # rc files, SSH key files) are always blocked regardless of roots.
    "tool_path_extra_roots": [],
    "task_endpoint_id": "",
    "task_model": "",
    "default_endpoint_id": "mimo:auto",
    "default_model": "xiaomi/mimo-v2.5-pro",
    # Optional prose style used only for normal document writing/editing.
    # Email replies use email_writing_style instead because greetings,
    # signatures, and mailbox identity rules are medium-specific.
    "document_writing_style": "",
    # Ordered fallback chain for the default chat model. Each entry is
    # {"endpoint_id": "...", "model": "..."}. If the primary model fails
    # before producing output (endpoint offline / errors), the chat
    # dispatch retries the next entry in order.
    "default_model_fallbacks": [],
    # When True, non-admin users inherit global default model/endpoint/fallbacks
    # when they have no personal defaults. When False, users only use their
    # personal defaults (no global fallback). Default is False.
    "share_defaults_with_users": False,
    "utility_endpoint_id": "",
    "utility_model": "",
    # Ordered fallback chain for the Utility model (summarization, naming,
    # tidy actions, etc.).
    "utility_model_fallbacks": [],
    # Dedicated managed route for memory extraction, graph enrichment, and
    # reversible tidy/consolidation work.  Empty means unset; migration may
    # seed it once from the owner's Utility binding, after which the routes
    # are independent.
    "memory_endpoint_id": "",
    "memory_model": "",
    "memory_model_fallbacks": [],
    "teacher_model": "",
    "teacher_enabled": False,
    "teacher_tier2_enabled": False,
    # Skills: minimum self-reported confidence for an auto-written (LLM-authored)
    # DRAFT skill to be injected into the agent prompt. Published skills always
    # qualify. Keeps low-confidence auto-skills out of context until they're
    # vetted/published. 0 disables the gate.
    "skill_autosave_min_confidence": 0.85,
    # Max relevant skills injected into the prompt for one request. The skills
    # library can grow beyond this; cleanup/retirement is an explicit review flow.
    "skill_max_injected": 3,
    # Reminders
    "reminder_channel": "browser",   # "browser" | "email" | "ntfy" | "webhook"
    "reminder_llm_synthesis": False,
    "reminder_llm_persona": "",
    "reminder_ntfy_topic": "Reminders",
    "reminder_email_to": "",
    # Optional account selector for installations with more than one SMTP
    # account. Empty keeps the integration's default-account behavior.
    "reminder_email_account_id": "",
    # Ordered additional delivery targets. Each entry may provide a channel
    # plus the channel-specific fields used by dispatch_reminder.
    "reminder_endpoints": [],
    # Generic outbound webhook channel: pick any saved Integration as the
    # target and supply a JSON payload template. Use {{title}} and {{message}}
    # as placeholders — they are JSON-escaped before substitution, so the
    # rendered string is always valid JSON. Works with Discord, Slack, Teams,
    # ntfy (JSON mode), or any service that accepts a POST with a JSON body.
    "reminder_webhook_integration_id": "",
    "reminder_webhook_payload_template": "",
    # Email triage scanner rules. Running/paused state and schedule live in
    # Tasks via the built-in `check_email_urgency` task.
    "urgent_email_prompt": (
        "Flag as urgent: explicit deadlines, time-sensitive requests, "
        "work-blocking issues, messages from people I report to, or anything "
        "where a delayed reply costs money/trust. Someone waiting outside, "
        "at the door, locked out, or unable to get in is urgent now. "
        "Newsletters, marketing, automated digests, and FYI-only updates are "
        "NOT urgent."
    ),
    # Keyboard shortcuts (action: key combination)
    "keybinds": {
        "search": "ctrl+k",
        "toggle_sidebar": "ctrl+b",
        "new_session": "ctrl+alt+n",
        "star_session": "ctrl+alt+s",
        "delete_session": "ctrl+alt+d",
        "admin_panel": "ctrl+shift+u",
        "cancel": "escape",
    },
}

DEFAULT_FEATURES = {
    "web_search": True,
    "web_fetch": True,
    "deep_research": False,
    "memory": True,
    "document_editor": True,
    "rag": True,
    "sensitive_filter": True,
    "gallery": True,
}


# ── Settings (data/settings.json) ──

def load_settings() -> dict:
    """Load settings merged with defaults. Always returns a complete dict."""
    global _settings_cache
    now = time.monotonic()
    if _settings_cache and (now - _settings_cache[0]) < _CACHE_TTL:
        return _settings_cache[1]
    try:
        with open(SETTINGS_FILE, "r", encoding="utf-8") as f:
            saved = json.load(f)
        if not isinstance(saved, dict):
            raise ValueError("settings must be an object")
        merged = {**DEFAULT_SETTINGS, **upgrade_unsaved_defaults(saved)}
    except (FileNotFoundError, PermissionError, json.JSONDecodeError, ValueError):
        merged = dict(DEFAULT_SETTINGS)
    _settings_cache = (now, merged)
    return merged


def _read_persisted_settings():
    try:
        with open(SETTINGS_FILE, 'r', encoding='utf-8') as stream:
            persisted = json.load(stream)
        return persisted if isinstance(persisted, dict) else {}
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def _write_settings_unlocked(value, persisted, *, policy_token=None):
    from core.atomic_io import atomic_write_json
    from src.openclank.memory_policy_projection import global_settings_fingerprint, policy_coordinator
    coordinator = policy_coordinator()
    if coordinator is not None and global_settings_fingerprint(persisted) != global_settings_fingerprint(value):
        coordinator.validate_global(policy_token, persisted)
    atomic_write_json(SETTINGS_FILE, value, indent=2)
    _invalidate_caches()


def save_settings(settings: dict, *, allow_memory_graph: bool = False):
    """Persist settings with a fenced global memory-policy transition."""
    from src.openclank.code_index_settings import preserve_scheduler_revision
    from src.openclank.memory_policy_projection import exact_json, global_settings_fingerprint, policy_coordinator
    with SETTINGS_LOCK:
        # Existing unrelated callers save whole snapshots. Preserve the latest
        # indexing revision even if one of those snapshots predates an admin
        # save; never silently restore an older native CPU ceiling.
        persisted = _read_persisted_settings()
        value = preserve_scheduler_revision(settings, persisted)
        if not allow_memory_graph:
            if 'memory_graph' in persisted: value['memory_graph'] = persisted['memory_graph']
            else: value.pop('memory_graph', None)
        if exact_json(value) == exact_json(persisted):
            return
        coordinator = policy_coordinator() if global_settings_fingerprint(value) != global_settings_fingerprint(persisted) else None
        if coordinator is None:
            _write_settings_unlocked(value, persisted)
            return
        token = coordinator.active_global_token(persisted)
        if token is not None:
            _write_settings_unlocked(value, persisted, policy_token=token)
            return
    if getattr(SETTINGS_LOCK, '_is_owned', lambda: False)():
        raise ValueError('policy transition requires outer settings lock release')
    token = coordinator.begin_global(persisted)
    try:
        with SETTINGS_LOCK:
            current = _read_persisted_settings()
            if exact_json(current) != exact_json(persisted):
                raise ValueError('settings changed during policy transition')
            _write_settings_unlocked(value, current, policy_token=token)
            after = _read_persisted_settings()
        coordinator.finish_global(token, after)
    finally:
        coordinator.close(token)


@contextmanager
def settings_policy_guard(patch: dict, *, user=None, before_preferences=None, proposed_preferences=None, before_save=None):
    """Fence global and, when needed, exact account policy under one owner."""
    from src.openclank.memory_policy_projection import exact_json, global_settings_fingerprint, policy_coordinator, preference_inputs, PolicyTransitionUnavailable
    if type(patch) is not dict:
        raise ValueError('settings patch unavailable')
    with SETTINGS_LOCK:
        before = _read_persisted_settings()
        proposed = dict(before)
        if 'memory_graph' in patch:
            proposed['memory_graph'] = patch['memory_graph']
        coordinator = policy_coordinator() if global_settings_fingerprint(before) != global_settings_fingerprint(proposed) else None
        if coordinator is None:
            yield
            return
    combined = (user is not None and type(before_preferences) is dict and type(proposed_preferences) is dict
        and exact_json(preference_inputs(before_preferences)) != exact_json(preference_inputs(proposed_preferences)))
    if not combined:
        if before_save is not None and before_save() is not True:
            raise PolicyTransitionUnavailable('global policy authority unavailable')
        token = coordinator.begin_global(before)
        try:
            with SETTINGS_LOCK:
                try:
                    if exact_json(_read_persisted_settings()) != exact_json(before):
                        raise ValueError('settings changed during policy transition')
                    if before_save is not None and before_save() is not True:
                        raise PolicyTransitionUnavailable('global policy authority changed')
                    yield
                finally:
                    after = _read_persisted_settings()
                    if ((before_save is not None and before_save() is not True)
                            or global_settings_fingerprint(after) not in {global_settings_fingerprint(before), global_settings_fingerprint(proposed)}):
                        raise PolicyTransitionUnavailable('global policy outcome is unknown; reconciliation required')
                    coordinator.finish_global(token, after)
        finally:
            coordinator.close(token)
        return

    from routes.prefs_routes import PREFERENCE_LOCK, _load_for_user
    if not callable(before_save) or before_save() is not True:
        raise PolicyTransitionUnavailable('combined policy authority unavailable')
    token = coordinator.begin_combined(user,before_preferences,before)
    try:
        with SETTINGS_LOCK:
            try:
                with PREFERENCE_LOCK:
                    if (exact_json(_read_persisted_settings()) != exact_json(before)
                            or exact_json(_load_for_user(user)) != exact_json(before_preferences)
                            or before_save() is not True):
                        raise PolicyTransitionUnavailable('combined policy inputs changed')
                yield
            finally:
                # Settle only exact known before/proposed policy states under
                # the original current owner. Partial writes are not rolled back.
                with PREFERENCE_LOCK:
                    now_preferences = _load_for_user(user)
                    now_settings = _read_persisted_settings()
                    if (before_save() is not True
                            or exact_json(now_preferences) not in {exact_json(before_preferences), exact_json(proposed_preferences)}
                            or global_settings_fingerprint(now_settings) not in {global_settings_fingerprint(before), global_settings_fingerprint(proposed)}):
                        raise PolicyTransitionUnavailable('combined policy outcome is unknown; reconciliation required')
                    coordinator.finish_combined(token,user,now_preferences,now_settings)
    finally:
        coordinator.close(token)


def get_setting(key: str, default: Any = None) -> Any:
    """Read a single setting value."""
    return load_settings().get(key, default)


def is_setting_overridden(key: str) -> bool:
    """True if ``key`` is explicitly present in the saved settings file.

    ``load_settings`` merges DEFAULT_SETTINGS with the saved file, so a value
    equal to its default is indistinguishable from "never set" via get_setting.
    Callers that must distinguish an explicit user choice from a default read
    the raw saved file via this. (Note: a materialized default is also "present",
    so value-sensitive callers should compare against the default — see
    ``context_budget.budget_is_explicit``.)
    """
    try:
        with open(SETTINGS_FILE, "r", encoding="utf-8") as f:
            saved = json.load(f)
        return isinstance(saved, dict) and key in saved
    except (FileNotFoundError, json.JSONDecodeError):
        return False


# Model choices belong to the authenticated user, not the process-wide app
# settings file. An empty owner is the explicit single-user/auth-disabled mode.
PER_USER_SEARCH_SETTING_KEYS = frozenset({"search_provider", "research_search_provider"})
PER_USER_MODEL_SETTING_KEYS = PER_USER_SEARCH_SETTING_KEYS | frozenset({
    "default_endpoint_id", "default_model", "default_model_fallbacks",
    "utility_endpoint_id", "utility_model", "utility_model_fallbacks",
    "memory_endpoint_id", "memory_model", "memory_model_fallbacks",
    "research_endpoint_id", "research_model",
    "task_endpoint_id", "task_model",
    "vision_model", "vision_enabled", "vision_model_fallbacks", "desktop_capture_enabled", "desktop_control_enabled", "desktop_accessibility_enabled", "desktop_action_log_enabled", "desktop_control_recording_enabled", "desktop_multi_agent_same_app_enabled",
    "image_model", "image_gen_enabled", "image_quality",
    "teacher_model", "teacher_enabled", "teacher_tier2_enabled",
    "tts_enabled", "tts_provider", "tts_model", "tts_voice", "tts_speed",
    "stt_enabled", "stt_provider", "stt_model", "stt_language",
    # Reminder delivery is user-owned too. Keeping these in the scoped
    # preference set prevents regular users' saves from being rejected as
    # global admin policy.
    "reminder_channel", "reminder_llm_synthesis", "reminder_llm_persona",
    "reminder_ntfy_topic", "reminder_email_to", "reminder_email_account_id",
    "reminder_webhook_integration_id", "reminder_webhook_payload_template",
    "reminder_endpoints",
    "agent_settings",
})


def user_setting_default(key: str, owner: str, default: Any = None) -> Any:
    if key == "desktop_accessibility_enabled" and owner:
        from src.tool_security import owner_regular_agent_enabled

        return owner_regular_agent_enabled(owner)
    return DEFAULT_SETTINGS.get(key, default)


def get_user_setting(key: str, owner: str = "", default: Any = None) -> Any:
    """Resolve a model setting from the caller's preferences.

    Authenticated users never inherit another user's process-wide model
    selection. Missing personal values use the application default; explicit
    empty values remain empty. Auth-disabled single-user mode stays global.
    """
    if owner and key in PER_USER_MODEL_SETTING_KEYS:
        try:
            from routes.prefs_routes import _load_for_user
            prefs = _load_for_user(owner) or {}
            if key in prefs:
                return prefs[key]
        except Exception:
            return DEFAULT_SETTINGS.get(key, default)
        return user_setting_default(key, owner, default)
    return get_setting(key, default)


# ── Features (data/features.json) ──

def load_features() -> dict:
    """Load feature flags merged with defaults."""
    global _features_cache
    now = time.monotonic()
    if _features_cache and (now - _features_cache[0]) < _CACHE_TTL:
        return _features_cache[1]
    try:
        with open(FEATURES_FILE, "r", encoding="utf-8") as f:
            saved = json.load(f)
        if not isinstance(saved, dict):
            raise ValueError("features must be an object")
        merged = {**DEFAULT_FEATURES, **saved}
    except (FileNotFoundError, PermissionError, json.JSONDecodeError, ValueError):
        merged = dict(DEFAULT_FEATURES)
    _features_cache = (now, merged)
    return merged


def save_features(features: dict):
    """Persist feature flags to disk (atomic)."""
    from core.atomic_io import atomic_write_json
    atomic_write_json(FEATURES_FILE, features, indent=2)
    _invalidate_caches()
