// Lifecycle of the shared components: toast, confirm, prompt, menu, spinner
// and window are opened and closed 50 times each (the perf scenario
// tests/perf/scenarios/shared-components.mjs) and must leave no additional
// frame request, timer, listener, observer, canvas or node behind.
// The same check is then run on the tree as it was before the overhaul, where
// an abandoned spinner kept its loop and a removed window stayed alive; it
// must fail there, which shows the check can fail.
//
// This starts the measuring browser. Run it alone and under the measurement
// lock: flock ../.clanker/artifacts/ui-overhaul/measure.lock node --test tests/shared_lifecycle.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { assertNoGrowth, PREIMAGE_STATIC } from './perf/harness.mjs';
import { loadScenarios, runScenario } from './perf/run.mjs';

const scenario = (await loadScenarios()).get('shared-components');

function check(report) {
  assert.equal(report.errors, 0, JSON.stringify(report.cells.filter(cell => cell.error)));
  const failures = [];
  for (const cell of report.cells) {
    try { assertNoGrowth(cell.result.growth); } catch (error) { failures.push(`${cell.id}: ${error.message}`); }
  }
  if (failures.length) throw new Error(failures.join('\n'));
}

test('50 open and close cycles of every shared component leave nothing behind', { timeout: 600000 }, async () => {
  const report = await runScenario(scenario);
  assert.equal(report.cells.length, 8);
  check(report);
});

test('broken on purpose: the tree before the overhaul leaks and is caught', { timeout: 600000, skip: !fs.existsSync(PREIMAGE_STATIC) && 'the preimage copy is not on this machine' }, async () => {
  const spinner = await runScenario(scenario, { staticRoot: PREIMAGE_STATIC, filter: 'spinnerAbandoned' });
  assert.throws(() => check(spinner), /spinnerAbandoned: growth: .*intervals \+25/);
  const windows = await runScenario(scenario, { staticRoot: PREIMAGE_STATIC, filter: 'windowWire' });
  assert.throws(() => check(windows), /windowWire: growth: .*listeners \+450/);
});
