"""Private, typed host transport for the Rust agent supervisor."""

from __future__ import annotations

import asyncio
from contextlib import suppress
from itertools import count
import os
import re
from typing import Any

from google.protobuf.message import DecodeError

from .generated.openclank_agent_supervisor_v1_pb2 import HostBusReply, HostBusRequest

_VERSION = 1
_PREFACE = b"OCB1"
_PREFACE_TIMEOUT = 10
_PIPE_NAME = re.compile(r"\\\\\.\\pipe\\openclank-supervisor-[0-9a-f]{32}")
_MAX_FRAME_BYTES = 4 * 1024 * 1024
_OPERATIONS = {
    "Negotiate": ("negotiate", False),
    "Health": ("health", False),
    "OpenOwnerRuntime": ("open_owner_runtime", False),
    "ActivateDriverCallback": ("activate_driver_callback", False),
    "OpenSession": ("open_session", False),
    "CloseSession": ("close_session", False),
    "ActorInput": ("actor_input", False),
    "ReadSessionMessages": ("read_session_messages", False),
    "AttachSemantic": ("attach_semantic", True),
    "AckSemantic": ("ack_semantic", False),
    "RunTurn": ("run_turn", True),
    "PrepareWarmDriver": ("prepare_warm_driver", False),
    "RetireWarmDriver": ("retire_warm_driver", False),
    "CancelTurn": ("cancel_turn", False),
    "ResolveNativeQuestion": ("resolve_native_question", False),
    "ResolveNativeFileRead": ("resolve_native_file_read", False),
    "ResolveNativePermission": ("resolve_native_permission", False),
    "ReadToolRoster": ("read_tool_roster", False),
    "RetireOwnerRuntime": ("retire_owner_runtime", False),
}


class SupervisorHostBusError(ConnectionError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class SupervisorHostBus:
    """Retain one ordered control handle and one private handle per stream."""

    def __init__(self, socket_path: str) -> None:
        self.socket_path = socket_path
        self.expected_windows_pid: int | None = None
        self._control: tuple[asyncio.StreamReader, asyncio.StreamWriter] | None = None
        self._lock = asyncio.Lock()
        self._session_handles = asyncio.Semaphore(12)
        self._ids = count(1)
        self._writers: set[asyncio.StreamWriter] = set()
        self._closed = False

    def __getattr__(self, name: str):
        try:
            operation, streaming = _OPERATIONS[name]
        except KeyError:
            raise AttributeError(name) from None

        def call(request, *, metadata):
            session_binding = dict(metadata)["x-open-clank-session"]
            frame = HostBusRequest(version=_VERSION, session_binding=session_binding)
            getattr(frame, operation).CopyFrom(request)
            if streaming:
                return self._stream(frame, operation)
            return self._unary(frame, operation)

        return call

    async def _open(self):
        if self._closed:
            raise SupervisorHostBusError("closed", "supervisor host bus is closed")
        if os.name == "nt":
            if not _PIPE_NAME.fullmatch(self.socket_path):
                raise SupervisorHostBusError("invalid_endpoint", "expected a private supervisor named pipe")
            loop = asyncio.get_running_loop()
            create_pipe = getattr(loop, "create_pipe_connection", None)
            if create_pipe is None:
                raise SupervisorHostBusError("unsupported_transport", "supervisor named pipes require a Proactor event loop")
            reader = asyncio.StreamReader()
            protocol = asyncio.StreamReaderProtocol(reader)
            transport, _ = await create_pipe(lambda: protocol, self.socket_path)
            writer = asyncio.StreamWriter(transport, protocol, reader, loop)
            if self.expected_windows_pid is not None:
                from .windows_driver_callback_pipe import server_pid
                if server_pid(writer) != self.expected_windows_pid:
                    await self._close_writer(writer)
                    raise SupervisorHostBusError("peer_mismatch", "unexpected Windows supervisor process")
        else:
            reader, writer = await asyncio.open_unix_connection(self.socket_path)
        if self._closed:
            await self._close_writer(writer)
            raise SupervisorHostBusError("closed", "supervisor host bus is closed")
        self._writers.add(writer)
        try:
            try:
                preface = await asyncio.wait_for(reader.readexactly(len(_PREFACE)), _PREFACE_TIMEOUT)
            except (asyncio.IncompleteReadError, TimeoutError) as error:
                raise SupervisorHostBusError("incompatible_peer", "supervisor host bus preface is missing") from error
            if preface != _PREFACE:
                raise SupervisorHostBusError("incompatible_peer", "unsupported supervisor host bus preface")
        except BaseException:
            await self._close_writer(writer)
            raise
        return reader, writer

    async def _close_writer(self, writer: asyncio.StreamWriter) -> None:
        self._writers.discard(writer)
        writer.close()
        with suppress(OSError):
            await writer.wait_closed()

    @staticmethod
    async def _write(writer: asyncio.StreamWriter, frame: HostBusRequest) -> None:
        if frame.ByteSize() > _MAX_FRAME_BYTES:
            raise SupervisorHostBusError("invalid_frame", "supervisor request is oversized")
        payload = frame.SerializeToString()
        writer.write(len(payload).to_bytes(4, "big") + payload)
        await writer.drain()

    @staticmethod
    async def _read(reader: asyncio.StreamReader, call_id: int) -> HostBusReply:
        try:
            size = int.from_bytes(await reader.readexactly(4), "big")
            if not 0 < size <= _MAX_FRAME_BYTES:
                raise SupervisorHostBusError("invalid_frame", "supervisor reply length is invalid")
            reply = HostBusReply.FromString(await reader.readexactly(size))
        except asyncio.IncompleteReadError as error:
            raise SupervisorHostBusError("peer_closed", "supervisor closed before a terminal reply") from error
        except DecodeError as error:
            raise SupervisorHostBusError("invalid_frame", "supervisor reply is malformed") from error
        if reply.version != _VERSION:
            raise SupervisorHostBusError("incompatible_peer", "unsupported supervisor host bus version")
        if reply.call_id != call_id:
            raise SupervisorHostBusError("invalid_call_id", "supervisor reply belongs to a different call")
        if reply.HasField("error"):
            if not reply.terminal:
                raise SupervisorHostBusError("invalid_frame", "supervisor bus error must be terminal")
            raise SupervisorHostBusError(reply.error.code, reply.error.safe_message)
        return reply

    async def _unary(self, frame: HostBusRequest, operation: str) -> Any:
        # These calls can wait for the owner actor to finish its current turn.
        # Keep the shared control handle free so permission replies and Stop
        # can finish that very turn. Bound concurrent inspectors per client.
        if operation in {"open_session", "close_session", "actor_input", "read_session_messages", "read_tool_roster"}:
            async with self._session_handles:
                reader, writer = await self._open()
                try:
                    return await self._unary_reply(reader, writer, frame, operation)
                finally:
                    await self._close_writer(writer)
        async with self._lock:
            if self._control is None:
                self._control = await self._open()
            reader, writer = self._control
            try:
                return await self._unary_reply(reader, writer, frame, operation)
            except BaseException:
                self._control = None
                await self._close_writer(writer)
                raise

    async def _unary_reply(self, reader, writer, frame, operation):
        frame.call_id = next(self._ids)
        await self._write(writer, frame)
        reply = await self._read(reader, frame.call_id)
        if not reply.terminal or not reply.HasField(operation):
            raise SupervisorHostBusError("invalid_frame", "supervisor unary reply has an invalid shape")
        return getattr(reply, operation)

    async def _stream(self, frame: HostBusRequest, operation: str):
        frame.call_id = next(self._ids)
        reader, writer = await self._open()
        try:
            await self._write(writer, frame)
            while True:
                reply = await self._read(reader, frame.call_id)
                if reply.terminal and reply.WhichOneof("outcome") is None:
                    return
                if reply.terminal or not reply.HasField(operation):
                    raise SupervisorHostBusError("invalid_frame", "supervisor stream reply has an invalid shape")
                yield getattr(reply, operation)
        finally:
            await self._close_writer(writer)

    async def close(self) -> None:
        self._closed = True
        self._control = None
        await asyncio.gather(*(self._close_writer(writer) for writer in tuple(self._writers)))
