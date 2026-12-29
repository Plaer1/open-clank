import asyncio
import base64
import hashlib
from io import BytesIO

from PIL import Image
import pytest

from src.openclank.answer_media import validate_drawing
from src.openclank import parakeet


def test_drawing_validates_png_and_revision():
    buf = BytesIO()
    Image.new("RGB", (640, 400)).save(buf, format="PNG")
    value = dict(kind="drawing", revision=3, data_url="data:image/png;base64," + base64.b64encode(buf.getvalue()).decode())
    assert validate_drawing(value)["revision"] == 3
    for bad in ({"revision": True}, {"data_url": value["data_url"][:-8]}, {"data_url": "data:image/png;base64,aW52YWxpZA=="}):
        with pytest.raises(ValueError):
            validate_drawing({**value, **bad})


def test_model_interruption_and_integrity(monkeypatch, tmp_path):
    folder = tmp_path / "local" / "model"
    monkeypatch.setattr(parakeet, "FILES", {"example": (3, hashlib.sha256(b"abc").hexdigest())})
    payload = b"bad"
    client = parakeet.httpx.AsyncClient
    transport = parakeet.httpx.MockTransport(lambda req: parakeet.httpx.Response(200, content=payload))
    monkeypatch.setattr(parakeet.httpx, "AsyncClient", lambda **kw: client(transport=transport, **kw))

    async def download():
        return [entry async for entry in parakeet.download(folder)]

    async def interrupt():
        stream = parakeet.download(folder)
        await anext(stream)
        await stream.aclose()

    assert "error" in asyncio.run(download())[-1]
    assert not folder.exists()
    payload = b"abc"
    asyncio.run(interrupt())
    assert list(folder.parent.iterdir()) == []
    assert "installed" in asyncio.run(download())[-1]
    assert parakeet.status(folder)["installed"]
    parakeet.remove(folder)
    assert not folder.exists()
