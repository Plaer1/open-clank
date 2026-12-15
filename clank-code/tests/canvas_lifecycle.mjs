// Canvas budget and lifetime of the registered backgrounds in a real
// (disposable, headless) browser: every canvas a background creates stays
// inside its surface class, is released (width and height 0) when the
// background goes away, comes back after a lost 2D context, and follows a
// burst of resize events once. Run: node --test tests/canvas_lifecycle.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';
import { BACKGROUNDS } from '../static/js/graphics/backgrounds/registry.js';
import { SURFACE_CLASSES, surfacePixelLimit } from '../static/js/graphics/surfaceBudget.js';

const CANVAS_BACKGROUNDS = BACKGROUNDS.filter(entry => entry.create);

// Installed before any module runs: a strong reference to every canvas the page
// makes, so a canvas that is merely dropped (not released) is still seen.
const instrument = `<script>(() => {
  const made = [];
  const where = () => new Error().stack.split('\\n').slice(3, 5).map(line => line.trim().replace(/^at /, '').replace(/https?:\\/\\/[^/]+/, '')).join(' < ');
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function (name, ...rest) {
    const node = create.call(this, name, ...rest);
    if (String(name).toLowerCase() === 'canvas') made.push({ canvas: node, where: where() });
    return node;
  };
  const Native = window.OffscreenCanvas;
  window.OffscreenCanvas = class extends Native { constructor(...args) { super(...args); made.push({ canvas: this, where: where() }); } };
  const timers = new Map();
  const nativeTimeout = window.setTimeout, nativeClear = window.clearTimeout;
  window.setTimeout = (fn, delay, ...args) => { const id = nativeTimeout(() => { timers.delete(id); fn(...args); }, delay); timers.set(id, where()); return id; };
  window.clearTimeout = id => { timers.delete(id); return nativeClear(id); };
  window.__canvases = {
    // The vendored text measurer keeps one 1 x 1 canvas for the life of the page (static/js/vendor/pretext-matrix.js).
    live: () => made.filter(item => item.canvas.width > 0 && item.canvas.height > 0 && !item.where.includes('/static/js/vendor/'))
      .map(item => ({ width: item.canvas.width, height: item.canvas.height, where: item.where, body: item.canvas.parentNode === document.body })),
    blankSprites() { let n = 0; for (const item of made) if (item.canvas.parentNode !== document.body && item.canvas.width > 0) { item.canvas.width = item.canvas.width; n++; } return n; },
    inkedSprites: () => made.filter(item => item.canvas.parentNode !== document.body && item.canvas.width > 0 && window.inked(item.canvas) > 0).length,
    forget() { made.length = 0; },
    mountTimers: () => [...timers.values()].filter(origin => origin.includes('background-canvas.js')),
  };
})();</script>`;

const page = `<!doctype html><body><main id="chat-container"></main>${instrument}
  <script type="module">
    import * as theme from '/static/js/theme.js';
    window.theme = theme;
    window.applyPattern = theme.applyBgPattern;
    window.sceneOwner = () => window.__openClankGraphicsSceneOwners?.values().next().value;
    window.inked = canvas => {
      let source = canvas, ctx = canvas.getContext('2d');
      if (!ctx) { source = document.createElement('canvas'); source.width = canvas.width; source.height = canvas.height; ctx = source.getContext('2d'); ctx.drawImage(canvas, 0, 0); }
      const data = ctx.getImageData(0, 0, source.width, source.height).data;
      let n = 0; for (let i = 3; i < data.length; i += 4) if (data[i]) n++;
      return n;
    };
  </script></body>`;
const overrides = { '/static/js/ui.js': 'export default { showToast() {}, closeAllDropdowns() {} };' };
const request = (req, res) => {
  if (req.url === '/api/theme-emoji/google/catalog') { res.end('{"entries":[]}'); return true; }
  if (req.url === '/api/theme-emoji/kitchen/catalog') { res.end(''); return true; }
  return false;
};
const ready = `typeof window.applyPattern === 'function' && document.body.classList.contains('theme-clanker-dark')`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const quote = JSON.stringify;

test('every background keeps its canvases inside its surface class on a 2x display and releases them all', async () => {
  await withCopalBrowser({ page, overrides, request, cdpTimeoutMs: 60000 }, async ({ cdp, evaluate, until }) => {
    await until(ready);
    for (const viewport of [{ width: 1280, height: 800 }, { width: 3440, height: 1440 }]) {
      await cdp('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 2, mobile: false });
      await until(`innerWidth === ${viewport.width} && devicePixelRatio === 2`);
      for (const entry of CANVAS_BACKGROUNDS) {
        const limits = SURFACE_CLASSES[entry.surfaceBudget];
        const layerLimit = surfacePixelLimit(entry.surfaceBudget, viewport.width, viewport.height);
        const label = `${entry.id} at ${viewport.width}x${viewport.height} @2`;
        await evaluate(`(() => { window.applyPattern('none'); __canvases.forget(); window.applyPattern(${quote(entry.id)}); })()`);
        await until(`sceneOwner()?.frames >= 4`);
        await sleep(250);
        const live = await evaluate(`__canvases.live()`);
        const drawn = live.filter(item => item.body);
        assert.ok(drawn.length >= 1, `${label}: no canvas in the page`);
        for (const item of drawn) {
          assert.ok(item.width * item.height <= layerLimit, `${label}: a ${item.width}x${item.height} layer is over ${layerLimit} pixels`);
          assert.ok(item.width / viewport.width <= limits.maxDpr + .001, `${label}: ${item.width} px wide is over ${limits.maxDpr}x`);
        }
        // A cached layer is as large as the drawn canvas; everything smaller is a sprite, glyph or tint raster.
        const smallest = Math.min(...drawn.map(item => item.width * item.height));
        const layers = live.filter(item => item.width * item.height >= smallest);
        const sprites = live.filter(item => item.width * item.height < smallest);
        assert.ok(layers.length <= limits.layers, `${label}: ${layers.length} full-size layers, class ${entry.surfaceBudget} allows ${limits.layers}: ${layers.map(item => item.where).join(' ; ')}`);
        const spritePixels = sprites.reduce((sum, item) => sum + item.width * item.height, 0);
        assert.ok(spritePixels <= limits.sprites, `${label}: ${sprites.length} sprite canvases hold ${spritePixels} pixels, class allows ${limits.sprites}`);
        await evaluate(`window.applyPattern('none')`);
        const left = await evaluate(`__canvases.live()`);
        assert.deepEqual(left.map(item => `${item.width}x${item.height} from ${item.where}`), [], `${label}: canvases not released on removal`);
      }
    }
  });
});

test('a lost and restored 2D context rebuilds the scene and paints again', async () => {
  await withCopalBrowser({ page, overrides, request, cdpTimeoutMs: 60000 }, async ({ evaluate, until }) => {
    await until(ready);
    // One background of each mount style: sprites on a 2D mount, a cached layer, the graphics consumer.
    for (const pattern of ['clanker-gem-drift', 'perlin-flow', 'clanker-matrix-rain']) {
      const canvas = `document.getElementById(${quote(`${pattern}-canvas`)})`;
      await evaluate(`(() => { window.applyPattern('none'); __canvases.forget(); window.applyPattern(${quote(pattern)}); })()`);
      await until(`sceneOwner()?.frames >= 4 && inked(${canvas}) > 0`);
      const before = await evaluate(`({ scale: ${canvas}.getContext('2d').getTransform().a, sprites: __canvases.inkedSprites() })`);
      assert.ok(before.sprites >= 1, `${pattern}: draws from at least one cached raster`);
      // What a lost context leaves: default state, blank pixels, blank sprite canvases.
      const blanked = await evaluate(`(() => {
        const canvas = ${canvas};
        canvas.dispatchEvent(new Event('contextlost'));
        canvas.width = canvas.width;
        __canvases.blankSprites();
        const sprites = __canvases.inkedSprites();
        window.__framesAtLoss = sceneOwner().frames;
        canvas.dispatchEvent(new Event('contextrestored'));
        return { sprites, scale: canvas.getContext('2d').getTransform().a };
      })()`);
      assert.deepEqual(blanked, { sprites: 0, scale: 1 }, `${pattern}: the simulated loss blanks the rasters and resets the transform`);
      await until(`sceneOwner()?.frames >= window.__framesAtLoss + 3`);
      await sleep(150);
      const after = await evaluate(`({ scale: ${canvas}.getContext('2d').getTransform().a, inked: inked(${canvas}), sprites: __canvases.inkedSprites() })`);
      assert.equal(after.scale, before.scale, `${pattern}: transform after the restore`);
      assert.ok(after.inked > 0, `${pattern}: nothing painted after the restore`);
      assert.ok(after.sprites >= 1, `${pattern}: the cached rasters were not made again`);
    }
    await evaluate(`window.applyPattern('none')`);
  });
});

test('a burst of resize events changes the backing store once, after the burst, without a timer of the mount', async () => {
  await withCopalBrowser({ page, overrides, request, cdpTimeoutMs: 60000 }, async ({ cdp, evaluate, until }) => {
    await until(ready);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await until('innerWidth === 1280');
    for (const pattern of ['constellations', 'clanker-gem-drift']) {
      const canvas = `document.getElementById(${quote(`${pattern}-canvas`)})`;
      await evaluate(`window.applyPattern(${quote(pattern)})`);
      await until(`sceneOwner()?.frames >= 3 && ${canvas}.width === 1280`);
      await evaluate(`(() => {
        const canvas = ${canvas};
        const sizes = window.__sizes = [];
        const descriptor = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width');
        Object.defineProperty(canvas, 'width', { configurable: true, get() { return descriptor.get.call(this); },
          set(value) { sizes.push(value); descriptor.set.call(this, value); } });
      })()`);
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false });
      await until('innerWidth === 1000');
      const during = [];
      for (let i = 0; i < 10; i++) {
        during.push(await evaluate(`(() => { window.dispatchEvent(new Event('resize')); return { width: ${canvas}.width, timers: __canvases.mountTimers().length }; })()`));
        await sleep(20);
      }
      assert.deepEqual(during.map(item => item.width), new Array(10).fill(1280), `${pattern}: backing store during the burst`);
      assert.deepEqual(during.map(item => item.timers), new Array(10).fill(0), `${pattern}: the mount set a timer`);
      await until(`${canvas}.width === 1000`);
      await sleep(250);
      assert.deepEqual(await evaluate(`window.__sizes`), [1000], `${pattern}: backing-store writes for one burst`);
      await evaluate(`(() => { delete ${canvas}.width; window.applyPattern('none'); })()`);
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await until('innerWidth === 1280');
    }
  });
});
