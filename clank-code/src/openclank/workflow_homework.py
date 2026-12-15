"""Durable owner questions and answers attached to a canonical host chat."""
import hashlib
from uuid import UUID, NAMESPACE_URL, uuid5
import json


CREATE_TABLE = """CREATE TABLE workflow_homework (
    chat_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    id TEXT NOT NULL,
    initial_title_sha256 TEXT NOT NULL,
    title TEXT NOT NULL,
    yes INTEGER NOT NULL DEFAULT 0,
    no INTEGER NOT NULL DEFAULT 0,
    maybe INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (chat_id, account_id, id)
)"""
_FIELDS = ("title", "yes", "no", "maybe", "text")
_FLAGS = ("yes", "no", "maybe")


class Conflict(ValueError):
    pass


def _id(value):
    if not isinstance(value, str) or str(UUID(value)) != value:
        raise ValueError("Expected a canonical question UUID")
    return value


def _changes(body):
    if not body or set(body) - set(_FIELDS):
        raise ValueError("Invalid homework fields")
    for key, value in body.items():
        if key in _FLAGS and type(value) is not bool:
            raise ValueError("Expected a boolean answer flag")
        if key in ("title", "text"):
            if not isinstance(value, str) or len(value) > (512 if key == "title" else 8192):
                raise ValueError("Invalid homework text length")
            value.encode("utf-8")
            if key == "title" and not value.strip():
                raise ValueError("Question title required")
    return body


def _public(row):
    return {key: bool(value) if key in _FLAGS else value
            for key, value in row.items() if key != "initial_title_sha256"}


def access(db, *, chat, owner, account, current, method, body=None, question_id=None, expected_workspace=None):
    from sqlalchemy.exc import OperationalError

    if not account or not owner or current() is not True:
        raise PermissionError("Homework account unavailable")
    conn = db.connection()
    select = "SELECT id,title,yes,no,maybe,text,revision,initial_title_sha256 FROM workflow_homework WHERE chat_id=? AND account_id=?"
    scope = (chat, account)
    try:
        # Serialize the count, question revision, and session ownership check with writers.
        conn.exec_driver_sql("BEGIN" if method == "GET" else "BEGIN IMMEDIATE")
        session_query = "SELECT 1 FROM sessions WHERE id=? AND owner=?"
        session_key = (chat, owner)
        if expected_workspace is not None:
            session_query += " AND workspace_id=?"
            session_key += (expected_workspace,)
        if not conn.exec_driver_sql(session_query, session_key).first():
            raise KeyError("Chat unavailable")
        if method == "GET":
            rows = conn.exec_driver_sql(select + " ORDER BY rowid", scope).mappings()
            result = {"questions": [_public(row) for row in rows]}
        else:
            if not isinstance(body, dict):
                raise ValueError("Expected a homework object")
            if method == "POST":
                if set(body) != {"id", "title"}:
                    raise ValueError("Supply a question ID and title")
                question_id = _id(body["id"])
                _changes({"title": body["title"]})
            elif method == "PATCH":
                _id(question_id)
                if type(body.get("revision")) is not int or body["revision"] < 1:
                    raise ValueError("Question revision required")
                changes = _changes({key: value for key, value in body.items() if key != "revision"})
            else:
                raise ValueError("Unknown homework operation")
            key = (*scope, question_id)
            lookup = select + " AND id=?"
            row = conn.exec_driver_sql(lookup, key).mappings().first()
            if method == "POST":
                digest = hashlib.sha256(body["title"].encode()).hexdigest()
                if row is None:
                    count = conn.exec_driver_sql("SELECT count(*) FROM workflow_homework WHERE chat_id=? AND account_id=?", scope).scalar_one()
                    if count >= 128:
                        raise Conflict("Chat has reached its homework question limit")
                    conn.exec_driver_sql("INSERT INTO workflow_homework(chat_id,account_id,id,initial_title_sha256,title) VALUES(?,?,?,?,?)",
                                         (*key, digest, body["title"]))
                elif row["initial_title_sha256"] != digest:
                    raise Conflict("Question ID already used")
            else:
                if row is None:
                    raise KeyError("Question unavailable")
                if row["revision"] != body["revision"]:
                    raise Conflict("Question changed. Reload its current answers.")
                if any(row[field] != value for field, value in changes.items()):
                    # Field names passed the closed _FIELDS allowlist above.
                    assignments = ", ".join(f"{field}=?" for field in changes)
                    conn.exec_driver_sql(f"UPDATE workflow_homework SET {assignments},revision=revision+1 WHERE chat_id=? AND account_id=? AND id=?",
                                         (*changes.values(), *key))
            result = {"question": _public(conn.exec_driver_sql(lookup, key).mappings().one())}
        if current() is not True:
            raise PermissionError("Homework credential changed")
        db.commit()
        return result
    except OperationalError as exc:
        db.rollback()
        if "no such table: workflow_homework" in str(exc.orig):
            raise RuntimeError("Prepare a stopped database copy with scripts/prepare_workflow_homework.py before using homework") from exc
        raise RuntimeError("Homework storage unavailable") from exc
    except BaseException:
        db.rollback()
        raise


def add_agent_question(*, chat, owner, account, workspace, title, current):
    """Question-only native write. Repeated proposals preserve all owner edits."""
    from core.database import SessionLocal
    if not workspace:
        raise ValueError("Workflow workspace required")
    title = _changes({"title": title})["title"].strip()
    material = json.dumps(["openclank.workflow.homework.v1", account, chat, workspace, title], ensure_ascii=False)
    key = str(uuid5(NAMESPACE_URL, material))
    with SessionLocal() as db:
        access(db, chat=chat, owner=owner, account=account, current=current, method="POST",
               body={"id": key, "title": title}, expected_workspace=workspace)
    return {"state": "complete", "questionID": key}
