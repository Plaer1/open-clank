#!/usr/bin/env node
// node tests/perf/run.mjs --scenario <name> [--static-root <path>|preimage] [--out <file>]
//                         [--filter <text>] [--part i/n] [--gpu] [--sites] [--list]
// Scenarios are the files in tests/perf/scenarios/; each default-exports one
// scenario or an array of them. Every cell runs in a fresh document.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { withPerfBrowser, LIVE_STATIC, PREIMAGE_STATIC, REPO_ROOT, APP_ROOT } from './harness.mjs';

export async function loadScenarios() {
  const directory = path.join(APP_ROOT, 'tests/perf/scenarios');
  const scenarios = new Map();
  for (const file of fs.readdirSync(directory).filter(name => name.endsWith('.mjs')).sort()) {
    const exported = (await import(pathToFileURL(path.join(directory, file)).href)).default;
    for (const scenario of [exported].flat()) {
      if (!scenario?.name || typeof scenario.run !== 'function') throw new Error(`${file}: a scenario needs name and run()`);
      if (scenarios.has(scenario.name)) throw new Error(`${file}: duplicate scenario name ${scenario.name}`);
      scenarios.set(scenario.name, scenario);
    }
  }
  return scenarios;
}

// "2/4" keeps the second quarter of a list: long scenarios can be run in
// pieces, one report file per piece (compare.mjs and table.mjs take several).
export function partOf(list, part) {
  if (!part) return list;
  const [index, count] = String(part).split('/').map(Number);
  if (!Number.isInteger(index) || !Number.isInteger(count) || index < 1 || index > count) throw new Error(`--part wants i/n with 1 <= i <= n, got ${part}`);
  return list.filter((_, position) => Math.floor(position * count / list.length) === index - 1);
}

export async function runScenario(scenario, { staticRoot = LIVE_STATIC, gpu = false, sites = false, filter = '', part = '', log = () => {} } = {}) {
  const cells = partOf((scenario.cells ? scenario.cells() : [{ id: scenario.name }]).filter(cell => cell.id.includes(filter)), part);
  if (!cells.length) throw new Error(`no cell of ${scenario.name} matches --filter ${filter} --part ${part}`);
  const report = { scenario: scenario.name, about: scenario.about || '', started: new Date().toISOString(), cells: [] };
  const probe = { ...(scenario.probe || {}), ...(sites ? { sites: true } : {}) };
  await withPerfBrowser({ html: scenario.html || '', staticRoot, gpu, probe, request: scenario.request || null }, async context => {
    report.cells = [];
    for (const cell of cells) {
      const row = { ...cell };
      const began = Date.now();
      try {
        await context.load(cell.viewport, scenario.ready || 'true');
        row.result = await scenario.run(context, cell);
      } catch (error) {
        if (error?.restartBrowser) throw error;
        row.error = String(error?.message || error);
        await context.setHidden(false).catch(() => {});
      }
      row.wallMs = Date.now() - began;
      report.cells.push(row);
      log(row);
    }
    report.environment = await context.environment();
  });
  report.finished = new Date().toISOString();
  report.probe = probe;
  report.errors = report.cells.filter(cell => cell.error).length;
  return report;
}

// One progress line per cell: the first measured window found in the result.
function summary(row) {
  if (row.error) return `${row.id}  ERROR ${row.error}`;
  const window = [row.result, ...Object.values(row.result || {})].find(value => value && typeof value === 'object' && 'scriptMsPerSecond' in value);
  if (!window) return `${row.id}  ${JSON.stringify(row.result).slice(0, 160)}`;
  const live = window.live;
  return `${row.id}  fps ${window.fps}  script ${window.scriptMsPerSecond} ms/s  loops ${window.rafLoops}  intervals ${live.intervals}  listeners ${live.listeners}  canvases ${live.canvases}  pixels ${live.canvasPixels}`;
}

async function main() {
  const args = process.argv.slice(2);
  const flag = name => args.includes(name);
  const value = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
  const scenarios = await loadScenarios();
  if (flag('--list') || !value('--scenario')) {
    for (const scenario of scenarios.values()) console.log(`${scenario.name}\t${scenario.cells ? scenario.cells().length : 1} cells\t${scenario.about || ''}`);
    if (!flag('--list')) { console.error('usage: node tests/perf/run.mjs --scenario <name> [--static-root <path>|preimage] [--out <file>] [--filter <text>] [--part i/n] [--gpu] [--sites]'); process.exitCode = 2; }
    return;
  }
  const scenario = scenarios.get(value('--scenario'));
  if (!scenario) throw new Error(`unknown scenario ${value('--scenario')}; --list shows the registry`);
  const rootArgument = value('--static-root');
  const staticRoot = rootArgument === 'preimage' ? PREIMAGE_STATIC : rootArgument ? path.resolve(rootArgument) : LIVE_STATIC;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = path.resolve(value('--out') || path.join(REPO_ROOT, '.clanker/artifacts/ui-overhaul/perf', `${scenario.name}-${stamp}.json`));
  const report = await runScenario(scenario, { staticRoot, gpu: flag('--gpu'), sites: flag('--sites'), filter: value('--filter') || '', part: value('--part') || '', log: row => console.log(summary(row)) });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(report, null, 1)}\n`);
  console.log(`report: ${out}  cells ${report.cells.length}  errors ${report.errors}`);
  if (report.errors) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(APP_ROOT, 'tests/perf/run.mjs')) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
