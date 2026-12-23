"""Gamescope's child worker. Its only X connection must belong to this session."""
from __future__ import annotations

import base64
import ctypes as C
from io import BytesIO
import json
import os
import re
import select
import socket
import struct
import subprocess
import sys
import time

from PIL import Image


class Unavailable(Exception):
    pass


class XImage(C.Structure):
    _fields_ = [
        ("width", C.c_int), ("height", C.c_int), ("xoffset", C.c_int), ("format", C.c_int),
        ("data", C.c_void_p), ("byte_order", C.c_int), ("bitmap_unit", C.c_int),
        ("bitmap_bit_order", C.c_int), ("bitmap_pad", C.c_int), ("depth", C.c_int),
        ("stride", C.c_int), ("bpp", C.c_int), ("red", C.c_ulong),
        ("green", C.c_ulong), ("blue", C.c_ulong),
    ]


class XResSpec(C.Structure):
    _fields_ = [("client", C.c_ulong), ("mask", C.c_uint)]


def _bind(library, name, result, *args):
    function = getattr(library, name)
    function.restype = result
    function.argtypes = args
    return function


class NestedX11:
    def __init__(self, display_name):
        if not re.fullmatch(r":[0-9]{1,6}", display_name):
            raise Unavailable("display_missing")
        x11 = C.CDLL("libX11.so.6")
        xtst = C.CDLL("libXtst.so.6")
        xres = C.CDLL("libXRes.so.1")
        pointer, window, integer = C.c_void_p, C.c_ulong, C.c_int
        pint, puint = C.POINTER(integer), C.POINTER(C.c_uint)
        self.display = _bind(x11, "XOpenDisplay", pointer, C.c_char_p)(display_name.encode("ascii"))
        if not self.display:
            raise Unavailable("display_unreachable")
        fd = _bind(x11, "XConnectionNumber", integer, pointer)(self.display)
        with socket.socket(fileno=os.dup(fd)) as connection:
            pid, uid, _ = struct.unpack("3i", connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        if uid != os.getuid() or os.getsid(pid) != os.getsid(0):
            raise Unavailable("foreign_display")
        self.root = _bind(x11, "XDefaultRootWindow", window, pointer)(self.display)
        self.focus = _bind(x11, "XGetInputFocus", integer, pointer, C.POINTER(window), pint)
        self.geometry = _bind(x11, "XGetGeometry", integer, pointer, window, C.POINTER(window),
                              pint, pint, puint, puint, puint, puint)
        self.translate = _bind(x11, "XTranslateCoordinates", integer, pointer, window, window,
                               integer, integer, pint, pint, C.POINTER(window))
        self.query_pointer = _bind(x11, "XQueryPointer", integer, pointer, window,
                                   C.POINTER(window), C.POINTER(window), pint, pint, pint, pint, puint)
        self.get_image = _bind(x11, "XGetImage", C.POINTER(XImage), pointer, window,
                               integer, integer, C.c_uint, C.c_uint, C.c_ulong, integer)
        self.destroy_image = _bind(x11, "XDestroyImage", integer, C.POINTER(XImage))
        self.keysym = _bind(x11, "XStringToKeysym", C.c_ulong, C.c_char_p)
        self.keycode = _bind(x11, "XKeysymToKeycode", C.c_ubyte, pointer, C.c_ulong)
        self.key = _bind(xtst, "XTestFakeKeyEvent", integer, pointer, C.c_uint, integer, C.c_ulong)
        self.button = _bind(xtst, "XTestFakeButtonEvent", integer, pointer, C.c_uint, integer, C.c_ulong)
        self.move = _bind(xtst, "XTestFakeMotionEvent", integer, pointer, integer, integer, integer, C.c_ulong)
        self.sync = _bind(x11, "XSync", integer, pointer, integer)
        query = _bind(xtst, "XTestQueryExtension", integer, pointer, pint, pint, pint, pint)
        if not query(self.display, *(C.byref(integer()) for _ in range(4))):
            raise Unavailable("input_unavailable")
        self.find_client = _bind(xres, "XResQueryClientIds", integer, pointer, C.c_long,
                                 C.POINTER(XResSpec), C.POINTER(C.c_long), C.POINTER(pointer))
        self.client_pid = _bind(xres, "XResGetClientPid", integer, pointer)
        self.destroy_ids = _bind(xres, "XResClientIdsDestroy", None, C.c_long, pointer)
        self.app_pid = None
        self.frame = None

    def focused_bounds(self):
        target = C.c_ulong()
        self.focus(self.display, C.byref(target), C.byref(C.c_int()))
        if target.value in (0, 1, self.root):
            raise Unavailable("no_focused_window")
        count, clients = C.c_long(), C.c_void_p()
        # XRes obtains the client PID from the server. _NET_WM_PID is a
        # writable window property and cannot bind a window to the app.
        self.find_client(self.display, 1, C.byref(XResSpec(target.value, 2)), C.byref(count), C.byref(clients))
        try:
            if count.value != 1 or not clients.value or self.client_pid(clients) != self.app_pid:
                raise Unavailable("foreign_window")
        finally:
            if clients.value:
                self.destroy_ids(count, clients)
        root = C.c_ulong()
        width, height = C.c_uint(), C.c_uint()
        if not self.geometry(self.display, target.value, C.byref(root), C.byref(C.c_int()),
                             C.byref(C.c_int()), C.byref(width), C.byref(height),
                             C.byref(C.c_uint()), C.byref(C.c_uint())):
            raise Unavailable("target_changed")
        x, y = C.c_int(), C.c_int()
        if not self.translate(self.display, target.value, self.root, 0, 0, C.byref(x), C.byref(y),
                              C.byref(C.c_ulong())):
            raise Unavailable("target_changed")
        if not (0 < width.value <= 1280 and 0 < height.value <= 720):
            raise Unavailable("unsupported_geometry")
        return target.value, x.value, y.value, width.value, height.value

    def capture(self):
        self.frame = None
        target, x, y, width, height = self.focused_bounds()
        image = self.get_image(self.display, target, 0, 0, width, height, C.c_ulong(-1).value, 2)
        if not image:
            raise Unavailable("capture_failed")
        try:
            raw = image.contents
            if (raw.bpp, raw.byte_order, raw.red, raw.green, raw.blue) != (32, 0, 0xFF0000, 0xFF00, 0xFF):
                raise Unavailable("unsupported_pixel_format")
            pixels = C.string_at(raw.data, height * raw.stride)
            result = Image.frombytes("RGB", (width, height), pixels, "raw", "BGRX", raw.stride, 1)
        finally:
            self.destroy_image(image)
        buffer = BytesIO()
        result.save(buffer, format="PNG")
        self.frame = target, x, y, width, height
        px, py = C.c_int(), C.c_int()
        pointer = None
        if self.query_pointer(self.display, target, C.byref(C.c_ulong()), C.byref(C.c_ulong()),
                              C.byref(C.c_int()), C.byref(C.c_int()), C.byref(px), C.byref(py),
                              C.byref(C.c_uint())) and 0 <= px.value < width and 0 <= py.value < height:
            pointer = {"x": px.value, "y": py.value}
        return {"image": base64.b64encode(buffer.getvalue()).decode("ascii"),
                "width": width, "height": height, "pointer": pointer}

    def key_events(self, names):
        codes = [self.keycode(self.display, self.keysym(name.encode("ascii"))) for name in names]
        if not all(codes):
            raise Unavailable("unsupported_key")
        for code in codes:
            pressed = self.key(self.display, code, 1, 0)
            released = self.key(self.display, code, 0, 0)
            if not (pressed and released):
                return False
        return True

    def perform(self, action):
        frame, self.frame = self.frame, None
        if frame is None or frame != self.focused_bounds():
            raise Unavailable("capture_required")
        _, x, y, width, height = frame
        if action["kind"] == "click":
            px, py = action.get("x"), action.get("y")
            if type(px) is not int or type(py) is not int or not (0 <= px < width and 0 <= py < height):
                raise Unavailable("invalid_action")
            ok = self.move(self.display, -1, x + px, y + py, 0)
            if ok:
                pressed = self.button(self.display, 1, 1, 0)
                released = self.button(self.display, 1, 0, 0)
                ok = pressed and released
        elif action["kind"] == "key":
            name = action.get("key")
            if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9]|Return|space|Tab|Escape|BackSpace", name):
                raise Unavailable("invalid_action")
            ok = self.key_events([name])
        elif action["kind"] == "type":
            value = action.get("text")
            if not isinstance(value, str) or not re.fullmatch(r"[a-z0-9 ]{1,128}", value):
                raise Unavailable("unsupported_text")
            ok = self.key_events(["space" if char == " " else char for char in value])
        else:
            raise Unavailable("invalid_action")
        self.sync(self.display, 0)
        if not ok:
            raise Unavailable("outcome_unknown")
        return {"outcome": "sent"}


def _send(value):
    print(json.dumps(value, separators=(",", ":")), flush=True)


def main(argv):
    try:
        # Gamescope supplies DISPLAY to its direct child after creating Xwayland.
        x11 = NestedX11(os.environ.get("DISPLAY", ""))
        with subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL) as app:
            try:
                x11.app_pid = app.pid
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline and app.poll() is None:
                    try:
                        x11.capture()
                        break
                    except Unavailable:
                        time.sleep(0.05)
                else:
                    raise Unavailable("app_unavailable")
                x11.frame = None
                _send({"ok": True})
                while app.poll() is None:
                    ready, _, _ = select.select([sys.stdin], [], [], 0.25)
                    if not ready:
                        continue
                    line = sys.stdin.readline(4096)
                    if not line:
                        break
                    try:
                        request = json.loads(line)
                        result = x11.capture() if request["kind"] == "capture" else x11.perform(request)
                        _send({"ok": True, **result})
                    except (KeyError, ValueError, TypeError):
                        _send({"ok": False, "reason": "invalid_action"})
                    except Unavailable as exc:
                        _send({"ok": False, "reason": str(exc)})
            finally:
                if app.poll() is None:
                    app.kill()
    except (OSError, Unavailable) as exc:
        _send({"ok": False, "reason": str(exc) if isinstance(exc, Unavailable) else "backend_unavailable"})
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
