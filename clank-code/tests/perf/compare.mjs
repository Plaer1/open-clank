#!/usr/bin/env node
// node tests/perf/compare.mjs <before.json>... --with <after.json>... [--all]
// Compares two sets of reports cell by cell (matched by scenario and cell id)
// and metric by metric. Prints, per metric, how far the two sets differ, and
// lists every value outside the run-to-run tolerance below. Exit status 1 when
// any value is outside tolerance or a cell is missing or failed on one side.
// Use it for two runs of the same tree (they must agree) and for before/after
// (the listed differences are the change).
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from './harness.mjs';

// Run-to-run tolerance per metric (last path segments). A value agrees when
// the difference is within `abs` or within `rel` of the larger value. Counts
// of live things must match exactly. The figures come from the two preimage
// baseline runs of 2026-12-06 (see .clanker/robonotes/ui-overhaul/harness.md).
export const TOLERANCES = [
  [/(^|\.)(rafLoops|rafLoopsMax|intervals|listeners|listenersTracked|listenersOnceAdds|listenersSignalAdds|observersLive|created|observers\.\w+\.live|canvasesConnected|canvasPixelsConnected|domElements|documents|listenerAdds|listenerRemoves|sameCanvas)$/, { abs: 0, rel: 0 }],
  [/(^|\.)(rafPending|timeoutsPending|scheduled)$/, { abs: 1, rel: 0 }],
  // Sprite caches (emoji rain) fill at a random rate: a few small canvases either way.
  [/(^|\.)(canvases|canvasesCreated)$/, { abs: 8, rel: 0.1 }],
  [/(^|\.)canvasPixels$/, { abs: 20480, rel: 0.1 }],
  [/(^|\.)domNodes$/, { abs: 8, rel: 0.1 }],
  [/(^|\.)heapBytes$/, { abs: 768 * 1024, rel: 0.25 }],
  [/(^|\.)fps$/, { abs: 1.5, rel: 0.07 }],
  [/(^|\.)frameMs\.p50$/, { abs: 2, rel: 0.05 }],
  [/(^|\.)frameMs\.p95$/, { abs: 20, rel: 0.5 }],
  [/(^|\.)frameMs\.(p99|max)$/, { abs: 50, rel: 0.75 }],
  [/(^|\.)scriptMsPerSecond$/, { abs: 3, rel: 0.65 }],
  [/(^|\.)taskMsPerSecond$/, { abs: 20, rel: 0.65 }],
  [/(^|\.)drawCallsPerSecond$/, { abs: 3, rel: 0.25 }],
  [/(^|\.)(intervalFiresPerSecond|timeoutFiresPerSecond|timeoutsSetPerSecond|layoutsPerSecond|styleRecalcsPerSecond)$/, { abs: 3, rel: 0.1 }],
  // Load-sensitive in software rendering (how many display frames the page
  // got, 10 ms CPU clock ticks, single long tasks): listed, in effect not gated.
  [/(^|\.)(rafFps|rafCallsPerSecond)$/, { abs: 3, rel: 0.55 }],
  [/(^|\.)rafFrameMs\.(p50|p95|p99|max)$/, { abs: 50, rel: 0.75 }],
  [/(^|\.)rendererCpuMsPerSecond$/, { abs: 200, rel: 1 }],
  [/(^|\.)(longTasks|longTaskMs|longTaskMaxMs)$/, { abs: 800, rel: 1 }],
  [/(^|\.)seconds$/, { abs: 0.1, rel: 0 }],
];
const toleranceFor = metric => (TOLERANCES.find(([pattern]) => pattern.test(metric)) || [null, { abs: 1, rel: 0.25 }])[1];

// Numeric and boolean leaves of a result, keyed by dotted path. Lists are skipped.
function leaves(value, prefix, out) {
  if (typeof value === 'number' || typeof value === 'boolean') out.set(prefix, Number(value));
  else if (value && typeof value === 'object' && !Array.isArray(value)) for (const [key, child] of Object.entries(value)) leaves(child, prefix ? `${prefix}.${key}` : key, out);
  return out;
}
function index(files) {
  const cells = new Map();
  for (const file of files) {
    const report = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const cell of report.cells) cells.set(`${report.scenario}:${cell.id}`, cell);
  }
  return cells;
}

export function compare(beforeFiles, afterFiles) {
  const before = index(beforeFiles), after = index(afterFiles);
  const metrics = new Map();
  const outside = [], unmatched = [];
  for (const [id, a] of before) {
    const b = after.get(id);
    if (!b || a.error || b.error) { unmatched.push(`${id}: ${!b ? 'missing in the second set' : a.error ? `failed in the first set (${a.error})` : `failed in the second set (${b.error})`}`); continue; }
    const left = leaves(a.result, '', new Map()), right = leaves(b.result, '', new Map());
    for (const [metric, x] of left) {
      if (!right.has(metric)) continue;
      const y = right.get(metric);
      const difference = y - x;
      const relative = Math.abs(difference) / Math.max(Math.abs(x), Math.abs(y), 1e-9);
      const tolerance = toleranceFor(metric);
      const entry = metrics.get(metric) || metrics.set(metric, { n: 0, differences: [], relatives: [], outside: 0 }).get(metric);
      entry.n++; entry.differences.push(Math.abs(difference)); entry.relatives.push(difference === 0 ? 0 : relative);
      if (Math.abs(difference) > tolerance.abs && relative > tolerance.rel) { entry.outside++; outside.push({ id, metric, before: x, after: y }); }
    }
  }
  for (const id of after.keys()) if (!before.has(id)) unmatched.push(`${id}: missing in the first set`);
  return { metrics, outside, unmatched, cells: before.size };
}

function main() {
  const args = process.argv.slice(2);
  const split = args.indexOf('--with');
  const beforeFiles = args.slice(0, split).filter(arg => !arg.startsWith('--'));
  const afterFiles = split < 0 ? [] : args.slice(split + 1).filter(arg => !arg.startsWith('--'));
  if (!beforeFiles.length || !afterFiles.length) { console.error('usage: node tests/perf/compare.mjs <before.json>... --with <after.json>... [--all]'); process.exitCode = 2; return; }
  const { metrics, outside, unmatched, cells } = compare(beforeFiles, afterFiles);
  const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
  const p90 = list => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * 0.9))];
  const fixed = value => Number(value.toFixed(3));
  console.log(`cells compared: ${cells - unmatched.length} of ${cells}`);
  console.log('metric | cells | median abs diff | 90th pct abs diff | max abs diff | median rel diff | max rel diff | tolerance | outside');
  for (const [metric, entry] of [...metrics].sort()) {
    if (!args.includes('--all') && Math.max(...entry.differences) === 0) continue;
    const tolerance = toleranceFor(metric);
    console.log(`${metric} | ${entry.n} | ${fixed(median(entry.differences))} | ${fixed(p90(entry.differences))} | ${fixed(Math.max(...entry.differences))} | ${fixed(median(entry.relatives) * 100)}% | ${fixed(Math.max(...entry.relatives) * 100)}% | abs ${tolerance.abs} or ${tolerance.rel * 100}% | ${entry.outside}`);
  }
  if (!args.includes('--all')) console.log('(metrics with no difference in any cell are not listed; --all lists them)');
  for (const line of unmatched) console.log(`UNMATCHED ${line}`);
  for (const item of outside.slice(0, 200)) console.log(`OUTSIDE ${item.id} ${item.metric}: ${item.before} -> ${item.after}`);
  if (outside.length > 200) console.log(`... and ${outside.length - 200} more outside tolerance`);
  console.log(`outside tolerance: ${outside.length}; unmatched or failed cells: ${unmatched.length}`);
  if (outside.length || unmatched.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(APP_ROOT, 'tests/perf/compare.mjs')) main();
