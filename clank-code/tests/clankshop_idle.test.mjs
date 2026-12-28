import test from 'node:test';
import assert from 'node:assert/strict';
import { idleProgress } from '../static/js/copal/clankshopIdleModel.js';

const report = (calls, actions = 0, state = 'complete') => ({
  tools: { completed_calls: calls, coverage: { state } },
  human: { total: actions },
});

test('Idle credits use the highest confirmed call count plus whole groups of human actions', () => {
  assert.equal(idleProgress(report(4, 19)).credits, 4);
  assert.equal(idleProgress(report(4, 20)).credits, 5);
  const progression = { tier: 1, peak_completed_calls: 48 };
  const partial = idleProgress({ ...report(17, 40, 'partial'), progression });
  assert.equal(partial.credits, 50);
  assert.equal(partial.partial, true);
  assert.equal(idleProgress({ ...report(52, 40), progression }).credits, 54);
});

test('legacy tiers preserve earned parts even when call history becomes unavailable', () => {
  for (const [tier, minimum] of [[1, 25], [2, 100], [3, 500]]) {
    const result = idleProgress({ ...report(999, 0, 'unavailable'), progression: { tier } });
    assert.equal(result.credits, minimum);
    assert.equal(result.partial, true);
    assert.equal(result.upgrades.find(part => part.threshold === minimum).unlocked, true);
  }
});

test('missing or malformed activity is distinct from a measured zero', () => {
  for (const value of [undefined, null, -1, 1.5, '500', true, NaN, Infinity, 2 ** 53]) {
    const result = idleProgress({
      tools: { completed_calls: value },
      human: { total: value },
      progression: { peak_completed_calls: value },
    });
    assert.equal(result.credits, null);
    assert.equal(result.level, 0);
    assert.equal(result.partial, true);
  }
  assert.equal(idleProgress(null).credits, null);
  assert.equal(idleProgress(report(0)).credits, 0);
  assert.equal(idleProgress(report(0)).partial, false);
  assert.equal(idleProgress(report(500, 40, 'unavailable')).credits, 2);
});

test('every upgrade raises the point rate exactly at its threshold', () => {
  const parts = idleProgress(report(0)).upgrades;
  assert.equal(parts.length, 16);
  for (const [index, { threshold }] of parts.entries()) {
    const before = idleProgress(report(threshold - 1));
    const after = idleProgress(report(threshold));
    assert.equal(before.level, index);
    assert.equal(before.next.threshold, threshold);
    assert.equal(after.level, index + 1);
    assert.ok(after.rate > before.rate);
  }
  const max = idleProgress(report(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER));
  assert.equal(max.level, parts.length);
  assert.equal(max.next, null);
  assert.ok(Number.isSafeInteger(max.points));
});

test('game input, passive time and previews cannot advance real progression', () => {
  const account = report(24, 19);
  const { points, ...earned } = idleProgress(account);
  for (const activity of [{ seconds: 86400 }, { taps: 10000 }]) {
    const { points: score, ...after } = idleProgress(account, activity);
    assert.ok(score > points);
    assert.deepEqual(after, earned);
  }
  const demo = idleProgress(report(250000, 500), { preview: true, taps: 999 });
  assert.equal(demo.level, 0);
  assert.equal(demo.credits, null);
  assert.deepEqual(account, report(24, 19));
});

test('replaying snapshots and changing accounts never accumulate credits', () => {
  const first = report(499, 20);
  const saved = idleProgress(first);
  assert.deepEqual(idleProgress(first), saved);
  assert.equal(idleProgress(report(0)).level, 0);
  assert.deepEqual(idleProgress(structuredClone(first)), saved);
});
