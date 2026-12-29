"""A direct or pending research request cannot override explicit web denial."""
import pytest

from routes.chat_routes import _research_allowed_for_turn
from src.tool_policy import build_effective_tool_policy


@pytest.mark.parametrize("toggle, expected", [
    (None, True), (True, True), ("true", True), ("false", False), (False, False),
    ("invalid", False), ("", False),
])
def test_research_dispatch_requires_original_search_consent(toggle, expected):
    policy = build_effective_tool_policy(disabled_tools=set())
    assert _research_allowed_for_turn(toggle, {"can_use_research": True}, policy) is expected
    assert not _research_allowed_for_turn(toggle, {}, policy)
    for disabled in ("trigger_research", "manage_research"):
        blocked = build_effective_tool_policy(disabled_tools={disabled})
        assert not _research_allowed_for_turn(toggle, {"can_use_research": True}, blocked)
