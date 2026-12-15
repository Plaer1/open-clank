"""Offline reader for the distribution's maintained, public credit documents."""
from functools import lru_cache
from html import escape
from pathlib import Path
import json
import posixpath
from urllib.parse import quote, urlsplit


ROOT = Path(__file__).resolve().parents[2]
BASE = "/api/copal/official/credits"
REPO = "https://github.com/Plaer1/open-clank/blob/main/"
# Sealed runtimes keep source notices outside packages/mimo-code, whose presence
# selects a source engine during startup.
SOURCE_NOTICES = (
    "packages/mimo-code/LICENSE",
    "packages/mimo-code/packages/cli/native/gcf/NOTICE",
    "packages/openclank-history/vendor/lore/LICENSE",
    "packages/openclank-history/vendor/lore/lore-base/native/thirdparty/rpmalloc/LICENSE",
    "packages/openclank-history/vendor/lore/vendor/glob-match/LICENSE",
    "packages/openclank-history/vendor/lore/vendor/quinn-proto/LICENSE-APACHE",
    "packages/openclank-history/vendor/lore/vendor/quinn-proto/LICENSE-MIT",
)


@lru_cache(maxsize=1)
def _documents():
    # Only publisher-supplied documents enter the map. Request paths are lookup keys.
    files = {p.relative_to(ROOT).as_posix(): p for p in (ROOT / "licenses").iterdir()
             if p.is_file() and not p.is_symlink() and p.suffix in {".md", ".txt"}}
    for name in SOURCE_NOTICES:
        staged = ROOT / "licenses/upstream" / name
        files[name] = staged if staged.is_file() else ROOT / name
    files["static/js/copal/SPELLING-LICENSES.md"] = ROOT / "static/js/copal/SPELLING-LICENSES.md"
    files["ACKNOWLEDGMENTS.md"] = ROOT / "ACKNOWLEDGMENTS.md"
    files["LICENSE"] = ROOT / "LICENSE" if (ROOT / "LICENSE").is_file() else ROOT.parent / "LICENSE"
    return files


CREDIT_LABELS = {
    "ACKNOWLEDGMENTS.md": ("ui.acknowledgments", "Acknowledgments"),
    "licenses/BUNDLED-COMPONENTS.md": ("ui.component.notices", "Component notices"),
    "licenses/REFERENCE-CREDITS.md": ("ui.reference.credits", "Reference credits"),
    "LICENSE": ("ui.open.clank.license", "Open Clank license"),
    "licenses/FONT-NOTICES.md": ("ui.bundled.font.notices", "Bundled font notices"),
    "licenses/CODEMIRROR-LICENSES.md": ("ui.codemirror.lezer.notices", "CodeMirror and Lezer notices"),
    "static/js/copal/SPELLING-LICENSES.md": ("ui.copal.spelling.assets", "Copal spelling assets"),
    "licenses/FRONTEND-LICENSES.md": ("ui.frontend.icon.notices", "Frontend and icon notices"),
    "MiMo Code package and skill licenses.md": ("ui.mimo.package.skill.licenses", "MiMo Code package and skill licenses"),
}
CREDITS = ("ACKNOWLEDGMENTS.md", "licenses/BUNDLED-COMPONENTS.md", "licenses/REFERENCE-CREDITS.md")
NAV_TITLE = ("ui.licenses.credits", "Licenses & credits")
NOTICE_LIST = ("ui.license.texts.and.notices", "License texts and notices")
MISSING = ("ui.document.not.found", "Document not found.")


@lru_cache(maxsize=1)
def credit_locales():
    registry = json.loads((ROOT / "static/i18n/registry.json").read_text(encoding="utf-8"))
    return {locale:registry["locales"][locale]["dir"] for locale in registry["released_locales"]}


@lru_cache(maxsize=16)
def credit_strings(locale):
    if locale not in credit_locales():
        locale = "en"
    catalog = json.loads((ROOT / "static/i18n" / (locale + ".json")).read_text(encoding="utf-8"))
    return {key:catalog.get(key, default) for key, default in [*CREDIT_LABELS.values(), NAV_TITLE, NOTICE_LIST, MISSING]}


def reader_url(key, locale="en"):
    return BASE + "?document=" + quote(key, safe="") + "&lang=" + quote(locale, safe="")


def _render_markdown(source, text, locale):
    from markdown import Markdown
    from markdown.treeprocessors import Treeprocessor

    class _CreditLinks(Treeprocessor):
        def __init__(self, source):
            super().__init__()
            self.source = source

        def run(self, root):
            for a in root.iter("a"):
                value = urlsplit(a.get("href", ""))
                if value.scheme or value.netloc or not value.path:
                    continue
                path = posixpath.normpath(posixpath.join(posixpath.dirname(self.source), value.path))
                if path == "../LICENSE":
                    path = "LICENSE"
                if path in _documents():
                    url = reader_url(path, locale)
                elif path.startswith("static/"):
                    url = "/" + quote(path)
                else:
                    url = REPO + quote(posixpath.normpath(posixpath.join("clank-code", path)))
                a.set("href", url + ("#" + value.fragment if value.fragment else ""))
    renderer = Markdown(extensions=["tables", "toc"])
    renderer.treeprocessors.register(_CreditLinks(source), "public-credit-links", 1)
    return renderer.convert(text)


def read_credits(key, locale="en"):
    if locale not in credit_locales():
        locale = "en"
    messages = credit_strings(locale)
    files = _documents()
    if key not in files:
        return None
    text = files[key].read_text(encoding="utf-8")
    if key.endswith(".md"):
        article = _render_markdown(key, text, locale)
    else:
        article = "<pre>" + escape(text) + "</pre>"
    def label(name):
        if name in SOURCE_NOTICES:
            path = Path(name)
            return path.parent.name + " · " + path.name
        return messages[CREDIT_LABELS[name][0]] if name in CREDIT_LABELS else files[name].name
    def link(name):
        return f'<a href="{escape(reader_url(name, locale))}"><bdi>{escape(label(name))}</bdi></a>'
    remaining = sorted(files.keys() - set(CREDITS), key=lambda name: label(name).casefold())
    return (f'<!doctype html><html lang="{locale}" dir="{credit_locales()[locale]}"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
            f'<title>{escape(label(key))} · Open Clank</title><style>'
            ':root{color-scheme:light dark}body{font:1rem/1.55 system-ui;margin:2rem auto;max-width:75rem;padding:0 1rem}'
            'td,th{padding:.45rem;text-align:start;vertical-align:top;border-bottom:1px solid #8887}'
            'pre{white-space:pre-wrap;overflow-wrap:anywhere}nav{line-height:2}article{overflow-x:auto}</style>'
            f'<nav aria-label="{escape(messages[NAV_TITLE[0]])}">' + ' · '.join(link(name) for name in sorted(CREDITS, key=lambda name:label(name).casefold()))
            + f'<details><summary>{escape(messages[NOTICE_LIST[0]])}</summary><ul>'
            + ''.join('<li>' + link(name) + '</li>' for name in remaining)
            + '</ul></details></nav><article lang="en" dir="ltr">' + article + '</article></html>')
