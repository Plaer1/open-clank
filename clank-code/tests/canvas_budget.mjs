// Surface budget classes (static/js/graphics/surfaceBudget.js): every class
// bounds the pixels, the long side and the device pixel ratio of one layer, for
// any viewport and any display. Run: node --test tests/canvas_budget.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { SURFACE_CLASSES, releaseCanvas, surfaceBackingScale, surfacePixelLimit } from '../static/js/graphics/surfaceBudget.js';
import { artworkCanvasAllocation } from '../static/js/graphics/resources.js';

const WIDTHS = [1, 320, 800, 1280, 1920, 2560, 3440, 3840, 5120, 7680, 15360];
const HEIGHTS = [1, 200, 720, 800, 1080, 1440, 2160, 4320, 8640];
const RATIOS = [0, .5, 1, 1.25, 1.5, 2, 2.625, 3, 4];

test('every surface class bounds pixels, long side and device pixel ratio for any viewport', () => {
  let cases = 0;
  for (const [name, limits] of Object.entries(SURFACE_CLASSES)) {
    for (const width of WIDTHS) for (const height of HEIGHTS) for (const ratio of RATIOS) {
      const scale = surfaceBackingScale(name, width, height, ratio);
      const backing = [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))];
      const where = `${name} ${width}x${height} @${ratio}: scale ${scale}, backing ${backing.join('x')}`;
      assert.ok(scale > 0 && scale <= limits.maxDpr, where);
      assert.ok(scale <= (ratio || 1), `${where}: never above the display's own ratio`);
      assert.ok(Math.max(...backing) <= limits.maxSide, where);
      assert.ok(backing[0] * backing[1] <= surfacePixelLimit(name, width, height), where);
      cases += 1;
    }
    assert.ok(surfacePixelLimit(name, 15360, 8640) <= (limits.native || limits.maxPixels), name);
  }
  assert.equal(cases, Object.keys(SURFACE_CLASSES).length * WIDTHS.length * HEIGHTS.length * RATIOS.length);
});

test('the largest surface any class allows is 8 Mi pixels, and a small viewport is not blown up', () => {
  const largest = Math.max(...Object.keys(SURFACE_CLASSES).map(name => surfacePixelLimit(name, 15360, 8640)));
  assert.equal(largest, 8 * 1024 * 1024);
  for (const name of Object.keys(SURFACE_CLASSES)) assert.equal(surfaceBackingScale(name, 800, 600, 1), 1, name);
  // The owner's display: 3440 x 1440 at ratio 1.
  assert.equal(Math.floor(3440 * surfaceBackingScale('standard', 3440, 1440, 1)) * Math.floor(1440 * surfaceBackingScale('standard', 3440, 1440, 1)), 4193625);
  assert.equal(surfaceBackingScale('artwork', 3440, 1440, 1), 1);
});

test('the artwork allocation follows its class and honours lower device limits', () => {
  for (const width of WIDTHS) for (const height of HEIGHTS) for (const ratio of RATIOS) {
    const full = artworkCanvasAllocation(width, height, ratio);
    assert.ok(full.width * full.height <= surfacePixelLimit('artwork', width, height), `${width}x${height}@${ratio}`);
    const small = artworkCanvasAllocation(width, height, ratio, { maxRenderbufferSize: 2048, maxDpr: 1 });
    assert.ok(Math.max(small.width, small.height) <= 2048 && small.dpr <= 1, `${width}x${height}@${ratio} with device limits`);
  }
});

test('an unknown class is refused and releaseCanvas frees the backing store', () => {
  assert.throws(() => surfaceBackingScale('unlimited', 100, 100, 1), /Unknown surface class/);
  const canvas = { width: 640, height: 480 };
  releaseCanvas(canvas);
  assert.deepEqual(canvas, { width: 0, height: 0 });
  releaseCanvas(null);
});

test('every registered background names a surface class', () => {
  const registry = fs.readFileSync(new URL('../static/js/graphics/backgrounds/registry.js', import.meta.url), 'utf8');
  const named = [...registry.matchAll(/surfaceBudget: '([a-z]+)'/g)].map(match => match[1]);
  assert.ok(named.length >= 5, 'the registry names its classes inline');
  for (const name of named) assert.ok(name in SURFACE_CLASSES, name);
});
