"""Create and recognize private Windows Copal import staging directories."""

import ctypes as c
from ctypes import wintypes as w
import os
from pathlib import Path
import re
import uuid

from src.openclank.history_transport import _private_sddl
from src.openclank.windows_history_io import ancestors, pinned

_OWNER_DACL = 0x01 | 0x04
_SE_FILE_OBJECT = 1


class _Attributes(c.Structure):
    _fields_ = [("length", w.DWORD), ("descriptor", c.c_void_p), ("inherit", w.BOOL)]


def _apis():
    if os.name != "nt":
        raise OSError("Windows staging requires Windows")
    kernel = c.WinDLL("kernel32", use_last_error=True)
    security = c.WinDLL("advapi32", use_last_error=True)
    ptr = c.c_void_p
    kernel.CreateDirectoryW.argtypes = [w.LPCWSTR, c.POINTER(_Attributes)]
    kernel.LocalFree.argtypes = [ptr]
    kernel.LocalFree.restype = ptr
    security.ConvertStringSecurityDescriptorToSecurityDescriptorW.argtypes = [
        w.LPCWSTR, w.DWORD, c.POINTER(ptr), ptr,
    ]
    security.GetSecurityInfo.argtypes = [
        w.HANDLE, c.c_int, w.DWORD, ptr, ptr, ptr, ptr, c.POINTER(ptr),
    ]
    security.GetSecurityInfo.restype = w.DWORD
    security.ConvertSecurityDescriptorToStringSecurityDescriptorW.argtypes = [
        ptr, w.DWORD, w.DWORD, c.POINTER(ptr), ptr,
    ]
    return kernel, security


def _stage_sddl() -> str:
    # Require the known TokenUser policy, never a default owner group.
    match = re.fullmatch(r"D:P\(A;;GA;;;SY\)\(A;;GA;;;(S-1-[0-9-]+)\)", _private_sddl())
    if not match:
        raise ValueError("unrecognized private SID policy")
    sid = match[1]
    return f"O:{sid}D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;{sid})"


def _read_sddl(fd: int) -> str:
    import msvcrt

    kernel, security = _apis()
    descriptor, text = c.c_void_p(), c.c_void_p()
    error = security.GetSecurityInfo(
        msvcrt.get_osfhandle(fd), _SE_FILE_OBJECT, _OWNER_DACL,
        None, None, None, None, c.byref(descriptor),
    )
    if error:
        raise c.WinError(error)
    try:
        if not security.ConvertSecurityDescriptorToStringSecurityDescriptorW(
            descriptor, 1, _OWNER_DACL, c.byref(text), None,
        ):
            raise c.WinError(c.get_last_error())
        try:
            return c.wstring_at(text)
        finally:
            kernel.LocalFree(text)
    finally:
        kernel.LocalFree(descriptor)


def is_private_stage(path: Path) -> bool:
    if os.name != "nt" or not re.fullmatch(r"\.copal-import-[a-f0-9]{32}", path.name):
        return False
    try:
        with ancestors(str(path)) as target, pinned(str(target), directory=True) as fd:
            return _read_sddl(fd) == _stage_sddl()
    except (OSError, ValueError):
        return False


def create_stage(root: Path) -> Path:
    kernel, security = _apis()
    path = root / (".copal-import-" + uuid.uuid4().hex)
    descriptor = c.c_void_p()
    expected = _stage_sddl()
    if not security.ConvertStringSecurityDescriptorToSecurityDescriptorW(
        expected, 1, c.byref(descriptor), None,
    ):
        raise c.WinError(c.get_last_error())
    try:
        attrs = _Attributes(c.sizeof(_Attributes), descriptor, False)
        with ancestors(str(path)) as target:
            if not kernel.CreateDirectoryW(str(target), c.byref(attrs)):
                raise c.WinError(c.get_last_error())
            with pinned(str(target), directory=True) as fd:
                if _read_sddl(fd) != expected:
                    raise PermissionError("Windows import staging permissions unavailable")
            return target
    finally:
        kernel.LocalFree(descriptor)
