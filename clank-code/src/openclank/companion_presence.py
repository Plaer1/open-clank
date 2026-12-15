"""Optional status label for a sibling user service, configured at startup."""
from functools import cache
import os
from pathlib import Path
import re
import sys


@cache
def _configuration() -> tuple[Path, str] | None:
    unit = os.environ.get("OPEN_CLANK_COMPANION_UNIT", "")
    label = os.environ.get("OPEN_CLANK_COMPANION_BANNER", "").strip()
    if sys.platform != "linux" or not label or not re.fullmatch(r"[a-zA-Z0-9_.@-]+\.service", unit):
        return None
    try:
        for line in Path("/proc/self/cgroup").read_text().splitlines():
            if line.startswith("0::/"):
                group = Path(line[3:])
                if group.name.endswith(".service") and ".." not in group.parts and group.name != unit:
                    sibling = group.parent / unit / "cgroup.events"
                    return Path("/sys/fs/cgroup") / sibling.relative_to("/"), label
    except OSError:
        pass
    return None


def companion_banner() -> str | None:
    """None disables client polling. An empty label means the companion is idle."""
    configured = _configuration()
    if configured is None:
        return None
    events, label = configured
    try:
        if "populated 1" in events.read_text().splitlines():
            return label
    except OSError:
        pass
    return ""
