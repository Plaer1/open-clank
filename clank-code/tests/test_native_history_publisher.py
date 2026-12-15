import base64
import hashlib
import json
import sqlite3

import pytest

from src.openclank.conversation_archive import ConversationArchive
from src.openclank.native_history_publisher import NativeHistoryPublisher


@pytest.mark.asyncio
async def test_native_history_publishes_bound_child_parts_once(tmp_path):
    archive = ConversationArchive(str(tmp_path / "archive.sqlite"), owner_resolver=lambda owner: "acct" if owner == "alice" else None)
    identity = {"engine_session_id": "ses_" + "a" * 26, "root_operation_id": "root",
                "actor_id": "child", "execution_revision": 2}
    publisher = NativeHistoryPublisher(archive, owner="alice", account="acct", chat="chat",
                                       generation="native-mimo:fixture", identity=identity)
    ids = {"message_id": "msg_" + "b" * 26, "user_message_id": "msg_" + "a" * 26, "part_id": "prt_" + "a" * 26}
    part = {"sessionID": identity["engine_session_id"], "messageID": ids["message_id"], "id": ids["part_id"],
            "type": "text", "text": "orchards 🌳 " * 2400}
    raw = json.dumps(part, ensure_ascii=False).encode()
    live = True

    async def publish(offset, **changes):
        data = raw[offset:offset + 8192]
        payload = {**identity, **ids, "time_created": 10, "part_sha256": hashlib.sha256(raw).hexdigest(),
                   "offset": offset, "total": len(raw), "bytes": base64.urlsafe_b64encode(data).decode().rstrip("="), **changes}
        return await publisher.publish(json.dumps(payload), current=lambda: live)

    assert not await publish(0, actor_id="main")
    assert not await publish(0, execution_revision=1)
    assert not await publish(8192)
    for _ in range(2):
        for offset in range(0, len(raw), 8192):
            assert await publish(offset)
    live = False
    assert not await publish(0)
    with sqlite3.connect(archive.db_path) as db:
        rows = db.execute("SELECT owner,chat_id,actor_id,part_type,revision,content FROM conversation_parts").fetchall()
    assert rows == [("acct", "chat", "child", "text", 1, raw.decode())]


@pytest.mark.asyncio
async def test_native_history_qualifies_only_receipted_tool_output(tmp_path):
    archive = ConversationArchive(str(tmp_path / "archive.sqlite"))
    identity = {"engine_session_id": "ses_" + "a" * 26, "root_operation_id": "root", "actor_id": "main",
                "execution_revision": 1}
    publisher = NativeHistoryPublisher(archive, owner="acct", account="acct", chat="chat",
                                       generation="native-mimo:fixture", identity=identity)
    message, part_id, output = "msg_" + "b" * 26, "prt_" + "a" * 26, "An exact tool output"
    part = {"sessionID": identity["engine_session_id"], "messageID": message, "id": part_id,
            "type": "tool", "callID": "call_1", "tool": "task", "state": {"status": "completed", "output": output,
                                                                        "metadata": {"truncated": False}}}
    raw = json.dumps(part).encode()
    digest = hashlib.sha256(raw).hexdigest()
    payload = json.dumps({**identity, "message_id": message, "part_id": part_id, "user_message_id": "msg_" + "a" * 26,
                          "time_created": 10, "part_sha256": digest, "offset": 0, "total": len(raw),
                          "bytes": base64.urlsafe_b64encode(raw).decode().rstrip("=")})
    assert not await publisher.publish(payload, current=lambda: True, tool_receipt=lambda _part, _state: None)
    assert await publisher.publish(payload, current=lambda: True, tool_receipt=lambda _part, _state: {
        "receiptID": "1" * 32, "argumentsSHA256": "2" * 64, "outputSHA256": hashlib.sha256(output.encode()).hexdigest(),
    })
    key = dict(account_id="acct", chat_id="chat", message_id=message, part_id=part_id, revision=1,
               content_hash=digest, offset=0, limit=4096)
    assert archive.get_qualified_tool_output(actor_id="main", **key)["text"] == output
    assert archive.get_qualified_tool_output(actor_id="child", **key) is None
