// Renderer-level timing: scenes that integrate motion from the frame clock's
// delta reach the same state after the same time on 30, 60, 75, 100 and 144 Hz
// displays, and no frame budget is one a 60 Hz display cannot hold.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSceneOwner } from '../static/js/graphics/scene-owner.js';
import { BACKGROUNDS } from '../static/js/graphics/backgrounds/registry.js';
import { buildClankerDriftScene, clankerDriftFrame, clankerDriftState } from '../static/js/graphics/backgrounds/drift.js';
import { create as createStarfield } from '../static/js/graphics/backgrounds/clanker-starfield.js';
import { createGraphicsScene } from '../static/js/graphics/scene-state.js';
import { backgroundEffectCache } from '../static/js/graphics/background-canvas.js';
import { setBackgroundEffectControlValues } from '../static/js/graphics/backgrounds/controls.js';

// The paint deltas a scene owner hands out on a display of `hz` for `seconds`.
function paintDeltas(hz, maxFps, seconds) {
  let now = 0, seq = 0;
  const frames = new Map(), timers = new Map(), deltas = [];
  const win = {
    performance: { now: () => now }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame(fn) { frames.set(++seq, fn); return seq; }, cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(fn, delay = 0) { timers.set(++seq, { fn, at: now + Math.max(0, delay) }); return seq; }, clearTimeout(id) { timers.delete(id); },
    addEventListener() {}, removeEventListener() {},
  };
  const doc = { hidden: false, hasFocus: () => true, addEventListener() {}, removeEventListener() {} };
  const owner = createSceneOwner({ id: 'timing', host: {}, win, doc, maxFps, paint(time, reduced, scene, delta) { deltas.push(delta); } }).start();
  for (let frame = 1; frame * 1000 / hz <= seconds * 1000 + 1e-6; frame += 1) {
    const at = frame * 1000 / hz;
    for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (timer.at <= at) { timers.delete(id); now = Math.max(now, timer.at); timer.fn(); }
    now = at;
    const due = [...frames.values()];
    frames.clear();
    for (const fn of due) fn(now);
  }
  owner.dispose();
  return deltas;
}

const DISPLAYS = [30, 60, 75, 100, 144];
const within = (value, reference, label) => {
  const drift = Math.abs(value - reference) / Math.abs(reference);
  assert.ok(drift <= 0.05, `${label}: ${value.toFixed(3)} against ${reference.toFixed(3)} (${(drift * 100).toFixed(1)}%)`);
};

test('every frame budget is one a 60 Hz display can hold exactly', () => {
  // A budget that does not divide 60 is quantized down by whole display frames:
  // 24 fps became 20 fps on a 60 Hz screen.
  for (const entry of BACKGROUNDS.filter(background => background.create)) {
    assert.equal(60 % entry.frameBudget, 0, `${entry.id} frame budget ${entry.frameBudget}`);
    const paints = paintDeltas(60, entry.frameBudget, 4).length;
    assert.ok(Math.abs(paints / 4 - entry.frameBudget) <= 1, `${entry.id}: ${paints / 4} paints per second for a budget of ${entry.frameBudget}`);
  }
});

test('drift rotation and smoothing reach the same state on every display', () => {
  const controls = { driftSpeed: 1, driftSpeedVariation: .2, sizeVariation: 1, intensityVariation: 1, middleIntensity: 1,
    totalQuantity: 1, glowLikelihood: .11, rotationLikelihood: 1, rotationSpeed: 1, rotationSpeedVariation: .3 };
  const run = (hz, maxFps) => {
    const scene = buildClankerDriftScene({ width: 1280, height: 720, size: 1, safeBounds: { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720, inset: 0 } });
    const shard = scene.shards[0];
    let time = 0, state;
    for (const delta of paintDeltas(hz, maxFps, 6)) {
      time += delta;
      const frame = clankerDriftFrame(delta);
      state = clankerDriftState(shard, 0, time, 1, controls, frame.lerp, frame.elapsed);
    }
    return { angle: shard.angle, lag: Math.hypot(state.x - shard.x, state.y - shard.y), time };
  };
  for (const maxFps of [20, 30]) {
    const reference = run(60, maxFps);
    assert.ok(Math.abs(reference.angle) > 1, 'the shard did not rotate');
    for (const hz of DISPLAYS) {
      const result = run(hz, maxFps);
      within(result.time, reference.time, `time at ${hz} Hz, budget ${maxFps}`);
      within(result.angle, reference.angle, `rotation at ${hz} Hz, budget ${maxFps}`);
    }
  }
});

test('starfield travel follows the frame delta and the Speed control', () => {
  const pattern = 'clanker-starfield';
  const renderer = createStarfield({ id: pattern });
  // Style normally read from the page; seeded so draw() runs without a document.
  backgroundEffectCache.set(pattern, { light: false, colors: ['#fff'] });
  const travelled = (hz, speed) => {
    setBackgroundEffectControlValues({ [pattern]: { speed } });
    const scene = renderer.build();
    let seconds = 0;
    scene.render = (ctx, width, height, value) => { seconds = value; };
    for (const delta of paintDeltas(hz, 30, 5)) {
      renderer.draw(null, { scene, width: 1280, height: 720, delta, intensity: 1, size: 1, colors: ['#fff'] });
    }
    return seconds;
  };
  const reference = travelled(60, 1);
  assert.ok(reference > 4.7 && reference <= 5, `5 s at speed 1 travelled ${reference}`);
  for (const hz of DISPLAYS) within(travelled(hz, 1), reference, `starfield travel at ${hz} Hz`);
  within(travelled(60, 2), reference * 2, 'Speed 2x');
  assert.equal(travelled(60, 0), 0, 'Speed 0 holds the field');
  backgroundEffectCache.delete(pattern);
  setBackgroundEffectControlValues({});
});

test('graphics scene phase follows the owner step without a second clamp', () => {
  // Code rain reads scene.phase. A 34 ms clamp here slowed it on 75 and 100 Hz displays.
  const phase = hz => {
    const scene = createGraphicsScene({ id: `phase-${hz}` });
    let now = 0, seq = 0;
    const frames = new Map(), timers = new Map();
    const win = { performance: { now: () => now }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      requestAnimationFrame(fn) { frames.set(++seq, fn); return seq; }, cancelAnimationFrame(id) { frames.delete(id); },
      setTimeout(fn, delay = 0) { timers.set(++seq, { fn, at: now + Math.max(0, delay) }); return seq; }, clearTimeout(id) { timers.delete(id); },
      addEventListener() {}, removeEventListener() {} };
    const doc = { hidden: false, hasFocus: () => true, addEventListener() {}, removeEventListener() {} };
    const owner = createSceneOwner({ id: 'phase', host: {}, win, doc, maxFps: 30, scene, paint() {} }).start();
    for (let frame = 1; frame * 1000 / hz <= 4000 + 1e-6; frame += 1) {
      const at = frame * 1000 / hz;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (timer.at <= at) { timers.delete(id); now = Math.max(now, timer.at); timer.fn(); }
      now = at;
      const due = [...frames.values()];
      frames.clear();
      for (const fn of due) fn(now);
    }
    const value = scene.snapshot().phase;
    owner.dispose();
    return value;
  };
  const reference = phase(60);
  assert.ok(reference > 3800, `phase after 4 s at 60 Hz: ${reference}`);
  for (const hz of [...DISPLAYS, 100, 165]) within(phase(hz), reference, `scene phase at ${hz} Hz`);
});

test('Starfield angles work at the saved pole and point tips fit their streak', async () => {
  const { createStarfieldRenderer } = await import('../static/js/graphics/starfield.js');
  const render = createStarfieldRenderer();
  const baseline = Object.fromEntries(BACKGROUNDS.find(entry => entry.id === 'clanker-starfield').controls.map(control => [control.key, control.default]));
  assert.deepEqual([baseline.projection, baseline.direction, baseline.flightTilt, baseline.heading, baseline.density, baseline.thickness],
    ['parallel', 'inward', 90, 0, 2, 1.05]);
  const draw = overrides => {
    const heads = [];
    let frontWidth = 0, diameter = 0;
    const ctx = {
      save() {}, restore() {}, translate() {}, beginPath() {}, moveTo() {}, lineTo() {}, fill() {},
      stroke() { frontWidth = Math.max(frontWidth, this.lineWidth); },
      arc(x, y, radius) { heads.push([x, y]); diameter = Math.max(diameter, radius * 2); },
    };
    render(ctx, 1280, 720, 2.5, { ...baseline, intensity: .2, size: 1.8, ...overrides });
    assert.ok(diameter <= frontWidth);
    return heads;
  };
  const original = draw({});
  for (const angle of [1, 7]) {
    assert.notDeepEqual(draw({ heading: angle }), original);
    assert.notDeepEqual(draw({ flightTilt: 90 - angle }), original);
  }
  assert.ok(draw({ density: .1 }).length < original.length);
  assert.ok(draw({ density: 6 }).length > original.length * 2);
  draw({ light: true, thickness: 3 });
  draw({ thickness: .25 });
});
