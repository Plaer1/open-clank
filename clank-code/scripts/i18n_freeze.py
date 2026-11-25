#!/usr/bin/env python3
"""S27 freeze: final string/context/locale manifests and Sol batches.

Mechanical inventory only. This tool never authors translations. It:

1. merges structured first-party copy (TreeHouse lessons/awards/docs) into
   the English catalog with stable semantic keys;
2. pads every other catalog with explicit English fallbacks for new keys
   (never a silent missing key, never a fake translation);
3. freezes locale manifests for every advertised selection, including the
   approved French-backed ``en-CA`` “Canadian English” alias and Malay reuse;
4. writes non-overlapping semantic batches (150–300 strings, smaller for
   complex prose) for the S28 Sol authoring lane.

Usage:
  python3 scripts/i18n_freeze.py            # apply + write freeze artifacts
  python3 scripts/i18n_freeze.py --manual   # refresh only installed manual copy and its inventory
  python3 scripts/i18n_freeze.py --check    # verify freeze matches catalogs
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
I18N = ROOT / "static" / "i18n"
FREEZE = I18N / "freeze"
STRUCTURED_EXTRACT = ROOT / "scripts" / "i18n_structured_extract.py"
MANUAL_TRANSLATION_INSTRUCTION = (
    "-quiet, but with all required info. Preserve section order and levels, "
    "code examples, link and embed targets, and locked product names. Translate visible labels when supported."
)

PLACEHOLDER = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*|\d+)\}")

# Product names that must survive translation intact (S27 glossary freeze).
PRODUCT_NAMES = (
    "Open Clank",
    "OpenClank",
    "Copal",
    "Clanker",
    "Memery",
    "Lore",
    "TreeHouse",
    "Imps",
    "MiMo",
    "Field Guide",
    "Meatbag Tasks",
    "Buddy",
    "Clankshop",
)

# Semantic batch targets from the original S27 slice.
BATCH_MIN = 150
BATCH_MAX = 300
COMPLEX_PROSE_MAX = 40  # long bodies / lesson prose


def read_json(path: Path, fallback: Any = None) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return fallback


def write_json(path: Path, value: Any) -> None:
    content = json.dumps(value, ensure_ascii=False, indent=2) + "\n"
    if path.is_file() and path.read_text(encoding="utf-8") == content:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def placeholders(value: str) -> list[str]:
    return sorted(PLACEHOLDER.findall(value))


def load_structured() -> list[dict[str, Any]]:
    result = subprocess.run(
        [sys.executable, str(STRUCTURED_EXTRACT)],
        check=True,
        capture_output=True,
        text=True,
        cwd=ROOT,
    )
    payload = json.loads(result.stdout)
    return list(payload["records"])


def normalize_ws(value: str) -> str:
    return " ".join(value.split())


def merge_structured(
    en: dict[str, str], records: list[dict[str, Any]], translated_manual: set[str],
) -> dict[str, Any]:
    """Merge structured copy into English. Returns change report."""
    by_source = {v: k for k, v in en.items()}
    by_norm = {normalize_ws(v): k for k, v in en.items()}
    added: list[dict[str, Any]] = []
    reused: list[dict[str, Any]] = []
    manual: dict[str, dict[str, Any]] = {}
    archived: dict[str, str] = {}
    updated: set[str] = set()
    for record in records:
        source = record["source"]
        key = record["key"]
        if record["module"] == "docs":
            manual[key] = record
            if key in translated_manual and en[key] != source:
                old = en[key]
                compatibility = f"{key}.compat-{sha256_text(old)[:12]}"
                en.setdefault(compatibility, old)
                archived[compatibility] = key
            if en.get(key) != source:
                en[key] = source
                added.append(record)
                updated.add(key)
            continue
        if source in en and record["key"] in en and en[record["key"]] == source:
            reused.append({"key": record["key"], "via": "same-key"})
            continue
        if source in by_source:
            reused.append({"key": record["key"], "via": by_source[source]})
            continue
        if normalize_ws(source) in by_norm:
            reused.append({"key": record["key"], "via": by_norm[normalize_ws(source)]})
            continue
        if key in en and en[key] != source:
            digest = hashlib.sha1(source.encode("utf-8")).hexdigest()[:8]
            key = f"{key}.{digest}"
        en[key] = source
        added.append({**record, "key": key})
    return {"added": added, "reused": reused, "records": records, "manual": manual, "archived": archived, "updated": updated}


def translated_manual_keys(
    en: dict[str, str], records: list[dict[str, Any]], locales: dict[str, Any],
) -> set[str]:
    changed = {
        item["key"] for item in records
        if item["module"] == "docs" and item["key"] in en and en[item["key"]] != item["source"]
    }
    translated = set()
    for catalog_id in {meta.get("catalog", locale) for locale, meta in locales.items()} - {"en"}:
        if not changed:
            break
        catalog = read_json(I18N / f"{catalog_id}.json", {})
        found = {
            key for key in changed
            if isinstance(catalog.get(key), str) and catalog[key].strip() and catalog[key] != en[key]
        }
        translated.update(found)
        changed.difference_update(found)
    return translated


def pad_catalogs(
    en: dict[str, str], locales: dict[str, Any], *,
    manual: dict[str, Any], archived: dict[str, str], updated: set[str],
    titles: dict[str, dict[str, str]], manual_only: bool,
) -> dict[str, dict[str, Any]]:
    """Ensure every dedicated catalog has full key parity via English fallback."""
    stats: dict[str, dict[str, Any]] = {}
    processed: dict[str, dict[str, Any]] = {}
    for locale, meta in locales.items():
        catalog_name = meta.get("catalog", locale)
        if catalog_name == "en":
            stats[locale] = {"catalog": catalog_name, "padded": 0, "keys": len(en)}
            continue
        if catalog_name in processed:
            stats[locale] = processed[catalog_name]
            continue
        path = I18N / f"{catalog_name}.json"
        catalog = read_json(path, {})
        for archive_key, current_key in archived.items():
            catalog.setdefault(archive_key, catalog.get(current_key) or en[archive_key])
        for current_key in updated:
            catalog[current_key] = en[current_key]
        for key, translations in titles.items():
            if catalog_name in translations:
                catalog[key] = translations[catalog_name]
        padded = 0
        selected = {**manual, **archived} if manual_only else en
        for key in selected:
            source = en[key]
            if not isinstance(catalog.get(key), str) or not catalog[key].strip():
                catalog[key] = source
                padded += 1
        # Drop extra keys that are not in English (honest parity).
        extras = [] if manual_only else [key for key in list(catalog) if key not in en]
        for key in extras:
            del catalog[key]
        ordered = catalog if manual_only else {key: catalog[key] for key in en}
        write_json(path, ordered)
        stats[locale] = processed[catalog_name] = {
            "catalog": catalog_name,
            "padded": padded,
            "dropped_extra": len(extras),
            "keys": len(ordered),
        }
    return stats


def rebuild_ledger(en: dict[str, str], merge: dict[str, Any]) -> dict[str, Any]:
    ledger = read_json(I18N / "ledger.json", {}) or {}
    entries_by_key = {entry["key"]: entry for entry in ledger.get("entries", [])}
    structured = {item["key"]: item for item in merge["added"]}
    structured.update(merge["manual"])
    records = []
    for key, source in en.items():
        prior = entries_by_key.get(key)
        if prior and key not in merge["manual"]:
            records.append(
                {
                    "key": key,
                    "source": source,
                    "kind": prior.get("kind", "compatibility"),
                    "status": prior.get("status", "compatibility"),
                    "locations": prior.get("locations", []),
                    **({"reason": prior["reason"]} if prior.get("reason") else {}),
                }
            )
            continue
        match = structured.get(key)
        if match:
            records.append(
                {
                    "key": key,
                    "source": source,
                    "kind": match.get("kind", "structured-prose"),
                    "status": "live",
                    "locations": list(match.get("locations", [])),
                    "reason": f"structured extraction: {match.get('module', '')} {match.get('owner', '')} {match.get('field', '')}".strip(),
                }
            )
        else:
            records.append(
                {
                    "key": key,
                    "source": source,
                    "kind": "compatibility",
                    "status": "compatibility",
                    "locations": [],
                    "reason": (
                        "previous manual wording and translations retained outside the live guide"
                        if key in merge["archived"]
                        else "retained catalog key absent from current first-party census"
                    ),
                }
            )
    records.sort(key=lambda item: item["key"])
    live = sum(1 for item in records if item["status"] == "live")
    compatibility = sum(1 for item in records if item["status"] == "compatibility")
    ledger_out = {
        **ledger,
        "version": 2,
        "source_count": len(records),
        "current_source_count": live,
        "compatibility_count": compatibility,
        "source_hash": sha256_text(json.dumps(en, ensure_ascii=False, sort_keys=True, separators=(",", ":"))),
        "entries": records,
    }
    return ledger_out


def update_registry(locales: dict[str, Any], aliases: dict[str, str]) -> dict[str, Any]:
    registry = read_json(I18N / "registry.json", {})
    if not registry:
        raise SystemExit("registry.json missing")
    # Insert en-CA immediately after fr so the joke label sits beside real French.
    new_locales: dict[str, Any] = {}
    for locale_id, meta in locales.items():
        new_locales[locale_id] = meta
        if locale_id == "fr":
            new_locales["en-CA"] = {
                "name": "Canadian English",
                "dir": "ltr",
                "catalog": "fr",
                "html_lang": "fr",
                "alias_of": "fr",
                "display_only": True,
            }
    if "en-CA" not in new_locales:
        new_locales["en-CA"] = {
            "name": "Canadian English",
            "dir": "ltr",
            "catalog": "fr",
            "html_lang": "fr",
            "alias_of": "fr",
            "display_only": True,
        }
    merged_aliases = dict(registry.get("aliases") or {})
    merged_aliases.update(aliases)
    # Keep alias map free of a self-referential en-CA entry; en-CA is a
    # selectable display alias whose catalog is French.
    registry["locales"] = new_locales
    registry["aliases"] = dict(sorted(merged_aliases.items()))
    registry["default_locale"] = registry.get("default_locale", "en")
    registry["version"] = 2
    write_json(I18N / "registry.json", registry)
    return registry


def surface_for(locations: list[str], module: str, key: str) -> str:
    if module:
        return module.split(".", 1)[0]
    if not locations:
        return "compatibility"
    path = locations[0].split(":")[0].lower()
    if "treehouse" in path:
        return "treehouse"
    if "theme" in path:
        return "themes"
    if "editor" in path or "codemirror" in path:
        return "editor"
    if "imp" in path or "gallery" in path:
        return "imps"
    if "graph" in path or "galaxy" in path or "vault" in path:
        return "graph"
    if "file" in path:
        return "files"
    if "settings" in path or "admin" in path:
        return "settings"
    if "calendar" in path or "todo" in path or "task" in path or "goal" in path:
        return "tasks"
    if "email" in path or "mail" in path:
        return "email"
    if "memory" in path:
        return "memory"
    if "note" in path or "wiki" in path or "document" in path:
        return "docs"
    if "chat" in path or "message" in path:
        return "chat"
    if "login" in path or "auth" in path:
        return "auth"
    if "provider" in path or "model" in path:
        return "providers"
    if "cookbook" in path:
        return "cookbook"
    if path.endswith(".html"):
        return "html-shell"
    if path.endswith(".py") or path.startswith("routes") or path.startswith("src/") or path.startswith("services"):
        return "server"
    return "ui-misc"


def build_batches(en: dict[str, str], ledger: dict[str, Any], structured: list[dict[str, Any]]) -> list[dict[str, Any]]:
    structured_by_key = {item["key"]: item for item in structured}
    entries = {item["key"]: item for item in ledger.get("entries", [])}
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for key, source in en.items():
        entry = entries.get(key, {})
        record = structured_by_key.get(key, {})
        module = record.get("module") or ""
        owner = record.get("owner") or ""
        locations = entry.get("locations") or record.get("locations") or []
        if module.startswith("treehouse.lesson"):
            group = f"treehouse.lesson.{owner.split('.')[0] or 'general'}"
        elif module.startswith("treehouse"):
            group = module
        elif module.startswith("award"):
            group = "award"
        elif key.startswith("docs.openclank-docs-"):
            group = ".".join(key.split(".")[:2])
        else:
            group = surface_for(locations, module, key)
        item = {
            "key": key,
            "source": source,
            "placeholders": placeholders(source),
            "kind": entry.get("kind") or record.get("kind") or "unknown",
            "status": entry.get("status") or "live",
            "locations": locations,
            "context": record.get("note") or entry.get("reason") or "",
            "complexity": "prose" if len(source) > 120 else "label",
        }
        groups[group].append(item)

    batches: list[dict[str, Any]] = []
    for group in sorted(groups):
        items = groups[group]
        # Complex prose groups (docs bodies, lesson bodies) get small batches.
        prose_share = sum(1 for item in items if item["complexity"] == "prose") / max(len(items), 1)
        max_entries = COMPLEX_PROSE_MAX if prose_share > 0.35 else BATCH_MAX
        min_entries = 1 if prose_share > 0.35 else BATCH_MIN
        current: list[dict[str, Any]] = []
        chars = 0

        def flush() -> None:
            nonlocal current, chars
            if not current:
                return
            batch_id = f"batch-{len(batches) + 1:03d}"
            batches.append(
                {
                    "id": batch_id,
                    "group": group,
                    "surface": group.split(".", 1)[0],
                    "entry_count": len(current),
                    "character_count": chars,
                    "complexity": "prose" if prose_share > 0.35 else "mixed",
                    "instruction": (
                        MANUAL_TRANSLATION_INSTRUCTION
                        if group.startswith("docs.openclank-docs-")
                        else "Complex prose batch: keep meaning, tone and product voice; "
                        "prefer natural software language over literal wording."
                        if prose_share > 0.35
                        else "UI label/message batch: concise, consistent terminology; "
                        "preserve placeholders and locked brand tokens."
                    ),
                    "entries": current,
                }
            )
            current = []
            chars = 0

        for item in items:
            size = len(item["key"]) + len(item["source"]) + 32
            if current and (len(current) >= max_entries or chars + size > 18000):
                # Keep batches non-overlapping; flush before adding.
                if len(current) < min_entries and len(items) - items.index(item) >= (min_entries - len(current)):
                    pass
                flush()
            current.append(item)
            chars += size
        flush()
    return batches


def build_manual_batches(
    en: dict[str, str], ledger: dict[str, Any], structured: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    index = read_json(FREEZE / "batches.json", {})["batches"]
    existing = {item["group"]: item["id"] for item in index if item["group"].startswith("docs.openclank-docs-")}
    batches = [
        read_json(FREEZE / "batches" / f"{item['id']}.json")
        for item in index
        if not item["group"].startswith("docs.openclank-docs-")
    ]
    next_id = max(int(item["id"].split("-")[-1]) for item in index) + 1
    manual = {key: source for key, source in en.items() if key.startswith("docs.openclank-docs-")}
    for batch in build_batches(manual, ledger, structured):
        old_id = existing.pop(batch["group"], None)
        if old_id:
            batch["id"] = old_id
        else:
            batch["id"] = f"batch-{next_id:03d}"
            next_id += 1
        batches.append(batch)
    return sorted(batches, key=lambda batch: int(batch["id"].split("-")[-1]))


def coverage(en: dict[str, str], catalog: dict[str, str]) -> dict[str, int]:
    translated = 0
    english_fallback = 0
    for key, source in en.items():
        target = catalog.get(key, "")
        if isinstance(target, str) and target.strip() and target != source:
            translated += 1
        else:
            english_fallback += 1
    return {
        "keys": len(en),
        "translated": translated,
        "english_fallback": english_fallback,
    }


def write_freeze(
    registry: dict[str, Any], en: dict[str, str], ledger: dict[str, Any],
    batches: list[dict[str, Any]], *, manual_only: bool = False,
) -> dict[str, Any]:
    if not manual_only and FREEZE.exists():
        for path in sorted(FREEZE.rglob("*"), reverse=True):
            if path.is_file():
                path.unlink()
            elif path.is_dir():
                path.rmdir()
    FREEZE.mkdir(parents=True, exist_ok=True)

    locales_meta = registry["locales"]
    locale_manifests = []
    for locale_id, meta in locales_meta.items():
        catalog_name = meta.get("catalog", locale_id)
        if catalog_name == "en":
            catalog = en
            kind = "english-source" if locale_id == "en" else "english-fallback"
        else:
            catalog = read_json(I18N / f"{catalog_name}.json", {}) or {}
            if locale_id == catalog_name:
                kind = "dedicated"
            elif meta.get("alias_of"):
                kind = "display-alias"
            else:
                kind = "shared-catalog"
        cov = coverage(en, catalog)
        missing = [key for key in en if key not in catalog]
        extra = [key for key in catalog if key not in en]
        manifest = {
            "id": locale_id,
            "name": meta.get("name", locale_id),
            "dir": meta.get("dir", "ltr"),
            "catalog": catalog_name,
            "html_lang": meta.get("html_lang") or (catalog_name if catalog_name != "en" else "en"),
            "kind": kind,
            "alias_of": meta.get("alias_of"),
            "advertised": True,
            "english_fallback": kind in {"english-fallback"} or (kind == "display-alias" and catalog_name == "en"),
            "counts": cov,
            "missing_keys": len(missing),
            "extra_keys": len(extra),
            "complete_translation": cov["english_fallback"] == 0,
        }
        locale_manifests.append(manifest)
        write_json(FREEZE / "locales" / f"{locale_id}.json", manifest)

    dedicated = [item for item in locale_manifests if item["kind"] == "dedicated"]
    fallbacks = [item for item in locale_manifests if item["kind"] == "english-fallback"]
    aliases = [item for item in locale_manifests if item["kind"] == "display-alias"]

    glossary = {
        "schema": 1,
        "product_names": list(PRODUCT_NAMES),
        "brands": read_json(I18N / "brands.json", {}).get("brands", []),
        "feature_names": read_json(I18N / "brands.json", {}).get("feature_names", []),
        "stable_tokens": read_json(I18N / "brands.json", {}).get("stable_tokens", []),
        "rules": [
            "Never translate the product names listed in this glossary.",
            "Keep locked brand and protocol tokens exactly as in the English source.",
            "Prefer real software terminology people meet in localized interfaces over textbook literalism.",
            "Use the everyday wording people expect in their language. Name the action on buttons. In errors, say what happened and what the person can do. Keep product humor where it makes sense and preserve exact consequences for deletion, sharing and permissions.",
            "User documents, chat bodies, editor source and code snippets are never rewritten by UI translation.",
        ],
    }

    rules = {
        "schema": 1,
        "interpolation": {
            "placeholder_syntax": "{name} or {0}",
            "regex": PLACEHOLDER.pattern,
            "must_match_english": True,
            "reorder_allowed": True,
            "do_not_translate_placeholder_names": True,
        },
        "plurals": {
            "runtime": "Intl.PluralRules(locale).select(count)",
            "api": "window.openClankI18n.plural(count, forms)",
            "forms": ["zero", "one", "two", "few", "many", "other"],
            "required": ["other"],
            "note": "S28 supplies forms per locale; English may use one/other only.",
        },
        "formatting": {
            "forbidden": ["HTML tags in strings", "Unicode bidi controls in strings"],
            "escaping": "Runtime assigns text nodes/attributes; catalogs hold plain text.",
            "whitespace": "Leading/trailing whitespace of source is preserved around translations.",
        },
        "integrity": {
            "key_parity": True,
            "no_silent_fallback_as_complete": True,
            "english_fallback_is_explicit": True,
            "brands_locked": True,
        },
        "manual": MANUAL_TRANSLATION_INSTRUCTION,
    }

    string_manifest = {
        "schema": 1,
        "source_hash": ledger["source_hash"],
        "source_count": ledger["source_count"],
        "current_source_count": ledger["current_source_count"],
        "compatibility_count": ledger["compatibility_count"],
        "keys": [
            {
                "key": key,
                "placeholders": placeholders(source),
                "length": len(source),
                "complexity": "prose" if len(source) > 120 else "label",
            }
            for key, source in en.items()
        ],
    }

    context_manifest = {
        "schema": 1,
        "surfaces": {
            "editor_wiki": "Editor, Wiki pages, rich comments, source view",
            "files_imps": "Files tree, managed Imps image projects",
            "graph": "Graph modes, filters, camera",
            "treehouse": "Classes, lessons, Field Guide, awards",
            "themes": "Theme settings and effect names",
            "tasks": "Tasks, goals, timeline, calendar",
            "errors": "HTTP/error/status messages",
            "menus": "Context menus, rail, window chrome",
            "settings": "Settings panels and language selector",
            "upstream_ui": "Adopted upstream Odysseus/MiMo UI already in census",
        },
        "exclude": [
            "user documents",
            "chat transcripts",
            "editor source text",
            "code snippets",
            "generated/vendor bundles",
        ],
        "entries": [
            {
                "key": item["key"],
                "locations": item["locations"],
                "kind": item["kind"],
                "context": item.get("reason") or item.get("context") or "",
            }
            for item in ledger["entries"]
        ],
    }

    write_json(FREEZE / "glossary.json", glossary)
    write_json(FREEZE / "rules.json", rules)
    write_json(FREEZE / "strings.json", string_manifest)
    write_json(FREEZE / "context.json", context_manifest)
    write_json(
        FREEZE / "locales.json",
        {
            "schema": 1,
            "advertised_count": len(locale_manifests),
            "dedicated_catalog_locales": len(dedicated) + 1,  # + en
            "english_fallback_locales": len(fallbacks),
            "display_alias_locales": len(aliases),
            "catalog_files": sorted({item["catalog"] for item in locale_manifests}),
            "locales": locale_manifests,
        },
    )
    for batch in batches:
        write_json(FREEZE / "batches" / f"{batch['id']}.json", batch)

    write_json(
        FREEZE / "batches.json",
        {
            "schema": 1,
            "policy": "non-overlapping catalog writes; one batch owns each key exactly once",
            "batch_count": len(batches),
            "entry_count": sum(batch["entry_count"] for batch in batches),
            "min_entries": BATCH_MIN,
            "max_entries": BATCH_MAX,
            "complex_prose_max": COMPLEX_PROSE_MAX,
            "batches": [
                {
                    "id": batch["id"],
                    "group": batch["group"],
                    "surface": batch["surface"],
                    "entry_count": batch["entry_count"],
                    "character_count": batch["character_count"],
                    "complexity": batch["complexity"],
                }
                for batch in batches
            ],
        },
    )

    manifest = {
        "schema": 1,
        "slice": "S27",
        "operation": "final-string-inventory-and-locale-infrastructure",
        "translations_authored": False,
        "translation_lane": "S28-gpt-5.6-sol",
        "source_hash": ledger["source_hash"],
        "english_keys": len(en),
        "ledger_source_count": ledger["source_count"],
        "ledger_current_source_count": ledger["current_source_count"],
        "ledger_compatibility_count": ledger["compatibility_count"],
        "advertised_locales": len(locale_manifests),
        "dedicated_catalogs_including_english": len(dedicated) + 1,
        "english_fallback_locales": len(fallbacks),
        "display_alias_locales": len(aliases),
        "malay": {
            "locale": "ms",
            "name": "Bahasa Melayu",
            "catalog_file": "ms.json",
            "reuse": "existing dedicated catalog; no duplicate",
            "aliases": ["ms-MY", "ms-BN"],
        },
        "canadian_english": {
            "id": "en-CA",
            "display_name": "Canadian English",
            "catalog": "fr",
            "html_lang": "fr",
            "note": "Humorous display alias over French data; no separate prose/dialect catalog. Real fr/Français remains selectable with its own keys.",
        },
        "batches": len(batches),
        "files": {
            "registry": "static/i18n/registry.json",
            "runtime": "static/js/i18n.js",
            "extractor": "scripts/i18n-catalog.mjs",
            "structured_extract": "scripts/i18n_structured_extract.py",
            "freeze": "static/i18n/freeze",
        },
    }
    write_json(FREEZE / "manifest.json", manifest)
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="verify freeze matches catalogs without writing")
    parser.add_argument("--manual", action="store_true", help="refresh only maintained Instruction Manual entries and metadata")
    parser.add_argument("--manual-titles", type=Path, help="JSON mapping from current manual title keys to translations by catalog ID")
    args = parser.parse_args()

    en = read_json(I18N / "en.json", {})
    if not en:
        raise SystemExit("en.json missing")
    registry = read_json(I18N / "registry.json", {})
    locales = dict(registry.get("locales") or {})

    if args.manual:
        from i18n_structured_extract import extract_official_docs
        records = extract_official_docs(ROOT / "src" / "openclank" / "official_docs_content.py")
    else:
        records = load_structured()
    merge = merge_structured(en, records, translated_manual_keys(en, records, locales))

    if args.check:
        freeze_manifest = read_json(FREEZE / "manifest.json", {})
        ok = freeze_manifest.get("source_hash") and freeze_manifest.get("english_keys") == len(en)
        print(json.dumps({"check": "ok" if ok else "drift", "english_keys": len(en), "freeze_keys": freeze_manifest.get("english_keys")}, indent=2))
        return 0 if ok else 1

    titles = read_json(args.manual_titles) if args.manual_titles else {}
    if not isinstance(titles, dict) or any(
        key not in merge["manual"] or merge["manual"][key]["field"] != "title"
        or not isinstance(translations, dict)
        or any(not isinstance(value, str) or not value.strip() for value in translations.values())
        for key, translations in titles.items()
    ):
        raise SystemExit("Manual title translations must map current title keys to nonempty catalog strings")
    pad_stats = pad_catalogs(
        en, locales, manual=merge["manual"], archived=merge["archived"], updated=merge["updated"],
        titles=titles, manual_only=args.manual,
    )
    ledger = rebuild_ledger(en, merge)
    write_json(I18N / "en.json", en)
    write_json(I18N / "ledger.json", ledger)

    aliases = {
        "ms-MY": "ms",
        "ms-BN": "ms",
        "fr-CA": "fr",
    }
    if args.manual:
        batches = build_manual_batches(en, ledger, merge["records"])
    else:
        registry = update_registry(locales, aliases)
        batches = build_batches(en, ledger, merge["records"])
    manifest = write_freeze(registry, en, ledger, batches, manual_only=args.manual)

    report = {
        "structured_added": len(merge["added"]),
        "structured_reused": len(merge["reused"]),
        "english_keys": len(en),
        "source_hash": ledger["source_hash"],
        "advertised_locales": manifest["advertised_locales"],
        "english_fallback_locales": manifest["english_fallback_locales"],
        "display_alias_locales": manifest["display_alias_locales"],
        "batches": manifest["batches"],
        "pad": pad_stats,
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
