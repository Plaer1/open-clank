// Frame clock rules of graphics/scene-owner.js under a virtual display:
// one requestAnimationFrame chain per window, per-owner frame budgets, the
// visibility rule, clamped delta time and refresh-rate-independent speed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSceneOwner, easingAlpha, frameClock, EARLY_FRAME_PART, EARLY_PERIOD_PART, MAX_FRAME_STEP_MS } from '../static/js/graphics/scene-owner.js';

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
function virtualDisplay(hz, { reduced = false, timerLateMs = 0 } = {}) {
  let now = 0;
  let seq = 0;
  let vsync = 0;
  const frames = new Map();
  const timers = new Map();
  const stats = { maxFrames: 0, maxTimers: 0, frameCallbacks: 0 };
  const motion = emitter({ matches: reduced });
  const note = () => {
    stats.maxFrames = Math.max(stats.maxFrames, frames.size);
    stats.maxTimers = Math.max(stats.maxTimers, timers.size);
  };
  const win = emitter({
    performance: { now: () => now },
    matchMedia: () => motion,
    requestAnimationFrame(fn) { frames.set(++seq, fn); note(); return seq; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(fn, delay = 0) { timers.set(++seq, { fn, at: now + Math.max(0, delay) + timerLateMs }); note(); return seq; },
    clearTimeout(id) { timers.delete(id); },
  });
  const doc = emitter({ hidden: false, hasFocus: () => true });
  function fireTimersUntil(limit) {
    for (;;) {
      let next = null;
      for (const [id, timer] of timers) if (timer.at <= limit && (!next || timer.at < next.timer.at)) next = { id, timer };
      if (!next) return;
      timers.delete(next.id);
      now = Math.max(now, next.timer.at);
      next.timer.fn();
    }
  }
  return {
    win, doc, motion, frames, timers, stats, host: {},
    get now() { return now; },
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
        stats.frameCallbacks += due.length;
        for (const fn of due) fn(now);
      }
      fireTimersUntil(end);
      now = end;
    },
    visibility(hidden) { doc.hidden = hidden; doc.emit('visibilitychange'); },
  };
}

function ownerOn(display, id, options = {}) {
  return createSceneOwner({ id, host: display.host, win: display.win, doc: display.doc, paint() {}, ...options });
}

test('every owner of a window shares one frame chain and one wake timer', () => {
  const display = virtualDisplay(60);
  const paints = { free: 0, thirty: 0, twenty: 0 };
  const owners = [
    ownerOn(display, 'free', { paint() { paints.free += 1; } }),
    ownerOn(display, 'thirty', { maxFps: 30, paint() { paints.thirty += 1; } }),
    ownerOn(display, 'twenty', { maxFps: 20, paint() { paints.twenty += 1; } }),
  ];
  for (const owner of owners) owner.start();
  display.run(2000);
  assert.equal(display.stats.maxFrames, 1, 'more than one requestAnimationFrame was pending at once');
  assert.equal(display.stats.maxTimers, 1, 'more than one wake timer was pending at once');
  // 120 display frames in 2 s: one callback per frame, never one per owner.
  assert.ok(display.stats.frameCallbacks <= 120, `frame callbacks ${display.stats.frameCallbacks}`);
  assert.ok(paints.free >= 118 && paints.free <= 120, `unbudgeted owner painted ${paints.free}`);
  assert.ok(paints.thirty >= 57 && paints.thirty <= 61, `30 fps owner painted ${paints.thirty}`);
  assert.ok(paints.twenty >= 38 && paints.twenty <= 41, `20 fps owner painted ${paints.twenty}`);
  const clock = frameClock(display.win);
  assert.equal(clock.chains, 1);
  for (const owner of owners) owner.dispose();
  assert.deepEqual([clock.pending, clock.chains, clock.timers, display.frames.size, display.timers.size], [0, 0, 0, 0, 0]);
  assert.equal(display.doc.listenerCount() + display.motion.listenerCount() + display.win.listenerCount(), 0);
});

test('frame budgets hold on a 60 Hz display even when timers fire late', () => {
  for (const budget of [60, 30, 20]) {
    const display = virtualDisplay(60, { timerLateMs: 4 });
    let paints = 0;
    const owner = ownerOn(display, 'paced', { maxFps: budget, paint() { paints += 1; } }).start();
    display.run(2000);
    owner.dispose();
    // A timer 4 ms late must not push a paint to the following display frame.
    assert.ok(paints >= budget * 2 - 2 && paints <= budget * 2 + 1, `budget ${budget}: ${paints} paints in 2 s`);
  }
  // A budget at the display rate does not use the timer at all, however late timers are.
  const display = virtualDisplay(60, { timerLateMs: 12 });
  let paints = 0;
  const owner = ownerOn(display, 'every-frame', { maxFps: 60, paint() { paints += 1; } }).start();
  display.run(2000);
  owner.dispose();
  assert.ok(paints >= 118, `budget 60 with 12 ms late timers: ${paints} paints in 2 s`);
  assert.equal(display.stats.maxTimers, 0);
});

test('a hidden tab schedules nothing; losing focus does not pause', () => {
  const display = virtualDisplay(60);
  let paints = 0;
  const free = ownerOn(display, 'free', { paint() { paints += 1; } }).start();
  const budgeted = ownerOn(display, 'budgeted', { maxFps: 24, paint() {} }).start();
  display.run(200);
  const visiblePaints = paints;
  assert.ok(visiblePaints >= 11);

  display.doc.hasFocus = () => false;
  display.win.emit('blur');
  display.run(200);
  assert.ok(paints >= visiblePaints + 11, 'blur stopped the frames');
  assert.equal(free.running, true);

  display.visibility(true);
  const clock = frameClock(display.win);
  assert.deepEqual([clock.pending, clock.chains, clock.timers, display.frames.size, display.timers.size], [0, 0, 0, 0, 0]);
  const hiddenPaints = paints;
  const hiddenCallbacks = display.stats.frameCallbacks;
  display.run(500);
  free.invalidate();
  budgeted.invalidate();
  display.run(500);
  assert.equal(paints, hiddenPaints);
  assert.equal(display.stats.frameCallbacks, hiddenCallbacks, 'a frame callback ran while hidden');
  assert.deepEqual([free.running, budgeted.running], [false, false]);

  display.visibility(false);
  display.run(200);
  assert.ok(paints >= hiddenPaints + 11, 'frames did not resume when the tab became visible');
  assert.equal(display.stats.maxFrames, 1);
  free.dispose();
  budgeted.dispose();
});

test('an owner that asks for it pauses on blur', () => {
  const display = virtualDisplay(60);
  let paints = 0;
  const owner = ownerOn(display, 'focus-bound', { pauseOnBlur: true, paint() { paints += 1; } }).start();
  display.run(100);
  display.doc.hasFocus = () => false;
  display.win.emit('blur');
  const blurred = paints;
  display.run(300);
  assert.equal(paints, blurred);
  assert.equal(frameClock(display.win).chains, 0);
  owner.dispose();
});

test('reduced motion paints one frame and keeps no chain', () => {
  const display = virtualDisplay(60, { reduced: true });
  const seen = [];
  const owner = ownerOn(display, 'still', { paint(time, reduced, scene, delta) { seen.push([reduced, delta]); } }).start();
  display.run(500);
  assert.deepEqual(seen, [[true, 0]]);
  assert.equal(frameClock(display.win).chains, 0);
  owner.invalidate();
  display.run(100);
  assert.equal(seen.length, 2);
  owner.dispose();
});

test('paint receives the clamped time since its previous paint', () => {
  const display = virtualDisplay(60);
  const deltas = [];
  let advanced = 0;
  const owner = ownerOn(display, 'delta', {
    maxFps: 30,
    scene: { advance(step) { advanced += step; } },
    paint(time, reduced, scene, delta) { deltas.push(delta); },
  }).start();
  display.run(1000);
  assert.equal(deltas[0], 0, 'the first paint has no previous paint');
  assert.ok(deltas.slice(1).every(delta => delta > 0 && delta <= MAX_FRAME_STEP_MS));
  assert.ok(Math.abs(deltas.reduce((sum, delta) => sum + delta, 0) - advanced) < 1e-6, 'paint deltas do not add up to the advanced time');
  owner.dispose();

  // A stall longer than the clamp advances the scene by the clamp only.
  let stalledStep = -1;
  const steady = ownerOn(display, 'stall', { scene: { advance(step) { stalledStep = step; } } }).start();
  display.run(100);
  const stalled = [...display.frames.values()];
  assert.equal(stalled.length, 1);
  display.frames.clear();
  stalled[0](display.now + 5000);
  assert.equal(stalledStep, MAX_FRAME_STEP_MS);
  steady.dispose();
});

// The same scene on three displays: constant velocity through the owner's
// advanced time, and a follower eased with easingAlpha from the paint delta.
function simulate(hz, maxFps, seconds = 4) {
  const display = virtualDisplay(hz);
  const state = { elapsed: 0, position: 0, follower: 0, paints: 0 };
  const owner = ownerOn(display, 'speed', {
    maxFps,
    scene: { advance(step) { state.elapsed += step; } },
    paint(time, reduced, scene, delta) {
      state.paints += 1;
      state.position += 0.12 * delta; // pixels per millisecond
      state.follower += (1000 - state.follower) * easingAlpha(delta, 900);
    },
  }).start();
  display.run(seconds * 1000);
  owner.dispose();
  return state;
}

// Paint times of one owner on a display, and the frame callbacks it took.
function pacing(hz, budget, { timerLateMs = 0, seconds = 4 } = {}) {
  const display = virtualDisplay(hz, { timerLateMs });
  const times = [];
  const owner = ownerOn(display, 'pace', { maxFps: budget, paint(time) { times.push(time); } }).start();
  display.run(seconds * 1000);
  owner.dispose();
  const gaps = times.slice(2).map((time, index) => time - times[index + 1]);
  return { gaps, fps: 1000 / gaps[gaps.length - 1], paints: times.length, callbacks: display.stats.frameCallbacks };
}

test('paints are evenly spaced on every display, exact where the budget divides the refresh rate, at most 12.5% over it and never farther from it than rounding down', () => {
  for (const hz of [30, 48, 50, 60, 72, 75, 85, 90, 100, 120, 144, 150, 165, 170, 180, 200, 240, 360]) {
    for (const budget of [60, 30, 20]) {
      const frame = 1000 / hz;
      const { gaps, fps } = pacing(hz, budget);
      const label = `${budget} budget on ${hz} Hz`;
      assert.ok(gaps.length > 20, `${label}: ${gaps.length} paints`);
      for (const gap of gaps) assert.ok(Math.abs(gap - gaps[0]) < 1e-6, `${label}: uneven spacing ${gap.toFixed(3)} ms against ${gaps[0].toFixed(3)} ms`);
      assert.ok(fps <= budget * 1.125 + 1e-6, `${label}: ${fps.toFixed(2)} paints per second`);
      const roundedDown = hz / Math.ceil(hz / budget - 1e-9);
      assert.ok(Math.abs(fps - budget) <= Math.abs(roundedDown - budget) + 1e-6, `${label}: ${fps.toFixed(2)} is farther from the budget than ${roundedDown.toFixed(2)}`);
      if (hz % budget === 0) assert.ok(Math.abs(fps - budget) < 1e-6, `${label}: ${fps.toFixed(2)} paints per second`);
      // The smallest whole number of display frames that is early by at most a ninth of a period and 0.45 of a frame.
      const period = 1000 / budget;
      assert.equal(Math.round(gaps[0] / frame), Math.ceil((period - Math.min(period * EARLY_PERIOD_PART, frame * EARLY_FRAME_PART)) / frame - 1e-9), label);
    }
  }
});

test('on the owner\'s 100 Hz display a 60 budget paints 50 times per second, a 30 budget 33.3 and a 20 budget 20, also with late timers', () => {
  for (const timerLateMs of [0, 3]) {
    const rates = [60, 30, 20].map(budget => Number(pacing(100, budget, { timerLateMs }).fps.toFixed(2)));
    assert.deepEqual(rates, [50, 33.33, 20], `timers ${timerLateMs} ms late`);
  }
  // 60 Hz is unchanged: every budget is met exactly.
  assert.deepEqual([60, 30, 20].map(budget => Number(pacing(60, budget).fps.toFixed(2))), [60, 30, 20]);
});

test('animation speed is the same at 30, 60, 100 and 144 Hz for every frame budget in use', () => {
  for (const maxFps of [0, 20, 24, 30, 60]) {
    const runs = [30, 60, 100, 144].map(hz => ({ hz, ...simulate(hz, maxFps) }));
    const reference = runs[1];
    for (const run of runs) {
      for (const key of ['elapsed', 'position', 'follower']) {
        const drift = Math.abs(run[key] - reference[key]) / reference[key];
        assert.ok(drift <= 0.05, `${key} at ${run.hz} Hz with budget ${maxFps}: ${run[key].toFixed(1)} against ${reference[key].toFixed(1)} at 60 Hz (${(drift * 100).toFixed(1)}%)`);
      }
      // Simulated time itself: 4 s minus at most the first frame and one paint period.
      assert.ok(run.elapsed > 4000 * 0.95 && run.elapsed <= 4000, `elapsed ${run.elapsed} at ${run.hz} Hz with budget ${maxFps}`);
    }
  }
});

test('easingAlpha gives one result for one time span, however it is divided', () => {
  const whole = easingAlpha(1000, 250);
  for (const steps of [30, 60, 144]) {
    let value = 0;
    for (let index = 0; index < steps; index += 1) value += (1 - value) * easingAlpha(1000 / steps, 250);
    assert.ok(Math.abs(value - whole) < 1e-9, `${steps} steps: ${value} against ${whole}`);
  }
  assert.equal(easingAlpha(0, 250), 0);
  assert.equal(easingAlpha(16, 0), 1);
});
