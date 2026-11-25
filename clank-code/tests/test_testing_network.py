"""Exercise the Linux testing launch boundary across an exec and a child process."""
import json
from pathlib import Path
import socket
import subprocess
import sys

import pytest


WRAPPER = Path(__file__).resolve().parents[1] / "native/linux/testing-network.py"


@pytest.mark.skipif(sys.platform != "linux", reason="Linux testing service")
def test_testing_launch_isolates_live_network_and_ipc(tmp_path):
    import ctypes
    import platform

    if platform.machine() not in {"x86_64", "aarch64"} or ctypes.CDLL(None).syscall(444, 0, 0, 1) < 9:
        pytest.skip("kernel lacks the Linux testing-launch prerequisites")

    with (socket.socket() as provider, socket.socket(socket.AF_UNIX) as outside,
          socket.socket(socket.AF_UNIX) as abstract):
        outside_path = str(tmp_path / "outside.sock")
        provider.bind(("127.0.0.1", 0))
        outside.bind(outside_path)
        abstract.bind("")
        provider.listen()
        outside.listen()
        abstract.listen()
        probe = """
import errno, json, os, socket, subprocess, sys, tempfile
with socket.socket() as blocked, socket.socket() as custom, socket.socket(socket.AF_UNIX) as ipc:
    assert blocked.connect_ex(("127.0.0.1", 7777)) == errno.EACCES
    assert custom.connect_ex(("127.0.0.1", int(sys.argv[1]))) == 0
    assert ipc.connect_ex(sys.argv[2]) == errno.EACCES
with socket.socket(socket.AF_UNIX) as external:
    assert external.connect_ex(bytes.fromhex(sys.argv[3])) == errno.EPERM
with socket.socket(socket.AF_UNIX) as inside, socket.socket(socket.AF_UNIX) as client:
    inside.bind(sys.argv[2] + ".private")
    inside.listen()
    assert client.connect_ex(inside.getsockname()) == 0
with tempfile.TemporaryDirectory() as root:
    os.mkdir(root + "/sub")
    open(root + "/item", "w").close()
    os.rename(root + "/item", root + "/sub/item")
subprocess.run([sys.executable, "-c", "import socket, errno; assert socket.socket().connect_ex(('127.0.0.2',7777)) == errno.EACCES"], check=True)
print(json.dumps({"isolated": True}))
"""
        result = subprocess.run([sys.executable, "-I", "-B", str(WRAPPER),
                                 sys.executable, "-c", probe, str(provider.getsockname()[1]),
                                 outside_path, abstract.getsockname().hex()],
                                check=True, capture_output=True, text=True)
        assert json.loads(result.stdout) == {"isolated": True}
