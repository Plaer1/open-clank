"""Same-origin theme artwork read directly from the installed pack."""
import asyncio
import sqlite3

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, PlainTextResponse, Response

from src.openclank.theme_emoji_assets import (
    artwork_install_hint,
    get_google_catalog,
    get_kitchen_catalog_text,
    get_packaged_asset,
    get_packaged_batch,
)

router = APIRouter(prefix="/api/theme-emoji", tags=["theme-emoji"])
_ERRORS = (OSError, ValueError, RuntimeError, sqlite3.Error)
_CATALOG_HEADERS = {"Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff"}


def _unavailable():
    return HTTPException(status_code=503, detail="Packaged emoji artwork is unavailable. " + artwork_install_hint())


async def managed_theme_emoji_call(*, owner, account_id, operation, auth_manager, account_barrier,
                                  scheduler=None, reservation=None):
    """Keep the existing engine protocol usable during the offline transition."""
    if operation not in {"status", "discover", "download", "cancel"}:
        raise ValueError("Invalid emoji operation")
    if not owner or not account_id or auth_manager is None or account_barrier is None:
        raise PermissionError("Emoji authority unavailable")
    async with account_barrier.admitted(owner):
        if (auth_manager.account_id(owner) != account_id
                or auth_manager.username_for_account_id(account_id) != owner):
            raise PermissionError("Emoji authority changed")
        try:
            catalog = await asyncio.to_thread(get_google_catalog)
        except _ERRORS:
            catalog = None
    expected = catalog["expectedKitchen"] if catalog else 0
    available = catalog["availableKitchen"] if catalog else 0
    noto = len(catalog["entries"]) if catalog else 0
    return {"operation": operation, "available": False, "ready": catalog is not None, "consent": "unknown",
            "runID": None, "catalogueGeneration": None, "expected": expected + noto,
            "readyCount": available + noto, "pendingCount": 0, "failedCount": 0, "bytes": 0,
            "cancellable": False, "nextDue": None,
            "bySource": {source: {"expected": total, "readyCount": count, "pendingCount": 0,
                                   "failedCount": 0, "bytes": 0}
                         for source, total, count in (("noto", noto, noto), ("flags", 0, 0),
                                                       ("kitchen", expected, available))},
            "message": "Emoji artwork is installed from a local release pack."}


@router.get("/kitchen/catalog", response_class=PlainTextResponse)
async def kitchen_catalog():
    try:
        return PlainTextResponse(await asyncio.to_thread(get_kitchen_catalog_text), headers=_CATALOG_HEADERS)
    except _ERRORS as error:
        raise _unavailable() from error


@router.get("/google/catalog")
async def google_catalog():
    try:
        return JSONResponse(await asyncio.to_thread(get_google_catalog), headers=_CATALOG_HEADERS)
    except _ERRORS as error:
        raise _unavailable() from error


@router.get("/batch")
async def batch(ids: str):
    # Sparse scenes sample across the whole catalogue. Send just the selected
    # transparent sprites, without unrelated atlas cells or base64 expansion.
    if len(ids) > 3072:
        raise HTTPException(status_code=413, detail="Emoji batch too large")
    try:
        data = await asyncio.to_thread(get_packaged_batch, ids.split(","))
    except KeyError as error:
        raise HTTPException(status_code=404, detail="Invalid or unavailable emoji selection") from error
    except OverflowError as error:
        raise HTTPException(status_code=413, detail="Emoji batch too large") from error
    except _ERRORS as error:
        raise _unavailable() from error
    return Response(data, media_type="application/vnd.openclank.emoji-batch",
                    headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


async def _image(asset_id: str, kind: str, request: Request):
    try:
        data, media_type, digest = await asyncio.to_thread(get_packaged_asset, asset_id, kind)
    except KeyError as error:
        raise HTTPException(status_code=404, detail="Emoji image not found") from error
    except _ERRORS as error:
        raise _unavailable() from error
    headers = {"Cache-Control": "private, max-age=86400, immutable",
               "ETag": '"' + digest + '"', "X-Content-Type-Options": "nosniff"}
    if request.headers.get("if-none-match") == headers["ETag"]:
        return Response(status_code=304, headers=headers)
    return Response(data, media_type=media_type, headers=headers)


@router.get("/kitchen/{asset_id}")
async def kitchen_asset(asset_id: str, request: Request):
    return await _image(asset_id, "kitchen", request)


@router.get("/google/{asset_id}")
async def google_asset(asset_id: str, request: Request):
    return await _image(asset_id, "google", request)
