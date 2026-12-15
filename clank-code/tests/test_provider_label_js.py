"""Provider identity uses the host and model family. A port cannot identify the serving tool."""

import shutil
import subprocess
from pathlib import Path

import pytest


@pytest.mark.skipif(not shutil.which("node"), reason="node binary not on PATH")
def test_provider_labels_and_logos():
    script = r"""
    import assert from 'node:assert/strict';
    import { modelDisplayName, providerLabel, providerLogo, spriteLogo } from './static/js/providers.js';
    for (const [model, expected] of [
      ["mixtral-8x7b", true],
      ["ministral-8b", true],
      ["mistral-large-latest", true],
      ["totally-unknown-model-xyz", false],
    ]) {
      assert.equal(providerLogo(model) !== null, expected, model);
    }
    for (const [id, name, family] of [
      ['gpt-6.2-astra', 'GPT-6.2 Astra', 'openai'],
      ['claude-sonnet-4-6', 'Claude Sonnet 4.6', 'anthropic'],
      ['mimo-v2.6-pro-ultraspeed', 'MiMo-V2.6-Pro-UltraSpeed', 'xiaomi'],
      ['deepseek-v4-pro', 'DeepSeek V4 Pro', 'deepseek'],
    ]) {
      assert.equal(modelDisplayName(id, id), name);
      assert.equal(providerLogo(id), spriteLogo(family));
    }
    assert.equal(modelDisplayName('deepseek-flash', 'DeepSeek V4.1 Flash 1017'), 'DeepSeek V4.1 Flash 1017');
    assert.equal(modelDisplayName('mimo-v2.5-tts'), 'MiMo-V2.5-TTS');
    assert.equal(modelDisplayName('my/custom-id', 'Private / Project'), 'Private / Project');
    assert.equal(modelDisplayName('xiaomi/mimo-v2.5-pro/high', 'xiaomi/mimo-v2.5-pro/high'), 'MiMo-V2.5-Pro (high)');
    assert.equal(modelDisplayName('local/custom', 'local/custom'), 'custom');
    const cases = [
      ["http://localhost:8080/v1", "Local"],
      ["http://127.0.0.1:8080/v1", "Local"],
      ["http://localhost:8000/v1", "Local"],
      ["http://localhost:1234/v1", "Local"],
      ["http://localhost:11434/api", "Local"],
      ["http://localhost:9999/v1", "Local"],
      ["https://api.openai.com/v1", "OpenAI"],
      ["https://api.groq.com/openai/v1", "Groq"],
      ["http://192.168.1.50:8080", "Local"],
    ];
    for (const [input, expected] of cases) {
      assert.deepEqual(providerLabel(input), expected, JSON.stringify(input));
    }
    """
    result = subprocess.run(
        ["node", "--input-type=module"], input=script, cwd=Path(__file__).resolve().parents[1],
        text=True, capture_output=True, timeout=30,
    )
    assert result.returncode == 0, result.stderr
