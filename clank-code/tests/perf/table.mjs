#!/usr/bin/env node
// node tests/perf/table.mjs [--window idle|blurred|hidden|before|after] <report.json>...
// One Markdown row per cell from the named measured window (default: idle).
// With two or more reports of the same cells (repeat runs), each figure is the
// mean and the rate columns add the largest difference from that mean.
import fs from 'node:fs';

const args = process.argv.slice(2);
const at = args.indexOf('--window');
const windowName = at >= 0 ? args[at + 1] : 'idle';
const files = args.filter((arg, index) => !arg.startsWith('--') && (at < 0 || index !== at + 1));
const cells = new Map();
for (const file of files) {
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const cell of report.cells) {
    const window = cell.result?.[windowName];
    if (window) cells.set(`${report.scenario}:${cell.id}`, [...(cells.get(`${report.scenario}:${cell.id}`) || []), window]);
  }
}
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const figure = (values, digits = 1, spread = false) => {
  const centre = mean(values);
  const text = Number(centre.toFixed(digits)).toString();
  return spread && values.length > 1 ? `${text} ±${Number(Math.max(...values.map(value => Math.abs(value - centre))).toFixed(digits))}` : text;
};
console.log('| cell | drawn fps | rAF fps | frame p95 ms | script ms/s | main-thread ms/s | draw calls/s | rAF loops | intervals | pending timeouts + rAF | timeouts fired/s | listeners | observers | canvases | canvas pixels | heap MB |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const [id, windows] of cells) {
  const pick = read => windows.map(read);
  console.log(`| ${id.replace(/^[^:]+:/, '')} | ${figure(pick(w => w.fps), 1, true)} | ${figure(pick(w => w.rafFps), 1)} | ${figure(pick(w => w.frameMs.p95 ?? 0), 1)} | ${figure(pick(w => w.scriptMsPerSecond), 1, true)} | ${figure(pick(w => w.taskMsPerSecond), 1, true)} | ${figure(pick(w => w.drawCallsPerSecond), 0)} | ${figure(pick(w => w.rafLoops), 0)} | ${figure(pick(w => w.live.intervals), 0)} | ${figure(pick(w => w.live.rafPending + w.live.timeoutsPending), 0)} | ${figure(pick(w => w.timeoutFiresPerSecond), 1)} | ${figure(pick(w => w.live.listeners), 0)} | ${figure(pick(w => w.live.observersLive), 0)} | ${figure(pick(w => w.live.canvases), 0)} | ${figure(pick(w => w.live.canvasPixels), 0)} | ${figure(pick(w => w.live.heapBytes / 1048576), 2)} |`);
}
