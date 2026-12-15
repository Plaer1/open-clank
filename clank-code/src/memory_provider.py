"""Memory provider interfaces for native and external memory systems."""

from __future__ import annotations

import asyncio

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
import hashlib
import json
import time
from typing import Any, Dict, Iterable, List, Optional

from src.memory_scope import CanonicalScope, effective_scope_set


@dataclass
class MemoryRecord:
    """Provider-neutral memory entry.

    The enrichment fields below default to the values a hand-authored
    native record would carry (kind="fact", source_type="human", no
    scores) so NativeMemoryProvider needs no changes and the UI can
    treat absent signals as "not tracked by this provider".
    """

    id: str
    text: str
    timestamp: int = 0
    category: str = "fact"
    source: str = "unknown"
    owner: Optional[str] = None
    session_id: Optional[str] = None
    metadata: Dict[str, Any] = field(default_factory=dict)
    pinned: bool = False
    workspace_id: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    uses: int = 0
    kind: str = "fact"
    source_type: str = "human"
    priority: Optional[int] = None
    trust_score: Optional[float] = None
    confidence_score: Optional[float] = None
    importance_score: Optional[float] = None
    scene_name: Optional[str] = None
    tags: List[str] = field(default_factory=list)
    source_message_ids: List[str] = field(default_factory=list)
    workspace_path: Optional[str] = None
    archived: bool = False
    exempt_from_decay: bool = False
    exempt_from_dedup: bool = False
    last_accessed_at: Optional[str] = None
    source_uri: Optional[str] = None
    source_revision: Any = None
    content_hash: Optional[str] = None
    recall_explanation: Dict[str, Any] = field(default_factory=dict)
    provenance_conflict: bool = False
    # Owner-relative epistemic Trust assignment. This is deliberately
    # separate from producer confidence/quality scores and from prompt
    # authority (which remains a policy decision).
    trust: Optional[Dict[str, Any]] = None


@dataclass(frozen=True)
class MemoryRevisionRef:
    """Internal identity of the exact persisted V2 value returned by recall."""

    owner: str
    workspace_id: str
    project_id: Optional[str]
    block_id: str
    revision: int
    value_sha256: str
    version: int = 1
    provider: str = "fm-v2"


@dataclass(frozen=True)
class RecallInvocation:
    """Host-minted identity of one active C2 recall call."""

    session_id: str
    root_operation_id: str
    actor_id: str
    execution_revision: int
    inner_turn_id: str
    recall_attempt_id: str


@dataclass(frozen=True)
class FoundObservation:
    """Internal fixed-source observation, never model-authored authority."""

    owner: str
    workspace_id: str
    source: object
    invocation: RecallInvocation
    memory: MemoryRevisionRef
    version: int = 1
    features: dict | None = None  # found.features v1; the sender drops the key when None


@dataclass
class MemorySearchHit:
    """A memory returned by provider recall."""

    memory: MemoryRecord
    provider_id: str
    score: Optional[float] = None
    revision_ref: Optional[MemoryRevisionRef] = None


@dataclass(frozen=True)
class MemoryScope:
    """Authenticated memory namespace carried across provider operations."""

    owner: str
    workspace_id: str
    workspace_path: Optional[str] = None
    session_id: Optional[str] = None
    session_key: Optional[str] = None
    include_global: bool = True
    project_id: Optional[str] = None

    def __post_init__(self) -> None:
        if not self.owner.strip() or not self.workspace_id.strip():
            raise MemoryScopeError("authenticated owner and workspace_id are required")
        if self.project_id is not None and not self.project_id.strip():
            raise MemoryScopeError("project_id cannot be blank")

    def exact_scopes(self, *, owner_only: bool = False) -> List[CanonicalScope]:
        """Canonical owner/workspace/project scopes, global first."""
        return effective_scope_set(
            self.owner,
            self.workspace_id,
            self.project_id,
            owner_only=owner_only,
        )


class MemoryProviderError(RuntimeError):
    """Provider operation failed; this is distinct from an empty result."""


class MemoryScopeError(MemoryProviderError):
    """A request reached memory without an authenticated scope."""


class MemoryTransportError(MemoryProviderError):
    """The configured provider could not complete a transport operation."""


class MemoryRequestRejectedError(MemoryProviderError):
    """The provider completed transport and definitively rejected the request."""

    def __init__(self, *args: object, code: str | None = None):
        super().__init__(*args)
        # Optional machine-readable reason; callers must not interpret messages.
        self.code = code


def code_node_forget_refusal_detail(exc: Exception) -> dict[str, str] | None:
    """Known public guidance shared by app/tool transports, not diagnostics."""
    if (
        isinstance(exc, MemoryRequestRejectedError)
        and exc.code == "code_node_forget_requires_workspace_erase"
    ):
        return {
            "code": "code_node_forget_requires_workspace_erase",
            "message": (
                "A code-graph node cannot be forgotten individually. "
                "Use explicit workspace-index erasure to remove its indexed code. "
                "Nothing was deleted."
            ),
        }
    return None


class MemoryAmbiguousIdError(MemoryProviderError):
    """A short display ID matches more than one record."""


class MemoryProvider(ABC):
    """Base contract for Open Clank memory providers.

    The native memory provider should always be available. External providers
    can add recall/write behavior and their own tools without replacing the
    built-in local memory baseline.
    """

    provider_id = "unknown"
    display_name = "Unknown"
    enabled = True

    async def initialize(self) -> None:
        """Prepare provider resources before use."""

    async def shutdown(self) -> None:
        """Release provider resources."""

    @abstractmethod
    async def remember(
        self,
        text: str,
        *,
        owner: Optional[str] = None,
        session_id: Optional[str] = None,
        category: str = "fact",
        source: str = "user",
        metadata: Optional[Dict[str, Any]] = None,
        workspace_id: Optional[str] = None,
        capture_mode: str = "manual",
    ) -> MemoryRecord:
        """Store a memory and return the stored record.

        workspace_id overrides the provider's default scope (U3: open
        questions may be workspace-bound or global); providers without
        workspace scoping ignore it."""

    @abstractmethod
    async def recall(
        self,
        query: str,
        *,
        owner: Optional[str] = None,
        top_k: int = 5,
    ) -> List[MemorySearchHit]:
        """Return provider memories relevant to the query."""

    @abstractmethod
    async def list_memories(
        self,
        *,
        owner: Optional[str] = None,
        limit: int = 100,
    ) -> List[MemoryRecord]:
        """List memories visible to the owner."""

    async def list_page(
        self,
        *,
        owner: Optional[str] = None,
        limit: int = 100,
        cursor: Optional[str] = None,
    ) -> tuple[List[MemoryRecord], Optional[str]]:
        if cursor not in {None, "0"}:
            return [], None
        return await self.list_memories(owner=owner, limit=limit), None

    async def get(
        self,
        memory_id: str,
        *,
        owner: Optional[str] = None,
    ) -> Optional[MemoryRecord]:
        """Return one memory visible to the owner."""
        raise NotImplementedError(f"Provider {self.provider_id} does not support memory reads")

    @abstractmethod
    async def delete(self, memory_id: str, *, owner: Optional[str] = None) -> bool:
        """Delete a memory by ID when allowed by the provider."""

    async def update(
        self,
        memory_id: str,
        *,
        text: Optional[str] = None,
        category: Optional[str] = None,
        owner: Optional[str] = None,
    ) -> Optional[MemoryRecord]:
        """Update a memory when the provider supports mutation."""
        raise NotImplementedError(f"Provider {self.provider_id} does not support memory updates")

    async def pin(self, memory_id: str, pinned: bool, *, owner: Optional[str] = None) -> bool:
        """Set pinned state when the provider supports it."""
        raise NotImplementedError(f"Provider {self.provider_id} does not support pinning")

    async def resolve_question(
        self,
        memory_id: str,
        *,
        resolved_by: Optional[str] = None,
        answer: Optional[str] = None,
        expected_revision: Optional[int] = None,
        owner: Optional[str] = None,
    ) -> bool:
        """Answer one open question by revising its stable knowledge block."""
        raise NotImplementedError(
            f"Provider {self.provider_id} does not support question resolution"
        )

    async def resolve_id(self, display_id: str, *, owner: Optional[str] = None) -> str:
        direct = await self.get(display_id, owner=owner)
        if direct is not None:
            return direct.id
        matches: List[str] = []
        cursor: Optional[str] = None
        while True:
            records, cursor = await self.list_page(owner=owner, limit=500, cursor=cursor)
            matches.extend(record.id for record in records if record.id.startswith(display_id))
            if len(matches) > 1 or cursor is None:
                break
        if len(matches) > 1:
            raise MemoryAmbiguousIdError(f"memory id prefix {display_id!r} is ambiguous")
        if not matches:
            raise KeyError(display_id)
        return matches[0]

    async def record_access(
        self,
        memory_ids: List[str],
        *,
        owner: Optional[str] = None,
    ) -> int:
        return 0

    async def owner_stats(self, *, owner: Optional[str] = None) -> Dict[str, Any]:
        return {"curated": len(await self.list_memories(owner=owner, limit=1_000_000))}

    async def purge_owner(self, *, owner: Optional[str] = None) -> Dict[str, Any]:
        raise NotImplementedError(f"Provider {self.provider_id} does not support owner purge")

    async def reset_owner(
        self,
        action: str,
        *,
        owner: Optional[str] = None,
        components: list[str],
        expected_counts: Optional[dict] = None,
    ) -> dict:
        """Preview or commit an owner-scoped selective memory reset."""
        raise NotImplementedError(f"Provider {self.provider_id} does not support owner reset")

    async def rename_owner(self, new_owner: str, *, owner: Optional[str] = None) -> Dict[str, Any]:
        raise NotImplementedError(f"Provider {self.provider_id} does not support owner rename")

    async def groom(
        self,
        op: str,
        *,
        owner: Optional[str] = None,
        workspace_id: Optional[str] = None,
        dry_run: bool = False,
    ) -> Dict[str, Any]:
        """Run provider-native maintenance when supported."""
        raise NotImplementedError(f"Provider {self.provider_id} does not support grooming")

    async def retention(
        self,
        action: str,
        *,
        owner: Optional[str] = None,
        workspace_id: Optional[str] = None,
        **policy: Any,
    ) -> Dict[str, Any]:
        raise NotImplementedError(f"Provider {self.provider_id} does not support retention")

    async def forget(
        self,
        action: str,
        *,
        owner: Optional[str] = None,
        workspace_id: Optional[str] = None,
        selector_kind: Optional[str] = None,
        selector: Optional[str] = None,
        preview_token: Optional[str] = None,
        tombstone_id: Optional[str] = None,
        operation_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        raise NotImplementedError(f"Provider {self.provider_id} does not support provenance forget")

    async def export_scope(
        self,
        *,
        owner: Optional[str] = None,
        workspace_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        raise NotImplementedError(f"Provider {self.provider_id} does not support scoped export")

    async def explain(
        self,
        memory_id: str,
        *,
        owner: Optional[str] = None,
        workspace_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        raise NotImplementedError(f"Provider {self.provider_id} does not support explanations")

    def get_tool_schemas(self) -> List[Dict[str, Any]]:
        """Return provider-defined tool schemas when this provider is enabled."""
        return []

    async def handle_tool_call(self, name: str, arguments: Dict[str, Any]) -> Any:
        """Handle a provider-defined tool call."""
        raise KeyError(f"Provider {self.provider_id} does not expose tool {name}")


class NativeMemoryProvider(MemoryProvider):
    """Provider adapter for Open Clank' built-in memory manager and vector store."""

    provider_id = "native"
    display_name = "Open Clank native memory"

    _CORE_FIELDS = {
        "id",
        "text",
        "timestamp",
        "source",
        "category",
        "uses",
        "owner",
        "session_id",
        "metadata",
    }

    def __init__(self, memory_manager, memory_vector=None):
        self.memory_manager = memory_manager
        self.memory_vector = memory_vector

    def lifecycle_identity(self, owner: str) -> dict:
        """Identify the configured supported Native file domain without reading it."""
        from pathlib import Path
        if self.memory_vector is not None or not isinstance(owner, str) or not owner:
            raise MemoryRequestRejectedError("native lifecycle domain unavailable")
        path = Path(self.memory_manager.memory_file)
        root = path.parent.resolve(strict=True)
        if path.name != "memory.json" or path.is_symlink() or not path.is_file():
            raise MemoryRequestRejectedError("native lifecycle file unavailable")
        stat = root.stat()
        return {"version": 1, "kind": "native-json", "root": str(root), "device": stat.st_dev,
                "inode": stat.st_ino, "owner": owner}

    def lifecycle_snapshot(self, owner: str) -> dict:
        """Freeze the configured Native file domain and exact owned records."""
        from services.memory.skill_lifecycle import locked
        path = self.memory_manager.memory_file
        with locked(str(path)):
            identity = self.lifecycle_identity(owner)
            rows = [row for row in self.memory_manager.load_all() if row.get("owner") == owner]
            ids = [row.get("id") for row in rows]
            if any(type(value) is not str or not value for value in ids) or len(set(ids)) != len(ids):
                raise MemoryRequestRejectedError("native lifecycle identity unavailable")
            material = json.dumps(rows, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
            normalized = [{key: value for key, value in row.items() if key != "owner"} for row in rows]
            normalized.sort(key=lambda row: row["id"])
            normalized_bytes = json.dumps(normalized, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
            reset_rows = sorted(json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":")) for row in rows)
            reset_bytes = json.dumps(reset_rows, separators=(",", ":")).encode()
            return {**identity, "count": len(rows),
                    "ids": sorted(ids), "fingerprint": hashlib.sha256(material).hexdigest(),
                    "content_fingerprint": hashlib.sha256(normalized_bytes).hexdigest(),
                    "reset_fingerprint": hashlib.sha256(reset_bytes).hexdigest()}

    def lifecycle_rename(self, source: str, target: str, *, original: dict, target_before: dict) -> dict:
        """Apply or reconcile the exact previously frozen Native owner move."""
        from services.memory.skill_lifecycle import locked
        with locked(self.memory_manager.memory_file):
            now_source = self.lifecycle_snapshot(source)
            now_target = self.lifecycle_snapshot(target)
            keys = ("version", "kind", "root", "device", "inode")
            if (type(original) is not dict or type(target_before) is not dict
                    or any(original.get(key) != now_source.get(key) or target_before.get(key) != now_target.get(key) for key in keys)
                    or original.get("owner") != source or target_before.get("owner") != target
                    or target_before.get("count") != 0):
                raise MemoryRequestRejectedError("native owner manifest changed")
            if now_source == original and now_target == target_before:
                entries = self.memory_manager.load_all()
                for entry in entries:
                    if entry.get("owner") == source:
                        entry["owner"] = target
                if original["count"]:
                    self.memory_manager.save(entries)
                return {"state": "applied", "count": original["count"]}
            if (now_source["count"] == 0 and now_target["ids"] == original.get("ids")
                    and now_target["content_fingerprint"] == original.get("content_fingerprint")):
                return {"state": "reconciled", "count": None}
            raise MemoryRequestRejectedError("native owner state changed")

    def lifecycle_clear(self, owner: str, *, original: dict) -> dict:
        """Clear only the frozen Native owner domain, or reconcile proven emptiness."""
        from services.memory.skill_lifecycle import locked
        with locked(self.memory_manager.memory_file):
            current = self.lifecycle_snapshot(owner)
            keys = ("version", "kind", "root", "device", "inode", "owner")
            if type(original) is not dict or any(original.get(key) != current.get(key) for key in keys):
                raise MemoryRequestRejectedError("native reset manifest changed")
            if current == original:
                if current["count"]:
                    entries = self.memory_manager.load_all()
                    self.memory_manager.save([row for row in entries if row.get("owner") != owner])
                return {"state": "applied", "count": current["count"]}
            if current["count"] == 0:
                return {"state": "reconciled", "count": None}
            raise MemoryRequestRejectedError("native reset state changed")

    def _to_record(self, entry: Dict[str, Any]) -> MemoryRecord:
        metadata = {
            key: value
            for key, value in entry.items()
            if key not in self._CORE_FIELDS
        }
        stored_metadata = entry.get("metadata")
        if isinstance(stored_metadata, dict):
            metadata.update(stored_metadata)

        return MemoryRecord(
            id=entry.get("id", ""),
            text=entry.get("text", ""),
            timestamp=entry.get("timestamp", 0),
            category=entry.get("category", "fact"),
            source=entry.get("source", "unknown"),
            owner=entry.get("owner"),
            session_id=entry.get("session_id"),
            metadata=metadata,
            pinned=bool(entry.get("pinned", metadata.get("pinned", False))),
        )

    async def mark_conversation_source_removed(self, *, owner: str, session_id: str) -> Dict[str, Any]:
        """Retain independent native memories and mark exact removed sources."""
        if not owner or not session_id:
            raise MemoryScopeError("owner and exact conversation id required")
        def detach():
            from services.memory.skill_lifecycle import locked
            with locked(self.memory_manager.memory_file):
                entries = self.memory_manager.load_all()
                changed, already = 0, 0
                for entry in entries:
                    if entry.get("owner") != owner:
                        continue
                    original_metadata = entry.get("metadata")
                    metadata = dict(original_metadata) if isinstance(original_metadata, dict) else ({"previous_metadata": original_metadata} if original_metadata is not None else {})
                    marker = metadata.get("conversation_source_removed") or {}
                    if entry.get("session_id") == session_id:
                        entry["session_id"] = None
                        metadata["conversation_source_removed"] = {"session_id": session_id}
                        entry["metadata"] = metadata
                        changed += 1
                    elif isinstance(marker, dict) and marker.get("session_id") == session_id:
                        already += 1
                if changed:
                    self.memory_manager.save(entries)
            return {"complete": True, "owner": owner, "session_id": session_id,
                    "detached": {"native": changed + already}, "already_applied": changed == 0 and already > 0,
                    "independent_content_retained": True}
        return await asyncio.to_thread(detach)

    async def remember(
        self,
        text: str,
        *,
        owner: Optional[str] = None,
        session_id: Optional[str] = None,
        category: str = "fact",
        source: str = "user",
        metadata: Optional[Dict[str, Any]] = None,
        workspace_id: Optional[str] = None,
        capture_mode: str = "manual",
    ) -> MemoryRecord:
        if capture_mode != "manual":
            raise MemoryRequestRejectedError("This memory store requires Memery for candidate review.")
        from services.memory.skill_lifecycle import locked
        with locked(self.memory_manager.memory_file):
            entry = self.memory_manager.add_entry(
                text,
                source=source,
                category=category,
                owner=owner,
            )
            if session_id:
                entry["session_id"] = session_id
            if metadata:
                entry["metadata"] = dict(metadata)

            memories = self.memory_manager.load_all()
            memories.append(entry)
            self.memory_manager.save(memories)

            if self._vector_available():
                self.memory_vector.add(entry["id"], entry["text"])

            return self._to_record(entry)

    async def recall(
        self,
        query: str,
        *,
        owner: Optional[str] = None,
        top_k: int = 5,
    ) -> List[MemorySearchHit]:
        memories = self.memory_manager.load(owner=owner)
        by_id = {m.get("id"): m for m in memories}

        if self._vector_available():
            hits: List[MemorySearchHit] = []
            for result in self.memory_vector.search(query, k=top_k):
                if not isinstance(result, dict):
                    continue
                memory_id = result.get("memory_id")
                entry = by_id.get(memory_id) if memory_id else result
                if not entry:
                    continue
                if owner is not None and entry.get("owner") != owner:
                    continue
                hits.append(
                    MemorySearchHit(
                        memory=self._to_record(entry),
                        provider_id=self.provider_id,
                        score=result.get("score"),
                    )
                )
            if hits:
                return hits

        fallback = self.memory_manager.get_relevant_memories(
            query,
            memories,
            max_items=top_k,
        )
        return [
            MemorySearchHit(
                memory=self._to_record(entry),
                provider_id=self.provider_id,
                score=None,
            )
            for entry in fallback
        ]

    async def list_memories(
        self,
        *,
        owner: Optional[str] = None,
        limit: int = 100,
    ) -> List[MemoryRecord]:
        return [
            self._to_record(entry)
            for entry in self.memory_manager.load(owner=owner)[:limit]
        ]

    async def list_page(
        self,
        *,
        owner: Optional[str] = None,
        limit: int = 100,
        cursor: Optional[str] = None,
    ) -> tuple[List[MemoryRecord], Optional[str]]:
        offset = int(cursor or 0)
        rows = self.memory_manager.load(owner=owner)
        page = rows[offset : offset + limit]
        next_cursor = str(offset + len(page)) if offset + len(page) < len(rows) else None
        return [self._to_record(entry) for entry in page], next_cursor

    async def get(self, memory_id: str, *, owner: Optional[str] = None) -> Optional[MemoryRecord]:
        for entry in self.memory_manager.load(owner=owner):
            if entry.get("id") == memory_id:
                return self._to_record(entry)
        return None

    async def delete(self, memory_id: str, *, owner: Optional[str] = None) -> bool:
        from services.memory.skill_lifecycle import locked
        with locked(self.memory_manager.memory_file):
            memories = self.memory_manager.load_all()
            remaining = []
            deleted_id = None

            for entry in memories:
                if entry.get("id") != memory_id:
                    remaining.append(entry)
                    continue
                if owner is not None and entry.get("owner") != owner:
                    remaining.append(entry)
                    continue
                deleted_id = entry.get("id")

            if deleted_id is None:
                return False

            self.memory_manager.save(remaining)
            if self._vector_available():
                self.memory_vector.remove(deleted_id)
            return True

    async def update(
        self,
        memory_id: str,
        *,
        text: Optional[str] = None,
        category: Optional[str] = None,
        owner: Optional[str] = None,
    ) -> Optional[MemoryRecord]:
        from services.memory.skill_lifecycle import locked
        with locked(self.memory_manager.memory_file):
            memories = self.memory_manager.load_all()
            for entry in memories:
                if entry.get("id") != memory_id:
                    continue
                if owner is not None and entry.get("owner") != owner:
                    return None
                if text is not None:
                    entry["text"] = text.strip()
                if category:
                    entry["category"] = category
                entry["timestamp"] = int(time.time())
                self.memory_manager.save(memories)
                if self._vector_available() and text is not None:
                    self.memory_vector.remove(memory_id)
                    self.memory_vector.add(memory_id, entry["text"])
                return self._to_record(entry)
            return None

    async def pin(self, memory_id: str, pinned: bool, *, owner: Optional[str] = None) -> bool:
        from services.memory.skill_lifecycle import locked
        with locked(self.memory_manager.memory_file):
            memories = self.memory_manager.load_all()
            for entry in memories:
                if entry.get("id") != memory_id:
                    continue
                if owner is not None and entry.get("owner") != owner:
                    return False
                entry["pinned"] = bool(pinned)
                self.memory_manager.save(memories)
                return True
            return False

    async def purge_owner(self, *, owner: Optional[str] = None) -> Dict[str, Any]:
        from services.memory.skill_lifecycle import locked
        with locked(self.memory_manager.memory_file):
            memories = self.memory_manager.load_all()
            removed = [entry for entry in memories if entry.get("owner") == owner]
            self.memory_manager.save([entry for entry in memories if entry.get("owner") != owner])
            if self._vector_available():
                for entry in removed:
                    if entry.get("id"):
                        self.memory_vector.remove(entry["id"])
            return {"purged": True, "counts": {"curated": len(removed)}}

    async def reset_owner(
        self,
        action: str,
        *,
        owner: Optional[str] = None,
        components: list[str],
        expected_counts: Optional[dict] = None,
    ) -> dict:
        from services.memory.skill_lifecycle import locked
        with locked(self.memory_manager.memory_file):
            if action not in {"reset_preview", "reset_commit"}:
                raise ValueError("action must be reset_preview|reset_commit")
            requested = []
            for component in components:
                if component not in {"memories", "graph", "ingest"}:
                    raise ValueError(f"unsupported reset component: {component}")
                if component not in requested:
                    requested.append(component)
            if not requested:
                raise ValueError("at least one reset component is required")
            expanded = list(requested)
            if "memories" in requested:
                expanded = ["memories", "graph", "ingest"]

            memories = self.memory_manager.load_all()
            owned = [entry for entry in memories if entry.get("owner") == owner]
            owned_material = sorted(
                json.dumps(
                    entry,
                    ensure_ascii=False,
                    separators=(",", ":"),
                    sort_keys=True,
                )
                for entry in owned
            )
            fingerprint = hashlib.sha256(
                json.dumps(owned_material, separators=(",", ":")).encode("utf-8")
            ).hexdigest()
            zero_fingerprint = hashlib.sha256(b"[]").hexdigest()
            snapshot = {
                "memories": {"count": len(owned), "fingerprint": fingerprint},
                "graph": {"count": 0, "fingerprint": zero_fingerprint},
                "ingest": {"count": 0, "fingerprint": zero_fingerprint},
            }
            implications = [
                "The native provider has no graph or ingest state."
            ]
            if "memories" in requested:
                implications.insert(0, "Memories expands to the graph and ingest dependency closure.")
            if action == "reset_preview":
                return {
                    "components": snapshot,
                    "expanded_components": expanded,
                    "implications": implications,
                }

            expected = expected_counts or {}
            stale = any(
                expected.get(component) != snapshot[component]
                for component in expanded
            )
            current_empty = all(snapshot[component]["count"] == 0 for component in expanded)
            if stale and not current_empty:
                raise RuntimeError("owner reset preview is stale; preview again before committing")

            if "memories" in expanded and owned:
                self.memory_manager.save(
                    [entry for entry in memories if entry.get("owner") != owner]
                )
                if self._vector_available():
                    for entry in owned:
                        if entry.get("id"):
                            self.memory_vector.remove(entry["id"])
            return {
                "complete": True,
                "categories": {
                    component: {"state": "complete", **snapshot[component]}
                    for component in expanded
                },
            }

    async def rename_owner(self, new_owner: str, *, owner: Optional[str] = None) -> Dict[str, Any]:
        from services.memory.skill_lifecycle import locked
        with locked(self.memory_manager.memory_file):
            memories = self.memory_manager.load_all()
            changed = 0
            for entry in memories:
                if entry.get("owner") == owner:
                    entry["owner"] = new_owner
                    changed += 1
            self.memory_manager.save(memories)
            return {"renamed": True, "from": owner, "to": new_owner, "counts": {"curated": changed}}

    def _vector_available(self) -> bool:
        return bool(self.memory_vector and getattr(self.memory_vector, "healthy", True))


class MemoryProviderRegistry:
    """Container for native and optional external memory providers."""

    def __init__(self, providers: Optional[Iterable[MemoryProvider]] = None):
        self._providers: Dict[str, MemoryProvider] = {}
        for provider in providers or []:
            self.register(provider)

    def register(self, provider: MemoryProvider) -> None:
        if provider.provider_id in self._providers:
            raise ValueError(f"Memory provider already registered: {provider.provider_id}")
        self._providers[provider.provider_id] = provider

    def get(self, provider_id: str) -> MemoryProvider:
        return self._providers[provider_id]

    def all(self) -> List[MemoryProvider]:
        return list(self._providers.values())

    def active(self) -> List[MemoryProvider]:
        return [provider for provider in self._providers.values() if provider.enabled]

    def get_tool_schemas(self) -> List[Dict[str, Any]]:
        schemas: List[Dict[str, Any]] = []
        seen: Dict[str, str] = {}

        for provider in self.active():
            for schema in provider.get_tool_schemas():
                name = self._tool_name(schema)
                if name in seen:
                    raise ValueError(
                        f"Memory tool name conflict: {name} from "
                        f"{provider.provider_id} already exposed by {seen[name]}"
                    )
                seen[name] = provider.provider_id
                schemas.append(schema)

        return schemas

    async def handle_tool_call(self, name: str, arguments: Dict[str, Any]) -> Any:
        provider_by_tool: Dict[str, MemoryProvider] = {}
        for provider in self.active():
            for schema in provider.get_tool_schemas():
                tool_name = self._tool_name(schema)
                if tool_name in provider_by_tool:
                    raise ValueError(
                        f"Memory tool name conflict: {tool_name} from "
                        f"{provider.provider_id} already exposed by "
                        f"{provider_by_tool[tool_name].provider_id}"
                    )
                provider_by_tool[tool_name] = provider

        provider = provider_by_tool.get(name)
        if provider:
            return await provider.handle_tool_call(name, arguments)
        raise KeyError(f"No active memory provider exposes tool {name}")

    @staticmethod
    def _tool_name(schema: Dict[str, Any]) -> str:
        if not isinstance(schema, dict):
            raise ValueError("Memory provider tool schema must be a dict")
        name = schema.get("name")
        if isinstance(name, str) and name:
            return name
        function = schema.get("function")
        if isinstance(function, dict):
            function_name = function.get("name")
            if isinstance(function_name, str) and function_name:
                return function_name
        raise ValueError("Memory provider tool schema is missing a tool name")
