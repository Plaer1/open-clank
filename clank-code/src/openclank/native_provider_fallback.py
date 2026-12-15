"""Host authority for the saved cross-model coordinator's native main attempt."""

from __future__ import annotations

import json
import secrets
import asyncio
from dataclasses import dataclass, field
from typing import Any, Callable

from .foreground_admission import NativeForegroundProof
from .provider_human_policy import CapturedProviderPolicy


def _encode(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


@dataclass(frozen=True)
class NativeProviderFallbackAdmission:
    foreground: NativeForegroundProof = field(repr=False)
    selection: CapturedProviderPolicy = field(repr=False)
    _callback: Any = field(repr=False)
    _current: Callable[[], bool] = field(repr=False)
    session_id: str
    execution_revision: int
    generation: int
    owner_epoch: int
    model_request_options_json: str
    root_nonce: str = field(default_factory=lambda: secrets.token_hex(32), init=False)
    _loop: asyncio.AbstractEventLoop = field(default_factory=asyncio.get_running_loop, init=False, repr=False)
    actor_id = "main"

    @property
    def owner(self) -> str:
        return self.foreground.owner

    @property
    def account_id(self) -> str:
        return self.foreground.account_id

    @property
    def chat_id(self) -> str:
        return self.foreground.chat_id

    @property
    def root_id(self) -> str:
        return self.foreground.root_operation_id

    @property
    def inner_turn_id(self) -> str:
        return self.root_id

    @property
    def holder_id(self) -> str:
        return self._callback.holder_id

    @property
    def provider_id(self) -> str:
        return self.selection.connection_id

    @property
    def model_id(self) -> str:
        return self.selection.model_id

    @property
    def option_context_json(self) -> str:
        return _encode({
            "mainOptionCandidate": json.loads(self.selection.candidate_json),
            "modelRequestOptions": json.loads(self.model_request_options_json),
        })

    def assert_current(self) -> None:
        if (type(self.foreground) is not NativeForegroundProof
                or type(self.selection) is not CapturedProviderPolicy
                or (self.selection.owner, self.selection.account_id, self.selection.chat_id) != (
                    self.owner, self.account_id, self.chat_id)
                or self._callback.owner != self.owner
                or self.selection._admission._store is not self._callback._store
                or self.selection._admission._admission is not self.foreground._admission
                or not self.session_id or type(self.execution_revision) is not int or self.execution_revision < 1
                or type(self.generation) is not int or self.generation < 1
                or type(self.owner_epoch) is not int or self.owner_epoch < 0
                or self._callback._generation_closed.is_set()):
            raise ValueError("native provider fallback authority changed")
        self.selection.assert_current()
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            loop = None
        if loop is self._loop:
            current = self._check_foreground()
        else:
            async def check():
                return self._check_foreground()

            if not self._loop.is_running():
                raise ValueError("native provider fallback loop unavailable")
            pending = asyncio.run_coroutine_threadsafe(check(), self._loop)
            try:
                current = pending.result(timeout=1)
            except TimeoutError:
                pending.cancel()
                raise ValueError("native provider fallback loop unavailable") from None
        if not current:
            raise ValueError("native provider fallback authority changed")

    def _check_foreground(self) -> bool:
        return self._current() is True and self.foreground.current(self.owner, self.chat_id, self.root_id)


@dataclass(frozen=True)
class NativeFreshFallbackBinding:
    admission: NativeProviderFallbackAdmission = field(repr=False)
    request_json: str

    @property
    def callback(self):
        return self.admission._callback

    @property
    def selection(self) -> CapturedProviderPolicy:
        return self.admission.selection

    @property
    def candidate_json(self) -> str:
        return self.selection.candidate_json

    @property
    def root_nonce(self) -> str:
        return self.admission.root_nonce

    def assert_current(self) -> None:
        if type(self.admission) is not NativeProviderFallbackAdmission:
            raise ValueError("native provider fallback authority unavailable")
        self.admission.assert_current()
