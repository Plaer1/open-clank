"""Browser-owned homework attached to one persisted chat."""
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from core.database import SessionLocal
from src.auth_helpers import require_user
from src.openclank.workflow_homework import Conflict, access

router = APIRouter()


async def _request(request, sid, question_id=None):
    owner = require_user(request)
    if (not getattr(request.state, "authenticated", False) or getattr(request.state, "api_token", False)
            or getattr(request.state, "internal_tool_authenticated", False)):
        raise HTTPException(403, "Homework requires an authenticated browser session")
    state = request.app.state
    auth = getattr(state, "auth_manager", None)
    barrier = getattr(state, "account_request_barrier", None)
    capture = getattr(state, "capture_original_credential", None)
    account = auth.account_id(owner) if auth else None
    if not account or not barrier or not capture or auth.username_for_account_id(account) != owner:
        raise HTTPException(403, "Homework account unavailable")
    try:
        credential = capture(request, owner, account)
    except Exception as exc:
        raise HTTPException(403, "Homework credential unavailable") from exc

    def current():
        return (state.auth_manager is auth and state.account_request_barrier is barrier
                and state.capture_original_credential is capture and auth.account_id(owner) == account
                and auth.username_for_account_id(account) == owner and callable(credential) and credential() is True)

    async with barrier.admitted(owner):
        try:
            if not current():
                raise PermissionError("Homework credential changed")
            body = await request.json() if request.method != "GET" else None

            def run():
                with SessionLocal() as db:
                    return access(db, chat=sid, owner=owner, account=account, current=current,
                                  method=request.method, body=body, question_id=question_id)

            result = await run_in_threadpool(run)
            if not current():
                raise PermissionError("Homework credential changed")
            return JSONResponse(result, headers={"Cache-Control": "no-store"})
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc
        except KeyError as exc:
            raise HTTPException(404, "Homework unavailable") from exc
        except Conflict as exc:
            raise HTTPException(409, str(exc)) from exc
        except (TypeError, ValueError) as exc:
            raise HTTPException(422, "Invalid homework request") from exc
        except RuntimeError as exc:
            raise HTTPException(503, str(exc)) from exc


@router.get("/session/{sid}/homework")
@router.post("/session/{sid}/homework")
async def homework(request: Request, sid: str):
    return await _request(request, sid)


@router.patch("/session/{sid}/homework/{question_id}")
async def edit_homework(request: Request, sid: str, question_id: str):
    return await _request(request, sid, question_id)
