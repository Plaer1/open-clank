import asyncio
import os
import shutil
import uuid
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import routes.chat_helpers as chat_helpers
from routes.chat_helpers import (
    _enforce_chat_privileges,
    _session_is_research_spinoff,
    auto_name_session,
    build_chat_context,
    build_uploaded_file_manifest,
    clean_thinking_for_save,
    needs_auto_name,
    PreprocessedMessage,
    PresetInfo,
    save_assistant_response,
)
from src.transcript_layout import validate_transcript_layout


class _AuthManager:
    def __init__(self, privileges):
        self._privileges = privileges

    def get_privileges(self, username):
        assert username == "alice"
        return self._privileges


class _Request:
    def __init__(self, privileges):
        self.app = type("App", (), {})()
        self.app.state = type("State", (), {"auth_manager": _AuthManager(privileges)})()


class _Session:
    def __init__(self, model):
        self.model = model


def test_allowed_models_legacy_empty_list_remains_unrestricted(monkeypatch):
    monkeypatch.setattr("routes.chat_helpers.effective_user", lambda request: "alice")

    _enforce_chat_privileges(
        _Request({"allowed_models": [], "max_messages_per_day": 0}),
        _Session("provider/model-a"),
    )


def test_allowed_models_explicit_empty_restricted_list_blocks_all_models(monkeypatch):
    monkeypatch.setattr("routes.chat_helpers.effective_user", lambda request: "alice")

    with pytest.raises(HTTPException) as exc:
        _enforce_chat_privileges(
            _Request({
                "allowed_models": [],
                "allowed_models_restricted": True,
                "max_messages_per_day": 0,
            }),
            _Session("provider/model-a"),
        )

    assert exc.value.status_code == 403
    assert "provider/model-a" in exc.value.detail


def test_allowed_models_nonempty_list_still_restricts_without_new_flag(monkeypatch):
    monkeypatch.setattr("routes.chat_helpers.effective_user", lambda request: "alice")

    _enforce_chat_privileges(
        _Request({"allowed_models": ["provider/model-a"], "max_messages_per_day": 0}),
        _Session("provider/model-a"),
    )
    with pytest.raises(HTTPException):
        _enforce_chat_privileges(
            _Request({"allowed_models": ["provider/model-a"], "max_messages_per_day": 0}),
            _Session("provider/model-b"),
        )


def test_no_restriction_allows_any_model(monkeypatch):
    monkeypatch.setattr("routes.chat_helpers.effective_user", lambda request: "alice")

    privs = {"allowed_models": [], "block_all_models": False, "max_messages_per_day": 0}
    _enforce_chat_privileges(_Request(privs), _Session("provider/model-a"))
    _enforce_chat_privileges(_Request(privs), _Session("provider/model-z"))


def test_specific_allowlist_blocks_models_outside_it(monkeypatch):
    monkeypatch.setattr("routes.chat_helpers.effective_user", lambda request: "alice")

    privs = {
        "allowed_models": ["gpt-4"],
        "block_all_models": False,
        "max_messages_per_day": 0,
    }
    _enforce_chat_privileges(_Request(privs), _Session("gpt-4"))
    with pytest.raises(HTTPException) as exc:
        _enforce_chat_privileges(_Request(privs), _Session("gpt-3.5"))
    assert exc.value.status_code == 403


def test_block_all_models_blocks_regardless_of_allowed_models_contents(monkeypatch):
    monkeypatch.setattr("routes.chat_helpers.effective_user", lambda request: "alice")

    # Even if allowed_models contains entries, block_all_models wins.
    privs = {
        "allowed_models": ["gpt-4", "gpt-3.5"],
        "block_all_models": True,
        "max_messages_per_day": 0,
    }
    with pytest.raises(HTTPException) as exc:
        _enforce_chat_privileges(_Request(privs), _Session("gpt-4"))
    assert exc.value.status_code == 403

    with pytest.raises(HTTPException):
        _enforce_chat_privileges(_Request(privs), _Session("anything-else"))


def test_admin_user_is_never_blocked(monkeypatch):
    from core.auth import ADMIN_PRIVILEGES

    monkeypatch.setattr("routes.chat_helpers.effective_user", lambda request: "admin")

    class _AdminAuthManager:
        def get_privileges(self, username):
            assert username == "admin"
            return dict(ADMIN_PRIVILEGES)

    class _AdminRequest:
        def __init__(self):
            self.app = type("App", (), {})()
            self.app.state = type("State", (), {"auth_manager": _AdminAuthManager()})()

    _enforce_chat_privileges(_AdminRequest(), _Session("provider/model-a"))
    _enforce_chat_privileges(_AdminRequest(), _Session("anything-else"))


class _FakeSession:
    def __init__(self, model="selected-model"):
        self.model = model
        self.history = []

    def add_message(self, message):
        self.history.append(message)


class _ManifestUploadHandler:
    def __init__(self, upload_dir, rows):
        self.upload_dir = str(upload_dir)
        self.rows = rows
        self.calls = []

    def _inside_upload_dir(self, path):
        base = os.path.realpath(self.upload_dir)
        candidate = os.path.realpath(path)
        try:
            return os.path.commonpath([base, candidate]) == base
        except ValueError:
            return False

    def resolve_upload(self, upload_id, owner=None):
        self.calls.append((upload_id, owner))
        row = self.rows.get(upload_id)
        if isinstance(row, dict) and row.get("owner") and row.get("owner") != owner:
            return None
        return row


def _manifest_test_dir(name):
    root = Path(__file__).resolve().parents[1] / "tmp_pytest_probe" / f"{name}-{uuid.uuid4().hex}"
    root.mkdir(parents=True, exist_ok=False)
    return root


def test_build_uploaded_file_manifest_filters_and_nulls_unreadable_paths(monkeypatch):
    root = _manifest_test_dir("manifest")
    try:
        upload_dir = root / "uploads"
        upload_dir.mkdir()
        good = upload_dir / "good.txt"
        good.write_text("hello", encoding="utf-8")
        outside = root / "outside.txt"
        outside.write_text("nope", encoding="utf-8")
        missing = upload_dir / "missing.txt"

        import src.settings as settings

        monkeypatch.setattr(
            settings,
            "get_setting",
            lambda key: [str(upload_dir)] if key == "tool_path_extra_roots" else None,
        )
        handler = _ManifestUploadHandler(upload_dir, {
            "good": {
                "id": "good",
                "name": "good.txt",
                "mime": "text/plain",
                "size": 5,
                "path": str(good),
                "owner": "alice",
            },
            "bob": {
                "id": "bob",
                "name": "bob.txt",
                "path": str(good),
                "owner": "bob",
            },
            "outside": {
                "id": "outside",
                "name": "outside.txt",
                "path": str(outside),
                "owner": "alice",
            },
            "missing": {
                "id": "missing",
                "name": "missing.txt",
                "path": str(missing),
                "owner": "alice",
            },
            "bad": ["not", "a", "dict"],
        })

        manifest = build_uploaded_file_manifest(
            ["good", "bob", "outside", "missing", "bad"],
            handler,
            owner="alice",
        )

        assert [item["id"] for item in manifest] == ["good", "outside", "missing"]
        assert manifest[0]["type"] == "attachment_ref"
        assert manifest[0]["attachment_id"] == "good"
        assert manifest[0]["uri"] == "odysseus://attachment/good"
        assert manifest[0]["read_policy"] == "owner_checked_upload"
        assert os.path.realpath(manifest[0]["path"]) == os.path.realpath(good)
        assert manifest[1]["path"] is None
        assert manifest[2]["path"] is None
        assert handler.calls == [
            ("good", "alice"),
            ("bob", "alice"),
            ("outside", "alice"),
            ("missing", "alice"),
            ("bad", "alice"),
        ]
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_build_uploaded_file_manifest_hides_paths_read_file_cannot_open(monkeypatch):
    root = _manifest_test_dir("manifest-unreadable")
    try:
        upload_dir = root / "uploads"
        upload_dir.mkdir()
        upload = upload_dir / "upload.txt"
        upload.write_text("hello", encoding="utf-8")
        handler = _ManifestUploadHandler(upload_dir, {
            "upload": {"id": "upload", "name": "upload.txt", "path": str(upload), "owner": "alice"},
        })

        def reject_path(_path):
            raise ValueError("outside the allowed roots")

        monkeypatch.setattr("src.tool_execution._resolve_tool_path", reject_path)

        manifest = build_uploaded_file_manifest(["upload"], handler, owner="alice")

        assert manifest[0]["path"] is None
    finally:
        shutil.rmtree(root, ignore_errors=True)


@pytest.mark.parametrize("name,expected", [
    # 24h format (the bug this PR fixes)
    ("deepseek-v4-flash 14:05:33", True),
    ("qwq 17:46:02", True),
    ("gemma3 23:59:59", True),
    ("claude-sonnet 4 0:00:00", True),

    # 12h format (was already working)
    ("deepseek-v4-flash 2:05:33 PM", True),
    ("qwq 06:46:02 AM", True),
    ("claude-sonnet-4 8:05:17 am", True),

    # empty / default
    ("", True),
    ("  ", False),
    ("Chat: something", True),

    # custom titles – should NOT trigger auto-naming
    ("custom title", False),
    ("CW Decoder for STM32", False),
    ("my chat about python", False),
    ("Fix the login bug", False),
])
def test_needs_auto_name(name, expected):
    assert needs_auto_name(name) == expected, f"needs_auto_name({name!r}) should be {expected}"


def test_clean_thinking_for_save_extracts_gemma4_thought_channel():
    content, metadata = clean_thinking_for_save(
        "<|channel>thought\ninternal reasoning<channel|>Final answer.",
        {"model": "google/gemma-4-31B-it"},
    )

    assert content == "Final answer."
    assert metadata["thinking"] == "internal reasoning"
    assert metadata["model"] == "google/gemma-4-31B-it"


def test_clean_thinking_for_save_strips_empty_gemma4_thought_channel():
    content, metadata = clean_thinking_for_save(
        "<|channel>thought\n<channel|>Final answer.",
        {"model": "google/gemma-4-31B-it"},
    )

    assert content == "Final answer."
    assert "thinking" not in metadata


def test_clean_thinking_for_save_unwraps_gemma4_response_channel():
    content, metadata = clean_thinking_for_save(
        "<|channel>thought\ninternal reasoning<channel|><|channel>response\nFinal answer.<channel|>",
        {"model": "google/gemma-4-31B-it"},
    )

    assert content == "Final answer."
    assert metadata["thinking"] == "internal reasoning"


def test_clean_thinking_for_save_extracts_thought_tag():
    content, metadata = clean_thinking_for_save(
        "<thought>internal reasoning</thought>Final answer.",
        {},
    )

    assert content == "Final answer."
    assert metadata["thinking"] == "internal reasoning"


def test_save_assistant_response_incognito_does_not_mutate_session_history():
    sess = _FakeSession("selected-model")

    saved_id = save_assistant_response(
        sess,
        session_manager=None,
        session_id="s1",
        full_response="hello",
        last_metrics={"model": "actual-model", "input_tokens": 1, "output_tokens": 2},
        incognito=True,
    )

    assert saved_id is None
    assert sess.history == []


def test_add_user_message_incognito_does_not_mutate_session_history():
    sess = _FakeSession("selected-model")
    chat_handler = SimpleNamespace(update_session_name_if_needed=lambda *_args, **_kwargs: None)
    preprocessed = PreprocessedMessage(
        enhanced_message="secret",
        user_content="secret",
        text_for_context="secret",
        youtube_transcripts=[],
        attachment_meta=[],
    )

    chat_helpers.add_user_message(sess, chat_handler, preprocessed, incognito=True)

    assert sess.history == []


def test_save_assistant_response_builds_valid_reference_layout():
    sess = _FakeSession()

    save_assistant_response(
        sess,
        session_manager=SimpleNamespace(save_sessions=lambda: None),
        session_id="s1",
        full_response="<think>reason</think>Answer U0001f600",
        last_metrics={},
        tool_events=[{"round": 1, "tool": "read", "output": "ok"}],
        incognito=False,
    )

    message = sess.history[-1]
    assert message.content == "Answer U0001f600"
    assert message.metadata["tool_events"][0]["id"] == "tool-1-1"
    assert validate_transcript_layout(message.content, message.metadata)


def test_transcript_layout_rejects_hash_range_and_tool_tampering():
    sess = _FakeSession()
    save_assistant_response(
        sess,
        session_manager=SimpleNamespace(save_sessions=lambda: None),
        session_id="s1",
        full_response="answer",
        last_metrics={},
        tool_events=[{"id": "call-1", "round": 1, "tool": "read"}],
        incognito=False,
    )
    message = sess.history[-1]

    for mutation in ("hash", "range", "tool"):
        metadata = dict(message.metadata)
        metadata["transcript_v2"] = {
            **message.metadata["transcript_v2"],
            "blocks": [dict(block) for block in message.metadata["transcript_v2"]["blocks"]],
        }
        if mutation == "hash":
            metadata["transcript_v2"]["content_sha256"] = "bad"
        elif mutation == "range":
            metadata["transcript_v2"]["blocks"][-1]["start"] = 1
        else:
            metadata["transcript_v2"]["blocks"][0]["call_id"] = "missing"
        assert not validate_transcript_layout(message.content, metadata)


class _SpinMsg:
    def __init__(self, role, metadata=None):
        self.role = role
        self.metadata = metadata


def test_spinoff_detected_from_chatmessage_history():
    sess = SimpleNamespace(history=[
        _SpinMsg("system", {"research_spinoff_from": "rp-1"}),
        _SpinMsg("user", None),
    ])
    assert _session_is_research_spinoff(sess) is True


def test_auto_name_session_uses_managed_utility_route(monkeypatch):
    from src.openclank import modality_facade

    llm_calls = []

    async def fake_complete_text(**kwargs):
        llm_calls.append(kwargs)
        return "Focused Fix"

    monkeypatch.setattr(modality_facade, "complete_text", fake_complete_text)

    session_headers = {"Authorization": "Bearer session"}
    sess = SimpleNamespace(
        id="session-1",
        owner="alice",
        endpoint_url="http://session.example/v1/chat/completions",
        model="session-model",
        headers=session_headers,
        mimo_state={"last_root_operation_id": "root-turn-1"},
        history=[SimpleNamespace(role="user", content="Please fix the endpoint fallback bug.")],
    )
    updates = []
    session_manager = SimpleNamespace(
        update_session_name=lambda session_id, title: updates.append((session_id, title))
    )

    asyncio.run(auto_name_session(session_manager, sess))

    assert llm_calls[0]["owner"] == "alice"
    assert llm_calls[0]["purpose"] == "utility"
    assert llm_calls[0]["root_operation_id"] == "root-turn-1"
    assert llm_calls[0]["idempotency_key"] == "auto-name-session-session-1"
    assert "endpoint_url" not in llm_calls[0]
    assert "headers" not in llm_calls[0]
    assert updates == [("session-1", "Focused Fix")]


def test_spinoff_detected_from_dict_history():
    sess = SimpleNamespace(history=[
        {"role": "system", "metadata": {"research_spinoff_from": "rp-2"}},
        {"role": "user", "content": "hi"},
    ])
    assert _session_is_research_spinoff(sess) is True


def test_non_spinoff_plain_session_is_false():
    sess = SimpleNamespace(history=[
        _SpinMsg("system", {"compacted": True}),
        _SpinMsg("user", None),
    ])
    assert _session_is_research_spinoff(sess) is False


def test_metadata_on_non_system_message_ignored():
    sess = SimpleNamespace(history=[_SpinMsg("user", {"research_spinoff_from": "rp-3"})])
    assert _session_is_research_spinoff(sess) is False


def test_empty_or_missing_history():
    assert _session_is_research_spinoff(SimpleNamespace(history=[])) is False
    assert _session_is_research_spinoff(SimpleNamespace()) is False


async def _build_context_owner_probe(
    monkeypatch,
    request_state,
    *,
    prefs=None,
    incognito=True,
    message="hello",
    preface=(),
    prior_messages=(),
    use_web=None,
    processor=None,
    **context_options,
):
    captured = {
        "prefs_owner": None,
        "preface_owner": None,
        "compact_owner": None,
        "preface_use_memory": None,
    }

    async def fake_preprocess(chat_handler, message, att_ids, sess, **kwargs):
        return PreprocessedMessage(
            enhanced_message=message,
            user_content=message,
            text_for_context=message,
            youtube_transcripts=[],
            attachment_meta=[],
        )

    def fake_extract_preset(chat_handler, preset_id, owner=""):
        return PresetInfo(
            temperature=0.7,
            max_tokens=1024,
            system_prompt=None,
            character_name=None,
        )

    def fake_add_user_message(sess, chat_handler, preprocessed, incognito=False):
        sess.messages.append({"role": "user", "content": preprocessed.user_content})

    def fake_load_prefs(owner):
        captured["prefs_owner"] = owner
        return dict(
            prefs
            if prefs is not None
            else {"memory_enabled": True, "skills_enabled": True}
        )

    def fake_build_context_preface(**kwargs):
        captured["preface_web"] = kwargs["use_web"]
        captured["preface_owner"] = kwargs["owner"]
        captured["preface_use_memory"] = kwargs["use_memory"]
        return list(preface), [], []

    async def fake_maybe_compact(sess, endpoint_url, model, messages, headers, owner=None, **kwargs):
        captured["compact_owner"] = owner
        return messages, 8192, False

    monkeypatch.setattr(chat_helpers, "preprocess", fake_preprocess)
    monkeypatch.setattr(chat_helpers, "extract_preset", fake_extract_preset)
    monkeypatch.setattr(chat_helpers, "add_user_message", fake_add_user_message)
    monkeypatch.setattr(chat_helpers, "load_prefs_for_user", fake_load_prefs)
    monkeypatch.setattr(chat_helpers, "maybe_compact", fake_maybe_compact)
    monkeypatch.setattr(chat_helpers, "trim_for_context", lambda messages, context_length: messages)

    import src.user_time as user_time

    monkeypatch.setattr(
        user_time,
        "current_datetime_context_message",
        lambda now_utc=None: {"role": "user", "content": "[Context - current date/time]"},
        raising=False,
    )

    sess = SimpleNamespace(
        endpoint_url="http://model.local/v1/chat/completions",
        model="test-model",
        headers={},
        history=[],
        messages=list(prior_messages),
    )
    sess.get_context_messages = lambda: list(sess.messages)

    request = SimpleNamespace(state=SimpleNamespace(**request_state), app=SimpleNamespace(state=SimpleNamespace()))
    ctx = await build_chat_context(
        sess=sess,
        request=request,
        chat_handler=SimpleNamespace(),
        chat_processor=processor or SimpleNamespace(build_context_preface=fake_build_context_preface),
        message=message,
        session_id="session-1",
        incognito=incognito,
        use_web=use_web,
        **context_options,
    )

    return ctx, captured


@pytest.mark.asyncio
@pytest.mark.parametrize("raw, allowed, options, expected", [
    (None, None, {}, 0), (False, None, {}, 0), ("false", True, {}, 0),
    ("invalid", True, {}, 0), ("true", None, {}, 1), (True, True, {}, 1),
    (True, False, {}, 0), (True, "false", {}, 0),
    (True, True, {"search_context": "already fetched"}, 0),
    (True, True, {"allow_tool_preprocessing": False}, 0),
    (True, True, {"message": "hello"}, 0),
])
async def test_chat_preface_requires_explicit_web_opt_in(monkeypatch, raw, allowed, options, expected):
    from unittest.mock import AsyncMock
    from src.chat_processor import ChatProcessor
    from src.tool_policy import web_search_enabled_for_turn

    query = AsyncMock(return_value="sample")
    search = AsyncMock(return_value=("sample results", []))
    monkeypatch.setattr("src.openclank.modality_facade.complete_text", query)
    monkeypatch.setattr("src.chat_processor._search_web_context", search)
    message = "Compare the supplied summaries and identify material differences."
    ctx, _ = await _build_context_owner_probe(
        monkeypatch, {"current_user": "alice"},
        use_web=raw if web_search_enabled_for_turn(allowed, raw) else False,
        processor=ChatProcessor(None, None), incognito=False, prefs={"memory_enabled": False},
        **{"message": message, **options},
    )
    assert query.await_count == search.await_count == expected
    assert ctx.messages[-1]["content"] == options.get("message", message)


@pytest.mark.asyncio
async def test_foreground_context_retains_empty_web_result_without_prior_chat(monkeypatch):
    from src.prompt_security import untrusted_context_message

    web_result = untrusted_context_message("web search results", "")
    ctx, _ = await _build_context_owner_probe(
        monkeypatch,
        {"current_user": "alice"},
        incognito=False,
        preface=[web_result],
        prior_messages=[{"role": "user", "content": "previous chat"}],
    )
    assert ctx.web_lookup_prepared
    assert ctx.web_sources == []
    assert ctx.foreground_context == [web_result["content"], "[Context - current date/time]"]


@pytest.mark.asyncio
async def test_build_chat_context_uses_api_token_owner_for_compaction_scope(monkeypatch):
    ctx, captured = await _build_context_owner_probe(
        monkeypatch,
        {
            "api_token": True,
            "api_token_owner": "alice",
            "current_user": "api",
        },
    )

    assert ctx.user == "alice"
    assert captured == {
        "prefs_owner": "alice",
        "preface_owner": "alice",
        "compact_owner": "alice",
        "preface_use_memory": False,
        "preface_web": False,
    }


@pytest.mark.asyncio
async def test_build_chat_context_keeps_cookie_user_owner_scope(monkeypatch):
    ctx, captured = await _build_context_owner_probe(
        monkeypatch,
        {
            "api_token": False,
            "current_user": "bob",
        },
    )

    assert ctx.user == "bob"
    assert captured == {
        "prefs_owner": "bob",
        "preface_owner": "bob",
        "compact_owner": "bob",
        "preface_use_memory": False,
        "preface_web": False,
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("mode", "expected"),
    (("automatic", True), ("manual", True), ("off", False)),
)
async def test_build_chat_context_respects_memory_mode_read_gate(
    monkeypatch,
    mode,
    expected,
):
    _ctx, captured = await _build_context_owner_probe(
        monkeypatch,
        {
            "api_token": False,
            "current_user": "alice",
        },
        prefs={
            "memory_enabled": True,
            "skills_enabled": True,
            "memory_mode": mode,
        },
        incognito=False,
        message="Please use my saved project details to plan the next milestone.",
    )

    assert captured["preface_use_memory"] is expected


def test_whole_history_derivation_is_unavailable_without_source_coverage(monkeypatch, caplog):
    from types import SimpleNamespace
    from routes import chat_helpers
    monkeypatch.setattr(chat_helpers, 'capture_allowed', lambda *args, **kwargs: True)
    monkeypatch.setattr(chat_helpers, 'needs_auto_name', lambda name: False)
    monkeypatch.setattr(chat_helpers, '_spawn_bg', lambda *args, **kwargs: pytest.fail('unverified history was scheduled'))
    session = SimpleNamespace(history=[object()] * 4, name='Existing', model='model')
    kwargs = dict(sess=session, session_manager=None, session_id='chat', message='hello', full_response='answer',
                  last_metrics=None, uprefs={'auto_skills': True}, memory_manager=None, memory_vector=None,
                  webhook_manager=None, owner='alice', agent_rounds=2, skills_manager=object())
    with caplog.at_level('INFO'):
        chat_helpers.run_post_response_tasks(**kwargs)
        chat_helpers.run_post_response_tasks(**kwargs, no_memory=True)
    assert 'native memory derivation unavailable for owner alice' in caplog.text
    assert 'skill derivation unavailable for owner alice' in caplog.text
