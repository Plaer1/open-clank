#!/usr/bin/env node
// node tests/perf/overhead.mjs [--out <file>] [--repeats <n>]
// What the probe itself costs: the same synthetic page is run with the probe
// installed and with the probe passive (nothing wrapped), alternating, and the
// main-thread script time per second is compared. Workloads: an empty page;
// one frame loop making 3000 fillRect calls per frame; 20 frame loops plus
// 50 timeouts and 50 listener add/remove pairs per frame.
import fs from 'node:fs';
import path from 'node:path';
import { withPerfBrowser } from './harness.mjs';

const HTML = `<canvas id="c" width="1280" height="800"></canvas><script>
window.__frames = 0;
window.__work = kind => {
  if (kind === 'draw') {
    const g = document.getElementById('c').getContext('2d');
    const tick = () => { for (let i = 0; i < 3000; i++) { g.fillStyle = i & 1 ? '#123' : '#456'; g.fillRect((i * 37) % 1280, (i * 91) % 800, 8, 8); } window.__frames++; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  } else if (kind === 'schedule') {
    const noop = () => {};
    for (let n = 0; n < 19; n++) { const loop = () => requestAnimationFrame(loop); requestAnimationFrame(loop); }
    const tick = () => {
      for (let i = 0; i < 50; i++) { setTimeout(noop, 0); window.addEventListener('perf-noop', noop); window.removeEventListener('perf-noop', noop); }
      window.__frames++; requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
};
</script>`;
const WORKLOADS = ['empty', 'draw', 'schedule'];
const WINDOW_MS = 4000;

async function once(passive) {
  const out = {};
  await withPerfBrowser({ html: HTML, probe: passive ? { passive: true } : {} }, async context => {
    const metrics = async () => Object.fromEntries((await context.cdp('Performance.getMetrics')).metrics.map(metric => [metric.name, metric.value]));
    for (const kind of WORKLOADS) {
      await context.load({ width: 1280, height: 800 }, "typeof window.__work === 'function'");
      await context.evaluate(`window.__work(${JSON.stringify(kind)})`);
      await context.delay(500);
      const frames = await context.evaluate('window.__frames');
      const start = await metrics();
      await context.delay(WINDOW_MS);
      const end = await metrics();
      const seconds = end.Timestamp - start.Timestamp;
      out[kind] = {
        scriptMsPerSecond: (end.ScriptDuration - start.ScriptDuration) * 1000 / seconds,
        taskMsPerSecond: (end.TaskDuration - start.TaskDuration) * 1000 / seconds,
        framesPerSecond: (await context.evaluate('window.__frames') - frames) / seconds,
      };
    }
  });
  return out;
}

const args = process.argv.slice(2);
const value = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const repeats = Number(value('--repeats') || 3);
const runs = { passive: [], probed: [] };
for (let i = 0; i < repeats; i++) { runs.passive.push(await once(true)); runs.probed.push(await once(false)); }
const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const spread = list => Math.max(...list) - Math.min(...list);
const fixed = number => Number(number.toFixed(2));
const table = {};
for (const kind of WORKLOADS) {
  table[kind] = {};
  for (const metric of ['scriptMsPerSecond', 'taskMsPerSecond', 'framesPerSecond']) {
    const passive = runs.passive.map(run => run[kind][metric]);
    const probed = runs.probed.map(run => run[kind][metric]);
    table[kind][metric] = { passive: fixed(median(passive)), probed: fixed(median(probed)), difference: fixed(median(probed) - median(passive)),
      passiveSpread: fixed(spread(passive)), probedSpread: fixed(spread(probed)) };
  }
  const s = table[kind].scriptMsPerSecond;
  const f = table[kind].framesPerSecond;
  console.log(`${kind}: script ${s.passive} -> ${s.probed} ms/s (difference ${s.difference}, spread ${s.passiveSpread}/${s.probedSpread}); frames ${f.passive} -> ${f.probed} per second`);
}
if (value('--out')) {
  fs.mkdirSync(path.dirname(path.resolve(value('--out'))), { recursive: true });
  fs.writeFileSync(path.resolve(value('--out')), `${JSON.stringify({ repeats, windowMs: WINDOW_MS, table, runs }, null, 1)}\n`);
}
