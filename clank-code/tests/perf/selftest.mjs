// node --test tests/perf/selftest.mjs   (from clank-code/)
// The harness checked against pages whose answers are known, and each check
// shown to fail on a deliberately broken input.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { withPerfBrowser, growth, assertNoGrowth } from './harness.mjs';
import { loadScenarios, runScenario, partOf } from './run.mjs';
import { THEME_HTML, THEME_READY, applyBackground } from './scenarios/backgrounds.mjs';
import { compare } from './compare.mjs';
import { decodePng, imageStatistics, goldenFrom, compareToGolden, writeGolden, checkGolden } from './golden.mjs';
import { forAll } from './property.mjs';
import { clampCanvasAllocation, artworkCanvasAllocation } from '../../static/js/graphics/resources.js';

const KNOWN = `<canvas id="a" width="300" height="200"></canvas>
<div id="split" style="position:fixed;left:0;top:0;width:200px;height:100px;background:linear-gradient(to right,#ff0000 50%,#0000ff 50%)"></div>
<script>
  const noop = () => {};
  const held = {};
  window.__start = () => {
    const g = document.getElementById('a').getContext('2d');
    const drawing = () => { g.fillRect(0, 0, 10, 10); held.first = requestAnimationFrame(drawing); };
    const quiet = () => { held.second = requestAnimationFrame(quiet); };
    drawing(); quiet();
    held.interval = setInterval(noop, 100);
    for (const type of ['perf-a', 'perf-b', 'perf-c']) window.addEventListener(type, noop);
    window.addEventListener('perf-a', noop);                      // duplicate: the browser ignores it
    held.resize = new ResizeObserver(noop); held.resize.observe(document.body);
    held.mutation = new MutationObserver(noop);                   // created, never observing
  };
  window.__stop = () => {
    cancelAnimationFrame(held.first); cancelAnimationFrame(held.second); clearInterval(held.interval);
    for (const type of ['perf-a', 'perf-b', 'perf-c']) window.removeEventListener(type, noop);
    held.resize.disconnect(); document.getElementById('a').remove();
    for (const key of Object.keys(held)) delete held[key];
  };
  const mount = () => {
    const canvas = document.createElement('canvas'); canvas.width = 100; canvas.height = 100; canvas.getContext('2d');
    document.body.append(canvas);
    const loop = () => requestAnimationFrame(loop); loop();
    window.addEventListener('resize', () => {});
    setInterval(noop, 1000);
  };
  window.__leakyApply = mount;                                     // starts everything again on each call
  let mounted = false;
  window.__ownedApply = () => { if (!mounted) { mounted = true; mount(); } };
  window.__block = ms => { const end = performance.now() + ms; while (performance.now() < end); };
</script>`;

test('probe counts what a known page starts, and nothing after it stops', async () => {
  await withPerfBrowser({ html: KNOWN }, async context => {
    await context.load({ width: 640, height: 480 }, "typeof window.__start === 'function'");
    const empty = await context.measure(500);
    assert.deepEqual([empty.rafLoops, empty.fps, empty.rafFps, empty.live.intervals, empty.live.listeners, empty.live.canvases, empty.live.observersLive],
      [0, 0, 0, 0, 0, 0, 0], 'an idle page shows no activity, so the probe adds none of its own');

    await context.evaluate('window.__start()');
    const running = await context.measure(1500);
    assert.equal(running.rafLoops, 2);
    assert(running.rafFps > 50 && running.rafFps < 62, `rAF frames per second ${running.rafFps}`);
    assert(running.fps > 50 && running.fps < 62, `drawn frames per second ${running.fps}`);
    assert(Math.abs(running.drawCallsPerSecond - running.fps) < 1.5, 'one fillRect per drawn frame');
    assert(Math.abs(running.rafCallsPerSecond - 2 * running.rafFps) < 3, 'two callbacks per frame');
    assert(running.intervalFiresPerSecond > 8 && running.intervalFiresPerSecond < 11, `interval fires ${running.intervalFiresPerSecond}`);
    assert(running.scriptMsPerSecond >= 0 && running.scriptMsPerSecond < 50);
    const live = running.live;
    assert.deepEqual([live.intervals, live.intervalDelaysMs, live.listenersTracked, live.listeners], [1, [100], 3, 3]);
    assert.deepEqual(live.observers.ResizeObserver, { created: 1, live: 1 });
    assert.deepEqual(live.observers.MutationObserver, { created: 1, live: 0 });
    assert.deepEqual([live.canvases, live.canvasesConnected, live.canvasPixels], [1, 1, 60000]);
    assert.deepEqual(live.canvasList, [{ id: 'a', width: 300, height: 200, context: '2d', connected: true, offscreen: false }]);
    assert(live.heapBytes > 0 && live.domNodes > 0);

    await context.setBlurred(true);
    assert.equal(await context.evaluate('document.hasFocus()'), false);
    await context.setBlurred(false);
    await context.setHidden(true);
    await context.delay(200);
    const hidden = await context.measure(500);
    assert.deepEqual([hidden.rafFps, hidden.fps], [0, 0], 'a hidden tab gets no frames');
    await context.setHidden(false);

    await context.evaluate('window.__stop()');
    await context.delay(100);
    const stopped = await context.counts();
    assert.deepEqual([stopped.rafPending, stopped.intervals, stopped.listeners, stopped.listenersTracked, stopped.observersLive, stopped.canvases, stopped.canvasPixels],
      [0, 0, 0, 0, 0, 0, 0]);
    // A 150 ms block in a page task (work inside a DevTools evaluate is not a page task).
    await context.evaluate('window.__perf.reset(); setTimeout(() => window.__block(150), 0)');
    await context.delay(500);
    const long = await context.evaluate('window.__perf.snapshot()');
    assert(long.longTasks >= 1 && long.longTaskMaxMs >= 100, `long tasks ${long.longTasks}, longest ${long.longTaskMaxMs} ms`);
    assert.equal(long.timeoutFiresPerSecond > 0, true);
  });
});

test('growth check fails on a re-apply that starts everything again and passes on an owned one', async () => {
  await withPerfBrowser({ html: KNOWN }, async context => {
    const cycle = async apply => {
      await context.load({ width: 640, height: 480 }, "typeof window.__start === 'function'");
      await context.evaluate(`window.${apply}()`);
      await context.delay(200);
      const before = await context.measure(500);
      for (let i = 0; i < 20; i++) await context.evaluate(`window.${apply}()`);
      await context.delay(200);
      return growth(before, await context.measure(500));
    };
    const leaky = await cycle('__leakyApply');
    assert.deepEqual([leaky.rafLoops, leaky.intervals, leaky.listeners, leaky.canvases, leaky.canvasPixels], [20, 20, 20, 20, 200000]);
    assert.throws(() => assertNoGrowth(leaky), /growth: .*rafLoops \+20.*intervals \+20.*listeners \+20.*canvases \+20/);
    const owned = await cycle('__ownedApply');
    assert.deepEqual([owned.rafLoops, owned.intervals, owned.listeners, owned.canvases, owned.canvasPixels], [0, 0, 0, 0, 0]);
    assertNoGrowth(owned);
  });
});

// Without --disable-extensions in the fixture a system-wide extension installs
// itself into the fresh profile after a few seconds and every later load gains
// 5 listeners (seen 2026-12-07: 46 on the first load, 51 on later ones).
test('a later page load in the same browser carries nothing the page did not add', async () => {
  await withPerfBrowser({ html: KNOWN }, async context => {
    await context.load({ width: 640, height: 480 }, "typeof window.__start === 'function'");
    await context.delay(6000);
    await context.load({ width: 640, height: 480 }, "typeof window.__start === 'function'");
    await context.evaluate('window.__start()');
    const live = await context.counts();
    assert.deepEqual([live.listeners, live.listenersTracked, live.documents], [3, 3, 1]);
  });
});

test('static root is a parameter and cannot be escaped', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-static-'));
  try {
    fs.writeFileSync(path.join(root, 'marker.js'), 'window.__marker = "from-temp-root";');
    fs.writeFileSync(path.join(root, '..', `${path.basename(root)}-outside.js`), 'window.__marker = "outside";');
    await withPerfBrowser({ html: '<script src="/static/marker.js"></script>', staticRoot: root }, async context => {
      await context.load();
      assert.equal(await context.evaluate('window.__marker'), 'from-temp-root');
      assert.equal(await context.evaluate(`fetch('/static/..%2f${path.basename(root)}-outside.js').then(response => response.status)`), 404);
      assert.equal((await context.environment()).staticRoot, root);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(`${root}-outside.js`, { force: true });
  }
});

test('capture statistics match a page of known colours; a golden rejects a changed page and an unreviewed file', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-golden-'));
  try {
    await withPerfBrowser({ html: KNOWN }, async context => {
      await context.load({ width: 640, height: 480 }, "typeof window.__start === 'function'");
      const stats = imageStatistics(decodePng(await context.screenshot('#split')));
      assert.deepEqual([stats.width, stats.height], [200, 100]);
      // Half blue, half red: blue is the ground (ties go to the lower colour value).
      assert.deepEqual([stats.ground, stats.tint, stats.coverage, stats.strength], ['#0000ff', '#ff0000', 0.5, 127.5]);
      assert.deepEqual(stats.dominant.slice(0, 2).map(entry => entry.share), [0.5, 0.5]);
      assert.equal(stats.edgeDensity, 0.005, 'one column of 100 pixels out of 20000');
      assert.equal(stats.meanLuminance, 0.1424);

      const golden = goldenFrom('split', [stats, stats, stats], { selector: '#split' });
      assert.deepEqual(compareToGolden(golden, stats), []);
      writeGolden(directory, golden);
      assert.match(checkGolden(directory, 'split', stats).join('; '), /not reviewed/);
      assert.deepEqual(checkGolden(directory, 'split', stats, { allowUnreviewed: true }), []);
      writeGolden(directory, { ...golden, reviewed: true });
      assert.deepEqual(checkGolden(directory, 'split', stats), []);
      assert.match(checkGolden(directory, 'absent', stats).join('; '), /no golden/);

      const recapture = async background => {
        await context.evaluate(`document.getElementById('split').style.background = ${JSON.stringify(background)}`);
        return checkGolden(directory, 'split', imageStatistics(decodePng(await context.screenshot('#split')))).join('; ');
      };
      // Broken inputs. The effect changes colour: red half turned green.
      assert.match(await recapture('linear-gradient(to right,#00ff00 50%,#0000ff 50%)'), /tint #00ff00, golden #ff0000/);
      // The effect has gone: the whole region is ground.
      const blank = await recapture('#0000ff');
      assert.match(blank, /coverage 0, golden 0\.5/);
      assert.match(blank, /strength 0, golden 127\.5/);
      assert.match(blank, /edgeDensity 0, golden 0\.005/);
      // The ground changes: blue half turned white.
      assert.match(await recapture('linear-gradient(to right,#ff0000 50%,#ffffff 50%)'), /ground colour #ff0000, golden #0000ff/);
      // The effect shrinks to a tenth of the region.
      assert.match(await recapture('linear-gradient(to right,#ff0000 5%,#0000ff 5%)'), /coverage 0\.05, golden 0\.5/);
      // A wide tolerance does not let a pattern disappear.
      const loose = { ...golden, tolerances: { ...golden.tolerances, coverage: 1, strength: 1000, edgeDensity: 1 } };
      assert.match(compareToGolden(loose, { ...stats, coverage: 0.1, strength: 20, edgeDensity: 0.001 }).join('; '), /coverage 0\.1, golden 0\.5.*strength 20, golden 127\.5.*edgeDensity 0\.001, golden 0\.005/);
    });
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

// Worked property example on static/js/graphics/resources.js.
const allocationInput = random => ({ width: random.int(1, 12000), height: random.int(1, 12000), dpr: random.pick([0.5, 1, 1.25, 1.5, 2, 3, 4]),
  maxDpr: random.pick([1, 2, 3]), maxTextureSize: random.pick([64, 1024, 2048, 4096, 8192, 16384]), maxTexturePixels: random.pick([4096, 1 << 20, 1 << 22, 1 << 24]) });
const inDomain = value => value.width >= 1 && value.height >= 1 && value.dpr > 0 && value.maxDpr >= 1 && value.maxTextureSize >= 64 && value.maxTexturePixels >= 4096;
const withinLimits = clamp => input => {
  const out = clamp(input.width, input.height, input.dpr, input);
  assert(Number.isInteger(out.width) && Number.isInteger(out.height) && out.width >= 1 && out.height >= 1, 'whole, positive backing size');
  assert(out.width <= input.maxTextureSize && out.height <= input.maxTextureSize, `side ${out.width}x${out.height} over ${input.maxTextureSize}`);
  assert(out.width * out.height <= input.maxTexturePixels, `${out.width * out.height} pixels over ${input.maxTexturePixels}`);
  assert(out.dpr >= 1 && out.dpr <= input.maxDpr, `dpr ${out.dpr}`);
  if (!out.clamped) assert.deepEqual([out.width, out.height], [Math.floor(input.width * out.dpr), Math.floor(input.height * out.dpr)]);
};

test('property: canvas allocation rules stay inside their limits', () => {
  assert.equal(forAll({ seed: 20261206, runs: 2000, generate: allocationInput, accept: inDomain }, withinLimits(clampCanvasAllocation)), 2000);
  forAll({ seed: 7, runs: 2000, generate: random => ({ width: random.int(1, 12000), height: random.int(1, 12000), dpr: random.pick([1, 1.5, 2, 3]) }),
    accept: value => value.width >= 1 && value.height >= 1 && value.dpr >= 1 }, ({ width, height, dpr }) => {
    const out = artworkCanvasAllocation(width, height, dpr);
    assert(out.width >= 1 && out.height >= 1 && out.width <= 4096 && out.height <= 4096, `side ${out.width}x${out.height}`);
    assert(out.width * out.height <= 8 * 1024 * 1024, `${out.width * out.height} pixels`);
    assert(out.dpr <= Math.min(dpr, 2), `scale ${out.dpr}`);
  });
});

test('property helper finds a broken clamp and shrinks the counterexample', () => {
  // The same rule with the pixel budget left out.
  const broken = (cssWidth, cssHeight, dpr, limits) => {
    const usedDpr = Math.max(1, Math.min(limits.maxDpr, dpr));
    return { width: Math.min(limits.maxTextureSize, Math.max(1, Math.floor(cssWidth * usedDpr))),
      height: Math.min(limits.maxTextureSize, Math.max(1, Math.floor(cssHeight * usedDpr))), dpr: usedDpr, clamped: true };
  };
  let thrown = null;
  try { forAll({ seed: 20261206, runs: 2000, generate: allocationInput, accept: inDomain }, withinLimits(broken)); } catch (error) { thrown = error; }
  assert(thrown, 'the broken clamp must be caught');
  assert.match(thrown.message, /property failed \(seed 20261206, run \d+\); smallest failing value/);
  const smallest = thrown.counterexample;
  // Shrunk to the edge: one pixel over the smallest budget, and no smaller neighbour fails.
  assert(Math.floor(smallest.width * Math.max(1, Math.min(smallest.maxDpr, smallest.dpr))) * Math.floor(smallest.height * Math.max(1, Math.min(smallest.maxDpr, smallest.dpr))) > smallest.maxTexturePixels);
  assert(smallest.width * smallest.height < thrown.original.width * thrown.original.height, 'smaller than the first failing value');
  assert.throws(() => withinLimits(broken)(smallest));
  assert.doesNotThrow(() => withinLimits(broken)({ ...smallest, width: smallest.width - 1 }));
  // Same seed, same answer.
  let again = null;
  try { forAll({ seed: 20261206, runs: 2000, generate: allocationInput, accept: inDomain }, withinLimits(broken)); } catch (error) { again = error; }
  assert.deepEqual(again.counterexample, smallest);
});

test('report comparison accepts run-to-run noise and rejects a real change, a new loop and a failed cell', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-compare-'));
  try {
    const window = { fps: 29.96, scriptMsPerSecond: 10, rafLoops: 1, live: { intervals: 1, listeners: 51, canvases: 1, canvasPixels: 1024000, heapBytes: 2500000 } };
    const write = (name, cells) => { const file = path.join(directory, name); fs.writeFileSync(file, JSON.stringify({ scenario: 's', cells })); return file; };
    const base = write('a.json', [{ id: 'x', result: { idle: window } }, { id: 'y', result: { idle: window } }]);
    const noisy = write('b.json', [{ id: 'x', result: { idle: { ...window, fps: 30.4, scriptMsPerSecond: 11.9, live: { ...window.live, heapBytes: 2700000 } } } }, { id: 'y', result: { idle: window } }]);
    assert.deepEqual([compare([base], [noisy]).outside, compare([base], [noisy]).unmatched], [[], []]);
    const changed = write('c.json', [{ id: 'x', result: { idle: { ...window, fps: 20, scriptMsPerSecond: 40, rafLoops: 2, live: { ...window.live, listeners: 52 } } } }, { id: 'y', error: 'boom' }]);
    const result = compare([base], [changed]);
    assert.deepEqual(result.outside.map(item => item.metric).sort(), ['idle.fps', 'idle.live.listeners', 'idle.rafLoops', 'idle.scriptMsPerSecond']);
    assert.match(result.unmatched.join(), /s:y: failed in the second set \(boom\)/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('a background cell fails when the pattern is not what ends up applied', { timeout: 120000 }, async () => {
  const run = pattern => runScenario({ name: 'probe-pattern', html: THEME_HTML, ready: THEME_READY,
    async run(context) { await applyBackground(context, 'clanker-dark', pattern); return { applied: true }; } });
  assert.equal((await run('clanker-starfield')).errors, 0);
  const wrong = await run('clanker-starfeild');
  assert.equal(wrong.errors, 1);
  assert.match(wrong.cells[0].error, /clanker-dark \/ clanker-starfeild is not the applied state/);
});

test('scenario registry lists the background scenarios', async () => {
  const scenarios = await loadScenarios();
  for (const name of ['backgrounds', 'background-reapply', 'theme-switch', 'pattern-cycle']) assert(scenarios.has(name), name);
  assert.equal(scenarios.get('backgrounds').cells().length, 80);
  assert.deepEqual(partOf([1, 2, 3, 4, 5, 6], '2/3'), [3, 4]);
  assert.throws(() => partOf([1], '3/2'), /--part wants i\/n/);
});
