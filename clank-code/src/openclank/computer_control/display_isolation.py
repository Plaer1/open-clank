"""Read-only discovery for desktop isolation capabilities."""
from __future__ import annotations

import os
import shutil
import sys


def display_isolation_readiness() -> dict[str, dict[str, str]]:
    """Report host prerequisites without opening displays or starting helpers."""
    unsupported = {"state": "backend_unavailable", "reason": "unsupported_platform"}
    mac = unsupported.copy()
    gamescope = unsupported.copy()
    if sys.platform == "darwin":
        mac = {"state": "backend_unavailable", "reason": "virtual_display_lifecycle_unverified"}
    if sys.platform.startswith("linux"):
        if shutil.which("gamescope") is None:
            gamescope = {"state": "driver_missing", "reason": "gamescope_missing"}
        elif shutil.which("Xwayland", path=os.defpath) is None:
            gamescope = {"state": "driver_missing", "reason": "xwayland_missing"}
        elif getattr(sys, "frozen", False):
            gamescope = {"state": "backend_unavailable", "reason": "nested_worker_unavailable"}
        else:
            gamescope = {"state": "unverified", "reason": "nested_launch_required"}
    return {"mac_virtual_display": mac, "gamescope": gamescope}
