"""Admin, human-initiated installer discovery."""

import asyncio
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

from src.auth_helpers import require_user
from src.openclank.installer_update import (
    RELEASE_PAGE, UpdateUnavailable, check_update, installation_view, installed_windows_update,
)


class UpdateCheck(BaseModel):
    model_config = ConfigDict(extra='forbid')
    edition: Literal['no-emoji', 'with-emoji'] | None = None


def setup_installer_update_routes() -> APIRouter:
    router = APIRouter(prefix='/api/installer-updates', tags=['installer-updates'])

    def admin(request: Request):
        owner = require_user(request)
        auth = getattr(request.app.state, 'auth_manager', None)
        if (getattr(request.state, 'internal_tool_authenticated', False)
                or not request.cookies.get('open_clank_session')
                or auth is None or not auth.is_admin(owner)):
            raise HTTPException(403, 'Administrator sign-in is required')
        account = auth.account_id(owner)
        if not account or auth.username_for_account_id(account) != owner:
            raise HTTPException(403, 'Administrator sign-in is required')
        return owner, account

    def output(value, *, status=200):
        return JSONResponse(value, status_code=status, headers={'Cache-Control': 'private, no-store'})

    @router.get('')
    async def installer_update_status(request: Request):
        admin(request)
        return output(installation_view(installed_windows_update()))

    @router.post('/check')
    async def check_installer_update(body: UpdateCheck, request: Request):
        actor = admin(request)
        try:
            result = await asyncio.wait_for(check_update(installed_windows_update(), body.edition), timeout=12)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
        except (UpdateUnavailable, TimeoutError):
            result = {'status': 'metadata_unavailable', 'release_url': RELEASE_PAGE}
        if actor != admin(request):
            raise HTTPException(409, 'Administrator account changed')
        return output(result)

    return router
