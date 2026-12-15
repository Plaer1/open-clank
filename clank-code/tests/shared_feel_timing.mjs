// Timing rules of the shared components under a virtual display at 30, 60,
// 100 and 144 Hz: interactionFeel.js (delays and smoothing by elapsed time)
// and frameTask.js (one pass per frame, none while hidden).
// Each rule is also run against a deliberately broken copy of the module and
// must fail there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as feel from '../static/js/interactionFeel.js';
import * as tasks from '../static/js/frameTask.js';

const JS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../static/js');
const RATES = [30, 60, 100, 144];

// A copy of a module with one piece of text replaced, importable from a
// temporary file; its relative imports point back at the real tree.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-feel-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
let copies = 0;
async function brokenCopy(file, find, replacement) {
  const source = fs.readFileSync(path.join(JS, file), 'utf8');
  assert.ok(source.includes(find), `${file} no longer contains the text this break replaces: ${find}`);
  const text = source.replace(find, replacement)
    .replace(/from '\.\/([^']+)'/g, (_, name) => `from '${pathToFileURL(path.join(JS, name)).href}'`);
  const target = path.join(scratch, `${copies += 1}-${file}`);
  fs.writeFileSync(target, text);
  return import(pathToFileURL(target).href);
}

function emitter(target) {
  const listeners = new Map();
  return Object.assign(target, {
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    emit(type) { for (const fn of [...(listeners.get(type) || [])]) fn({ type }); },
    listenerCount() { return [...listeners.values()].reduce((sum, set) => sum + set.size, 0); },
  });
}

// A display that presents every 1000/hz ms. Time moves only inside run().
function virtualDisplay(hz) {
  let now = 0, seq = 0, vsync = 0, frameRequests = 0;
  const frames = new Map(), timers = new Map();
  const win = {
    performance: { now: () => now },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame(fn) { frameRequests += 1; frames.set(++seq, fn); return seq; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(fn, delay = 0) { timers.set(++seq, { fn, at: now + Math.max(0, delay) }); return seq; },
    clearTimeout(id) { timers.delete(id); },
  };
  const doc = emitter({ hidden: false });
  const fireTimersUntil = (limit) => {
    for (;;) {
      let next = null;
      for (const [id, timer] of timers) if (timer.at <= limit && (!next || timer.at < next.timer.at)) next = { id, timer };
      if (!next) return;
      timers.delete(next.id);
      now = Math.max(now, next.timer.at);
      next.timer.fn();
    }
  };
  return {
    win, doc, period: 1000 / hz,
    get now() { return now; },
    get frameRequests() { return frameRequests; },
    get waiting() { return frames.size + timers.size; },
    run(ms) {
      const end = now + ms;
      for (;;) {
        const at = (vsync + 1) * 1000 / hz;
        if (at > end + 1e-6) break;
        fireTimersUntil(at);
        vsync += 1;
        now = at;
        const due = [...frames.values()];
        frames.clear();
        // A hidden document gets no frame callbacks.
        if (doc.hidden) { for (const fn of due) frames.set(++seq, fn); continue; }
        for (const fn of due) fn(now);
      }
      fireTimersUntil(end);
      now = end;
    },
    visibility(hidden) { doc.hidden = hidden; doc.emit('visibilitychange'); },
  };
}

// after(): fires on the first frame at or after the delay, at every rate.
function checkAfter(module) {
  for (const hz of RATES) {
    for (const delay of [10, 20, module.FEEL.impactHoldMs, module.FEEL.submenuOpenMs, module.FEEL.submenuSwitchMs, module.FEEL.typeaheadMs]) {
      const display = virtualDisplay(hz);
      display.run(3.7); // start between two frames
      const started = display.now;
      let fired = null;
      module.after(delay, () => { fired = display.now; }, { win: display.win });
      display.run(delay + 4 * display.period);
      assert.notEqual(fired, null, `${delay} ms at ${hz} Hz never fired`);
      const elapsed = fired - started;
      assert.ok(elapsed >= delay - 0.5, `${delay} ms at ${hz} Hz fired early, after ${elapsed.toFixed(2)} ms`);
      assert.ok(elapsed <= delay + display.period + 0.5, `${delay} ms at ${hz} Hz fired late, after ${elapsed.toFixed(2)} ms`);
      assert.equal(display.waiting, 0, `${delay} ms at ${hz} Hz left a frame or timer behind`);
    }
  }
}

test('a feel delay lasts the same at 30, 60, 100 and 144 Hz, within one frame', () => checkAfter(feel));

test('a cancelled feel delay never fires and leaves nothing scheduled', () => {
  const display = virtualDisplay(100);
  let fired = false;
  const cancel = feel.after(140, () => { fired = true; }, { win: display.win });
  display.run(50);
  cancel(); cancel();
  display.run(400);
  assert.equal(fired, false);
  assert.equal(display.waiting, 0);
});

test('broken on purpose: a delay without the due-time check fires early and is caught', async () => {
  const broken = await brokenCopy('interactionFeel.js',
    'if (Math.max(time, clockNow(win)) + 0.5 < due) { ticket = clock.request(fire, due); return; }', '');
  assert.throws(() => checkAfter(broken), /fired early/);
});

// Smoothing: the eased value is a function of elapsed time only.
function checkSmoothing(module) {
  for (const tau of [module.FEEL.scrollFollowTau, module.FEEL.chainFollowerTau, module.FEEL.chainTrailTau]) {
    for (const hz of RATES) {
      const period = 1000 / hz;
      let value = 0;
      for (let frame = 1; frame * period <= 400; frame += 1) {
        value += (100 - value) * module.smoothing(period, tau);
        const expected = 100 * (1 - Math.exp(-(frame * period) / tau));
        assert.ok(Math.abs(value - expected) < 1e-6, `tau ${tau} at ${hz} Hz, ${(frame * period).toFixed(1)} ms: ${value} is not ${expected}`);
      }
    }
  }
}

test('smoothing reaches the same value at the same time at every rate', () => checkSmoothing(feel));

test('the time constants are the 60 Hz factors they replaced', () => {
  const at60 = tau => feel.smoothing(1000 / 60, tau);
  for (const [tau, factor] of [[feel.FEEL.scrollFollowTau, 0.2], [feel.FEEL.scrollFollowTouchTau, 0.4],
    [feel.FEEL.chainHeadTau, 0.85], [feel.FEEL.chainFollowerTau, 0.32], [feel.FEEL.chainTrailTau, 0.12]]) {
    assert.ok(Math.abs(at60(tau) - factor) < 0.001, `tau ${tau} gives ${at60(tau)} per 60 Hz frame, not ${factor}`);
  }
});

test('broken on purpose: a fixed factor per frame is caught', async () => {
  const broken = await brokenCopy('interactionFeel.js', 'export const smoothing = easingAlpha;', 'export const smoothing = () => 0.2;');
  assert.throws(() => checkSmoothing(broken), /is not/);
});

test('progress and grace windows are plain elapsed time', () => {
  assert.equal(feel.progress(100, 200, 100), 0);
  assert.equal(feel.progress(100, 200, 200), 0.5);
  assert.equal(feel.progress(100, 200, 900), 1);
  assert.equal(feel.progress(100, 0, 100), 1);
  assert.equal(feel.withinGrace(1000, 600, 1599), true);
  assert.equal(feel.withinGrace(1000, 600, 1600), false);
  assert.equal(feel.withinGrace(NaN, 600, 0), false);
});

// frameTask: one pass per frame, none while hidden.
function checkFrameTask(module) {
  for (const hz of RATES) {
    const display = virtualDisplay(hz);
    let runs = 0;
    const task = module.frameTask(() => { runs += 1; }, { win: display.win, doc: display.doc });
    for (let i = 0; i < 25; i += 1) task.request();
    assert.equal(task.pending, true);
    display.run(display.period);
    assert.equal(runs, 1, `25 requests before one frame at ${hz} Hz ran ${runs} times`);
    assert.equal(task.pending, false);
    assert.equal(display.waiting, 0);

    // Hidden: requests ask the clock for nothing and run nothing.
    display.visibility(true);
    const before = display.frameRequests;
    for (let i = 0; i < 25; i += 1) task.request();
    display.run(500);
    assert.equal(runs, 1, `ran while hidden at ${hz} Hz`);
    assert.equal(display.frameRequests, before, `requested a frame while hidden at ${hz} Hz`);
    assert.equal(display.doc.listenerCount(), 1, 'one visibility listener while a task waits');
    display.visibility(false);
    display.run(display.period);
    assert.equal(runs, 2, `the deferred work ran ${runs - 1} times after showing at ${hz} Hz`);
    assert.equal(display.doc.listenerCount(), 0, 'the visibility listener is removed once nothing waits');

    // Cancel while waiting for visibility.
    display.visibility(true);
    task.request();
    task.cancel(); task.cancel();
    assert.equal(display.doc.listenerCount(), 0);
    display.visibility(false);
    display.run(100);
    assert.equal(runs, 2);
    assert.equal(display.waiting, 0);
  }
}

test('a frame task runs once per frame and does nothing while the document is hidden', () => checkFrameTask(tasks));

test('broken on purpose: a frame task that ignores the hidden state is caught', async () => {
  const broken = await brokenCopy('frameTask.js', 'if (doc.hidden) defer();\n      else ticket', 'ticket');
  assert.throws(() => checkFrameTask(broken), /requested a frame while hidden|ran while hidden/);
});

test('broken on purpose: a frame task that does not coalesce is caught', async () => {
  const broken = await brokenCopy('frameTask.js', 'if (ticket || deferred) return;', '');
  assert.throws(() => checkFrameTask(broken), /ran 25 times/);
});
