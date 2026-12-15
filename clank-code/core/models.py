# core/models.py
"""
Pure data models — no database logic, no side effects.

These are simple datacontainers. All persistence is handled by SessionManager.
"""

from dataclasses import dataclass, field
from threading import RLock
from typing import Dict, List, Any, Optional, TYPE_CHECKING

if TYPE_CHECKING:
    from .session_manager import SessionManager

# Module-level session manager singleton (single source of truth)
_SESSION_MANAGER_INSTANCE: Optional["SessionManager"] = None


def set_session_manager_instance(manager: "SessionManager"):
    """Set the global SessionManager singleton."""
    global _SESSION_MANAGER_INSTANCE
    _SESSION_MANAGER_INSTANCE = manager


def get_session_manager_instance() -> Optional["SessionManager"]:
    """Get the global SessionManager singleton."""
    return _SESSION_MANAGER_INSTANCE


# Keep legacy name for backward compatibility
set_session_manager = set_session_manager_instance
get_session_manager = get_session_manager_instance


@dataclass
class ChatMessage:
    """A single chat message."""
    role: str
    content: str
    metadata: Optional[Dict[str, Any]] = None
    # Server-reserved durable identity. It lets a root operation be handed to
    # preprocessing children before the message insert while remaining the
    # actual chat_messages primary key. It is never accepted from API input or
    # included as a separate response field.
    persistence_id: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        """Convert to dict for API responses."""
        result = {"role": self.role, "content": self.content}
        if self.metadata:
            result["metadata"] = self.metadata
        return result

    def get(self, key: str, default=None):
        """Dict-like access for compatibility."""
        return getattr(self, key, default)


@dataclass
class Session:
    """A chat session — pure data container.

    ``.history`` is the authoritative mutable message list. Callers may
    read, append, pop, or reassign it directly — these changes take
    effect immediately. ``_history`` remains a compatibility alias that
    always resolves to the authoritative ``history`` list.

    Each session gets its own unique history list at construction time
    (the dataclass default is never shared between instances).
    """

    id: str
    name: str
    endpoint_url: str
    model: str
    endpoint_id: Optional[str] = None
    rag: bool = False
    archived: bool = False
    headers: Optional[Dict[str, str]] = None
    history: List[ChatMessage] = None
    owner: Optional[str] = None
    is_important: bool = False
    message_count: int = 0
    incognito: bool = False
    # Stable normalized provider execution identity. The endpoint fields above
    # remain a nonsecret compatibility projection for existing clients.
    provider_model_route_id: Optional[str] = None
    # Stable server Workspace identity. The physical path is derived only
    # after current policy resolution for each turn.
    workspace_id: Optional[str] = None
    response_style: str = 'normal'
    response_style_revision: int = 0
    _history_lock: Any = field(default_factory=RLock, init=False, repr=False, compare=False)

    def __post_init__(self):
        if self.headers is None:
            self.headers = {}
        # Ensure each session gets its OWN list (not the shared dataclass default)
        if self.history is None:
            self.history = []

    @property
    def _history(self) -> List[ChatMessage]:
        """Compatibility alias for callers that still reference ``_history``."""
        return self.history

    @_history.setter
    def _history(self, messages: List[ChatMessage]):
        self.history = messages

    def add_message(self, message: ChatMessage, *, origin_admission=None, connector_guard=None, channel_guard=None,
                    tui_guard=None, native_reply=None):
        """
        Add a message to this session.

        Appends to the authoritative history list and increments
        message_count. Delegates to SessionManager for persistence
        if available.
        """
        if origin_admission is not None:
            from src.openclank.chat_source_bridge import HostOriginAdmission
            if type(origin_admission) is not HostOriginAdmission:
                raise TypeError("trusted host origin admission required")
        if (channel_guard is not None or tui_guard is not None or native_reply is not None) and _SESSION_MANAGER_INSTANCE is None:
            raise RuntimeError('Channel persistence authority unavailable')
        with self._history_lock:
            if _SESSION_MANAGER_INSTANCE:
                cached = _SESSION_MANAGER_INSTANCE.sessions.get(self.id)
                if cached is not None and cached is not self:
                    raise RuntimeError('Session cache changed')
            self.history.append(message)
            self.message_count = len(self.history)

            # Delegate to session manager for persistence. A failed commit must not
            # leave an in-memory message that the stream can mistake for durable.
            if _SESSION_MANAGER_INSTANCE:
                try:
                    kwargs = {}
                    if origin_admission is not None: kwargs['origin_admission'] = origin_admission
                    if connector_guard is not None: kwargs['connector_guard'] = connector_guard
                    if channel_guard is not None: kwargs['channel_guard'] = channel_guard
                    if tui_guard is not None: kwargs['tui_guard'] = tui_guard
                    if native_reply is not None: kwargs['native_reply'] = native_reply
                    persisted = _SESSION_MANAGER_INSTANCE._persist_message(self.id, message, **kwargs)
                    if not persisted:
                        raise RuntimeError(f"Session {self.id} no longer exists")
                except Exception:
                    if self.history and self.history[-1] is message:
                        self.history.pop()
                    else:
                        self.history = [item for item in self.history if item is not message]
                    self.message_count = len(self.history)
                    raise

    def get_context_messages(self) -> List[Dict[str, Any]]:
        """Get messages in format for LLM API.

        Slash-command / setup replies are persisted to history so they render
        in the transcript, but they are UI chatter (e.g. ``/setup ...`` and its
        status lines) the user never meant as conversation. They carry
        ``metadata.source == "slash"``; exclude them here so they never reach
        the model. Display/history-load paths use the raw ``history`` and are
        unaffected.
        """
        return [
            msg.to_dict()
            for msg in self.history
            if (msg.metadata or {}).get("source") != "slash"
        ]

    def get(self, key: str, default=None):
        """Dict-like access for compatibility."""
        return getattr(self, key, default)

    def __getitem__(self, key: str):
        """Allow session['field'] syntax."""
        return getattr(self, key)
