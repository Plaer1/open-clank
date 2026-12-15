"""Theme names, colour keys and custom-theme rules, as the browser defines them.

The one source is ``static/js/theme/tokens.js``. Its plain-data form,
``schema.json`` beside it, is generated and checked by
``tests/themes_tokens.mjs``; this module only reads that file. A missing or
unreadable file leaves an empty schema, so every theme name and every custom
theme is refused.

``custom_themes_error`` applies the same rules as ``customThemesError`` in
tokens.js; ``tests/themes_schema.mjs`` runs both over one list of cases.
"""
import json
import logging
import math
import os
import re

from src.constants import STATIC_DIR

SCHEMA_FILE = os.path.join(STATIC_DIR, "js", "theme", "schema.json")
_COLOR = re.compile(r"#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?")


def _load():
    try:
        with open(SCHEMA_FILE, "r", encoding="utf-8") as handle:
            schema = json.load(handle)
        schema["customThemes"]["name"], schema["bounds"]["effectSize"][1]  # shape check
        return schema
    except (OSError, ValueError, KeyError, TypeError, IndexError) as error:
        logging.getLogger(__name__).error("Theme schema unavailable (%s): %s", SCHEMA_FILE, error)
        return {"themes": [], "defaultTheme": "", "colorRoles": [], "advancedColors": [], "fonts": [], "densities": [],
                "bounds": {"effectIntensity": [0, 0], "effectSize": [0, 0], "edgeHardness": [0, 0]},
                "customThemes": {"max": 0, "name": r"^$", "fontMaxLength": 0}}


SCHEMA = _load()
THEMES = frozenset(SCHEMA["themes"])
DEFAULT_THEME = SCHEMA["defaultTheme"]
COLOR_ROLES = tuple(SCHEMA["colorRoles"])
ADVANCED_COLORS = tuple(SCHEMA["advancedColors"])
FONTS = set(SCHEMA["fonts"])
DENSITIES = set(SCHEMA["densities"])
BOUNDS = {key: tuple(value) for key, value in SCHEMA["bounds"].items()}
_ENTRY_FIELDS = frozenset({*COLOR_ROLES, "advanced", "font", "density", "layout", "bgPattern", "bgEffectColor",
                           "bgEffectIntensity", "bgEffectSize", "bgEffectControls", "frosted"})


def is_color(value):
    return isinstance(value, str) and _COLOR.fullmatch(value.strip()) is not None


def _in_bounds(value, bounds):
    return type(value) in (int, float) and math.isfinite(value) and bounds[0] <= value <= bounds[1]


def custom_theme_error(entry, pattern_ids):
    """Why one custom theme entry is refused, or '' when it is valid."""
    if not isinstance(entry, dict):
        return "not an object"
    for key in entry:
        if key not in _ENTRY_FIELDS:
            return f"unknown field {key}"
    for role in COLOR_ROLES:
        if not is_color(entry.get(role)):
            return f"{role} is not a hex colour"
    if "advanced" in entry:
        if not isinstance(entry["advanced"], dict):
            return "advanced is not an object"
        for key, value in entry["advanced"].items():
            if key not in ADVANCED_COLORS:
                return f"unknown advanced colour {key}"
            if not is_color(value):
                return f"advanced.{key} is not a hex colour"
    limits = SCHEMA["customThemes"]
    if "font" in entry and not (isinstance(entry["font"], str) and 0 < len(entry["font"]) <= limits["fontMaxLength"]):
        return "font is not a short name"
    if "density" in entry and not (isinstance(entry["density"], str) and entry["density"] in DENSITIES):
        return "density is not listed"
    if "layout" in entry:
        layout = entry["layout"]
        if not isinstance(layout, dict):
            return "layout is not an object"
        for key in layout:
            if key not in ("edgeHardness", "useDefaultHardness"):
                return f"unknown layout field {key}"
        if "edgeHardness" in layout and not _in_bounds(layout["edgeHardness"], BOUNDS["edgeHardness"]):
            return "layout.edgeHardness is out of range"
        if "useDefaultHardness" in layout and type(layout["useDefaultHardness"]) is not bool:
            return "layout.useDefaultHardness is not a boolean"
    if "bgPattern" in entry and not (isinstance(entry["bgPattern"], str) and entry["bgPattern"] in pattern_ids):
        return "bgPattern is not a registered background"
    if "bgEffectColor" in entry and entry["bgEffectColor"] != "" and not is_color(entry["bgEffectColor"]):
        return "bgEffectColor is not a hex colour"
    if "bgEffectIntensity" in entry and not _in_bounds(entry["bgEffectIntensity"], BOUNDS["effectIntensity"]):
        return "bgEffectIntensity is out of range"
    if "bgEffectSize" in entry and not _in_bounds(entry["bgEffectSize"], BOUNDS["effectSize"]):
        return "bgEffectSize is out of range"
    if "bgEffectControls" in entry and not isinstance(entry["bgEffectControls"], dict):
        return "bgEffectControls is not an object"
    if "frosted" in entry and type(entry["frosted"]) is not bool:
        return "frosted is not a boolean"
    return ""


def custom_themes_error(catalogue, pattern_ids):
    """Why the custom theme catalogue (name -> entry) is refused, or '' when it is valid."""
    if not isinstance(catalogue, dict):
        return "not an object"
    limits = SCHEMA["customThemes"]
    if len(catalogue) > limits["max"]:
        return f"more than {limits['max']} themes"
    for name, entry in catalogue.items():
        if not (isinstance(name, str) and re.fullmatch(limits["name"], name)):
            return f"{name}: not a theme name"
        if name in THEMES:
            return f"{name}: a built-in theme name"
        error = custom_theme_error(entry, pattern_ids)
        if error:
            return f"{name}: {error}"
    return ""
