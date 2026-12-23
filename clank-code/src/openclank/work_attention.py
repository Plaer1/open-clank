"""Content-free reads of live requests in a currently authorized chat."""

from itertools import islice
import re

MAX_REQUESTS = 64


def safe_id(value):
    return isinstance(value, str) and 0 < len(value) <= 512 and value == value.strip()


def question_ref(request):
    card = getattr(request, "mimo_request_id", None)
    revision = getattr(request, "question_revision", None)
    return {**({"cardId": card} if safe_id(card) else {}),
            **({"revision": revision} if type(revision) is int and revision > 0 else {})}


def live_requests(supervisors, owner, chat):
    items = []
    available = False
    partial = False
    for supervisor in supervisors:
        direct = getattr(supervisor, "work_attention_requests", None)
        if callable(direct):
            rows = direct(owner, chat)
            if rows is not None:
                items.extend(rows)
                available = True
            continue
        worker_for_owner = getattr(supervisor, "worker_for_owner", None)
        if callable(worker_for_owner):
            worker = worker_for_owner(owner)
            if worker is None or not worker.is_alive():
                continue
        for kind, method in (("question", "question_handler_for"), ("approval", "permission_handler_for")):
            reader = getattr(supervisor, method, None)
            pending = getattr(reader(owner), "pending_requests", None) if callable(reader) else None
            if not isinstance(pending, dict):
                continue
            available = True
            partial |= len(pending) > MAX_REQUESTS
            for request in islice(reversed(pending.values()), MAX_REQUESTS):
                if (request.owner == owner and request.odysseus_session_id == chat and not request._future.done()
                        and safe_id(request.request_id) and safe_id(request.turn_id)
                        and (kind != "question" or request.blocking is True)):
                    items.append({"kind": kind, "id": request.request_id, "turn": request.turn_id,
                                  **(question_ref(request) if kind == "question" else {})})
    unique = {(item["kind"], item["id"]): item for item in items}
    return list(unique.values())[:MAX_REQUESTS], "partial" if partial or len(unique) > MAX_REQUESTS else (
        "available" if available else "unavailable"
    )


def plan_review(state):
    plan = state.get("plan_state")
    if (type(plan) is not dict or plan.get("status") not in ("draft", "revised")
            or plan.get("plan_files_pending") or plan.get("slice_coverage") == "unavailable"
            or type(plan.get("revision")) is not int or plan["revision"] < 1
            or not isinstance(plan.get("digest"), str) or re.fullmatch(r"[0-9a-f]{64}", plan["digest"]) is None
            or plan.get("approved_revision") == plan["revision"]):
        return None
    return {"kind": "plan_review", "id": str(plan["revision"])}
