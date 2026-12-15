"""PID-bound, current-user Windows named pipe for direct driver credentials."""

from __future__ import annotations

import asyncio
import ctypes
from ctypes import wintypes
import re
from collections.abc import Awaitable, Callable
from contextlib import suppress

from asyncio.windows_utils import PipeHandle

_PREFIX = r"\\.\pipe\openclank-driver-callback-"
_KERNEL = ctypes.WinDLL("kernel32", use_last_error=True)
_ADVAPI = ctypes.WinDLL("advapi32", use_last_error=True)


def _api(dll, name, result, *arguments):
    function = getattr(dll, name)
    function.restype = result
    function.argtypes = arguments
    return function


class _SecurityAttributes(ctypes.Structure):
    _fields_ = [
        ("length", wintypes.DWORD),
        ("descriptor", ctypes.c_void_p),
        ("inherit", wintypes.BOOL),
    ]


_handle_out = ctypes.POINTER(wintypes.HANDLE)
_dword_out = ctypes.POINTER(wintypes.DWORD)
_current_process = _api(_KERNEL, "GetCurrentProcess", wintypes.HANDLE)
_open_token = _api(_ADVAPI, "OpenProcessToken", wintypes.BOOL, wintypes.HANDLE, wintypes.DWORD, _handle_out)
_token_info = _api(_ADVAPI, "GetTokenInformation", wintypes.BOOL,
                   wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, _dword_out)
_sid_to_text = _api(_ADVAPI, "ConvertSidToStringSidW", wintypes.BOOL, ctypes.c_void_p, _handle_out)
_sddl = _api(_ADVAPI, "ConvertStringSecurityDescriptorToSecurityDescriptorW", wintypes.BOOL,
             wintypes.LPCWSTR, wintypes.DWORD, _handle_out, _dword_out)
_local_free = _api(_KERNEL, "LocalFree", wintypes.HANDLE, wintypes.HANDLE)
_close_handle = _api(_KERNEL, "CloseHandle", wintypes.BOOL, wintypes.HANDLE)
_create_pipe = _api(_KERNEL, "CreateNamedPipeW", wintypes.HANDLE,
                    wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD,
                    wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(_SecurityAttributes))
_client_pid = _api(_KERNEL, "GetNamedPipeClientProcessId", wintypes.BOOL, wintypes.HANDLE, _dword_out)
_open_process = _api(_KERNEL, "OpenProcess", wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
_filetime = ctypes.POINTER(wintypes.FILETIME)
_process_times = _api(_KERNEL, "GetProcessTimes", wintypes.BOOL, wintypes.HANDLE, *([_filetime] * 4))


def _current_sid() -> str:
    token = wintypes.HANDLE()
    if not _open_token(_current_process(), 0x8, ctypes.byref(token)):  # TOKEN_QUERY
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        needed = wintypes.DWORD()
        _token_info(token, 1, None, 0, ctypes.byref(needed))  # TokenUser
        if needed.value < ctypes.sizeof(ctypes.c_void_p) or ctypes.get_last_error() != 122:
            raise ctypes.WinError(ctypes.get_last_error())
        storage = ctypes.create_string_buffer(needed.value)
        if not _token_info(token, 1, storage, needed, ctypes.byref(needed)):
            raise ctypes.WinError(ctypes.get_last_error())
        sid_pointer = ctypes.cast(storage, ctypes.POINTER(ctypes.c_void_p)).contents
        sid_text = wintypes.HANDLE()
        if not _sid_to_text(sid_pointer, ctypes.byref(sid_text)):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            return ctypes.wstring_at(sid_text)
        finally:
            _local_free(sid_text)
    finally:
        _close_handle(token)


def _descriptor() -> wintypes.HANDLE:
    descriptor = wintypes.HANDLE()
    if not _sddl(f"D:P(A;;GA;;;{_current_sid()})", 1, ctypes.byref(descriptor), None):
        raise ctypes.WinError(ctypes.get_last_error())
    return descriptor


def windows_directory() -> str:
    get_directory = _api(_KERNEL, "GetWindowsDirectoryW", wintypes.UINT, wintypes.LPWSTR, wintypes.UINT)
    storage = ctypes.create_unicode_buffer(32768)
    size = get_directory(storage, len(storage))
    if not 0 < size < len(storage):
        raise ctypes.WinError(ctypes.get_last_error())
    return storage.value


def private_directory(path) -> bool:
    # mkdir(mode=0700) on Windows Python 3.13+ grants the user, SYSTEM and administrators.
    # Check existing and inherited child directories against the same principal set.
    info = _api(_ADVAPI, "GetNamedSecurityInfoW", wintypes.DWORD, wintypes.LPCWSTR,
                wintypes.DWORD, wintypes.DWORD, _handle_out, _handle_out, _handle_out, _handle_out, _handle_out)
    get_ace = _api(_ADVAPI, "GetAce", wintypes.BOOL, wintypes.HANDLE, wintypes.DWORD, _handle_out)
    owner, acl, desc = (wintypes.HANDLE() for _ in range(3))

    def sid_at(pointer):
        string = wintypes.HANDLE()
        if not _sid_to_text(pointer, ctypes.byref(string)):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            return ctypes.wstring_at(string)
        finally:
            _local_free(string)

    code = info(str(path), 1, 5, ctypes.byref(owner), None, ctypes.byref(acl), None, ctypes.byref(desc))
    if code:
        raise ctypes.WinError(code)
    try:
        permitted = {_current_sid(), "S-1-5-18", "S-1-5-32-544"}
        if not owner.value or sid_at(owner) not in permitted or not acl.value:
            return False
        # OWNER RIGHTS resolves to the directory owner checked above (Python mkdir 0700).
        permitted.add("S-1-3-4")
        # ACL.AceCount and ACCESS_ALLOWED_ACE.SidStart are fixed Win32 structure offsets.
        count = wintypes.WORD.from_address(acl.value + 4).value
        for index in range(count):
            ace = wintypes.HANDLE()
            if not get_ace(acl, index, ctypes.byref(ace)):
                raise ctypes.WinError(ctypes.get_last_error())
            kind = ctypes.c_ubyte.from_address(ace.value).value
            if kind == 1:  # ACCESS_DENIED_ACE grants no rights.
                continue
            if kind != 0 or sid_at(ace.value + 8) not in permitted:
                return False
        return count > 0
    finally:
        _local_free(desc)


def server_pid(writer) -> int | None:
    pipe = writer.get_extra_info("pipe")
    query = _api(_KERNEL, "GetNamedPipeServerProcessId", wintypes.BOOL, wintypes.HANDLE, _dword_out)
    pid = wintypes.DWORD()
    return pid.value if pipe and query(pipe.fileno(), ctypes.byref(pid)) else None


def process_start_token(pid: int) -> str | None:
    process = _open_process(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not process:
        return None
    try:
        birth, exit_time, kernel, user = (wintypes.FILETIME() for _ in range(4))
        if not _process_times(process, *(ctypes.byref(value) for value in (birth, exit_time, kernel, user))):
            return None
        return f"windows:{(birth.dwHighDateTime << 32) | birth.dwLowDateTime}"
    finally:
        _close_handle(process)


def client_pid(writer: asyncio.StreamWriter) -> int | None:
    pipe = writer.get_extra_info("pipe")
    if pipe is None:
        return None
    pid = wintypes.DWORD()
    if not _client_pid(pipe.fileno(), ctypes.byref(pid)):
        return None
    return pid.value


def endpoint(registration_id: str) -> str:
    if not re.fullmatch(r"[0-9a-f]{32}", registration_id):
        raise ValueError("invalid private pipe registration id")
    return _PREFIX + registration_id


class CredentialPipeServer:
    def __init__(
        self, name: str, handler: Callable[[asyncio.StreamReader, asyncio.StreamWriter], Awaitable[None]]
    ) -> None:
        if name != endpoint(name.removeprefix(_PREFIX)):
            raise ValueError("invalid private pipe name")
        if not isinstance(asyncio.get_running_loop(), asyncio.ProactorEventLoop):
            raise RuntimeError("credential named pipes require a Proactor event loop")
        self.name = name
        self.handler = handler
        self.pipe = self._create(first=True)
        self.task = asyncio.create_task(self._serve())

    def _create(self, *, first: bool) -> PipeHandle:
        descriptor = _descriptor()
        attributes = _SecurityAttributes(ctypes.sizeof(_SecurityAttributes), descriptor, False)
        try:
            access = 0x40000003  # FILE_FLAG_OVERLAPPED | PIPE_ACCESS_DUPLEX
            if first:
                access |= 0x80000  # FILE_FLAG_FIRST_PIPE_INSTANCE
            handle = _create_pipe(self.name, access, 0x8, 2, 65536, 65536, 0, ctypes.byref(attributes))
            if handle == ctypes.c_void_p(-1).value:
                raise ctypes.WinError(ctypes.get_last_error())
            return PipeHandle(handle)
        finally:
            _local_free(descriptor)

    async def _serve(self) -> None:
        loop = asyncio.get_running_loop()
        try:
            while True:
                connected = self.pipe
                try:
                    await loop._proactor.accept_pipe(connected)
                except BrokenPipeError:
                    self.pipe = self._create(first=False)
                    connected.close()
                    continue
                self.pipe = self._create(first=False)
                reader = asyncio.StreamReader()
                protocol = asyncio.StreamReaderProtocol(reader)
                transport = loop._make_duplex_pipe_transport(connected, protocol)
                writer = asyncio.StreamWriter(transport, protocol, reader, loop)
                try:
                    await asyncio.wait_for(self.handler(reader, writer), timeout=10)
                except TimeoutError:
                    pass
                finally:
                    writer.close()
                    with suppress(OSError):
                        await writer.wait_closed()
        finally:
            self.pipe.close()

    async def close(self) -> None:
        self.task.cancel()
        with suppress(asyncio.CancelledError, OSError):
            await self.task
        self.pipe.close()
