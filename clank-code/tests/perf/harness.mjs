// Perf page driver on top of the disposable browser fixture. One browser per
// call; the probe (probe.js) is inlined ahead of the page's own markup, and
// /static/ is served from a chosen root so a baseline can run against the
// archived preimage while other work changes the live tree.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { withCopalBrowser } from '../helpers/copal_browser_fixture.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(HERE, '../..');
export const REPO_ROOT = path.resolve(APP_ROOT, '..');
export const LIVE_STATIC = path.join(APP_ROOT, 'static');
export const PREIMAGE_STATIC = path.join(REPO_ROOT, '.clanker/archive/ui-overhaul-preimage-2026-12-06/clank-code/static');
const PROBE = fs.readFileSync(path.join(HERE, 'probe.js'), 'utf8');
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm' };
const ENV_PAGE = '<!doctype html><title>perf env</title>';

// Extra browser flags for one run (PERF_BROWSER_ARGS, for example a GL backend
// for a hardware-GPU run): the fixture takes none, so its executable is
// swapped for browser.sh, which adds them. Its candidate list is repeated here.
const WRAPPER = path.join(HERE, 'browser.sh');
if (process.env.PERF_BROWSER_ARGS && process.env.OPENCLANK_CHROMIUM_BIN !== WRAPPER) {
  const real = [process.env.OPENCLANK_CHROMIUM_BIN, process.env.CHROMIUM_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/brave'].find(candidate => candidate && fs.existsSync(candidate));
  if (real) { process.env.PERF_BROWSER_BIN = real; process.env.OPENCLANK_CHROMIUM_BIN = WRAPPER; }
}

const round = (value, digits = 2) => Number(value.toFixed(digits));

export async function withPerfBrowser({ html, staticRoot = LIVE_STATIC, gpu = false, probe = {}, request = null }, run) {
  const root = path.resolve(staticRoot);
  if (!fs.statSync(root).isDirectory()) throw new Error(`static root is not a directory: ${root}`);
  const page = `<!doctype html><script>window.__perfProbeConfig=${JSON.stringify(probe)};</script><script>${PROBE}</script>${html}`;
  const serve = async (req, res) => {
    if (request && await request(req, res)) return true;
    const pathname = decodeURIComponent(new URL(req.url, 'http://fixture').pathname);
    if (pathname === '/__perf_env') { res.setHeader('content-type', 'text/html'); res.end(ENV_PAGE); return true; }
    // The fixture serves the page itself; no-store keeps old copies out of the back/forward cache.
    if (pathname === '/') res.setHeader('cache-control', 'no-store');
    if (!pathname.startsWith('/static/')) return false;
    const file = path.resolve(root, `.${pathname.slice('/static'.length)}`);
    if (!file.startsWith(`${root}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return true; }
    res.setHeader('content-type', TYPES[path.extname(file)] || 'application/octet-stream');
    res.setHeader('cache-control', 'no-store');
    res.end(fs.readFileSync(file));
    return true;
  };
  // Now and then a session starts with a second, script-less copy of the page
  // that stays alive to the end (seen in 3 of about 40 sessions): the engine's
  // node count is then 16 high in every cell. Such a session is started again.
  const session = attempt => withCopalBrowser({ page, request: serve, disableGpu: !gpu, cdpTimeoutMs: 60000 }, async ({ cdp, evaluate, url }) => {
    let firstLoad = true;
    await cdp('Performance.enable');
    const metrics = async () => Object.fromEntries((await cdp('Performance.getMetrics')).metrics.map(metric => [metric.name, metric.value]));
    const waitFor = async (expression, timeoutMs = 20000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) { if (await evaluate(expression)) return; await delay(25); }
      throw new Error(`timeout after ${timeoutMs} ms: ${expression}`);
    };

    // Live counts after a garbage collection: probe counts plus the engine's
    // own listener, node and heap figures.
    const counts = async () => {
      await cdp('HeapProfiler.collectGarbage');
      await cdp('HeapProfiler.collectGarbage');
      const probeLive = await evaluate('window.__perf.live()');
      const engine = await metrics();
      const heap = await cdp('Runtime.getHeapUsage');
      return { ...probeLive, listeners: engine.JSEventListeners, domNodes: engine.Nodes, documents: engine.Documents, heapBytes: Math.round(heap.usedSize) };
    };

    // One timed window. Rates are per second of the window; `live` is taken
    // after the window closes so the collection does not sit inside it.
    const measure = async ms => {
      await evaluate('window.__perf.reset()');
      const start = await metrics();
      await delay(ms);
      const end = await metrics();
      const activity = await evaluate('window.__perf.snapshot()');
      const seconds = Math.max(0.001, end.Timestamp - start.Timestamp);
      const rate = name => round((end[name] - start[name]) / seconds);
      const { rafFrames, drawFrames, ...rest } = activity;
      return {
        fps: drawFrames.perSecond,
        frameMs: { p50: drawFrames.p50Ms, p95: drawFrames.p95Ms, p99: drawFrames.p99Ms, max: drawFrames.maxMs },
        rafFps: rafFrames.perSecond,
        rafFrameMs: { p50: rafFrames.p50Ms, p95: rafFrames.p95Ms, p99: rafFrames.p99Ms, max: rafFrames.maxMs },
        ...rest,
        scriptMsPerSecond: round((end.ScriptDuration - start.ScriptDuration) * 1000 / seconds),
        taskMsPerSecond: round((end.TaskDuration - start.TaskDuration) * 1000 / seconds),
        rendererCpuMsPerSecond: round((end.ProcessTime - start.ProcessTime) * 1000 / seconds),
        layoutsPerSecond: rate('LayoutCount'),
        styleRecalcsPerSecond: rate('RecalcStyleCount'),
        live: await counts(),
      };
    };

    let hiddenBehind = null;
    const self = (await cdp('Target.getTargetInfo')).targetInfo.targetId;
    const context = {
      cdp, evaluate, delay, waitFor, measure, counts, url,
      // Fresh document at a fixed viewport (device pixel ratio 1).
      async load({ width = 1280, height = 800 } = {}, ready = 'true') {
        await evaluate('(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (_) {} })()');
        await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await cdp('Page.navigate', { url });
        await waitFor(`document.readyState === 'complete' && !!window.__perf && innerWidth === ${width} && innerHeight === ${height}`);
        // Earlier documents of this tab must not stay alive: the engine's
        // listener and node counts cover every document in the process.
        await cdp('Page.resetNavigationHistory');
        await waitFor(ready);
        if (firstLoad) {
          firstLoad = false;
          await cdp('HeapProfiler.collectGarbage');
          await cdp('HeapProfiler.collectGarbage');
          if ((await metrics()).Documents > 1 && attempt < 3) throw Object.assign(new Error('an extra document is alive in this browser session'), { restartBrowser: true });
        }
      },
      // Headless tabs cannot sit visible behind another application, so the
      // unfocused state is reproduced the way tests/theme_background_owner.mjs does.
      async setBlurred(on) {
        await evaluate(on
          ? "document.hasFocus = () => false; window.dispatchEvent(new FocusEvent('blur'))"
          : "delete document.hasFocus; window.dispatchEvent(new FocusEvent('focus'))");
      },
      // Real hidden state: another tab is activated in front of this one.
      async setHidden(on) {
        if (on && !hiddenBehind) {
          hiddenBehind = (await cdp('Target.createTarget', { url: 'about:blank' })).targetId;
          await cdp('Target.activateTarget', { targetId: hiddenBehind });
          await waitFor('document.hidden');
        } else if (!on && hiddenBehind) {
          await cdp('Target.activateTarget', { targetId: self });
          await cdp('Target.closeTarget', { targetId: hiddenBehind });
          hiddenBehind = null;
          await waitFor('!document.hidden');
        }
      },
      // PNG of a region (CSS pixels of the viewport) or of one element.
      async screenshot(target = null) {
        const clip = typeof target === 'string'
          ? await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(target)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`)
          : target || await evaluate('({ x: 0, y: 0, width: innerWidth, height: innerHeight })');
        const shot = await cdp('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
        return Buffer.from(shot.data, 'base64');
      },
      // Machine and browser facts for the report header. Loads a blank page,
      // so call it after the last measurement.
      async environment() {
        await cdp('Page.navigate', { url: `${url}__perf_env` });
        await waitFor("document.title === 'perf env'");
        const browser = await evaluate(`(() => {
          let renderer = 'unavailable';
          try {
            const gl = document.createElement('canvas').getContext('webgl');
            const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
            renderer = gl ? (info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'hidden') : 'no webgl';
          } catch (error) { renderer = String(error); }
          return { userAgent: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency, webglRenderer: renderer };
        })()`);
        return { ...browser, gpuFlag: gpu ? 'default (no --disable-gpu)' : '--disable-gpu',
          extraBrowserArgs: process.env.PERF_BROWSER_ARGS || '', staticRoot: root,
          node: process.version, cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model || '', loadAverage: os.loadavg().map(value => round(value)) };
      },
    };
    try { await run(context); } finally { if (hiddenBehind) await cdp('Target.closeTarget', { targetId: hiddenBehind }).catch(() => {}); }
  });
  for (let attempt = 1; ; attempt++) {
    try { await session(attempt); return; } catch (error) {
      if (!error?.restartBrowser) throw error;
      process.stderr.write(`perf: ${error.message} after the first load; starting the browser again (attempt ${attempt + 1} of 3)\n`);
    }
  }
}

// Difference of the live counts between two measure() or counts() results.
export const GROWTH_KEYS = ['rafPending', 'intervals', 'timeoutsPending', 'listeners', 'listenersTracked', 'observersLive',
  'canvases', 'canvasesConnected', 'canvasPixels', 'domNodes', 'domElements', 'heapBytes'];
export function growth(before, after) {
  const a = before.live || before;
  const b = after.live || after;
  const out = Object.fromEntries(GROWTH_KEYS.map(key => [key, b[key] - a[key]]));
  // A loop that alternates between a timeout and a frame callback is pending
  // in one or the other at any instant; their sum is the steady figure.
  out.scheduled = out.rafPending + out.timeoutsPending;
  if ('rafLoops' in before && 'rafLoops' in after) out.rafLoops = after.rafLoops - before.rafLoops;
  return out;
}

// Throws when a repeated cycle left more behind than allowed. Heap and node
// allowances are not zero because engines keep small caches; pass limits to tighten.
export function assertNoGrowth(delta, limits = {}) {
  const allowed = { scheduled: 0, rafLoops: 0, intervals: 0, listeners: 0, observersLive: 0, canvases: 0,
    canvasPixels: 0, domNodes: 8, heapBytes: 512 * 1024, ...limits };
  const over = Object.entries(allowed).filter(([key, limit]) => key in delta && delta[key] > limit).map(([key, limit]) => `${key} +${delta[key]} (allowed +${limit})`);
  if (over.length) throw new Error(`growth: ${over.join(', ')}`);
}
