"""Rebuild the learning view from authoritative records at foreground admission."""
import json

from src.prompt_security import untrusted_context_message


def project_snapshot(lesson, side):
    """Keep cursors and the current task independent of any model-generated summary."""
    if lesson.get("version") != 1 or side.get("version") != 1:
        return None
    if not lesson["cursor"] and not side["cursor"]:
        return None
    # foreground_updates owns side-chat bodies and their acknowledgements.
    # Retain the correction graph across cuts without redelivering text.
    delivered = [row for row in side["observations"]
                 if row.get("delivered") and row.get("speaker") == "user" and row.get("correction")]
    state = dict(version=1, plan=lesson["plan"], problem=lesson["problem"], help=lesson["help"],
                 lessonCorrections=lesson.get("corrections", []),
                 evidence=lesson["evidence"][-32:], next=lesson["next"],
                 cursors=dict(lesson=lesson["cursor"], side=side["cursor"], delivered=side["acknowledged"]),
                 corrections=[dict(id=row["id"], target=row["target"], corrects=row["correction"])
                              for row in delivered[-4:]])
    text = json.dumps(state, ensure_ascii=False, separators=(",", ":"))
    # Never split a problem or dependency edge to make malformed data fit.
    if len(text.encode()) > 24000:
        return None
    return untrusted_context_message("Current learning state after transcript projection", text)


def foreground_snapshot(request, session, owner):
    from fastapi import HTTPException
    from src.openclank.agent_session_gateway import learning_worker_context
    from src.openclank.side_chat import read_side_snapshot
    from src.openclank.vibe_check import learning_snapshot

    if (not owner or session.owner != owner or session.incognito or session.archived
            or not getattr(request.state, "authenticated", False)):
        return None
    try:
        scope, current = learning_worker_context(request, session.id, write=True)
        if (session.workspace_id or "") != scope.workspace_id:
            return None
        lesson = learning_snapshot(chat=session.id, owner=owner, account=scope.account_id,
                                   workspace=scope.workspace_id)
        side = read_side_snapshot(session, account_id=scope.account_id, current=current)
        return project_snapshot(lesson, side) if current() else None
    except (PermissionError, ValueError, HTTPException):
        return None
