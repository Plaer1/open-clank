"""Shared body selection and attachment numbering for the mail reader and tools."""

import base64
import binascii
import hashlib
import html
import json
import quopri
import re
from email.header import decode_header, make_header
from pathlib import Path


def decoded_header(raw):
    if not raw:
        return ""
    chunks = decode_header(raw)
    try:
        return str(make_header(chunks))
    except (LookupError, ValueError):
        return "".join(_decode(data, charset) if isinstance(data, bytes) else data
                       for data, charset in chunks)


def _decode(data, charset):
    try:
        return data.decode(charset or "utf-8", errors="replace")
    except (LookupError, ValueError):
        return data.decode("utf-8", errors="replace")


def _parts(msg):
    """Walk each logical part once, stopping at attached container boundaries."""
    pending = [msg]
    while pending:
        part = pending.pop()
        ct = part.get_content_type()
        if part.get_content_disposition() == "attachment" or ct.startswith("message/"):
            yield part, True
        elif part.is_multipart():
            pending.extend(reversed(part.get_payload()))
        else:
            yield part, ct not in {"text/html", "text/plain"}


def _body_parts(msg):
    for part, attached in _parts(msg):
        if not attached:
            text = _decode(part.get_payload(decode=True) or b"", part.get_content_charset())
            if text.strip():
                yield part.get_content_type(), text


def extract_html(msg):
    return next((text for kind, text in _body_parts(msg) if kind == "text/html"), None)


def extract_text(msg):
    plain = []
    fallback = ""
    for kind, text in _body_parts(msg):
        if kind == "text/plain":
            plain.append(text)
        elif not fallback:
            text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
            fallback = html.unescape(re.sub(r"<[^>]+>", "", text)).strip()
    return "\n".join(plain) if plain else fallback


def attachment_parts(msg):
    for part, attached in _parts(msg):
        if attached:
            yield part


def attachment_bytes(part):
    data = part.get_payload(decode=True)
    if data is not None:
        return data
    if part.get_content_type() == "message/rfc822":
        messages = part.get_payload()
        if messages:
            inner = messages[0]
            # compat32 parses even a transfer-encoded .eml as a child Message.
            transfer = (part.get("Content-Transfer-Encoding") or "").lower().strip()
            if transfer in {"base64", "quoted-printable"} and not inner.keys():
                encoded = inner.get_payload(decode=True) or b""
                if transfer == "quoted-printable":
                    return quopri.decodestring(encoded)
                try:
                    return base64.b64decode(encoded)
                except (ValueError, binascii.Error):
                    return encoded
            return inner.as_bytes()
    return part.as_bytes()


def _filename(part, index):
    ct = part.get_content_type()
    filename = decoded_header(part.get_filename())
    if not filename:
        ext = "eml" if ct == "message/rfc822" else ct.split("/")[-1]
        return f"attachment_{index}.{ext}"
    if ct == "message/rfc822" and not re.search(r"\.[A-Za-z0-9]{1,8}$", filename):
        return filename + ".eml"
    return filename


def list_attachments(msg):
    return [{
        "index": index,
        "filename": _filename(part, index),
        "content_type": part.get_content_type(),
        "size": len(attachment_bytes(part)),
        "is_inline": part.get_content_disposition() == "inline",
        "content_id": (part.get("Content-ID") or "").strip().strip("<>"),
    } for index, part in enumerate(attachment_parts(msg))]


def message_attachment_dir(base, owner, account, folder, uid):
    scope = json.dumps([owner, account, folder, str(uid)], ensure_ascii=False).encode()
    return Path(base) / hashlib.sha256(scope).hexdigest()


def extract_attachment(msg, index, target_dir):
    for number, part in enumerate(attachment_parts(msg)):
        if number == index:
            name = re.sub(r"[^\w\s\-.]", "_", _filename(part, index)).strip().strip(".") or f"attachment_{index}"
            # Two attachments in a message can have the same display name.
            folder = Path(target_dir) / str(index)
            folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            path = folder / name
            path.write_bytes(attachment_bytes(part))
            return path
    return None
