"""Local Bash sessions for commands authorized by the calling tool."""

import asyncio
import codecs
import os
import secrets
import shlex
import signal
import sys
import tempfile
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path


class ShellError(RuntimeError):
    """Bash exited or could not finish an invocation."""


@dataclass(frozen=True)
class ShellResult:
    returncode: int
    output: str
    cwd: Path
    truncated: bool


@dataclass
class _Session:
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    callers: int = 0
    closed: bool = False
    idle: asyncio.TimerHandle | None = None
    process: asyncio.subprocess.Process | None = None
    directory: tempfile.TemporaryDirectory | None = None
    wrapped_cwd: Path | None = None
    wrapped_cwd_identity: tuple[int, int] | None = None


class PersistentShellPool:
    def __init__(self, *, idle_seconds: float = 900, max_output_bytes: int = 128 * 1024):
        self._idle_seconds = idle_seconds
        self._max_output_bytes = max_output_bytes
        self._sessions: dict[tuple[str, ...], _Session] = {}
        self._reaping: set[asyncio.Task] = set()
        self._closed = False

    async def run(
        self,
        *,
        key: tuple[str, ...],
        command: str,
        cwd: str | Path,
        env: Mapping[str, str],
        on_output: Callable[[str], Awaitable[None]] | None = None,
        timeout: float | None = None,
        before_run: Callable[[Path], Awaitable[None]] | None = None,
        argv_factory: Callable[[Path], Sequence[str]] | None = None,
    ) -> ShellResult:
        """Run after checking the selected cwd under the session lock.

        A containment wrapper must expose the private output directory at the
        same absolute path inside the worker and end its children on shutdown.
        """
        if self._closed or sys.platform != 'linux':
            raise ShellError('Persistent Bash is unavailable')
        if not key or not all(key) or '\0' in command:
            raise ValueError('Invalid Bash session identity or command')
        session = self._sessions.setdefault(key, _Session())
        session.callers += 1
        if session.idle is not None:
            session.idle.cancel()
            session.idle = None
        try:
            async with session.lock:
                if self._closed or session.closed:
                    raise ShellError('Persistent Bash is closed')
                workspace = Path(cwd).resolve()
                current_cwd = self._live_cwd(session, workspace)
                if current_cwd is None:
                    await self._stop(session)
                    current_cwd = workspace
                if before_run is not None:
                    checked_identity = self._directory_identity(current_cwd)
                    await before_run(current_cwd)
                    if (
                        checked_identity != self._directory_identity(current_cwd)
                        or (session.process is not None and self._live_cwd(session, workspace) != current_cwd)
                    ):
                        raise ShellError('Persistent Bash working directory changed during approval')
                if self._closed or session.closed:
                    raise ShellError('Persistent Bash is closed')
                try:
                    async with asyncio.timeout(timeout):
                        if session.process is None:
                            await self._start(session, current_cwd, env, argv_factory)
                        if self._closed or session.closed:
                            raise ShellError('Persistent Bash is closed')
                        result = await self._invoke(session, command, on_output)
                        if session.wrapped_cwd is not None:
                            session.wrapped_cwd = result.cwd
                            session.wrapped_cwd_identity = self._directory_identity(result.cwd)
                        return result
                except BaseException:
                    await self._stop(session)
                    raise
        finally:
            session.callers -= 1
            if not session.callers and not self._closed and not session.closed:
                if session.process is None:
                    self._sessions.pop(key, None)
                else:
                    session.idle = asyncio.get_running_loop().call_later(
                        self._idle_seconds, self._expire, key
                    )

    @staticmethod
    def _live_cwd(session: _Session, workspace: Path) -> Path | None:
        process = session.process
        if process is None or process.returncode is not None:
            return None
        try:
            cwd = session.wrapped_cwd or Path(os.readlink(f'/proc/{process.pid}/cwd'))
            cwd = cwd.resolve(strict=True)
        except (OSError, RuntimeError):
            return None
        if session.wrapped_cwd is not None and (
            cwd != session.wrapped_cwd
            or session.wrapped_cwd_identity is None
            or PersistentShellPool._directory_identity(cwd) != session.wrapped_cwd_identity
        ):
            return None
        if cwd.is_dir() and cwd.is_relative_to(workspace):
            return cwd
        return None

    @staticmethod
    def _directory_identity(cwd: Path) -> tuple[int, int] | None:
        try:
            info = cwd.stat()
        except OSError:
            return None
        return info.st_dev, info.st_ino

    async def _start(self, session, cwd, env, argv_factory) -> None:
        # An explicit baseline prevents startup files and inherited host credentials.
        startup_env = {
            name: value for name, value in env.items()
            if name not in {'BASH_ENV', 'ENV', 'SHELLOPTS', 'BASHOPTS'}
            and not name.startswith('BASH_FUNC_')
        }
        session.directory = tempfile.TemporaryDirectory(prefix='openclank-bash-')
        argv = ('/bin/bash', '--noprofile', '--norc')
        if argv_factory is not None:
            argv = argv_factory(Path(session.directory.name))
            session.wrapped_cwd = cwd
        creation = asyncio.create_task(asyncio.create_subprocess_exec(
            *argv,
            cwd=cwd, env=startup_env, start_new_session=True,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        ))
        try:
            session.process = await asyncio.shield(creation)
        except asyncio.CancelledError:
            # Subprocess creation can already have forked when cancellation arrives.
            session.process = await creation
            raise

    async def _invoke(self, session, command, on_output) -> ShellResult:
        # Each invocation owns its output pipe. Background writers can never write
        # into a later invocation's pipe. Status and cwd use Bash's separate stdout.
        token = secrets.token_hex(16)
        marker = b'\x1e' + token.encode('ascii') + b'\x1f'
        process = session.process
        fifo = os.path.join(session.directory.name, f'output-{token}')
        os.mkfifo(fifo, 0o600)
        try:
            redirect = shlex.quote(fifo)
            reader = asyncio.StreamReader()
            protocol = asyncio.StreamReaderProtocol(reader)
            # Keep a write end open until the invocation completes. A transient
            # lack of writers before Bash opens the FIFO must not signal EOF.
            with os.fdopen(os.open(fifo, os.O_RDWR | os.O_NONBLOCK), 'rb', buffering=0) as pipe:
                transport, _ = await asyncio.get_running_loop().connect_read_pipe(lambda: protocol, pipe)
                output = asyncio.create_task(self._read_output(reader, marker, on_output))
                metadata = asyncio.create_task(self._read_metadata(process.stdout))
                stopped = asyncio.create_task(process.wait())
                try:
                    script = (
                        f'builtin eval -- {shlex.quote(command)} </dev/null >{redirect} 2>&1\n'
                        "builtin printf '%d\\000' \"$?\"\n"
                        'builtin pwd -P\n'
                        "builtin printf '\\000'\n"
                        f"builtin printf '\\036%s\\037' {token} >{redirect}\n"
                    )
                    process.stdin.write(script.encode('utf-8', errors='surrogateescape'))
                    await process.stdin.drain()
                    done, _ = await asyncio.wait((output, stopped), return_when=asyncio.FIRST_COMPLETED)
                    if output not in done:
                        raise ShellError(f'Persistent Bash exited with status {stopped.result()}')
                    content, truncated = output.result()
                    returncode, cwd = await metadata
                    return ShellResult(returncode, content, cwd, truncated)
                except (ConnectionError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ValueError) as error:
                    raise ShellError('Persistent Bash lost its command stream') from error
                finally:
                    transport.close()
                    output.cancel()
                    metadata.cancel()
                    stopped.cancel()
                    await asyncio.gather(output, metadata, stopped, return_exceptions=True)
        finally:
            Path(fifo).unlink(missing_ok=True)

    @staticmethod
    async def _read_metadata(reader: asyncio.StreamReader) -> tuple[int, Path]:
        status = await reader.readuntil(b'\0')
        raw_cwd = await reader.readuntil(b'\0')
        if not raw_cwd.startswith(b'/') or not raw_cwd.endswith(b'\n\0'):
            raise ShellError('Persistent Bash could not resolve its working directory')
        return int(status[:-1]), Path(os.fsdecode(raw_cwd[:-2]))

    async def _read_output(self, reader, marker, on_output) -> tuple[str, bool]:
        decoder = codecs.getincrementaldecoder('utf-8')(errors='replace')
        streaming_decoder = codecs.getincrementaldecoder('utf-8')(errors='replace')
        remaining = self._max_output_bytes
        parts = []
        truncated = False
        pending = b''
        while chunk := await reader.read(16384):
            pending += chunk
            end = pending.find(marker)
            if end >= 0:
                consumed = end
            else:
                # A possible split marker must start near the end of the buffer.
                start = pending.rfind(marker[:1], max(0, len(pending) - len(marker) + 1))
                consumed = start if start >= 0 and marker.startswith(pending[start:]) else len(pending)
            data, pending = pending[:consumed], pending[consumed:]
            accepted = data[:remaining]
            remaining -= len(accepted)
            truncated |= len(accepted) < len(data)
            decoded = decoder.decode(accepted, final=end >= 0)
            if decoded:
                parts.append(decoded)
            if on_output is not None:
                streamed = streaming_decoder.decode(data, final=end >= 0)
                if streamed:
                    await on_output(streamed)
            if end >= 0:
                return ''.join(parts), truncated
        raise ShellError('Persistent Bash lost its output stream')

    def _expire(self, key: tuple[str, ...]) -> None:
        session = self._sessions.pop(key)
        task = asyncio.create_task(self._stop(session))
        self._reaping.add(task)
        task.add_done_callback(self._reaping.discard)

    @staticmethod
    async def _stop(session: _Session) -> None:
        process, session.process = session.process, None
        directory, session.directory = session.directory, None
        session.wrapped_cwd = None
        session.wrapped_cwd_identity = None
        try:
            if process is not None:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.stdin.close()
                await process.wait()
        finally:
            if directory is not None:
                directory.cleanup()

    async def _close_session(self, session: _Session) -> None:
        session.closed = True
        if session.idle is not None:
            session.idle.cancel()
        await self._stop(session)
        # Join an invocation that was still starting during shutdown.
        async with session.lock:
            await self._stop(session)

    async def discard(self, key: tuple[str, ...]) -> None:
        session = self._sessions.pop(key, None)
        if session is not None:
            await self._close_session(session)

    async def aclose(self) -> None:
        self._closed = True
        sessions, self._sessions = self._sessions, {}
        await asyncio.gather(
            *(self._close_session(session) for session in sessions.values()), *self._reaping
        )
