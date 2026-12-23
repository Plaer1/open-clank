"""Starts one polling task per channel that is switched on AND configured; nothing else exists until then.

No adapter is constructed and no network call is made unless the global switch, the channel's switch and its secrets are
all present. The tasks are plain asyncio tasks owned by the application's startup and shutdown hooks (no scheduler, no
task store)."""
from __future__ import annotations
import asyncio
import logging
from typing import Callable

from src.openclank.channels.bridge import ChannelBridge

log = logging.getLogger(__name__)
RESTART_BACKOFF_START, RESTART_BACKOFF_MAX = 1.0, 60.0


class ChannelRunner:
    def __init__(self, store, *, global_enabled: Callable[[], bool], adapter_factories: dict[str, Callable], bridge_factory: Callable[[], ChannelBridge],
                 sleep=asyncio.sleep, on_idle: Callable[[], None] | None = None, journal=None):
        self.store, self._global, self._factories, self._bridge_factory, self._sleep = store, global_enabled, adapter_factories, bridge_factory, sleep
        self._on_idle, self._journal = on_idle, journal
        self._tasks: dict[str, asyncio.Task] = {}
        self._revisions: dict[str, int] = {}
        self._adapters: dict[str, object] = {}
        self._bridge: ChannelBridge | None = None
        self._retention_started = False

    def wanted(self) -> list[str]:
        if not self._global():
            return []
        return [n for n in self._factories if self.store.enabled(n) and self.store.configured(n)]

    async def reload(self) -> None:
        """Make the running set equal the wanted set (used at startup and after any settings change)."""
        if self._journal is not None and not self._retention_started:
            try:
                self._journal.prune()
                self._retention_started = True
            except Exception as exc:
                log.warning("channel retention unavailable: %s", type(exc).__name__)
        wanted = set(self.wanted())
        if not wanted and self._on_idle is not None:
            try:
                self._on_idle()                 # nothing is switched on: the channel API token is revoked, not left dormant
            except Exception as exc:
                log.warning("channel token revoke failed: %s", type(exc).__name__)
        for name in list(self._tasks):
            if name not in wanted or self._revisions[name] != self.store.connection_revision(name):
                await self._stop_one(name)
        if not wanted and self._bridge is not None:
            client = getattr(self._bridge, "client", None)
            if client is not None:
                await client.aclose()
            self._bridge = None
        for name in wanted - set(self._tasks):
            if self._bridge is None:
                self._bridge = self._bridge_factory()
            if self._journal is not None:
                try:
                    self._journal.recover(name)
                except Exception as exc:
                    log.warning("channel journal unavailable: %s", type(exc).__name__)
                    continue
            settings = self.store.connection(name)
            adapter = self._factories[name](settings)
            adapter.connection_revision = settings.revision
            self._revisions[name] = settings.revision
            self._adapters[name] = adapter
            self._tasks[name] = asyncio.create_task(self._supervise(name, adapter))

    async def _supervise(self, name: str, adapter) -> None:
        recovery = [asyncio.create_task(self._deliver(adapter)) for _ in range(4)] if (
            self._journal is not None and not getattr(adapter, "callback_only", False)
        ) else []
        backoff = RESTART_BACKOFF_START
        try:
            while self.store.enabled(name):
                try:
                    if self._journal is None:
                        await adapter.run(lambda inbound: self._bridge.handle(adapter, inbound))
                    else:
                        await adapter.run(lambda inbound: self._bridge.handle(adapter, inbound, background=True))
                    return
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    log.warning("channel %s stopped: %s", name, type(exc).__name__)
                    await self._sleep(backoff)
                    backoff = min(backoff * 2, RESTART_BACKOFF_MAX)
        finally:
            for worker in recovery:
                worker.cancel()
            if recovery:
                await asyncio.gather(*recovery, return_exceptions=True)

    async def _deliver(self, adapter) -> None:
        while True:
            try:
                await self._bridge.flush(adapter)
            except Exception as exc:
                log.warning("channel delivery queue unavailable: %s", type(exc).__name__)
            await asyncio.sleep(1)

    async def _stop_one(self, name: str) -> None:
        self._revisions.pop(name, None)
        task = self._tasks.pop(name, None)
        if task:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):
                pass
        if self._bridge is not None and self._journal is not None:
            await self._bridge.stop_channel(name)
        adapter = self._adapters.pop(name, None)
        if adapter is not None:
            try:
                await adapter.aclose()
            except Exception:
                pass

    async def stop(self) -> None:
        for name in list(self._tasks):
            await self._stop_one(name)
        if self._bridge is not None:
            try:
                await self._bridge.client.aclose()
            except Exception:
                pass
            self._bridge = None

    async def erase_owner(self, owner: str, account: str) -> None:
        if self.store.erase_owner(owner, account):
            await self.stop()
        if self._journal is not None:
            self._journal.erase_owner(owner, account)

    def running(self) -> list[str]:
        return sorted(self._tasks)
