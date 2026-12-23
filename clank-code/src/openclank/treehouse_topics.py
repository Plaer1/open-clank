"""Read-only topics shared by Treehouse and Copal search."""
from functools import lru_cache
import json
from pathlib import Path


@lru_cache(maxsize=1)
def topic_catalogue() -> dict:
    return json.loads(Path(__file__).with_suffix(".json").read_text(encoding="utf-8"))
