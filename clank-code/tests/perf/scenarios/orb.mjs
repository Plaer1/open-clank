// Orb open/close growth: each Orb view is opened and closed once to warm up,
// then 20 more times; the row is the difference of the live counts after a
// garbage collection; the idle-control cell waits the same time and opens
// nothing, which shows what the shell alone adds. The whole shell comes from tests/clanker_light_surfaces.mjs
// (real index.html, stubbed /api answers), which starts its own browser, so the
// harness page stays empty and this file installs the probe in that browser.
//   flock <measure.lock> node tests/perf/run.mjs --scenario orb [--static-root preimage] [--filter editor] [--sites]
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT, PREIMAGE_STATIC, growth } from '../harness.mjs';

// The shell fixture reads its static root from the environment when it is
// imported, so --static-root is translated before the import.
const rootArg = process.argv[process.argv.indexOf('--static-root') + 1];
if (process.argv.includes('--static-root') && rootArg) {
  process.env.CLANKER_LIGHT_STATIC_ROOT = path.dirname(rootArg === 'preimage' ? PREIMAGE_STATIC : path.resolve(rootArg));
}
const { withShell, sleep } = await import('../../clanker_light_surfaces.mjs');

const PROBE = fs.readFileSync(path.join(APP_ROOT, 'tests/perf/probe.js'), 'utf8');
// Workers, object URLs and CodeMirror views are not in the probe; counted here.
const EXTRA = `(() => {
  const live = window.__orbLive = { workers:0, objectUrls:0 };
  const Native = window.Worker;
  window.Worker = class extends Native {
    constructor(...args) { super(...args); live.workers += 1; this.__live = true; }
    terminate() { if (this.__live) { this.__live = false; live.workers -= 1; } return super.terminate(); }
  };
  const create = URL.createObjectURL, revoke = URL.revokeObjectURL, urls = new Set();
  URL.createObjectURL = value => { const url = create.call(URL, value); urls.add(url); live.objectUrls = urls.size; return url; };
  URL.revokeObjectURL = url => { urls.delete(url); live.objectUrls = urls.size; return revoke.call(URL, url); };
})();`;

const click = selector => `document.querySelector(${JSON.stringify(selector)}).click()`;
export const ORB_VIEWS = [
  { id:'journal', open:click('[data-copal-launcher="journal"]') },
  { id:'editor', open:click('.copal-sidebar-link[data-copal-view="notes"]') },
  { id:'files', open:click('#tool-files-btn') },
  { id:'graph', open:click('#tool-graph-btn') },
  { id:'timeline', open:click('[data-copal-view="timeline"]') },
  { id:'todo', open:click('[data-copal-view="todo"]') },
  { id:'treehouse', open:click('[data-copal-view="treehouse"]') },
  { id:'achievements', open:click('[data-copal-view="achievements"]') },
  { id:'clankshop', open:click('[data-copal-view="clankshop"]') },
];

const OPEN_WINDOWS = `[...document.querySelectorAll('.modal.copal-tool-modal')].filter(node => !node.classList.contains('hidden'))`;
export const ORB_OPEN = `${OPEN_WINDOWS}.length > 0`;
export const ORB_CLOSED = `${OPEN_WINDOWS}.length === 0`;
export const ORB_CLOSE = `${OPEN_WINDOWS}.forEach(node => node.querySelector('.close-btn').click())`;

export async function installOrbProbe(ctx, { sites = false } = {}) {
  await ctx.cdp('Performance.enable');
  await ctx.cdp('Page.addScriptToEvaluateOnNewDocument', { source:`window.__perfProbeConfig=${JSON.stringify({ sites })};${PROBE}${EXTRA}` });
  await ctx.reset();
  await ctx.cdp('Page.resetNavigationHistory');
}

export async function orbCounts(ctx) {
  await ctx.cdp('HeapProfiler.collectGarbage');
  await ctx.cdp('HeapProfiler.collectGarbage');
  const live = await ctx.evaluate(`({ ...window.__perf.live(), ...window.__orbLive,
    codeMirrors:document.querySelectorAll('.cm-editor').length, dialogs:document.querySelectorAll('dialog').length })`);
  const engine = Object.fromEntries((await ctx.cdp('Performance.getMetrics')).metrics.map(metric => [metric.name, metric.value]));
  const heap = await ctx.cdp('Runtime.getHeapUsage');
  return { ...live, listeners:engine.JSEventListeners, domNodes:engine.Nodes, heapBytes:Math.round(heap.usedSize) };
}

export async function orbCycle(ctx, view, { settleMs = 500 } = {}) {
  // The control cell opens nothing: it waits as long as a cycle does.
  if (!view.open) { await sleep(settleMs + 150); return; }
  await ctx.evaluate(`(async () => { ${view.open}; return true; })()`);
  await ctx.waitFor(ORB_OPEN);
  await sleep(settleMs);
  await ctx.evaluate(ORB_CLOSE);
  await ctx.waitFor(ORB_CLOSED);
  await sleep(150);
}

// Detached element trees that survive a collection, as { 'TAG.class names': trees }.
// A view that unmounts cleanly leaves at most the tree of its last mount.
export async function orbDetachedTrees(ctx) {
  await ctx.cdp('HeapProfiler.collectGarbage');
  await ctx.cdp('HeapProfiler.collectGarbage');
  const proto = (await ctx.cdp('Runtime.evaluate', { expression:'HTMLElement.prototype' })).result.objectId;
  const all = (await ctx.cdp('Runtime.queryObjects', { prototypeObjectId:proto })).objects.objectId;
  const grouped = await ctx.cdp('Runtime.callFunctionOn', { objectId:all, returnByValue:true, functionDeclaration:`function () {
    const tops = new Set();
    for (const node of this) {
      try { if (node.isConnected) continue; } catch (_) { continue; }
      let top = node; while (top.parentNode) top = top.parentNode;
      tops.add(top);
    }
    const out = {};
    for (const top of tops) { const key = (top.tagName || top.nodeName) + '.' + String(top.className || ''); out[key] = (out[key] || 0) + 1; }
    return out;
  }` });
  await ctx.cdp('Runtime.releaseObject', { objectId:all });
  return grouped.result.value;
}

const EXTRA_KEYS = ['workers', 'objectUrls', 'codeMirrors', 'dialogs'];
export function orbGrowth(before, after) {
  return { ...growth(before, after), ...Object.fromEntries(EXTRA_KEYS.map(key => [key, after[key] - before[key]])) };
}

const CYCLES = 20;
export default {
  name: 'orb',
  about: `each Orb view at 1280x800, Clanker Dark: opened and closed once, then ${CYCLES} more times; growth of live counts over the ${CYCLES} cycles (software rasterizer)`,
  html: '',
  cells: () => [{ id:'idle-control', open:'' }, ...ORB_VIEWS].map(view => ({ ...view, viewport:{ width:1280, height:800 } })),
  async run(_context, cell) {
    let result;
    await withShell({ theme:'clanker-dark', width:cell.viewport.width, height:cell.viewport.height }, async ctx => {
      await installOrbProbe(ctx, { sites:process.argv.includes('--sites') });
      await orbCycle(ctx, cell, { settleMs:1500 });
      await sleep(500);
      const before = await orbCounts(ctx);
      for (let i = 0; i < CYCLES; i++) await orbCycle(ctx, cell);
      await sleep(500);
      const after = await orbCounts(ctx);
      result = { cycles:CYCLES, growth:orbGrowth(before, after), before, after, staticRoot:process.env.CLANKER_LIGHT_STATIC_ROOT || 'live' };
    });
    return result;
  },
};
