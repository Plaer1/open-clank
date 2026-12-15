// Per-backend × per-model install recipes for the Dependencies tab.
//
// Each entry says: when you're about to serve `model` on `backend`, here's
// the exact shell sequence to make the venv + install the right packages.
// Entries are matched first-hit; put the more specific patterns ABOVE the
// generic fallback for that backend.

// Recipes carry two variants per entry:
//   variants.pip    → install into the configured venv via pip/uv
//   variants.docker → pull the official container image
//
// The renderer prepends a `source <venv>/bin/activate` for the pip variant
// (env_prefix handles activation for Run). The docker variant skips the
// activate line — `docker pull` doesn't need a venv.

// The Metal shader is shipped by the mlx-metal distribution on Apple Silicon.
const _installMlxShader = `python - <<'PYTHON'
from importlib.metadata import distribution
from pathlib import Path
from shutil import copyfile
shader = distribution("mlx-metal").locate_file("mlx/lib/mlx.metallib")
target = Path.home() / ".local" / "bin"
target.mkdir(parents=True, exist_ok=True)
for name in ("mlx.metallib", "default.metallib"):
    copyfile(shader, target / name)
PYTHON`;

const _buildMlxBridges = 'BRIDGE_DIR="${OPENCLANK_ROOT:-$PWD}/swift/odysseus-mlx-image-bridge"; cd "$BRIDGE_DIR" && swift build -c release --force-resolved-versions';

// Resolve the serving backend and its Transformers kernel extra together.
// SGLang already supplies its own different kernels constraint.
const _installVllm = 'uv pip install -U vllm "transformers[kernels]" --torch-backend auto';

const _RECIPES = [
  // ── vllm ──────────────────────────────────────────────────────────────
  // MiniMax M2/M2.7 — same as the generic vllm install/image for now;
  // kept as its own entry so future model-specific patches land in one
  // obvious place without touching the catch-all.
  {
    backend: 'vllm',
    label: 'MiniMax M2 / M2.7',
    match: (m) => /minimax[-_]?m\s?2(\.7)?/i.test(m || ''),
    variants: {
      pip:    { commands: [_installVllm] },
      docker: { commands: ['docker pull vllm/vllm-openai:latest'] },
    },
  },
  // Generic vllm fallback.
  {
    backend: 'vllm',
    label: 'Any vLLM model',
    match: () => true,
    variants: {
      pip:    { commands: [_installVllm] },
      docker: { commands: ['docker pull vllm/vllm-openai:latest'] },
    },
  },

  // ── sglang ────────────────────────────────────────────────────────────
  {
    backend: 'sglang',
    label: 'Any SGLang model',
    match: () => true,
    variants: {
      pip:    { commands: ['uv pip install -U "sglang[all]" --torch-backend auto'] },
      docker: { commands: ['docker pull lmsysorg/sglang:latest'] },
    },
  },

  // ── MLX ───────────────────────────────────────────────────────────────
  {
    backend: 'mlx_lm',
    label: 'Any MLX model',
    match: () => true,
    variants: {
      pip:    { commands: ['python -m pip install -U mlx-lm'] },
    },
  },
  {
    backend: 'mflux',
    label: 'mflux-compatible MLX image models',
    match: () => true,
    variants: {
      pip:    { commands: ['python -m pip install -U mflux fastapi uvicorn python-multipart'] },
    },
  },
  {
    backend: 'boogu_image_mlx',
    label: 'MLX image models (Boogu)',
    match: () => true,
    variants: {
      pip:    { commands: ['python -m pip install -U git+https://github.com/xocialize/boogu-image-mlx.git fastapi uvicorn python-multipart pillow'] },
    },
  },
  {
    backend: 'mlx_vlm',
    label: 'MLX image models (HiDream)',
    match: () => true,
    variants: {
      pip:    { commands: ['python -m pip install -U fastapi uvicorn python-multipart mlx mlx-vlm "transformers>=5.14,<6" huggingface_hub safetensors numpy pillow tqdm sentencepiece'] },
    },
  },
  {
    backend: 'mlx_lama_swift',
    label: 'MLX image editing (LaMa / MI-GAN)',
    match: () => true,
    variants: {
      pip: {
        commands: [
          'python -m pip install -U fastapi uvicorn python-multipart pillow huggingface_hub mlx',
          'BRIDGE_DIR="${OPENCLANK_ROOT:-$PWD}/swift/odysseus-mlx-image-bridge"; test -d "$BRIDGE_DIR" || { echo "Run this from an Open Clank checkout that includes swift/odysseus-mlx-image-bridge, or set OPENCLANK_ROOT=/path/to/open-clank/clank-code."; exit 1; }',
          _buildMlxBridges,
          'BRIDGE_DIR="${OPENCLANK_ROOT:-$PWD}/swift/odysseus-mlx-image-bridge"; mkdir -p "$HOME/.local/bin" && cp "$BRIDGE_DIR/.build/release/odysseus-mlx-inpaint" "$HOME/.local/bin/odysseus-mlx-inpaint"',
          _installMlxShader,
        ],
      },
    },
  },
  {
    backend: 'mlx_ddcolor_swift',
    label: 'MLX image editing (DDColor)',
    match: () => true,
    variants: {
      pip: {
        commands: [
          'python -m pip install -U fastapi uvicorn python-multipart pillow huggingface_hub mlx',
          'BRIDGE_DIR="${OPENCLANK_ROOT:-$PWD}/swift/odysseus-mlx-image-bridge"; test -d "$BRIDGE_DIR" || { echo "Run this from an Open Clank checkout that includes swift/odysseus-mlx-image-bridge, or set OPENCLANK_ROOT=/path/to/open-clank/clank-code."; exit 1; }',
          _buildMlxBridges,
          'BRIDGE_DIR="${OPENCLANK_ROOT:-$PWD}/swift/odysseus-mlx-image-bridge"; mkdir -p "$HOME/.local/bin" && cp "$BRIDGE_DIR/.build/release/odysseus-mlx-colorize" "$HOME/.local/bin/odysseus-mlx-colorize"',
          _installMlxShader,
        ],
      },
    },
  },

  // ── Diffusers ────────────────────────────────────────────────────────
  {
    backend: 'diffusers',
    label: 'Any Diffusers image model',
    match: () => true,
    variants: {
      pip:    { commands: ['python -m pip install -U "diffusers[torch]" torchvision accelerate scipy python-multipart'] },
    },
  },
  {
    backend: 'krea_diffusers',
    label: 'Latest Diffusers from Git',
    match: () => true,
    variants: {
      pip:    { commands: ['python -m pip install -U git+https://github.com/huggingface/diffusers.git torchvision accelerate scipy python-multipart'] },
    },
  },
  {
    backend: 'sam_mask',
    label: 'SAM object mask tools',
    match: () => true,
    variants: {
      pip:    { commands: ['python -m pip install -U torch torchvision transformers accelerate pillow'] },
    },
  },

  // ── llama.cpp ─────────────────────────────────────────────────────────
  {
    backend: 'llama_cpp',
    label: 'Any GGUF model',
    match: () => true,
    variants: {
      pip:    { commands: ['CMAKE_ARGS="-DGGML_CUDA=on" uv pip install -U "llama-cpp-python[server]"'] },
      docker: { commands: ['docker pull ghcr.io/ggml-org/llama.cpp:server-cuda'] },
    },
  },
];

export const RECIPE_VARIANTS = ['pip', 'docker'];
export const RECIPE_DEFAULT_VARIANT = 'pip';

// Get the commands array for a recipe + variant. Falls back to pip when
// the requested variant isn't defined for the recipe.
export function recipeCommands(recipe, variant) {
  if (!recipe) return [];
  const v = (recipe.variants || {})[variant] || (recipe.variants || {}).pip;
  return (v && v.commands) || [];
}

// Backends we surface a recipe panel for. Other rows in the Dependencies
// list keep the existing flat Install/Reinstall button without an expand
// affordance.
export const RECIPE_BACKENDS = new Set(['vllm', 'sglang', 'mlx_lm', 'mflux', 'boogu_image_mlx', 'mlx_vlm', 'mlx_lama_swift', 'mlx_ddcolor_swift', 'diffusers', 'krea_diffusers', 'sam_mask', 'llama_cpp']);

// All recipe entries for a given backend, in catalog order. The first one
// is the model-specific match (when present); the last is always the
// generic fallback.
export function recipesForBackend(backend) {
  return _RECIPES.filter((r) => r.backend === backend);
}

// Pick the best recipe for a backend + model id. Returns the catalog
// fallback when nothing more specific matches, or null if the backend
// isn't in the catalog at all.
export function pickRecipe(backend, modelId) {
  const candidates = recipesForBackend(backend);
  if (!candidates.length) return null;
  for (const r of candidates) {
    try { if (r.match(modelId)) return r; } catch (_) {}
  }
  return candidates[candidates.length - 1] || null;
}
