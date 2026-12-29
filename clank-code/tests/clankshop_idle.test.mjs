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
  assert.equal(idleProgress(report(4, 21)).credits, 5);
  const progression = { tier: 1, peak_completed_calls: 48 };
  const partial = idleProgress({ ...report(17, 40, 'partial'), progression });
  assert.equal(partial.credits, 50);
  assert.equal(partial.partial, true);
  assert.equal(idleProgress({ ...report(52, 40), progression }).credits, 54);
});

test('pause retains prior earnings and clear protects installed parts without adding credits twice', () => {
  const paused = idleProgress({ ...report(24), human: { enabled: false, total: 60 } });
  assert.equal(paused.credits, 27);
  const cleared = { ...report(24), human: { enabled: false, total: 0, retained_credits: 25 } };
  assert.equal(idleProgress(cleared).credits, 25);
  assert.equal(idleProgress(cleared).level, paused.level);
  assert.equal(idleProgress({ human: cleared.human }).credits, 25);
  const resumed = { ...cleared, human: { ...cleared.human, enabled: true, total: 20 } };
  assert.equal(idleProgress(resumed).credits, 25);
  assert.equal(idleProgress({ ...resumed, tools: report(30).tools }).credits, 31);
  assert.equal(idleProgress(report(0)).level, 0);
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
    assert.equal(before.remaining, 1);
    assert.equal(after.level, index + 1);
    assert.ok(after.rate > before.rate);
  }
  const max = idleProgress(report(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER));
  assert.equal(max.level, parts.length);
  assert.equal(max.next, null);
  assert.equal(max.remaining, null);
  assert.equal(idleProgress(null).remaining, null);
  assert.ok(Number.isSafeInteger(max.points));
});

test('installed parts extend boosts and increase tap bonuses only in the game score', () => {
  for (const [calls, duration, tapValue] of [
    [9, .25, 5], [10, 2, 5], [50, 2, 10], [250, 4, 10],
    [2500, 4, 20], [25000, 6, 20], [100000, 6, 40],
  ]) {
    const result = idleProgress(report(calls), { seconds: 10, taps: 2, bonusSeconds: duration });
    assert.equal(result.boostDuration, duration);
    assert.equal(result.bonus, tapValue * result.rate);
    assert.equal(result.sessionPoints, Math.floor((10 + duration + 2 * tapValue) * result.rate));
    assert.equal(result.points, calls * 10 * result.rate + result.sessionPoints);
  }
  assert.equal(idleProgress(report(0), { seconds: 5, bonusSeconds: 99 }).sessionPoints, 10);
  assert.equal(idleProgress(report(0), { seconds: 5, bonusSeconds: -1 }).sessionPoints, 5);
});

test('game input, passive time and previews cannot advance real progression', () => {
  const account = report(24, 19);
  const { points, sessionPoints, ...earned } = idleProgress(account);
  assert.equal(sessionPoints, 0);
  for (const activity of [{ seconds: 86400 }, { taps: 10000 }, { seconds: 86400, bonusSeconds: 86400 }]) {
    const { points: score, sessionPoints: bonus, ...after } = idleProgress(account, activity);
    assert.ok(score > points);
    assert.equal(score - points, bonus);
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

test('grouped reveals require new confirmed activity on the same account', async () => {
  const { idleGain } = await import('../static/js/copal/clankshopIdle.js');
  const reading = (calls, account_id='alice') => ({...report(calls),account_id});
  assert.equal(idleGain(null,reading(9)),0);
  assert.equal(idleGain(reading(9),reading(10)),1);
  assert.equal(idleGain(reading(10),reading(50)),40);
  assert.equal(idleGain(reading(50),reading(50)),0);
  assert.equal(idleGain(reading(10),reading(50,'bob')),0);
  assert.equal(idleGain(reading(9),{...reading(9),progression:{tier:3}}),0);
  assert.equal(idleGain(report(0,0,'unavailable'),report(50)),0);
  assert.equal(idleGain(report(9,19),report(9,20)),1);
});
