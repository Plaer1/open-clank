"""Read the sibling testing service's Linux cgroup status without contacting it."""
from functools import cache
from pathlib import Path
import sys


@cache
def _testing_events() -> Path | None:
    if sys.platform == "linux":
        try:
            for line in Path("/proc/self/cgroup").read_text().splitlines():
                if line.startswith("0::/"):
                    group = Path(line[3:])
                    if group.name == "openclank.service" and ".." not in group.parts:
                        sibling = group.parent / "openclank-testing.service" / "cgroup.events"
                        return Path("/sys/fs/cgroup") / sibling.relative_to("/")
        except OSError:
            pass
    return None


def testing_instance_running() -> bool:
    events = _testing_events()
    try:
        return events is not None and "populated 1" in events.read_text().splitlines()
    except OSError:
        return False
