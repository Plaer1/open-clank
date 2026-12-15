// copal/disposer.js: the one owner of what an Orb view starts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createDisposer } from '../static/js/copal/disposer.js';
import { frameClock } from '../static/js/graphics/scene-owner.js';

// A broken disposer leaves an interval running; unref lets that run fail instead of hang.
const nativeInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => nativeInterval(...args).unref();

function target() {
  const live = new Set();
  return { live,
    addEventListener(type, handler) { live.add(`${type}:${handlerId(handler)}`); },
    removeEventListener(type, handler) { live.delete(`${type}:${handlerId(handler)}`); } };
}
const ids = new WeakMap(); let nextId = 0;
const handlerId = handler => ids.get(handler) || (ids.set(handler, ++nextId), nextId);
function fakeWindow() {
  const frames = new Map(); let id = 0;
  return { frames, performance:{ now:() => 0 },
    requestAnimationFrame(run) { frames.set(++id, run); return id; }, cancelAnimationFrame(frame) { frames.delete(frame); },
    setTimeout:(...args) => setTimeout(...args), clearTimeout:value => clearTimeout(value) };
}

test('dispose stops listeners, observers, timers, frames, controllers and children, once', async () => {
  const scope = createDisposer(), events = target(), win = fakeWindow();
  let disconnected = 0, fired = 0, cleanups = 0;
  scope.listen(events, 'resize', () => {});
  scope.listen(events, 'keydown', () => {});
  scope.observe({ disconnect() { disconnected += 1; } });
  scope.timeout(() => { fired += 1; }, 5);
  scope.interval(() => { fired += 1; }, 5);
  scope.frame(() => { fired += 1; }, 0, win);
  const controller = scope.abortController();
  const child = scope.child();
  child.add(() => { cleanups += 1; });
  scope.add(() => { cleanups += 1; });
  assert.equal(events.live.size, 2);
  assert.equal(frameClock(win).pending, 1);

  scope.dispose();
  scope.dispose();
  await delay(30);
  assert.equal(events.live.size, 0, 'listeners stayed bound');
  assert.equal(disconnected, 1, 'observer was not disconnected exactly once');
  assert.equal(fired, 0, 'a timer, interval or frame callback ran after disposal');
  assert.equal(frameClock(win).pending, 0, 'the frame ticket stayed queued');
  assert.equal(win.frames.size, 0, 'the frame request stayed armed');
  assert.equal(controller.signal.aborted, true);
  assert.equal(child.disposed, true);
  assert.equal(cleanups, 2, 'a cleanup ran twice or not at all');
  assert.equal(scope.size, 0);
});

test('cleanups run newest first and one failure does not stop the rest', () => {
  const scope = createDisposer(), order = [], error = console.error;
  console.error = () => {};
  try {
    scope.add(() => order.push('first'));
    scope.add(() => { throw new Error('cleanup failed on purpose'); });
    scope.add(() => order.push('last'));
    scope.dispose();
  } finally { console.error = error; }
  assert.deepEqual(order, ['last', 'first']);
});

test('nothing starts after disposal, and a late cleanup runs at once', async () => {
  const scope = createDisposer(), events = target(), win = fakeWindow();
  scope.dispose();
  let fired = 0, late = 0;
  scope.listen(events, 'resize', () => {});
  scope.timeout(() => { fired += 1; }, 1);
  scope.interval(() => { fired += 1; }, 1);
  scope.frame(() => { fired += 1; }, 0, win);
  scope.add(() => { late += 1; });
  assert.equal(scope.abortController().signal.aborted, true);
  assert.equal(scope.child().disposed, true);
  await delay(15);
  assert.equal(events.live.size, 0);
  assert.equal(fired, 0);
  assert.equal(win.frames.size, 0);
  assert.equal(late, 1);
});

test('a fired timeout, a fired frame, an early release and a disposed child leave the owner empty', async () => {
  const scope = createDisposer(), events = target(), win = fakeWindow();
  let fired = 0;
  scope.timeout(() => { fired += 1; }, 1);
  scope.frame(() => { fired += 1; }, 0, win);
  const release = scope.listen(events, 'resize', () => {});
  const child = scope.child();
  await delay(15);
  for (const run of [...win.frames.values()]) run(16);
  release(); release();
  child.dispose();
  assert.equal(fired, 2);
  assert.equal(events.live.size, 0);
  assert.equal(scope.size, 0, 'finished work is still held by the owner');
});
