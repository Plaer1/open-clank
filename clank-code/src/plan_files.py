"""Canonical paths for task-bound Clanker plan artifacts.

Planning drafts and notes may precede implementation approval; only the plan
approval owner grants execution. Metaplans and concept-named slices are written
through the admitted Files/History workflow owner, never a raw file mirror.
"""

from __future__ import annotations

import logging
import os
import re
from typing import Optional

from src.clanker_paths import ClankerPathError, canonical_plan_path

logger = logging.getLogger(__name__)

FUTURES_DIR = ".clanker/futures"

_SLUG_MAX = 60


def plan_slug(plan_text: str) -> str:
    """Derive a stable kebab-case slug from the plan's first heading or item."""
    for line in (plan_text or "").splitlines():
        line = line.strip()
        if not line:
            continue
        heading = re.match(r"^#{1,4}\s+(.*)$", line)
        text = heading.group(1) if heading else re.sub(r"^[-*]\s+\[[ xX\-]\]\s+", "", line)
        text = re.sub(r"[^A-Za-z0-9]+", "-", text).strip("-").lower()
        if text:
            return text[:_SLUG_MAX].strip("-")
    return "plan"


def metaplan_relpath(plan_text: str) -> str:
    """Workspace-relative path of the plan's metaplan file."""
    return f"{FUTURES_DIR}/{plan_slug(plan_text)}.md"


def _safe_relative_plan_path(relative_path: str) -> Optional[str]:
    try:
        value = canonical_plan_path(str(relative_path or ""), allow_legacy=True)
    except ClankerPathError:
        return None
    if not value.endswith(".md"):
        return None
    return value


class PlanArtifactUnavailable(RuntimeError):
    """The caller does not hold an admitted Files/History workflow writer."""


def materialize_plan(workspace: str, plan_text: str, *, relative_path: Optional[str] = None) -> Optional[str]:
    """Legacy raw writer retired; callers must use the admitted workflow owner."""
    if not workspace or not (plan_text or "").strip():
        return None
    if relative_path is not None and _safe_relative_plan_path(relative_path) is None:
        raise ValueError("invalid plan artifact path")
    raise PlanArtifactUnavailable("Plan artifact requires an admitted Files and History workflow")


_FIELD_NAMES = {
    "outcome": "Intended outcome", "intended outcome": "Intended outcome", "goal": "Intended outcome",
    "scope": "Scope and files", "files": "Scope and files", "scope/files": "Scope and files",
    "scope and files": "Scope and files", "owner": "Owner", "status": "Status",
    "dependencies": "Dependencies", "depends on": "Dependencies",
    "acceptance": "Acceptance criteria", "acceptance criteria": "Acceptance criteria",
    "verification": "Verification", "validation": "Verification", "checks": "Verification",
}
_HEADING = re.compile(r"^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$")
_ITEM = re.compile(r"^(?:[-*+]\s+|\d+[.)]\s+)(?:\[[ xX-]\]\s+)?(.+)")
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")


def _markup_lines(lines):
    """Keep the source text while excluding fenced examples from the plan grammar."""
    fence = ""
    for line in lines:
        marker = _FENCE.match(line)
        if fence:
            yield line, False
            if marker and marker[1][0] == fence[0] and len(marker[1]) >= len(fence) and not marker[2].strip():
                fence = ""
        elif marker:
            fence = marker[1]
            yield line, False
        else:
            yield line, True


def _plan_field(line):
    heading = _HEADING.match(line)
    content = heading[2] if heading else re.sub(r"^\s*[-*+]\s+", "", line)
    label, sep, value = content.partition(":")
    if heading or sep:
        if label.startswith("**") and not label.endswith("**") and value.startswith("**"):
            value = value[2:]
        return _FIELD_NAMES.get(label.strip("* ").lower()), value.strip()
    return None, ""


def _slice_fields(rows, name):
    fields = {}
    detail = []
    active = None
    for line, markup in rows:
        key, value = _plan_field(line) if markup else (None, "")
        if key:
            active = fields.setdefault(key, [])
            if value:
                active.append(value)
        else:
            (active if active is not None else detail).append(line)
    values = {key: "\n".join(lines).strip() for key, lines in fields.items()}
    def specified(key):
        return values.get(key) or "Unspecified in the plan."
    flags = [match[1].lower() for line, markup in rows if markup and
             (match := re.match(r"^\s*[-*+] \[([ xX-])\]", line))]
    status = specified("Status")
    if not values.get("Status") and flags:
        status = "Complete" if all(flag == "x" for flag in flags) else "In progress" if "x" in flags else "Planned"
    detail_text = "\n".join(detail).strip()
    return (f"Owner: {specified('Owner')}\n\nStatus: {status}\n\nDependencies: {specified('Dependencies')}\n\n"
            f"## Intended outcome\n\n{values.get('Intended outcome') or name}\n\n"
            f"## Scope and files\n\n{specified('Scope and files')}\n\n"
            f"## Acceptance criteria\n\n{specified('Acceptance criteria')}\n\n"
            + ("" if values.get("Acceptance criteria") else
               f"Reviewer check: compare the delivered result with “{values.get('Intended outcome') or name}” "
               "and record the observation in the concern notes.\n\n")
            + f"## Verification\n\n{specified('Verification')}\n"
            + (f"\n## Plan detail\n\n{detail_text}\n" if detail_text else ""))


def plan_documents(text: str, metaplan: str) -> dict[tuple[str, Optional[str]], str]:
    """Render the supplied Markdown into linked concern files on the bound topic."""
    from hashlib import sha256
    from pathlib import PurePosixPath

    topic = PurePosixPath(metaplan).stem
    lines = text.strip().splitlines()
    title = lines[0].lstrip("# ").strip() or topic
    body = list(_markup_lines(lines[1:] if lines[0].startswith("# ") else lines))
    candidates = [len(match[1]) for line, markup in body if markup and (match := _HEADING.match(line))
                  and not _plan_field(line)[0]]
    heading_level = min(candidates) if candidates else None
    structured = any(markup and _plan_field(line)[0] for line, markup in body)
    sections = []
    for line, markup in body:
        heading = _HEADING.match(line) if markup else None
        item = _ITEM.match(line) if markup and not heading_level and not structured else None
        if heading and len(heading[1]) == heading_level and not _plan_field(line)[0]:
            sections.append((heading[2], []))
        elif item:
            sections.append((item[1], [(line, markup)]))
        elif sections:
            sections[-1][1].append((line, markup))
    if not sections:
        sections = [(title, body)]

    docs = {}
    master_links, ledger_links = [], []
    for name, scope in sections:
        slug = plan_slug(name)
        if slug in {"00-index", "checkpoint"}:
            slug = "work-" + slug
        base, serial = slug, 1
        while ("slice", slug) in docs:
            serial += 1
            slug = base[:59-len(str(serial))].rstrip("-") + "-" + str(serial)
        label = name.replace("[", r"\[").replace("]", r"\]")
        master_links.append(f"- [{label}]({topic}/{slug}.md)")
        ledger_links.append(f"- [{label}]({slug}.md)")
        docs["slice", slug] = (f"# {name}\n\n[Metaplan](../{topic}.md) · "
            f"[Concern notes](../../robonotes/{topic}/{slug}.md)\n\n" + _slice_fields(scope, name))
        docs["concern", slug] = (f"# {name}\n\n[Plan slice](../../futures/{topic}/{slug}.md) · "
            f"[Notes index](00-index.md)\n\n## Findings and verification\n")
    docs["ledger", None] = (f"# {title} — notes\n\n[Metaplan](../../futures/{topic}.md)\n\n"
                             + "Open Homework in this chat’s workspace panel for owner questions and answers.\n\n"
                             + "\n".join(ledger_links) + "\n")
    # A marked section may be refreshed only while its original contents match.
    for key, content in docs.items():
        digest = sha256(content.encode()).hexdigest()
        docs[key] = f"<!-- openclank-plan {digest} -->\n{content}<!-- /openclank-plan -->\n"
    docs["metaplan", None] = (text.strip() + "\n\n## Plan files\n\n" + "\n".join(master_links)
                              + f"\n\n[Workspace notes](../robonotes/{topic}/00-index.md)\n")
    return docs


def refresh_plan_document(existing: str, generated: str) -> str:
    """Keep surrounding user notes and leave a manually edited section intact."""
    from hashlib import sha256

    section = re.search(r"(?m)^<!-- openclank-plan ([a-f0-9]{64}) -->\n([\s\S]*?)^<!-- /openclank-plan -->\n?", existing)
    if section and sha256(section[2].encode()).hexdigest() == section[1]:
        return existing[:section.start()] + generated + existing[section.end():]
    return existing
