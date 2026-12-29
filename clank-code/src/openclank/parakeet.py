"""Opt-in, owner-local NVIDIA Parakeet TDT v3 (istupakov INT8 export, CC BY 4.0)."""
import hashlib
from importlib.util import find_spec
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from threading import Lock

import httpx

BASE = "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/96a516af41686ac16739edcdf3f3292d8cab5789/"
FILES = {
    "config.json": (97, "666903c76b9798caf2c210afd4f6cd60b08a8dbf9800ec8d7a3bc0d2148ac466"),
    "vocab.txt": (93939, "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d"),
    "nemo128.onnx": (139764, "a9fde1486ebfcc08f328d75ad4610c67835fea58c73ba57e3209a6f6cf019e9f"),
    "decoder_joint-model.int8.onnx": (18202004, "eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70"),
    "encoder-model.int8.onnx": (652183999, "6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09"),
}
_gate = Lock()


def directory(owner: str) -> Path:
    from src.constants import DATA_DIR
    return Path(DATA_DIR) / "parakeet" / hashlib.sha256(owner.encode()).hexdigest() / "tdt-v3-int8"


def status(folder):
    return {
        "runtime": all(find_spec(name) for name in ("onnx_asr", "onnxruntime", "numpy")),
        "installed": all((folder / name).is_file() for name in FILES),
        "size": sum(size for size, _ in FILES.values()),
    }


async def download(folder):
    """Expose only a complete revision. Disconnect cancels the temporary download."""
    if not _gate.acquire(False):
        yield '{"error":"Parakeet is busy."}\n'
        return
    try:
        folder.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=folder.parent) as temp:
            total = 0
            async with httpx.AsyncClient(follow_redirects=True, timeout=60) as client:
                for name, (size, digest) in FILES.items():
                    received, check = 0, hashlib.sha256()
                    async with client.stream("GET", BASE + name) as response:
                        response.raise_for_status()
                        with (Path(temp) / name).open("xb") as output:
                            async for block in response.aiter_bytes(1024 * 1024):
                                received += len(block)
                                if received > size:
                                    raise ValueError("Oversized model")
                                check.update(block)
                                output.write(block)
                                total += len(block)
                                yield json.dumps({"received": total}) + "\n"
                    if received != size or check.hexdigest() != digest:
                        raise ValueError("Model integrity failure")
            if folder.exists():
                shutil.rmtree(folder)
            Path(temp).rename(folder)
        yield '{"installed":true}\n'
    except (OSError, httpx.HTTPError, ValueError):
        yield '{"error":"Download or integrity check failed."}\n'
    finally:
        _gate.release()


def remove(folder):
    with _gate:
        if folder.exists():
            shutil.rmtree(folder)


def transcribe(folder, pcm):
    if not pcm or len(pcm) % 2 or len(pcm) > 16000 * 2 * 60:
        raise ValueError("Expected up to 60 seconds of mono PCM16 audio")
    if not _gate.acquire(False):
        raise ValueError("Parakeet is busy")
    try:
        import numpy as np
        import onnx_asr
        import onnxruntime as ort

        if {path.name for path in folder.iterdir()} != FILES.keys():
            raise ValueError("Model files changed")
        for name, (size, digest) in FILES.items():
            path = folder / name
            with path.open("rb") as stream:
                if path.is_symlink() or path.stat().st_size != size or hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                    raise ValueError("Model integrity failure")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        model = onnx_asr.load_model("nemo-conformer-tdt", path=folder.resolve(), quantization="int8", sess_options=options,
                                    providers=["CPUExecutionProvider"])
        return model.recognize(np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0)
    finally:
        _gate.release()
