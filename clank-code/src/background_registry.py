"""Background patterns and their control bounds, as the browser defines them.

The one source is ``static/js/graphics/backgrounds/registry.js``. Its plain-data
form, ``registry.json`` beside it, is generated and checked by
``tests/graphics_background_registry.mjs``; this module only reads that file.
A missing or unreadable file leaves just ``none``, so every pattern is refused.
"""
import json
import logging
import os

from src.constants import STATIC_DIR

REGISTRY_FILE = os.path.join(STATIC_DIR, "js", "graphics", "backgrounds", "registry.json")


def _load():
    try:
        with open(REGISTRY_FILE, "r", encoding="utf-8") as handle:
            patterns = json.load(handle)["patterns"]
        return [pattern for pattern in patterns if isinstance(pattern.get("id"), str)]
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        logging.getLogger(__name__).error("Background registry unavailable (%s): %s", REGISTRY_FILE, error)
        return []


def _allowed(control):
    """The accepted values of one control: bool, a set of options, whole steps, or (min, max)."""
    kind = control.get("type")
    if kind == "toggle":
        return bool
    if kind == "select":
        return set(control["options"])
    low, high, step = control["min"], control["max"], control.get("step")
    if step is not None and all(type(value) is int for value in (low, high, step)):
        return range(low, high + 1, step)
    return (low, high)


_PATTERNS = _load()

#: Every stored pattern id, plus ``none``.
PATTERN_IDS = frozenset({"none", *(pattern["id"] for pattern in _PATTERNS)})
#: Ids a new theme may choose: everything except patterns retired from the picker.
SELECTABLE_PATTERN_IDS = frozenset({"none", *(p["id"] for p in _PATTERNS if p.get("picker") != "hidden")})
#: Ids the picker shows, in picker order, starting with ``none``.
LISTED_PATTERN_IDS = ("none", *(p["id"] for p in _PATTERNS if p.get("picker") == "shown"))
#: pattern id -> control key -> accepted values, for patterns that have controls.
CONTROL_BOUNDS = {
    pattern["id"]: {key: _allowed(control) for key, control in pattern["controls"].items()}
    for pattern in _PATTERNS if pattern.get("controls")
}
