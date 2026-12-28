import pytest
from types import SimpleNamespace

from src.chat_handler import ChatHandler


class _UploadHandler:
    def resolve_upload(self, *_args, **_kwargs):
        return None

    def is_image_file(self, *_args, **_kwargs):
        raise AssertionError("images must not be inspected when tool preprocessing is disabled")


@pytest.mark.asyncio
async def test_preprocess_can_skip_external_context_and_attachment_work(monkeypatch):
    async def _fail_transcript(*_args, **_kwargs):
        raise AssertionError("YouTube transcripts must not be fetched")

    async def _fail_comments(*_args, **_kwargs):
        raise AssertionError("YouTube comments must not be fetched")

    monkeypatch.setattr("src.chat_handler.extract_transcript_async", _fail_transcript)
    monkeypatch.setattr("src.chat_handler.fetch_youtube_comments", _fail_comments)
    monkeypatch.setattr(
        "src.openclank.chat_routing.resolve_chat_route",
        lambda **_kwargs: (_ for _ in ()).throw(
            AssertionError("vision route must not be resolved")
        ),
    )

    handler = ChatHandler(
        session_manager=None,
        memory_manager=None,
        chat_processor=None,
        research_handler=None,
        preset_manager=None,
        upload_handler=_UploadHandler(),
    )
    sess = SimpleNamespace(model="text-only", endpoint_url="", owner="user", id="session")

    enhanced, user_content, text_ctx, youtube, attachment_meta = await handler.preprocess_message(
        "Do not use tools. https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        ["image-id"],
        sess,
        auto_opened_docs=[],
        allow_tool_preprocessing=False,
    )

    assert enhanced.startswith("Do not use tools.")
    assert user_content == enhanced
    assert text_ctx == enhanced
    assert youtube == []
    assert attachment_meta == []


@pytest.mark.asyncio
@pytest.mark.parametrize("capabilities, accepts", [
    ({"modalities": {"input": ["text", "image"], "output": ["text"]}}, True),
    ({"vision": True}, True),
    ({"modalities": {"input": ["text"]}}, False),
    ({"vision": False, "modalities": {"input": ["text", "image"]}}, False),
    ({}, False),
])
async def test_preprocess_uses_admitted_image_modalities(tmp_path, monkeypatch, capabilities, accepts):
    import base64
    from PIL import Image

    path = tmp_path / "photo.png"
    Image.new("RGB", (2, 2), "red").save(path)
    upload = {"id": "photo", "path": str(path), "name": "photo.png", "mime": "image/png"}
    handler = ChatHandler(None, None, None, None, None, SimpleNamespace(
        resolve_upload=lambda *_args, **_kwargs: upload,
        _inside_upload_dir=lambda _path: True,
        is_image_file=lambda *_: True,
        is_audio_file=lambda *_: False,
        is_document_file=lambda *_: False,
    ))
    monkeypatch.setattr("src.settings.get_user_setting", lambda _key, _owner, default=None: default)
    seen = []
    def resolve(**kwargs):
        seen.append(kwargs)
        return SimpleNamespace(capabilities=capabilities, operations=("chat.complete", "vision.describe"))
    monkeypatch.setattr("src.chat_handler.resolve_chat_route", resolve)
    monkeypatch.setattr("src.chat_handler.UPLOAD_DIR", str(tmp_path))
    session = SimpleNamespace(model="alias", provider_model_route_id="exact-route", owner="alice", id="chat")
    _enhanced, content, _text, _youtube, metadata = await handler.preprocess_message("Look", ["photo"], session)
    assert seen == [{"owner": "alice", "endpoint_id": None, "model_id": "alias", "model_route_id": "exact-route"}]
    images = [part for part in content if part.get("type") == "image_url"] if isinstance(content, list) else []
    if accepts:
        assert base64.b64decode(images[0]["image_url"]["url"].split(",", 1)[1]) == path.read_bytes()
    else:
        assert images == []
        assert metadata[0]["native_status"] == "unsupported"
