"""Read-only health projection over one authorized, bounded Memery snapshot."""

from fastapi import Query, Request
from fastapi.responses import JSONResponse

from src.memory_maintenance import groom_interval_hours

_HEADERS = {"Cache-Control": "private, no-store"}
HORIZONS = (0, 7, 30, 90)


def connectivity(nodes, edges, partial):
    """Count weak components in the visible induced graph, including singletons."""
    neighbors = {node: set() for node in nodes}
    for left, right in edges:
        if left != right and left in neighbors and right in neighbors:
            neighbors[left].add(right)
            neighbors[right].add(left)
    seen = set()
    groups = largest = 0
    for node in neighbors:
        if node in seen:
            continue
        groups += 1
        seen.add(node)
        pending = [node]
        size = 0
        while pending:
            current = pending.pop()
            size += 1
            for adjacent in neighbors[current]:
                if adjacent not in seen:
                    pending.append(adjacent)
                    seen.add(adjacent)
        largest = max(largest, size)
    return {
        "coverage": "partial" if partial else "visible_native_snapshot",
        "nodes": len(neighbors),
        "groups": groups,
        "largest": largest,
        "isolated": None if partial else sum(not links for links in neighbors.values()),
    }


def register_memory_health(router, *, require_human, capture_context, owned, provider):
    @router.get("/health-preview")
    async def health_preview(request: Request, horizon_days: int = Query(0)):
        if horizon_days not in HORIZONS:
            return JSONResponse({"state": "invalid_horizon"}, 422, headers=_HEADERS)
        try:
            user = require_human(request)
            context = capture_context(request, user)
        except Exception:
            return JSONResponse({"state": "unavailable"}, 403, headers=_HEADERS)
        method = getattr(provider, "health_preview", None)
        if not callable(method):
            return JSONResponse({"state": "unsupported"}, headers=_HEADERS)
        current = context["current_live"] if context["prepared"] is not None else context["current"]
        try:
            async with context["barrier"].admitted(user):
                if not await owned(current):
                    raise ValueError("health scope changed")
                snapshot = await method(context["owner"], context["workspace"], horizon_days)
                if not await owned(current):
                    raise ValueError("health scope changed")
                graph = connectivity(snapshot["nodes"], snapshot["edges"], snapshot["partial"])
                graph["examples"] = snapshot["nodes"][:3]
                return JSONResponse({
                    "state": "available",
                    "graph": graph,
                    "forecast": snapshot["forecast"],
                    "maintenance_configured": groom_interval_hours() > 0,
                }, headers=_HEADERS)
        except Exception:
            return JSONResponse({"state": "unavailable"}, 503, headers=_HEADERS)
