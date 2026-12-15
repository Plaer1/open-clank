"""Disposition types, rather than filenames or casing, select MIME parts."""
from email import message_from_bytes
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from pathlib import Path

import pytest

from mcp_servers import email_server as mcp
from routes import email_helpers as web


DISPOSITIONS = ["attachment", "ATTACHMENT", "AtTaChMeNt", "inline", "INLINE", None]


def message(kind, disposition):
    msg = MIMEMultipart("mixed")
    content = "Separate file" if disposition and disposition.lower() == "attachment" else "Inline body"
    part = MIMEText(content if kind == "plain" else f"<p>{content}</p>", kind, "utf-8")
    if disposition:
        # A filename containing 'attachment' must not turn an inline body into a file.
        part.add_header("Content-Disposition", disposition, filename="attachment." + kind)
    msg.attach(part)
    msg.attach(MIMEText("<p>Fallback body</p>", "html", "utf-8"))
    return message_from_bytes(msg.as_bytes())


@pytest.mark.parametrize("extract", [web._extract_text, mcp._extract_text], ids=["web", "mcp"])
@pytest.mark.parametrize("kind", ["plain", "html"])
@pytest.mark.parametrize("disposition", DISPOSITIONS)
def test_body_selection_uses_case_insensitive_disposition_type(extract, kind, disposition):
    attached = disposition and disposition.lower() == "attachment"
    assert extract(message(kind, disposition)) == ("Fallback body" if attached else "Inline body")


@pytest.mark.parametrize("disposition", DISPOSITIONS)
def test_html_selection_ignores_attached_html_in_any_case(disposition):
    attached = disposition and disposition.lower() == "attachment"
    expected = "Fallback body" if attached else "Inline body"
    assert web._extract_html(message("html", disposition)) == f"<p>{expected}</p>"


@pytest.mark.parametrize("module", [web, mcp], ids=["web", "mcp"])
@pytest.mark.parametrize("kind", ["plain", "html"])
@pytest.mark.parametrize("disposition", DISPOSITIONS)
def test_attachment_indices_and_download_bytes_agree(module, kind, disposition, tmp_path):
    msg = message(kind, disposition)
    metadata = module._list_attachments_from_msg(msg)
    if disposition and disposition.lower() == "attachment":
        assert len(metadata) == 1
        assert metadata[0]["index"] == 0
        assert metadata[0]["filename"] == "attachment." + kind
        path = module._extract_attachment_to_disk(msg, 0, tmp_path)
        expected = b"Separate file" if kind == "plain" else b"<p>Separate file</p>"
        assert Path(path).read_bytes() == expected
    else:
        assert metadata == []
        assert module._extract_attachment_to_disk(msg, 0, tmp_path) is None


@pytest.mark.parametrize("disposition", ["attachment", "ATTACHMENT", "inline"])
def test_inline_image_keeps_its_attachment_index_and_content_id(disposition, tmp_path):
    from email.mime.base import MIMEBase

    msg = MIMEMultipart("related")
    msg.attach(MIMEText("<p>Body</p>", "html"))
    image = MIMEBase("image", "png")
    image.set_payload(b"owned image bytes")
    image.add_header("Content-Disposition", disposition, filename="owned.png")
    image["Content-ID"] = "<owned-image>"
    msg.attach(image)
    metadata = web._list_attachments_from_msg(msg)
    assert len(metadata) == 1
    assert metadata[0]["index"] == 0
    assert metadata[0]["content_id"] == "owned-image"
    assert metadata[0]["is_inline"] == (disposition == "inline")
    assert web._extract_attachment_to_disk(msg, 0, tmp_path).read_bytes() == b"owned image bytes"


def test_forwarded_email_is_one_attachment_across_lists_downloads_and_context(tmp_path):
    from email.message import EmailMessage
    from email.mime.message import MIMEMessage

    forwarded = EmailMessage()
    forwarded["Subject"] = "Forwarded subject"
    forwarded.set_content("Inner body")
    forwarded.add_attachment(b"private attachment", maintype="application", subtype="octet-stream", filename="inside.bin")
    outer = MIMEMultipart()
    outer.attach(MIMEText("Outer body"))
    outer.attach(MIMEMessage(forwarded))
    other = MIMEText("separate text")
    other.add_header("Content-Disposition", "ATTACHMENT", filename="note.txt")
    outer.attach(other)
    msg = message_from_bytes(outer.as_bytes())
    for module in (web, mcp):
        assert module._extract_text(msg) == "Outer body"
        items = module._list_attachments_from_msg(msg)
        assert [item["filename"] for item in items] == ["attachment_0.eml", "note.txt"]
        extracted = module._extract_attachment_to_disk(msg, 0, tmp_path).read_bytes()
        assert len(extracted) == items[0]["size"]
        assert message_from_bytes(extracted)["Subject"] == "Forwarded subject"
        assert module._extract_attachment_to_disk(msg, 1, tmp_path).read_bytes() == b"separate text"
    assert web._extract_attachment_text(msg) == "[Attachment: note.txt]\nseparate text"


def test_root_attachment_and_duplicate_names(tmp_path):
    one = MIMEText("first")
    one.add_header("Content-Disposition", "ATTACHMENT", filename="note.txt")
    assert web._extract_text(one) == ""
    assert web._list_attachments_from_msg(one)[0]["filename"] == "note.txt"

    two = MIMEText("second")
    two.add_header("Content-Disposition", "attachment", filename="note.txt")
    outer = MIMEMultipart()
    outer.attach(one)
    outer.attach(two)
    first = web._extract_attachment_to_disk(outer, 0, tmp_path)
    second = mcp._extract_attachment_to_disk(outer, 1, tmp_path)
    assert first.read_bytes() == b"first" and second.read_bytes() == b"second"


def test_attachment_indexes_refresh_after_mime_change_and_stay_with_mailbox(tmp_path, monkeypatch):
    import sqlite3
    from routes import email_routes as routes

    db = tmp_path / "mail.db"
    with sqlite3.connect(db) as conn:
        conn.execute("""CREATE TABLE email_attachment_metadata_cache
              (owner, account_key, folder, uid, message_id, attachments_json, updated_at,
               PRIMARY KEY(owner, account_key, folder, uid))""")
        conn.execute("INSERT INTO email_attachment_metadata_cache VALUES ('a', 'one', 'INBOX', '9', 'msg', '[]', '')")
    monkeypatch.setattr(routes, "SCHEDULED_DB", db)
    assert routes._email_attachment_meta_cache_get("a", "one", "INBOX", "9") is None
    routes._email_attachment_meta_cache_put("a", "one", "INBOX", "9", "msg", [])
    assert routes._email_attachment_meta_cache_get("a", "one", "INBOX", "9") == []
    assert routes._email_attachment_meta_cache_get("a", "two", "INBOX", "9") is None


def test_transfer_encoded_forward_has_original_headers_and_bytes(tmp_path):
    import base64

    raw = b"Subject: Original headers\r\nContent-Type: text/plain\r\n\r\nForwarded message\r\n"
    msg = message_from_bytes(b"Content-Type: message/rfc822\r\nContent-Transfer-Encoding: base64\r\n\r\n"
                             + base64.encodebytes(raw))
    assert web._extract_attachment_to_disk(msg, 0, tmp_path).read_bytes() == raw
    assert mcp._extract_text(msg) == ""
