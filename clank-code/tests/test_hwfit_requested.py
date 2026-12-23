import json
from pathlib import Path
import shutil
import subprocess
import time

import pytest

from services.hwfit.fit import analyze_model, assess_configuration
from services.hwfit.models import memory_breakdown


MODEL = {"name": "example/model", "parameter_count": "7B", "context_length": 32768}


def estimate(system, context=4096, engine="llamacpp", parallel=None):
    return assess_configuration(
        MODEL, system, quant="Q4_K_M", context=context, engine=engine, parallel=parallel,
    )


def test_exact_boundary_uses_unrounded_free_capacity():
    need = memory_breakdown(MODEL, "Q4_K_M", 4096, kv_type="f16")["required_gib"]
    card = {"index": 0, "vram_gb": 16, "free_gib": need}
    system = {"has_gpu": True, "gpu_only": True, "backend": "cuda", "gpus": [card]}
    assert estimate(system)["status"] == "fits_estimate"
    card["free_gib"] -= 0.001
    tight = estimate(system)
    assert tight["status"] == "does_not_fit"
    assert tight["memory"]["headroom_gib"] == pytest.approx(-0.001)
    del card["free_gib"]
    assert estimate(system)["reason"] == "free_memory_unknown"
    card["free_gib"] = need + 2
    system["measured_at"] = time.time() - 120
    assert estimate(system)["reason"] == "stale_memory_reading"


def test_aliases_and_backend_mixture_do_not_inflate_capacity():
    system = {"has_gpu": True, "backend": "cuda", "gpu_count": 4, "gpus": [
        {"index": 0, "vram_gb": 16, "free_gib": 12, "pci_bus_id": "0000:01:00.0", "backend": "cuda"},
        {"index": 1, "vram_gb": 16, "free_gib": 12, "pci_bus_id": "0000:01:00.0", "backend": "cuda"},
        {"index": 2, "vram_gb": 24, "free_gib": 20, "backend": "rocm"},
        {"index": 3, "vram_gb": 16, "free_gib": 10, "pci_bus_id": "0000:02:00.0", "backend": "cuda"},
    ]}
    result = estimate(system, engine="vllm")
    assert result["gpu_indices"] == [0, 3]
    assert result["memory"]["available_gib"] == 20


def test_cpu_offload_and_unified_use_distinct_budgets():
    ram = {"available_ram_gb": 32, "total_ram_gb": 40}
    assert estimate(ram)["run_mode"] == "cpu_only"
    card = {"index": 0, "vram_gb": 8, "free_gib": 3}
    system = {**ram, "has_gpu": True, "backend": "cuda", "gpus": [card]}
    assert estimate(system)["run_mode"] == "cpu_offload"
    unified = estimate({**system, "unified_memory": True,
                        "gpus": [{**card, "vram_gb": 40}]})
    assert unified["run_mode"] == "gpu"
    assert unified["memory"]["available_gib"] == 32
    assert estimate({**system, "unified_memory": True})["memory"]["available_gib"] == 8
    manual = estimate({**system, "manual_hardware": True})
    assert manual["status"] == "estimated"
    assert manual["memory"]["observed_free_gib"] is None


def test_context_limit_and_smaller_suggestion_are_separate():
    row = analyze_model(MODEL, {"available_ram_gb": 8}, target_context=65536)
    assert row["requested"]["context"] == 65536
    assert row["requested"]["reason"] == "above_model_context"
    assert row["proposed"]["context"] < 32768
    assert row["proposed"]["status"] == "fits_estimate"


def test_llama_context_is_total_and_native_concurrency_scales_kv():
    system = {"has_gpu": True, "backend": "cuda", "gpu_vram_gb": 16}
    llama = estimate(system, parallel=4)
    assert llama["context_per_slot"] == 1024
    assert llama["memory"]["kv_cache_gib"] == estimate(system)["memory"]["kv_cache_gib"]
    native = estimate(system, engine="vllm", parallel=4)
    assert native["context_per_slot"] is None
    assert native["memory"]["kv_cache_gib"] == 4 * estimate(system, engine="vllm")["memory"]["kv_cache_gib"]


def test_selected_context_and_slots_reach_llama_command():
    node = shutil.which("node")
    if not node:
        pytest.skip("node unavailable")
    cookbook = Path(__file__).resolve().parents[1] / "static/js/cookbook.js"
    raw = cookbook.read_text()
    builder = raw.split("export function _buildServeCmd", 1)[1].split(
        "/** Get inline logo HTML", 1,
    )[0]
    requested = estimate({"available_ram_gb": 16}, context=8192, parallel=4)
    form = {"ctx": str(requested["context"]), "llama_parallel": str(requested["parallel"]),
            "llama_mode": "cpu", "_gguf_path": "/cache/model-q4_k_m.gguf"}
    script = """
        const _envState = {}, _hwfitCache = null;
        const _isWindows = () => false, _venvLooksWrongForPlatform = () => false;
        const _venvRootFromPath = () => '';
    """
    script += "function _buildServeCmd" + builder
    script += "\nprocess.stdout.write(_buildServeCmd(" + json.dumps(form) + ", 'example/model', 'llamacpp'));"
    result = subprocess.run([node, "-"], input=script, text=True, capture_output=True, check=True)
    assert '-ngl 0 -c 8192 --parallel 4' in result.stdout
    assert requested["context_per_slot"] == 2048
