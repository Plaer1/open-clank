"""Owner-scoped, read-only Copal tool adapter.

This module is deliberately below the HTTP routes.  Agent calls do not have a
browser ``Request`` object, so replaying loopback HTTP would lose the execution
owner and make workspace scoping easy to get wrong.  The adapter talks to the
same Redb bridge and uses the same projection/model functions as the routes.
"""

from __future__ import annotations

import base64
import copy
import hashlib
import json
import os
import re
from pathlib import Path
from typing import Any

from src.openclank.copal_storage import configured_bridge
from src.openclank.copal_bases import _typed_relations
from src.openclank.copal_urls import canonical_open_url
from src.openclank.copal_planning import (
    EVENT_KIND,
    TRACKS_KIND,
    canonical_documents,
    event_from_document,
    planning_projection,
    track_registry_from_document,
)
from src.openclank.treehouse_topics import topic_catalogue


VIEWS = ("notes", "wiki", "timeline", "galaxy", "graph", "mind", "bases", "treehouse", "todo")
READ_ACTIONS = (
    "notes.list", "notes.get", "notes.history", "trash.list",
    "wiki.list", "wiki.get", "wiki.history",
    "timeline.get", "timeline.event.get", "timeline.track.get",
    "galaxy.get", "graph.get", "mind.get_outline",
    "bases.list", "bases.get", "bases.query",
    "treehouse.get", "todo.list",
    "maintenance.status", "maintenance.operations",
)
_WORKSPACE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_MAX_LIMIT = 100
_MAX_GET_BYTES = 64 * 1024
_MAX_TEXT_BYTES = 16 * 1024
_ACTION_FIELDS = {
    "notes.list": {"action", "workspace", "query", "cursor", "limit"}, "notes.get": {"action", "workspace", "id"}, "notes.history": {"action", "workspace", "id"}, "trash.list": {"action", "workspace", "cursor", "limit"},
    "wiki.list": {"action", "workspace", "query", "cursor", "limit"}, "wiki.get": {"action", "workspace", "id"}, "wiki.history": {"action", "workspace", "id"},
    "timeline.get": {"action", "workspace", "cursor", "limit"}, "timeline.event.get": {"action", "workspace", "id"}, "timeline.track.get": {"action", "workspace", "id"},
    "galaxy.get": {"action", "workspace", "limit"}, "graph.get": {"action", "workspace", "query", "limit"}, "mind.get_outline": {"action", "workspace", "id"},
    "bases.list": {"action", "workspace", "query", "cursor", "limit"}, "bases.get": {"action", "workspace", "id"}, "bases.query": {"action", "workspace", "id", "section", "limit"},
    "treehouse.get": {"action", "workspace", "section"}, "todo.list": {"action", "workspace", "query", "cursor", "limit"},
    "maintenance.status": {"action", "workspace"}, "maintenance.operations": {"action", "workspace", "cursor", "limit"},
}


class CopalReadError(ValueError):
    """Structured client error for malformed or unauthorized read calls."""

    def __init__(self, message: str, *, code: str = "invalid_request") -> None:
        super().__init__(message)
        self.code = code


def _workspace(value: Any) -> str:
    value = str(value or "default").strip()
    if not _WORKSPACE.fullmatch(value):
        raise CopalReadError("workspace must be a logical Copal workspace ID", code="invalid_workspace")
    return value


def _id(value: Any, field: str = "id") -> str:
    value = str(value or "").strip()
    if not _ID.fullmatch(value):
        raise CopalReadError(f"{field} must be a stable Copal resource ID", code="invalid_id")
    return value


def _limit(value: Any) -> int:
    if value is None:
        return 100
    if isinstance(value, bool):
        raise CopalReadError("limit must be an integer", code="invalid_limit")
    try:
        value = int(value)
    except (TypeError, ValueError) as exc:
        raise CopalReadError("limit must be an integer", code="invalid_limit") from exc
    if value < 1:
        raise CopalReadError("limit must be at least 1", code="invalid_limit")
    return min(value, _MAX_LIMIT)


def _cursor(value: Any, action: str, workspace: str) -> int:
    if value in (None, ""):
        return 0
    try:
        raw = base64.urlsafe_b64decode(str(value).encode() + b"===")
        payload = json.loads(raw)
        if payload.get("action") != action or payload.get("workspace") != workspace:
            raise ValueError
        offset = int(payload["offset"])
        if offset < 0:
            raise ValueError
        return offset
    except (ValueError, TypeError, KeyError, json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise CopalReadError("cursor is invalid or belongs to another read", code="invalid_cursor") from exc


def encode_cursor(action: str, workspace: str, offset: int) -> str:
    raw = json.dumps({"action": action, "workspace": workspace, "offset": offset}, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _strict_args(arguments: Any) -> dict[str, Any]:
    if not isinstance(arguments, dict):
        raise CopalReadError("read_copal arguments must be an object")
    allowed_common = {"action", "workspace", "id", "query", "section", "cursor", "limit"}
    extras = set(arguments) - allowed_common
    if extras:
        raise CopalReadError(f"unknown read_copal field(s): {', '.join(sorted(extras))}", code="extra_field")
    action = arguments.get("action")
    if action not in READ_ACTIONS:
        raise CopalReadError("action is not a supported pure Copal read", code="invalid_action")
    workspace = _workspace(arguments.get("workspace"))
    extras_for_action = set(arguments) - _ACTION_FIELDS[action]
    if extras_for_action:
        raise CopalReadError(f"{action} does not accept field(s): {', '.join(sorted(extras_for_action))}", code="extra_field")
    requires_id = action.endswith(".get") and action not in {"timeline.get", "galaxy.get", "graph.get", "treehouse.get"}
    allows_id = action in {"notes.get", "notes.history", "wiki.get", "wiki.history", "timeline.event.get", "timeline.track.get", "bases.get", "bases.query", "mind.get_outline"}
    if requires_id and not arguments.get("id"):
        raise CopalReadError(f"{action} requires id", code="missing_id")
    if not allows_id and action not in {"notes.get", "notes.history", "wiki.get", "wiki.history", "timeline.event.get", "timeline.track.get", "bases.get", "bases.query", "mind.get_outline"} and arguments.get("id"):
        raise CopalReadError(f"{action} does not accept id", code="extra_field")
    if action in {"notes.get", "notes.history", "wiki.get", "wiki.history", "timeline.event.get", "timeline.track.get", "bases.get", "mind.get_outline"} and any(key in arguments for key in ("query", "section", "cursor")):
        raise CopalReadError(f"{action} accepts only action, workspace, and id", code="extra_field")
    if action == "treehouse.get" and arguments.get("section") not in (None, "overview", "categories"):
        raise CopalReadError("treehouse section is not supported", code="invalid_section")
    if action == "bases.query" and not arguments.get("id"):
        raise CopalReadError("bases.query requires the Base definition id", code="missing_id")
    return {**arguments, "action": action, "workspace": workspace, "limit": _limit(arguments.get("limit"))}


def _doc_view(doc: dict[str, Any]) -> dict[str, Any]:
    """Small stable document projection; raw owner/storage fields never leave."""
    result = {
        "id": doc.get("id"), "name": doc.get("name"), "kind": doc.get("kind"),
        "corpus": doc.get("corpus"), "head": doc.get("head"),
        "hidden": bool(doc.get("hidden")), "tags": list(doc.get("tags") or []),
        "properties": copy.deepcopy(doc.get("properties") or {}),
        "relations": copy.deepcopy(doc.get("relations") or []),
        "text": str(doc.get("text") or ""),
    }
    raw = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    if len(raw.encode()) > _MAX_GET_BYTES:
        result["text"] = result["text"][:_MAX_TEXT_BYTES] + "\n[truncated; call read_copal again for the bounded document page]"
        result["truncated"] = True
    return result


async def _docs(bridge: Any, owner: str, workspace: str) -> list[dict[str, Any]]:
    result = await bridge.call("index", {"owner": str(owner or "local"), "workspace_id": workspace, "query": ""}, timeout=60)
    return [doc for doc in result.get("docs") or [] if isinstance(doc, dict)]


def _page(items: list[Any], action: str, workspace: str, offset: int, limit: int) -> tuple[list[Any], dict[str, Any]]:
    selected = items[offset:offset + limit]
    next_offset = offset + len(selected)
    return selected, {"nextCursor": encode_cursor(action, workspace, next_offset) if next_offset < len(items) else None, "truncated": next_offset < len(items), "total": len(items)}


def _envelope(action: str, workspace: str, data: Any, *, kind: str | None = None, resource: dict[str, Any] | None = None, page: dict[str, Any] | None = None, projection: bool = False, sources: list[str] | None = None) -> dict[str, Any]:
    resource = resource or {}
    view = action.split(".", 1)[0]
    # Canonical registry address — legacy /copal/* stays redirect-only.
    result = {
        "ok": True,
        "action": action,
        "workspace": workspace,
        "view": view,
        "resourceKind": kind or resource.get("kind"),
        "resourceId": resource.get("id"),
        "head": resource.get("head"),
        "data": data,
        "page": page or {"nextCursor": None, "truncated": False},
        "openUrl": canonical_open_url(view, resource.get("id") or None),
    }
    if projection:
        result["projection"] = True
        result["sources"] = sources or []
    return result


async def read_copal(arguments: Any, *, owner: str | None = None, account_id: str | None = None, bridge: Any | None = None, admin: bool = False) -> dict[str, Any]:
    """Execute one bounded, owner/workspace-scoped pure read."""
    args = _strict_args(arguments)
    action, workspace = args["action"], args["workspace"]
    if action == "maintenance.operations" and not admin:
        raise CopalReadError("maintenance.operations requires an admin execution", code="forbidden")
    if action == "treehouse.get":
        return _envelope(action, workspace, topic_catalogue(), kind="treehouse")
    bridge = bridge or configured_bridge()
    if action == "graph.get":
        from src.openclank.document_journeys import catalogue
        docs = await catalogue(bridge, {"owner": str(owner or "local"), "workspace_id": workspace})
    else:
        docs = await _docs(bridge, owner or "local", workspace)
    by_id = {str(doc.get("id")): doc for doc in docs if doc.get("id")}
    if action in {"notes.list", "wiki.list", "trash.list"}:
        if action == "trash.list":
            result = await bridge.call("trash", {"owner": owner or "local", "workspace_id": workspace, "corpus": "notes"}, timeout=60)
            items = [_doc_view(doc) for doc in result.get("docs") or []]
        else:
            corpus = "wiki" if action.startswith("wiki") else "notes"
            items = [_doc_view(doc) for doc in docs if doc.get("corpus", "notes") == corpus and doc.get("kind") in ({"wiki"} if corpus == "wiki" else {"note", "markdown"})]
            query = str(args.get("query") or "").casefold()
            if query:
                items = [item for item in items if query in json.dumps(item, ensure_ascii=False).casefold()]
        selected, page = _page(items, action, workspace, _cursor(args.get("cursor"), action, workspace), args["limit"])
        return _envelope(action, workspace, selected, kind="wiki" if action.startswith("wiki") else "note", page=page)
    if action in {"notes.get", "wiki.get"}:
        doc = by_id.get(_id(args["id"]))
        if not doc or (action.startswith("wiki") and doc.get("kind") != "wiki") or (action.startswith("notes") and doc.get("kind") not in {"note", "markdown"}):
            raise CopalReadError("Copal document not found in this owner/workspace", code="not_found")
        return _envelope(action, workspace, _doc_view(doc), kind=doc.get("kind"), resource=doc)
    if action in {"notes.history", "wiki.history"}:
        doc = by_id.get(_id(args["id"]))
        if not doc:
            raise CopalReadError("Copal document not found in this owner/workspace", code="not_found")
        corpus = "wiki" if action.startswith("wiki") else "notes"
        history = await bridge.call("history", {"owner": owner or "local", "workspace_id": workspace, "id": doc["id"], "corpus": corpus}, timeout=60)
        return _envelope(action, workspace, history, kind=doc.get("kind"), resource=doc)
    if action == "timeline.get":
        projection = planning_projection(docs)
        return _envelope(action, workspace, projection, kind="timeline", projection=True, sources=[str(d.get("id")) for d in docs if event_from_document(d) or d.get("kind") == TRACKS_KIND])
    if action in {"timeline.event.get", "timeline.track.get"}:
        doc = by_id.get(_id(args["id"]))
        expected = EVENT_KIND if action.endswith("event.get") else TRACKS_KIND
        if not doc or (action.endswith("event.get") and not event_from_document(doc)) or (action.endswith("track.get") and doc.get("kind") != expected):
            raise CopalReadError("Timeline resource not found in this owner/workspace", code="not_found")
        value = _doc_view(doc)
        if action.endswith("track.get"):
            value["registry"] = track_registry_from_document(doc)
        return _envelope(action, workspace, value, kind="event" if action.endswith("event.get") else "track-registry", resource=doc)
    if action == "galaxy.get":
        projection = planning_projection(docs)
        return _envelope(action, workspace, {"tracks": projection.get("tracks", []), "events": projection.get("events", [])}, kind="galaxy-projection", projection=True, sources=[str(d.get("id")) for d in docs if event_from_document(d) or d.get("kind") == TRACKS_KIND])
    if action == "graph.get":
        all_docs = [doc for doc in docs if doc.get("kind") not in {"calendar-projection", "planning", "treehouse-state", "copal-operation", "asset"}]
        selected = all_docs[:200]
        nodes = [_doc_view(doc) for doc in selected]
        ids = {str(item.get('id')) for item in nodes if item.get('id')}
        edges, notices = [], []
        for doc, item in zip(selected, nodes):
            item['relations'] = _typed_relations(doc)
            for relation in item['relations']:
                target = relation.get('targetDocumentId')
                resolution = relation.get('resolution')
                unverified = (relation.get('origin') == 'parsed' and bool(relation.get('target'))
                              and not (relation.get('target') == '#' and target == item.get('id')))
                reason = None
                if unverified and getattr(docs, 'coverage', {}).get('complete'):
                    from src.openclank.document_journeys import resolve_outcome
                    locator = relation['target'] + (('#' + relation['fragment']) if relation.get('fragment') else '')
                    outcome, matched = resolve_outcome(locator, doc, docs)
                    if matched:
                        target = matched.get('id')
                        relation = {**relation, 'targetDocumentId': target, 'resolution': 'resolved'}
                        unverified = False
                        resolution = 'resolved'
                    else:
                        reason = 'unresolved' if outcome == 'missing' else outcome
                if target and str(target) in ids and resolution not in {'ambiguous', 'missing', 'unverified'} and not unverified:
                    edges.append({'source':item['id'], **relation})
                else:
                    reason = reason or ('ambiguous' if resolution == 'ambiguous' else 'unresolved' if resolution == 'missing'
                              else 'unverified' if unverified else 'not_loaded' if target else 'unresolved')
                    notices.append({'source':item['id'], 'kind':relation['kind'], 'reason':reason})
        omitted_nodes = max(0, len(all_docs)-len(nodes))
        omitted_edges = max(0, len(edges)-400)
        data = {'nodes':nodes, 'edges':edges[:400], 'notices':notices[:400],
                'coverage':{'scope':'registered', 'corpusComplete':bool(getattr(docs, 'coverage', {}).get('complete')), 'snapshotGeneration':getattr(docs, 'coverage', {}).get('generation'), 'registeredDocuments':getattr(docs, 'coverage', {}).get('registered'), 'extractionComplete':None, 'loadedDocuments':len(all_docs),
                    'returnedNodes':len(nodes), 'omittedNodes':omitted_nodes, 'omittedEdges':omitted_edges,
                    'omittedNotices':max(0,len(notices)-400), 'hasMore':bool(omitted_nodes or omitted_edges or len(notices)>400)}}
        return _envelope(action, workspace, data, kind="graph-projection", projection=True, sources=[str(item["id"]) for item in nodes])
    if action == "mind.get_outline":
        doc = by_id.get(_id(args["id"]))
        if not doc:
            raise CopalReadError("Mind source document not found", code="not_found")
        headings = [{"level": len(match.group(1)), "text": match.group(2).strip(), "line": index + 1} for index, line in enumerate(str(doc.get("text") or "").splitlines()) if (match := re.match(r"^(#{1,6})\s+(.+)$", line))]
        return _envelope(action, workspace, {"source": _doc_view(doc), "headings": headings}, kind="mind-outline", resource=doc, projection=True, sources=[str(doc.get("id"))])
    if action in {"bases.list", "bases.get", "bases.query"}:
        bases = [doc for doc in docs if doc.get("kind") == "base"]
        if action == "bases.list":
            selected, page = _page([_doc_view(doc) for doc in bases], action, workspace, _cursor(args.get("cursor"), action, workspace), args["limit"])
            return _envelope(action, workspace, selected, kind="base", page=page)
        doc = by_id.get(_id(args["id"]))
        if not doc or doc.get("kind") != "base":
            raise CopalReadError("Base not found in this owner/workspace", code="not_found")
        if action == "bases.get":
            return _envelope(action, workspace, _doc_view(doc), kind="base", resource=doc)
        from src.openclank.copal_bases import parse_base_definition, query_base
        definition, diagnostics = parse_base_definition(str(doc.get("text") or ""))
        result = query_base(definition, [_doc_view(item) for item in docs], page=1, page_size=args["limit"])
        return _envelope(action, workspace, {"definition": definition, "diagnostics": diagnostics, "result": result}, kind="base-query", resource=doc, projection=True, sources=[str(item.get("id")) for item in bases])
    if action == "todo.list":
        tasks = []
        for doc in docs:
            for index, line in enumerate(str(doc.get("text") or "").splitlines()):
                match = re.match(r"^\s*-\s*\[([ xX])\]\s+(.+)$", line)
                if match:
                    tasks.append({"id": f"{doc.get('id')}:{index + 1}", "documentId": doc.get("id"), "line": index + 1, "done": match.group(1).lower() == "x", "text": match.group(2)})
        selected, page = _page(tasks, action, workspace, _cursor(args.get("cursor"), action, workspace), args["limit"])
        return _envelope(action, workspace, selected, kind="todo-projection", page=page, projection=True, sources=[str(item.get("documentId")) for item in tasks])
    if action == "maintenance.status":
        result = await bridge.call("scoped_status", {"owner": owner or "local", "workspace_id": workspace}, timeout=30)
        return _envelope(action, workspace, result, kind="maintenance")
    operations = await bridge.call("ops", {"owner": owner or "local", "workspace_id": workspace, "limit": args["limit"]}, timeout=30)
    return _envelope(action, workspace, operations, kind="maintenance")
