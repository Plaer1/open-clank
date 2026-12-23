"""Read-only identity for legacy archives and offline retirement tools."""

FIELD_GUIDE_TEMPLATE_KEY = "open-clank-field-guide"
FIELD_GUIDE_TEMPLATE_VERSION = "2026-09-25.1"
CLASS_KEYS = (
    "house-collaborate",
    "house-documents",
    "house-connections",
    "house-making",
    "house-stewardship",
)


def field_guide_manifest():
    return {"classes": [], "lessons": []}


def instantiate_field_guide(state, owner_id):
    """Legacy callers must never add material or overwrite personal work."""
    return state
