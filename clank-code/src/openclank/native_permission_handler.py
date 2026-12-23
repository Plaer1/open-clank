"""Browser replies for an exact native O08 tool permission."""

import asyncio
import re
import secrets
from dataclasses import dataclass


@dataclass(frozen=True)
class _PendingPermission:
    turn: object
    event: dict
    authority: object


@dataclass(frozen=True)
class _PendingHostReview:
    turn: object
    current: object
    result: asyncio.Future


class NativePermissionHandler:
    def __init__(self, runtime):
        self._runtime = runtime
        self._pending = {}

    @staticmethod
    def _exact_skill(event):
        patterns = event.get("patterns")
        if (event.get("permission") == "skill" and event.get("tool_name") in {"skill", "skill_search"}
                and isinstance(patterns, list) and len(patterns) == 1
                and isinstance(patterns[0], str)
                and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}", patterns[0])):
            return patterns[0]
        return None

    async def _reply(self, turn, event, *, allow):
        try:
            return await self._runtime.supervisor.client.resolve_native_permission(
                **self._runtime.identity, turn=turn, permission_id=event["permission_id"],
                receipt_id=event["receipt_id"], allow=allow,
            )
        except (OSError, TimeoutError):
            return False

    async def present(self, turn, event, authority):
        if not await authority.permission_current(event):
            return None
        # Only load a skill under its current receipt. Actions retain separate permissions.
        if self._exact_skill(event):
            if not self._runtime.is_alive(self._runtime.owner):
                return None
            return {} if await self._reply(turn, event, allow=True) else None
        browser_id = "native_perm_" + secrets.token_hex(16)
        self._pending[browser_id] = _PendingPermission(turn, dict(event), authority)
        detail = {"tool": event["tool_name"], "patterns": event["patterns"]}
        if event["tool_name"] in {"control_desktop", "inspect_desktop"}:
            receipt = authority.desktop_receipt(event)
            if receipt is None or not receipt.desktop_summary:
                del self._pending[browser_id]
                return None
            from src.openclank import native_desktop_worker as desktop
            if receipt.desktop_decision is not None or not self._runtime.is_alive(self._runtime.owner):
                del self._pending[browser_id]
                return None
            if desktop.standing_consent(self._runtime.owner, receipt.tool, receipt.desktop_needs):
                # The worker still needs a fresh, exact receipt at invoke time.
                del self._pending[browser_id]
                return {} if await self._reply(turn, event, allow=True) else None
            receipt.desktop_decision = "pending"
            detail["summary"] = receipt.desktop_summary
        return {
            "request_id": browser_id,
            "session_id": turn.session.session_id,
            "permission_type": event["permission"],
            "once_or_reject": True,
            "detail": detail,
        }

    async def ask_host(self, turn, category, detail, current, emit):
        if not self._runtime.is_alive(self._runtime.owner) or not await current():
            return False
        browser_id = "native_perm_" + secrets.token_hex(16)
        result = asyncio.get_running_loop().create_future()
        self._pending[browser_id] = _PendingHostReview(turn, current, result)
        try:
            emit({
                "request_id": browser_id, "session_id": turn.session.session_id,
                "permission_type": category, "detail": detail,
                "once_or_reject": True, "options": ["once", "reject"],
            })
            return await result and await current()
        finally:
            self._pending.pop(browser_id, None)

    def forget_turn(self, turn):
        for browser_id, pending in tuple(self._pending.items()):
            if pending.turn is turn:
                del self._pending[browser_id]
                if isinstance(pending, _PendingHostReview) and not pending.result.done():
                    pending.result.set_result(False)

    async def resolve(self, browser_id, option, *, owner, session_id, current):
        request = self._pending.get(browser_id)
        if isinstance(request, _PendingHostReview):
            if (option not in ("once", "reject") or request.turn.session.session_id != session_id
                    or not self._runtime.is_alive(owner) or not current() or not await request.current()
                    or not current() or request.result.done() or self._pending.get(browser_id) is not request):
                return False
            del self._pending[browser_id]
            request.result.set_result(option == "once")
            return True
        if (request is None or option not in ("once", "reject")
                or request.turn.session.session_id != session_id or not self._runtime.is_alive(owner)
                or not current() or not await request.authority.permission_current(request.event)
                or not current() or self._pending.get(browser_id) is not request):
            return False
        del self._pending[browser_id]
        receipt = None
        if request.event["tool_name"] in {"control_desktop", "inspect_desktop"}:
            receipt = request.authority.desktop_receipt(request.event)
            if receipt is None or not receipt.desktop_summary:
                return False
            receipt.desktop_decision = option
            if option == "once":
                receipt.desktop_approval.grant(owner, receipt.receipt_id, receipt.desktop_digest)
            else:
                receipt.desktop_approval.revoke(owner, receipt.receipt_id)
        accepted = False
        try:
            accepted = await self._reply(request.turn, request.event, allow=option != "reject")
        finally:
            if receipt is not None and not accepted:
                receipt.desktop_decision = "reject"
                receipt.desktop_approval.revoke(owner, receipt.receipt_id)
        return accepted
