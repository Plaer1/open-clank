"""In-process origin for an admitted channel event. A bearer alone cannot supply it."""
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Awaitable, Callable

from src.openclank.channels.base import Limits
from src.openclank.channels.journal import ChannelJournal, Source

current_channel_turn = ContextVar("current_channel_turn", default=None)


@dataclass(frozen=True)
class ChannelTurnGuard:
    journal: ChannelJournal
    source: Source
    root_id: str
    session: str
    limits: Limits
    source_current: Callable[[], bool]
    notice: Callable[[], Awaitable[None]]
    credential_current: Callable[[], bool] = lambda: False
    images: list[str] = field(default_factory=list)

    @property
    def owner(self):
        return self.source.owner

    @property
    def account(self):
        return self.source.account

    def assert_current(self):
        if self.source_current() is not True or self.credential_current() is not True:
            raise PermissionError("Channel event authorization changed")

    def prepare(self, session, message):
        self.assert_current()
        if (session is None or session.owner != self.owner or session.id != self.session
                or session.archived or message.role not in ("user", "assistant")):
            raise PermissionError("Channel session binding changed")

    def before_commit(self, db, message, message_id, content):
        self.assert_current()
        if message.role == "user":
            self.journal.admit(db, self.root_id, self.source, self.session, message_id)
        else:
            self.journal.conclude(db, self.root_id, self.session, message_id, content, self.images, self.limits)
