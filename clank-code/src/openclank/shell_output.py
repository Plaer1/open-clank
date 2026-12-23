"""Bounded Windows pipe decoding and terminal text projection."""

import codecs
import re
from collections import deque

from src.shell_policy import StreamingRedactor


_BOMS = (
    (codecs.BOM_UTF32_LE, "utf-32"), (codecs.BOM_UTF32_BE, "utf-32"),
    (codecs.BOM_UTF8, "utf-8-sig"),
    (codecs.BOM_UTF16_LE, "utf-16"), (codecs.BOM_UTF16_BE, "utf-16"),
)
_BINARY = re.compile(r"[\x00-\x06\x0e-\x1a\x1c-\x1f]")
_UNREADABLE = "\n[Remaining stream output withheld: encoding or terminal sequence could not be read.]\n"


class _TerminalControls:
    def __init__(self):
        self.state = "text"

    def feed(self, text):
        output = []
        for char in text:
            if self.state == "text":
                if char == "\x1b":
                    self.state = "escape"
                elif char == "\x9b":
                    self.state = "csi"
                elif char in "\x90\x98\x9d\x9e\x9f":
                    self.state = "string"
                elif char in "\n\r\t" or (char.isprintable() and char != "\ufffd"):
                    output.append(char)
            elif self.state == "escape":
                if char == "[":
                    self.state = "csi"
                elif char in "]P^_X":
                    self.state = "string"
                elif " " <= char <= "/":
                    self.state = "escape_intermediate"
                else:
                    self.state = "text"
            elif self.state == "escape_intermediate":
                if "0" <= char <= "~":
                    self.state = "text"
            elif self.state == "csi":
                if "@" <= char <= "~":
                    self.state = "text"
            elif self.state == "string_end":
                self.state = "text" if char == "\\" else "string"
            elif char in "\x07\x9c":
                self.state = "text"
            elif char == "\x1b":
                self.state = "string_end"
        return "".join(output)


class WindowsShellOutput:
    """Decode a pipe independently and redact before it can reach storage."""

    def __init__(self, *, producer_encoding=None, source_env=None):
        self._producer_encoding = producer_encoding
        self._prefix = b""
        self._decoder = None
        self._controls = _TerminalControls()
        self._redactor = StreamingRedactor(source_env=source_env, terminal_lines=True)
        self._withheld = False

    def feed(self, chunk, *, final=False):
        if self._withheld:
            return _UNREADABLE if final else ""
        if self._decoder is None:
            needed = min(4 - len(self._prefix), len(chunk))
            self._prefix += chunk[:needed]
            if not final and len(self._prefix) < 4:
                return ""
            encoding = next((name for bom, name in _BOMS if self._prefix.startswith(bom)),
                            self._producer_encoding or "utf-8")
            self._decoder = codecs.getincrementaldecoder(encoding)(errors="strict")
            chunk = self._prefix + chunk[needed:]
            self._prefix = b""
        try:
            decoded = self._decoder.decode(chunk, final=final)
        except UnicodeError:
            self._withheld = True
        else:
            if _BINARY.search(decoded):
                self._withheld = True
            else:
                clean = self._controls.feed(decoded)
                if final and self._controls.state != "text":
                    self._withheld = True
                else:
                    return self._redactor.feed(clean, final=final)
        # The redactor may still be holding the other half of an unreadable value.
        # Discard it and emit a fixed marker at EOF instead of flushing fragments.
        return _UNREADABLE if final else ""

    @property
    def complete(self):
        return not self._withheld


class WindowsShellPreview:
    """Render CRLF and redraws as text, retaining only a bounded human tail."""

    def __init__(self, *, lines, line_limit=2048):
        self._controls = _TerminalControls()
        self._lines = deque(maxlen=lines)
        self._line = ""
        self._line_limit = line_limit
        self._redraw = False

    def feed(self, text):
        for char in self._controls.feed(text):
            if char == "\n":
                self._lines.append(self._line)
                self._line = ""
                self._redraw = False
            elif char == "\r":
                self._redraw = True
            else:
                if self._redraw:
                    self._line = ""
                    self._redraw = False
                if len(self._line) < self._line_limit:
                    self._line += char

    def text(self):
        lines = list(self._lines)
        if self._line:
            lines.append(self._line)
        return "\n".join(lines[-self._lines.maxlen:])
