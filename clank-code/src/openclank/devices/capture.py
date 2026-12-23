"""Short-lived Companion captures. Keep images out of logs, durable storage and model requests."""
import asyncio
import base64
from io import BytesIO
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile

from PIL import Image
from starlette.concurrency import run_in_threadpool

from .registry import DeviceError, denied


def _jpeg(encoded):
    try:
        if not isinstance(encoded, str):
            raise ValueError
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > 88 * 1024 or not raw.endswith(b"\xff\xd9"):
            raise ValueError
        with Image.open(BytesIO(raw), formats=["JPEG"]) as image:
            if max(image.size) > 4096 or image.width * image.height > 4_000_000:
                raise ValueError
            image.load()
        return raw
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombError):
        raise DeviceError(422, "failed", "Expected a JPEG up to 88 KiB and 4 megapixels.") from None


def _native_ocr(raw):
    from src.desktop_capture import _NativeDesktopHelpers, _WindowsDesktopHelpers

    # Both desktop helpers require a path. Write only decoded pixels in a private directory.
    with tempfile.TemporaryDirectory(prefix="openclank-ocr-") as directory:
        path = Path(directory) / "screen.png"
        with Image.open(BytesIO(raw), formats=["JPEG"]) as image:
            pixels = image.convert("RGB")
            pixels.info.clear()
            pixels.save(path, "PNG")
        if sys.platform == "darwin":
            result = _NativeDesktopHelpers().ocr(path)
        else:
            # _ocr runs in the worker pool, outside the server event loop.
            result = asyncio.run(_WindowsDesktopHelpers().ocr(path))
        return "\n".join(box["text"] for box in result["boxes"])


def _tesseract(raw):
    pixels = BytesIO()
    with Image.open(BytesIO(raw), formats=["JPEG"]) as image:
        image.convert("RGB").save(pixels, "PPM")
    try:
        result = subprocess.run(["tesseract", "stdin", "stdout"], input=pixels.getvalue(), stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, check=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        raise DeviceError(503, "failed", "Local OCR is unavailable. Check Tesseract on the host.") from None
    return result.stdout.decode("utf-8", "replace")


def _ocr(raw):
    if sys.platform in ("darwin", "win32"):
        try:
            text = _native_ocr(raw)
        except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError, ImportError):
            raise DeviceError(503, "failed", "Local OCR is unavailable. Check the host OCR language and helper.") from None
    else:
        text = _tesseract(raw)
    text = text.strip()[:16000]
    if not text:
        raise DeviceError(422, "failed", "No readable text found on this screen.")
    return text


class Captures:
    """One app event loop owns all entries and their expiry callbacks."""

    def __init__(self, registry):
        self.registry = registry
        self.frames = {}
        self.tickets = {}
        self.pending = {}
        self.ocr = asyncio.Semaphore(2)

    def _expire(self, store, key, deadline):
        if key in store and store[key][0] == deadline:
            del store[key]

    def _save(self, store, key, seconds, device, image, created):
        deadline = self.registry.now() + seconds * 1000
        store[key] = (deadline, device, image, created)
        asyncio.get_running_loop().call_later(seconds, self._expire, store, key, deadline)

    def _check(self, device, owner, account, origin, *, handoff=False):
        if (device["platform"] != "android-companion" or device["owner"] != owner
                or device["account"] != account or device["origin"] != origin):
            raise denied()
        with self.registry.connect() as db:
            identity = dict(binding=device["binding"], owner=owner, account=account, origin=origin, db=db)
            session = device["session"]
            if handoff:
                # A foreground hello can rotate the phone session while the browser opens.
                current = self.registry.get_binding(**identity)
                if current["policy"] != device["policy"] or not current["session"]:
                    raise denied()
                session = current["session"]
            self.registry.get_binding(**identity, session=session)

    async def upload(self, device, operation, image):
        binding = device["binding"]
        created = self.registry.now()
        if device["platform"] != "android-companion":
            raise denied()
        if operation == "stop" and image == "":
            self.pending.pop(binding, None)
            self.frames.pop(binding, None)
            return {"ok": True}
        if operation not in ("frame", "explain", "selection"):
            raise DeviceError(422, "failed", "Invalid capture operation or stop payload.")
        frame = operation == "frame"
        store = self.frames if frame else self.tickets
        if (len(store) >= 64 and binding not in store) or len(self.pending) >= 8 or binding in self.pending and frame:
            raise DeviceError(429, "failed", "Capture service busy.", True)
        key = binding if frame else secrets.token_urlsafe(32)
        marker = self.pending[key] = object()
        try:
            await run_in_threadpool(self.registry.limit, "capture:" + operation + ":" +
                                    (binding if frame else device["account"]), 180 if frame else 6)
            if operation == "selection":
                if not isinstance(image, str) or not image.strip() or len(image) > 2000:
                    raise DeviceError(422, "failed", "Select up to 2,000 characters.")
                raw = image.strip()
            else:
                raw = await run_in_threadpool(_jpeg, image)
            await run_in_threadpool(self._check, device, device["owner"], device["account"], device["origin"])
            if self.pending.get(key) is not marker:
                raise denied()
            self._save(store, key, 5 if frame else 90, device, raw, created)
            return {"ok": True} if frame else {"path": "/#phone-explain=" + key}
        finally:
            if self.pending.get(key) is marker:
                del self.pending[key]

    async def screen(self, binding, owner, account, origin):
        device = await run_in_threadpool(self.registry.get_binding, binding, owner=owner, account=account, origin=origin)
        if device["platform"] != "android-companion":
            raise denied()
        entry = self.frames.get(binding)
        if entry and entry[0] > self.registry.now() and entry[1]["policy"] == device["policy"] and device["online"]:
            return entry[2]
        return None

    async def explain(self, ticket, owner, account, origin, session_created):
        entry = self.tickets.get(ticket)
        if not entry or entry[0] <= self.registry.now() or not 0 < session_created * 1000 <= entry[3]:
            raise denied()
        _, device, raw, _ = entry
        await run_in_threadpool(self._check, device, owner, account, origin, handoff=True)
        if self.tickets.pop(ticket, None) is not entry:
            raise denied()
        async with self.ocr:
            if entry[0] <= self.registry.now():
                raise denied()
            text = raw if isinstance(raw, str) else await run_in_threadpool(_ocr, raw)
        await run_in_threadpool(self._check, device, owner, account, origin, handoff=True)
        return {"text": text}
