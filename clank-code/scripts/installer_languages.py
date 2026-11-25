"""Pack only the wizard's translated copy for its offline WebKit view."""
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
WIZARD = ROOT / "static/brand/open-clank/installer"


def bundle(output):
    directory = ROOT / "static/i18n"
    english = json.loads((directory / "en.json").read_text(encoding="utf-8"))
    registry = json.loads((directory / "registry.json").read_text(encoding="utf-8"))
    candidates = set((WIZARD / "terms.txt").read_text(encoding="utf-8").strip().split("\n\n"))
    for source in (WIZARD / "setup.js", WIZARD / "mac.js", ROOT / "native/OpenClankSetup.swift",
                   ROOT / "scripts/appimage/index.html", ROOT / "scripts/appimage/setup_host.py"):
        for match in re.finditer(r"""(['"])([^'"\n]+?)\1""", source.read_text(encoding="utf-8")):
            candidates.add(match[2])
    keys = {key: value for key, value in english.items() if value in candidates}
    data = {}
    for locale in registry["released_locales"]:
        if locale == "en":
            continue
        catalog = json.loads((directory / (locale + ".json")).read_text(encoding="utf-8"))
        data[locale] = {value: catalog[key] for key, value in keys.items() if catalog.get(key, value) != value}
    output.write_text("window.setupLanguages=" + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")


if __name__ == "__main__":
    bundle(Path(sys.argv[1]))
