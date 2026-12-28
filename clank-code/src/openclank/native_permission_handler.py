"""Browser replies for an exact native O08 tool permission."""

import asyncio
from copy import deepcopy
from urllib.parse import urlsplit
import re
import secrets
from dataclasses import dataclass


@dataclass(frozen=True)
class _Review:
    payload: dict
    context: dict
    target: dict
    categories: tuple
    desktop: object

    def policy(self):
        from src.permission_mode import evaluate_review
        return evaluate_review(self.context["owner"], self.categories, legacy_prompt=True)

    def remembered(self):
        from src.openclank.operation_approvals import match_exact_approval
        return bool(self.target and self.policy().action == "scoped" and match_exact_approval(
            **self.context, action=self.target["action"], digest=self.target["digest"]))


@dataclass(frozen=True)
class _PendingPermission:
    review: _Review
    turn: object
    event: dict
    authority: object


@dataclass
class _PendingHostReview:
    review: _Review
    turn: object
    current: object
    result: asyncio.Future
    delivered: asyncio.Future | None = None


class ApprovalSaveError(Exception):
    """No approval was issued. The original request remains pending."""


class NativePermissionHandler:
    def __init__(self, runtime):
        self._runtime = runtime
        self._pending = {}
        self._private = set()

    def bind_turn(self, turn, *, incognito):
        if incognito:
            self._private.add(id(turn))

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

    def _review(self, turn, permission, category, detail, *, child=False, desktop=None):
        from src.openclank.operation_approvals import exact_approval_choices, exact_approval_digest
        from src.permission_mode import SCOPED_CATEGORIES, DESKTOP_REVIEW_CATEGORIES
        owner = getattr(self._runtime, "owner", "")
        subject = getattr(self._runtime, "identity", {}).get("subject_id", "")
        context = dict(owner=owner, account_id=subject, session_id=turn.session.session_id,
                       workspace_id=getattr(turn.session, "workspace_id", ""),
                       incognito=id(turn) in self._private or child or not owner or not subject)
        tool = detail.get("tool")
        target = {}
        categories = (category,)
        if desktop is not None:
            categories = (DESKTOP_REVIEW_CATEGORIES[tool],)
            if "accessibility" in desktop.desktop_needs and categories[0] != "desktop_observe":
                categories += ("desktop_observe",)
            target = dict(desktop.desktop_scope)
        elif (category in SCOPED_CATEGORIES and tool and
              re.fullmatch("[0-9a-f]{64}", detail.get("binding") or "")):
            fields = {k: detail[k] for k in ("binding", "tool", "actor", "source", "server",
                                              "destination", "action", "tools") if k in detail}
            for key in ("_revision", "_device", "_canonical_path"):
                if key in detail:
                    fields[key] = detail[key]
            digest = exact_approval_digest(category, fields)
            label = " · ".join(str(fields[k]) for k in ("server", "tool", "action", "destination") if k in fields)
            target = dict(action=category, digest=digest, label=label[:120] + " · " + digest[:12])
        detail = {k: v for k, v in detail.items() if not k.startswith("_")}
        if detail.get("server"):
            detail["target"] = detail["server"]
        if detail.get("actor"):
            detail["actor_name"] = detail["actor"]
        payload = dict(request_id="native_perm_" + secrets.token_hex(16), session_id=turn.session.session_id,
                       permission_type=permission, detail=detail)
        review = _Review(payload, context, target, categories, desktop)
        policy = review.policy()
        if policy.action == "deny":
            return None
        detail.setdefault("review_reason", policy.reason)
        detail["review_code"] = policy.code
        detail["review_categories"] = [name for name in categories if name]
        if context["incognito"]:
            detail["scope_reason"] = "This request has no reusable account and chat scope."
        elif not target:
            detail["scope_reason"] = "This action has no stable target to remember."
        options = ("once", "reject")
        if target and policy.action == "scoped":
            options = exact_approval_choices(**context)
        payload.update(options=list(options), once_or_reject=len(options) == 2,
                       choices=[{"id": key, "scope": target.get("label", "")} for key in options])
        return review

    @staticmethod
    def _desktop_choice(review, option, *, engine):
        receipt = review.desktop
        if receipt is None:
            return
        receipt.desktop_decision = option if option in ("once", "reject", "setting") else "grant"
        if receipt.desktop_decision == "grant":
            receipt.desktop_grant_current = review.remembered
        if engine:
            owner = review.context["owner"]
            if option == "reject":
                receipt.desktop_approval.revoke(owner, receipt.receipt_id)
            else:
                receipt.desktop_approval.grant(owner, receipt.receipt_id, receipt.desktop_digest)

    async def _deliver(self, turn, event, review, option):
        accepted = False
        try:
            self._desktop_choice(review, option, engine=True)
            accepted = await self._reply(turn, event, allow=option != "reject")
            return accepted
        finally:
            if not accepted:
                self._desktop_choice(review, "reject", engine=True)

    async def present(self, turn, event, authority):
        from src.openclank import native_desktop_worker as desktop
        from src.permission_mode import host_review_category
        owner = getattr(self._runtime, "owner", "")
        if not await authority.permission_current(event) or (owner and not self._runtime.is_alive(owner)):
            return None
        context = getattr(authority, "permission_context", lambda _: (False, True, False))(event)
        if not context:
            return None
        deferred, child, unattended = context
        if self._exact_skill(event) or deferred:
            return {} if await self._reply(turn, event, allow=True) else None
        tool = event["tool_name"]
        detail = {"tool": tool, "patterns": event["patterns"]}
        receipt = None
        if tool in desktop.CONFIRMED:
            receipt = authority.desktop_receipt(event)
            if receipt is None or not receipt.desktop_summary or receipt.desktop_decision is not None:
                return None
            detail["summary"] = receipt.desktop_summary
        elif event.get("arguments_sha256"):
            detail["binding"] = event["arguments_sha256"]
        category = host_review_category(tool, {})
        # Native webfetch binds the entire URL and arguments. Show only its host.
        reusable = tool == "task" and category == "delegation"
        if tool == "webfetch" and isinstance(event["patterns"], list) and len(event["patterns"]) == 1:
            try:
                url = urlsplit(event["patterns"][0])
                if url.scheme in ("http", "https") and url.hostname and not url.username and not url.password:
                    detail["destination"] = url.hostname
                    reusable = True
            except (TypeError, ValueError):
                pass
            detail.pop("patterns", None)
        # An opaque engine request cannot prove the resolved path, method or peer.
        review = self._review(turn, event["permission"], category, detail,
                              child=child or (receipt is None and not reusable), desktop=receipt)
        if review and reusable and review.policy().action == "allow":
            return {} if await self._reply(turn, event, allow=True) else None
        if review and receipt and desktop.standing_consent(owner, tool, receipt.desktop_needs):
            receipt.desktop_decision = "setting"
            return {} if await self._deliver(turn, event, review, "setting") else None
        if review and review.remembered():
            return {} if await self._deliver(turn, event, review, "grant") else None
        if not review or unattended:
            return {} if await self._reply(turn, event, allow=False) else None
        if receipt:
            receipt.desktop_decision = "pending"
        self._pending[review.payload["request_id"]] = _PendingPermission(review, turn, dict(event), authority)
        return deepcopy(review.payload)

    async def ask_host(self, turn, category, detail, current, emit):
        if not self._runtime.is_alive(self._runtime.owner) or not await current():
            return False
        detail = dict(detail)
        receipt = detail.pop("_desktop_receipt", None)
        review = self._review(turn, category, category, detail, child=detail.pop("_child", False), desktop=receipt)
        if not review:
            return False
        if review.remembered():
            self._desktop_choice(review, "grant", engine=False)
            return True
        browser_id = review.payload["request_id"]
        loop = asyncio.get_running_loop()
        request = _PendingHostReview(review, turn, current, loop.create_future())
        self._pending[browser_id] = request
        try:
            emit(deepcopy(review.payload))
            while True:
                choice = await request.result
                if not choice:
                    return False
                option, browser_current = choice
                # Do not publish a grant until the waiting turn accepts delivery.
                if (not await current() or not browser_current() or request.delivered.cancelled()
                        or not self._runtime.is_alive(self._runtime.owner)
                        or self._pending.get(browser_id) is not request):
                    return False
                rollback = []
                try:
                    if option != "once" and not self._save(review, option, rollback):
                        return False
                except ApprovalSaveError as exc:
                    request.result = loop.create_future()
                    request.delivered.set_exception(exc)
                    request.delivered = None
                    continue
                accepted = False
                try:
                    permitted = review.policy().action != "deny" if option == "once" else review.remembered()
                    if not permitted:
                        return False
                    self._desktop_choice(review, option, engine=False)
                    accepted = True
                    request.delivered.set_result(True)
                    return True
                finally:
                    if not accepted:
                        for undo in rollback:
                            undo()
        finally:
            self._pending.pop(browser_id, None)
            if request.delivered is not None and not request.delivered.done():
                request.delivered.set_result(False)

    @staticmethod
    def _save(review, option, rollback):
        from src.openclank.operation_approvals import record_exact_approval
        if review.policy().action != "scoped" or not review.target:
            return False
        if not record_exact_approval(**review.context, **review.target, lifetime=option,
                                     on_create=rollback.append):
            raise ApprovalSaveError()
        return True

    def pending_for(self, session_id):
        return next((deepcopy(p.review.payload) for p in self._pending.values()
                     if p.turn.session.session_id == session_id), None)

    async def reject_pending(self, *, owner, session_id="", workspace_id=""):
        count = 0
        for key, pending in tuple(self._pending.items()):
            workspace = pending.review.context.get("workspace_id")
            if workspace_id and workspace and workspace != workspace_id:
                continue
            chat = pending.turn.session.session_id
            if not session_id or session_id == chat:
                # A reset must also invalidate an answer awaiting its final authority check.
                if isinstance(pending, _PendingHostReview) and pending.review.context["owner"] == owner:
                    if self._pending.pop(key, None) is pending:
                        self._cancel_host(pending)
                        count += 1
                else:
                    count += bool(await self.resolve(key, "reject", owner=owner, session_id=chat, current=lambda: True))
        return count

    @staticmethod
    def _cancel_host(pending):
        if not pending.result.done():
            pending.result.set_result(False)
        if pending.delivered is not None and not pending.delivered.done():
            pending.delivered.set_result(False)

    def forget_turn(self, turn):
        self._private.discard(id(turn))
        for browser_id, pending in tuple(self._pending.items()):
            if pending.turn is turn:
                del self._pending[browser_id]
                if isinstance(pending, _PendingHostReview):
                    self._cancel_host(pending)

    async def resolve(self, browser_id, option, *, owner, session_id, current):
        request = self._pending.get(browser_id)
        if (not request or option not in request.review.payload["options"]
                or request.turn.session.session_id != session_id or not self._runtime.is_alive(owner)
                or not current()):
            return False
        host = isinstance(request, _PendingHostReview)
        if host:
            valid = await request.current() and not request.result.done()
        else:
            valid = await request.authority.permission_current(request.event)
        if (not valid or not current() or not self._runtime.is_alive(owner)
                or self._pending.get(browser_id) is not request):
            return False
        review = request.review
        rollback = []
        if option != "reject":
            policy = review.policy()
            if policy.action == "deny":
                return False
            if option != "once" and (policy.action != "scoped" or not review.target):
                return False
        if host and option != "reject":
            request.delivered = asyncio.get_running_loop().create_future()
            request.result.set_result((option, current))
            return await request.delivered
        if option not in ("once", "reject") and not self._save(review, option, rollback):
            return False
        del self._pending[browser_id]
        if host:
            self._desktop_choice(review, option, engine=False)
            request.result.set_result(False)
            return True
        accepted = False
        try:
            accepted = await self._deliver(request.turn, request.event, review, option)
            return accepted
        finally:
            if not accepted:
                for undo in rollback:
                    undo()
