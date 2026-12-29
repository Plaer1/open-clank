"""Read-only projections over fresh, independently authorized learning sources."""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import unicodedata
from collections import defaultdict
from contextlib import closing

from src.shell_policy import redact_text

KINDS = {"assertion", "exposure", "verified", "attempt", "hint", "reveal", "dismissal", "help", "question"}
_DETAIL = {"correct", "confidence", "reasoning", "hints", "revealed", "dismissed", "status", "image_only"}
_HIDDEN = re.compile(r"</?(?:think(?:ing)?|analysis|reasoning|tool_call|tool_result|function_call)\b", re.I)
_QUIZ = re.compile(r"^(?:quiz|question|test yourself|exercise|choose|select|answer key)\b|^[A-D][.)]\s", re.I)


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                     allow_nan=False, separators=(",", ":")).encode()).hexdigest()


def observation(*, source, revision, timestamp, speaker, target, attempt, text,
                kind="assertion", assistance=None, correction=None, **details):
    """Only host adapters assign kinds. Untrusted excerpts cannot assert a grade."""
    if (not all(isinstance(s, str) and 0 < len(s) <= 512 for s in (source, revision, target, attempt))
            or not isinstance(text, str) or len(text) > 262144 or kind not in KINDS
            or speaker not in {"user", "assistant", "source"} or type(timestamp) is not int or timestamp < 0
            or not set(details) <= _DETAIL or (kind == "attempt" and speaker != "user")
            or any(x is not None and not isinstance(x, str) for x in (assistance, correction))
            or (details.get("correct") is not None and type(details["correct"]) is not bool)):
        raise ValueError("Invalid learning observation")
    if "reasoning" in details:
        reason = details.pop("reasoning")
        if speaker == "user" and isinstance(reason, str) and not _HIDDEN.search(reason):
            details["reasoning"] = redact_text(reason[:4000])
    if _HIDDEN.search(text):
        raise ValueError("Only public content can be used as evidence")
    row = dict(version=1, source=source, revision=revision, timestamp=timestamp, speaker=speaker,
               target=target, attempt=attempt, text=redact_text(text), kind=kind,
               assistance=assistance, correction=correction, **details)
    row["id"] = digest([source, revision, attempt, speaker, kind, target])
    return row


def query(observations, *, target=None, kind=None, q="", limit=100, source=None):
    if type(limit) is not int or not 1 <= limit <= 500 or len(q) > 512:
        raise ValueError("Invalid evidence query")
    return [r for r in observations if (not target or target == r["target"]) and
            (not source or source == r["source"]) and (not kind or kind == r["kind"]) and
            q.casefold() in (r["text"] + " " + r.get("reasoning", "")).casefold()][-limit:]


def performance(rows):
    result = defaultdict(lambda: dict(independent=0, assisted=0, incorrect=0, ungraded=0, exposure=0))
    seen = set()
    for r in rows:
        if r["id"] in seen:
            continue
        seen.add(r["id"])
        if r["kind"] == "exposure":
            result[r["target"]]["exposure"] += 1
        if r["kind"] != "attempt" or r["speaker"] != "user" or not r["timestamp"]:
            continue
        grade = r.get("correct")
        helped = r["assistance"] not in (None, "", "none") or r.get("hints") or r.get("revealed")
        bucket = "ungraded" if grade is None else "incorrect" if not grade else "assisted" if helped else "independent"
        result[r["target"]][bucket] += 1
    return dict(result)


def _identity(text):
    return " ".join(unicodedata.normalize("NFC", text).split()).strip(" .")


def audit_identity(proposition, candidates):
    """Source-blind identity check. May return only an offered ID or no match."""
    return next((key for key, label in candidates if _identity(label) == _identity(proposition)), None)


def _extract(text):
    # Restrict inference to explicit links. An assertion is never verification.
    for line in text.splitlines():
        if not line.strip() or _QUIZ.search(line.strip()) or "?" in line:
            continue
        for sentence in re.split(r"(?<=[.!。])\s+", line):
            sentence = _identity(sentence)
            if not sentence or _QUIZ.search(sentence):
                continue
            match = re.fullmatch(r"(?i:if) (.+?)(?:,? (?i:then) |, )(.+)", sentence)
            if not match:
                match = re.fullmatch(r"(.+?)(?: → | => |,? (?i:therefore|so) )(.+)", sentence)
            if match:
                given, claim = match.groups()
            elif reason := re.fullmatch(r"(.+?) (?i:because) (.+)", sentence):
                claim, given = reason.groups()
            else:
                yield (), sentence
                continue
            yield tuple(dict.fromkeys(map(_identity, re.split(r"(?i) and | ∧ ", given)))), _identity(claim)


def _chunks(text):
    # Chunk by paragraph where possible and never infer a link across a split.
    start = 0
    while start < len(text):
        end = min(start + 4096, len(text))
        if end < len(text):
            split = max(text.rfind("\n", start, end), text.rfind(". ", start, end))
            if split > start:
                end = split + 1
        yield start, text[start:end]
        start = end


def graph(observations, *, ledger=None, namespace="", current=lambda: True):
    """Materialize only this authorized snapshot. Checkpoints contain hashes, never excerpts."""
    nodes, links, coverage, seen, prior = {}, {}, [], set(), {}
    labels = {}

    def identify(label, row):
        key = digest(_identity(label))
        name = audit_identity(label, [(key, labels[key])] if key in labels else [])
        if not name:
            if len(nodes) >= 1200:
                raise ValueError("Graph view limit")
            name = key
            labels[name] = label
            nodes[name] = dict(id=name, text=label, provenance=set(), sources=set(), kinds=set())
        node = nodes[name]
        node["sources"].add(row["source"])
        node["provenance"].add(row["id"])
        node["kinds"].add(row["kind"])
        return name

    def project(db):
        for row in observations:
            source = row["source"]
            if row["id"] in seen:
                continue
            seen.add(row["id"])
            if row["kind"] not in {"assertion", "exposure", "verified"}:
                continue
            if not current():
                raise PermissionError("Evidence access changed")
            # Keep code, hidden model text, and assessment prompts out of taught claims.
            text = re.sub(r"```[\s\S]*?(?:```|$)", "", row["text"])
            if row["kind"] == "exposure" and ("?" in text or any(_QUIZ.search(x.strip()) for x in text.splitlines())):
                text = ""
            for start, chunk in list(_chunks(text)) or [(0, "")]:
                previous = prior.get(source)
                key = digest([namespace, row["id"], start, chunk, previous])
                state = "image_only" if row.get("image_only") else "excluded" if not chunk.strip() else "complete"
                checkpoint = None
                if db:
                    checkpoint = db.execute("SELECT status FROM spans WHERE id=?", (key,)).fetchone()
                    if not checkpoint or checkpoint[0] in ("pending", "failed"):
                        db.execute("INSERT OR REPLACE INTO spans VALUES(?,?,'pending')", (namespace, key))
                        db.commit()
                try:
                    if state == "complete":
                        for premises, conclusion in _extract(chunk):
                            end = identify(conclusion, row)
                            ids = tuple(sorted({identify(p, row) for p in premises if p}))
                            if ids and end not in ids:
                                links.setdefault((ids, end), set()).add(row["id"])
                except ValueError:
                    state = "failed"
                coverage.append(dict(id=key, observation=row["id"], source=source, start=start,
                                     end=start+len(chunk), previous=previous, status=state, cost=0))
                if db and (not checkpoint or checkpoint[0] != state):
                    db.execute("UPDATE spans SET status=? WHERE id=?", (state, key))
                    db.commit()
                prior[source] = key

    if ledger:
        with closing(sqlite3.connect(ledger, timeout=2)) as db:
            db.execute("CREATE TABLE IF NOT EXISTS spans(scope TEXT, id TEXT PRIMARY KEY, status TEXT)")
            project(db)
            if not current():
                raise PermissionError("Evidence access changed")
            live = {span["id"] for span in coverage}
            db.executemany("DELETE FROM spans WHERE id=?", [(key,) for key, in db.execute(
                "SELECT id FROM spans WHERE scope=?", (namespace,)) if key not in live])
            db.commit()
    else:
        project(None)

    # A stronger premise set adds no new path to an already reachable conclusion.
    chains, redundant = [], []
    parents = {key: key for key in nodes}

    def root(key):
        while parents[key] != key:
            key = parents[key]
        return key

    known = defaultdict(list)
    for (ids, end), evidence in sorted(links.items(), key=lambda item: (len(item[0][0]), item[0])):
        edge = dict(premises=list(ids), conclusion=end, provenance=sorted(evidence))
        if any(previous <= set(ids) for previous in known[end]):
            redundant.append(edge)
            continue
        known[end].append(set(ids))
        chains.append(edge)
        for premise in ids:
            a, b = root(premise), root(end)
            parents[max(a,b)] = min(a,b)
    for node in nodes.values():
        node["cluster"] = root(node["id"])
        for field in ("sources", "provenance", "kinds"):
            node[field] = sorted(node[field])
    conflicts = []
    for key, label in labels.items():
        positive = re.sub(r"\b(is|are|does|do|can) not ", r"\1 ", label, count=1)
        other = digest(positive)
        if other != key and other in labels:
            conflicts.append([key, other])
    return dict(version=1, nodes=list(nodes.values()), chains=chains, redundant=redundant,
                conflicts=conflicts, coverage=coverage, performance=performance(observations))
