import {hexToRgb} from '../graphics/backend-webgl2.js';

const MAX_COMMANDS = 2048;
const MAX_VERTICES = 4096;
const COMMAND_STRIDE = 10;
let modulePromise;

function loadModule() {
  modulePromise ??= (async () => {
    const response = await fetch(new URL('./graphInteriorRenderer.wasm', import.meta.url));
    if (!response.ok) throw new Error('WASM asset HTTP ' + response.status);
    return WebAssembly.compile(await response.arrayBuffer());
  })().catch(error => {
    modulePromise = null;
    throw error;
  });
  return modulePromise;
}

export async function mountGraphInteriorRenderer() {
  let target = null;
  const module = await loadModule();
  const instance = await WebAssembly.instantiate(module, {
    graphics: {
      submit(vertexCount, indexCount) {
        target.drawIndexedTriangles(vertices, indices, vertexCount, indexCount);
      },
    },
  });
  const {memory, input, vertices: vertexOffset, indices: indexOffset, render} = instance.exports;
  const commands = new Float32Array(memory.buffer, input(), MAX_COMMANDS * COMMAND_STRIDE);
  const vertices = new Float32Array(memory.buffer, vertexOffset(), MAX_VERTICES * 6);
  const indices = new Uint16Array(memory.buffer, indexOffset(), MAX_VERTICES * 3);
  const colors = new Map();
  let count = 0;

  function flush() {
    if (count) render(count);
    count = 0;
  }

  function add(kind, x, y, a, b, width, color, alpha) {
    if (count === MAX_COMMANDS) flush();
    let rgb = colors.get(color);
    if (!rgb) {
      if (colors.size >= 256) colors.clear();
      rgb = hexToRgb(color);
      colors.set(color, rgb);
    }
    const offset = count++ * COMMAND_STRIDE;
    commands[offset] = kind;
    commands[offset + 1] = x;
    commands[offset + 2] = y;
    commands[offset + 3] = a;
    commands[offset + 4] = b;
    commands[offset + 5] = width;
    commands[offset + 6] = rgb[0];
    commands[offset + 7] = rgb[1];
    commands[offset + 8] = rgb[2];
    commands[offset + 9] = Math.min(1, Math.max(0, alpha));
  }

  return {
    draw(backend, rects, lines, circles) {
      if (!backend.drawIndexedTriangles || circles.some(circle => circle.stroke)) {
        throw new Error('WASM draw batch unavailable');
      }
      target = backend;
      try {
        for (const p of rects) add(0, p.x, p.y, p.w, p.h, 0, p.color, p.alpha);
        for (const p of lines) add(1, p.x1, p.y1, p.x2, p.y2, p.width, p.color, p.alpha);
        for (const p of circles) add(2, p.x, p.y, p.r, 0, 0, p.color, p.alpha);
        flush();
      } finally {
        target = null;
      }
    },
  };
}
