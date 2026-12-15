from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
DIAGNOSIS_JS = ROOT / "static" / "js" / "cookbook-diagnosis.js"


def test_kernel_mismatch_uses_selected_backend_recipe():
    source = DIAGNOSIS_JS.read_text(encoding="utf-8")
    diagnosis = source.split("Transformers/kernels package mismatch.", 1)[1].split("pattern:", 1)[0]
    open_recipe = source.split("function _openServingRecipe(panel) {", 1)[1].split("\n}", 1)[0]
    assert "action: _openServingRecipe" in diagnosis
    assert 'data-field="backend"' in open_recipe
    assert "task?.payload?._fields?.backend" in open_recipe
    assert "_openCookbookDependencies(backend" in open_recipe
    assert "pip install" not in diagnosis
