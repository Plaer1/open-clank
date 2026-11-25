"""One-shot handoff of the selected profile from bootstrap to the ASGI process."""
from __future__ import annotations

from functools import cache
import json
import os
from pathlib import Path
import stat

_FD = "OPEN_CLANK_TESTING_LAUNCH_FD"


def _bound_profile(env) -> bytes:
    data = Path(env.get("OPEN_CLANK_DATA_DIR", ""))
    marker = data / ".openclank-testing-profile.json"
    if (env.get("OPEN_CLANK_TESTING") != "1" or env.get("APP_BIND") != "127.0.0.2"
        or env.get("APP_PORT") != "7787" or not data.is_absolute() or data.resolve() != data
        or not marker.is_file() or marker.is_symlink()):
        raise RuntimeError("Testing requires a prepared profile and its private listener")
    return json.dumps(["open-clank-testing-v1", str(data)], ensure_ascii=True).encode()


def pass_testing_launch(environment: dict[str, str]) -> None:
    """Pass one read-only process capability through the imminent uvicorn exec."""
    expected = _bound_profile(environment)
    if len(expected) > 4096:
        raise ValueError("Testing profile path is too long")
    reader, writer = os.pipe()
    try:
        with os.fdopen(writer, "wb") as stream:
            stream.write(expected)
        os.set_inheritable(reader, True)
        environment[_FD] = str(reader)
    except BaseException:
        os.close(reader)
        raise


@cache
def testing_server() -> bool:
    """Latch mode before application startup. HTTP/API calls cannot change it."""
    raw = os.environ.pop(_FD, "")
    if not raw:
        data = os.environ.get("OPEN_CLANK_DATA_DIR")
        if os.environ.get("OPEN_CLANK_TESTING") == "1" or (data and (Path(data) / ".openclank-testing-profile.json").exists()):
            raise RuntimeError("Start a testing profile through the -testing launcher")
        return False
    expected = _bound_profile(os.environ)
    if not raw.isdecimal() or int(raw) < 3:
        raise RuntimeError("Testing launcher descriptor is invalid")
    fd = int(raw)
    if not stat.S_ISFIFO(os.fstat(fd).st_mode):
        raise RuntimeError("Testing launcher descriptor is unavailable")
    with os.fdopen(fd, "rb", buffering=0) as stream:
        os.set_blocking(fd, False)
        if stream.read(4097) != expected:
            raise RuntimeError("Testing launcher and data profile do not match")
    return True
