// Image editor open/close growth: the editor (static/js/imps.js with
// static/js/editor/**) is opened on a blank 1024 x 768 document, painted on,
// one adjustment preview is rendered, and it is closed again; once to warm up,
// then 20 more times. The row is the difference of the live counts after a
// garbage collection. The shell and the probe come from the Orb scenario
// (tests/clanker_light_surfaces.mjs: real index.html, every /api answer "{}").
// Stubbed beyond that, in the page: POST and PUT /api/editor-drafts answer
// {"id":"fixture-draft"}, because a draft receipt without an id is an error.
//   flock <measure.lock> node tests/perf/run.mjs --scenario canvas-editor [--static-root preimage]
import { installOrbProbe, orbCounts, orbGrowth } from './orb.mjs';
const { withShell, sleep } = await import('../../clanker_light_surfaces.mjs');

const CYCLES = 20;
const SETUP = `(async () => {
  const nativeFetch = window.fetch;
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (new URL(url, location.href).pathname.startsWith('/api/editor-drafts')) {
      return Promise.resolve(new Response('{"id":"fixture-draft"}', { status: 200, headers: { 'content-type': 'application/json' } }));
    }
    return nativeFetch(input, init);
  };
  window.__imps = await import('/static/js/imps.js');
  window.__pixelPass = await import('/static/js/editor/fx/pixel-pass.js');
  window.__histogram = await import('/static/js/editor/fx/histogram.js');
  return true;
})()`;
// One cycle. The stroke goes through the editor's own mouse handlers; the
// adjustment stack and the histogram are rendered through the editor modules
// on a document-sized layer, as the adjustment popup does on every slider step.
const OPEN = `(async () => {
  await window.__imps.openEditor(null, null, { w: 1024, h: 768 }, 'Fixture');
  return window.__imps.isEditorOpen();
})()`;
const WORK = `(() => {
  const canvas = document.querySelector('.ge-main-canvas');
  if (!canvas) throw new Error('the editor canvas is missing');
  const rect = canvas.getBoundingClientRect();
  const fire = (type, x, y) => canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window,
    button: 0, buttons: type === 'mouseup' ? 0 : 1, clientX: rect.left + rect.width * x, clientY: rect.top + rect.height * y }));
  document.querySelector('[data-tool="brush"]')?.click();
  fire('mousedown', .3, .3);
  for (let i = 1; i <= 12; i++) fire('mousemove', .3 + i * .03, .3 + i * .02);
  fire('mouseup', .66, .54);
  const layer = { canvas: document.createElement('canvas'), adjLayers: [
    { id: 'a', type: 'brightness-contrast', visible: true, opacity: .5, params: { brightness: 1.1, contrast: 1.2 } },
    { id: 'b', type: 'levels', visible: true, opacity: 1, params: { inBlack: 10, inWhite: 240, gamma: 1.1, outBlack: 0, outWhite: 255 } }] };
  layer.canvas.width = 1024; layer.canvas.height = 768;
  layer.canvas.getContext('2d').fillRect(100, 100, 400, 300);
  for (let step = 0; step < 6; step++) {
    layer.adjLayers[0].params.brightness = 1 + step * .05;
    window.__pixelPass.renderLayerWithAdjLayers(layer);
  }
  const histogram = document.createElement('canvas');
  histogram.width = 256; histogram.height = 80;
  for (let step = 0; step < 6; step++) window.__histogram.drawHistogram(histogram, layer);
  return true;
})()`;
const CLOSE = `(async () => { await window.__imps.closeEditor(); return !window.__imps.isEditorOpen(); })()`;

async function cycle(ctx, settleMs = 300) {
  if (!await ctx.evaluate(OPEN)) throw new Error('the editor did not open');
  await ctx.waitFor(`!!document.querySelector('.ge-main-canvas')`);
  await sleep(settleMs);
  await ctx.evaluate(WORK);
  await sleep(150);
  if (!await ctx.evaluate(CLOSE)) throw new Error('the editor did not close');
  await ctx.waitFor(`!document.querySelector('.ge-main-canvas')`);
  await sleep(150);
}

export default {
  name: 'canvas-editor',
  about: `image editor at 1280x800, Clanker Dark: opened on a blank 1024x768 document, one stroke, adjustment and histogram renders, closed; once, then ${CYCLES} more times; growth of live counts over the ${CYCLES} cycles (software rasterizer)`,
  html: '',
  cells: () => [{ id: 'image-editor', viewport: { width: 1280, height: 800 } }],
  async run(_context, cell) {
    let result;
    await withShell({ theme: 'clanker-dark', width: cell.viewport.width, height: cell.viewport.height }, async ctx => {
      await installOrbProbe(ctx, { sites: process.argv.includes('--sites') });
      await ctx.evaluate(SETUP);
      await cycle(ctx, 1200);
      await sleep(500);
      const before = await orbCounts(ctx);
      for (let i = 0; i < CYCLES; i++) await cycle(ctx);
      await sleep(500);
      const after = await orbCounts(ctx);
      const pick = live => ({ canvases: live.canvases, canvasPixels: live.canvasPixels, listeners: live.listeners, listenersTracked: live.listenersTracked,
        observersLive: live.observersLive, intervals: live.intervals, domNodes: live.domNodes, heapBytes: live.heapBytes });
      result = { cycles: CYCLES, growth: orbGrowth(before, after), before: pick(before), after: pick(after), canvasList: after.canvasList,
        staticRoot: process.env.CLANKER_LIGHT_STATIC_ROOT || 'live' };
    });
    return result;
  },
};
