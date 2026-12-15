"""Browser replies for an exact native O08 tool permission."""

import re
import secrets
import sqlite3
from dataclasses import dataclass


@dataclass(frozen=True)
class _PendingPermission:
    turn: object
    event: dict
    authority: object


class NativePermissionHandler:
    def __init__(self, runtime):
        self._runtime = runtime
        self._pending = {}

    @staticmethod
    def _rememberable_skill(event):
        patterns = event.get("patterns")
        if (event.get("permission") == "skill" and event.get("tool_name") in {"skill", "skill_search"}
                and isinstance(patterns, list) and len(patterns) == 1
                and isinstance(patterns[0], str)
                and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}", patterns[0])):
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
        skill = self._rememberable_skill(event)
        if skill:
            try:
                store = self._runtime.supervisor.grant_store_for(self._runtime.owner)
                approved = store.installed_skill_approved(
                    subject_id=self._runtime.identity["subject_id"], skill_name=skill,
                )
            except (OSError, ValueError, sqlite3.Error):
                approved = False
                skill = None
            if approved and self._runtime.is_alive(self._runtime.owner):
                return {} if await self._reply(turn, event, allow=True) else None
        browser_id = "native_perm_" + secrets.token_hex(16)
        self._pending[browser_id] = _PendingPermission(turn, dict(event), authority)
        detail = {"tool": event["tool_name"], "patterns": event["patterns"]}
        if event["tool_name"] in {"control_desktop", "inspect_desktop"}:
            receipt = authority.desktop_receipt(event)
            if receipt is None or not receipt.desktop_summary:
                del self._pending[browser_id]
                return None
            detail["summary"] = receipt.desktop_summary
        return {
            "request_id": browser_id,
            "session_id": turn.session.session_id,
            "permission_type": event["permission"],
            "once_or_reject": True,
            "detail": detail,
            **({"remember_skill": skill, "approval_account": self._runtime.owner} if skill else {}),
        }

    def forget_turn(self, turn):
        for browser_id, pending in tuple(self._pending.items()):
            if pending.turn is turn:
                del self._pending[browser_id]

    async def resolve(self, browser_id, option, *, owner, session_id, current):
        request = self._pending.get(browser_id)
        if (request is None or option not in ("once", "always", "reject")
                or request.turn.session.session_id != session_id or not self._runtime.is_alive(owner)
                or not current() or not await request.authority.permission_current(request.event)
                or not current() or self._pending.get(browser_id) is not request):
            return False
        binding_id = None
        if option == "always":
            skill = self._rememberable_skill(request.event)
            if not skill:
                return False
            subject_id = self._runtime.identity["subject_id"]
            try:
                store = self._runtime.supervisor.grant_store_for(owner)
                if not store.installed_skill_approved(subject_id=subject_id, skill_name=skill):
                    binding_id = store.approve_installed_skill(subject_id=subject_id, skill_name=skill)
            except (OSError, ValueError, sqlite3.Error):
                return False
        del self._pending[browser_id]
        receipt = None
        if request.event["tool_name"] in {"control_desktop", "inspect_desktop"}:
            receipt = request.authority.desktop_receipt(request.event)
            if receipt is None or not receipt.desktop_summary:
                return False
            if option == "once":
                receipt.desktop_approval.grant(owner, receipt.receipt_id, receipt.desktop_digest)
            else:
                receipt.desktop_approval.revoke(owner, receipt.receipt_id)
        accepted = False
        try:
            accepted = await self._reply(request.turn, request.event, allow=option != "reject")
        finally:
            if binding_id is not None and not accepted:
                store.repository.revoke_binding(binding_id, actor_subject_id=subject_id)
        if receipt is not None and not accepted:
            receipt.desktop_approval.revoke(owner, receipt.receipt_id)
        return accepted
