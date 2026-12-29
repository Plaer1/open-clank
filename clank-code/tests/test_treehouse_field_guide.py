"""The Field Guide is now archive-only. Topic links must survive retirement."""
from copy import deepcopy

from src.openclank.copal_treehouse import new_treehouse_state
from src.openclank.treehouse_field_guide import (
    CLASS_KEYS, FIELD_GUIDE_TEMPLATE_KEY, FIELD_GUIDE_TEMPLATE_VERSION,
    field_guide_manifest, instantiate_field_guide,
)
from src.openclank.treehouse_topics import topic_catalogue


def test_archive_identity_and_legacy_links_remain_resolvable():
    assert FIELD_GUIDE_TEMPLATE_KEY == "open-clank-field-guide"
    assert FIELD_GUIDE_TEMPLATE_VERSION == "2026-09-25.1"
    catalogue = topic_catalogue()
    groups = [g for c in catalogue["categories"] for g in c["groups"]]
    aliases = catalogue["aliases"]
    assert len(CLASS_KEYS) == 5
    assert all(key in aliases for key in CLASS_KEYS)
    assert {aliases[key] for key in CLASS_KEYS} <= {g["id"] for g in groups}
    lessons = [key for key in aliases if key.partition(".")[0] in CLASS_KEYS and "." in key]
    assert len(lessons) == 30
    assert {aliases[key] for key in lessons} <= {t["id"] for g in groups for t in g["topics"]}


def test_retired_guide_never_seeds_or_overwrites_private_work():
    assert field_guide_manifest() == {"classes": [], "lessons": []}
    for owner in ("alice", "bob"):
        state = new_treehouse_state(owner)
        assert not state["courses"]
        state["courses"]["personal"] = {"title": "My edits", "owner": owner}
        original = deepcopy(state)
        for _ in range(2):
            assert instantiate_field_guide(state, owner) is state
            assert state == original
