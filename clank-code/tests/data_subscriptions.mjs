// node --test tests/data_subscriptions.mjs
// Stream and polling lifecycles (static/js/util/subscriptions.js) and the
// shared text stream that runs on them. Each case fails when its guarantee
// is removed; the note lists the edit used to show that.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomSource } from './perf/property.mjs';
import { fakeTimers, heldTimers, fakeDocument, tick } from './data_fakes.mjs';
import { createSubscriptions, eventSourceConnect, SUBSCRIPTION_BACKOFF } from '../static/js/util/subscriptions.js';
import { createScope } from '../static/js/util/request.js';
import { openSharedTextStream } from '../static/js/sharedTextStream.js';

// A connect() the test drives: every call is recorded with its emit/end/fail.
function manualConnect() {
  const connections = [];
  const connect = ({ signal, emit, opened }) => new Promise((resolve, reject) => {
    const connection = { emit, opened, end: resolve, fail: reject, aborted: false };
    signal.addEventListener('abort', () => { connection.aborted = true; reject(new DOMException('aborted', 'AbortError')); }, { once: true });
    connections.push(connection);
  });
  return { connect, connections, get open() { return connections.filter(connection => !connection.aborted).length; } };
}
const setup = (timers = fakeTimers()) => {
  const doc = fakeDocument();
  return { doc, timers, subs: createSubscriptions({ timers, doc, random: () => 0.5 }) };
};
const idle = { subscriptions: 0, timers: 0, visibilityListeners: 0 };

test('one connection per key; events reach every subscriber in arrival order; the connection ends with the last subscriber', async () => {
  const { subs } = setup(), source = manualConnect(), seen = [];
  const first = subs.stream({ key: 'doc:1', connect: source.connect, onEvent: value => seen.push(['first', value]) });
  const second = subs.stream({ key: 'doc:1', connect: source.connect, onEvent: value => seen.push(['second', value]) });
  const other = subs.stream({ key: 'doc:2', connect: source.connect, onEvent: value => seen.push(['other', value]) });
  await tick();
  assert.equal(source.connections.length, 2, 'two keys, two connections');
  for (const value of [1, 2, 3]) source.connections[0].emit(value);
  assert.deepEqual(seen, [['first', 1], ['second', 1], ['first', 2], ['second', 2], ['first', 3], ['second', 3]]);
  first.close();
  assert.equal(source.connections[0].aborted, false, 'the second subscriber still needs it');
  source.connections[0].emit(4);
  assert.deepEqual(seen.at(-1), ['second', 4]);
  second.close(); second.close();
  assert.equal(source.connections[0].aborted, true);
  source.connections[0].emit(5);
  assert.equal(seen.length, 7, 'a closed subscription delivered');
  other.close();
  await tick();
  assert.deepEqual(subs.stats(), idle);
});

test('a display-only subscription is closed while the document is hidden and reopened when it shows', async () => {
  const { subs, doc, timers } = setup(), source = manualConnect(), statuses = [];
  const view = createScope();
  subs.stream({ key: 'feed', owner: view, connect: source.connect, displayOnly: true, onStatus: status => statuses.push(status) });
  await tick();
  assert.equal(source.open, 1);
  doc.show('hidden');
  await tick();
  assert.equal(source.open, 0, 'still connected while hidden');
  assert.equal(timers.live, 0, 'a reconnect was scheduled while hidden');
  assert.equal(statuses.at(-1), 'paused');
  doc.show('visible');
  await tick();
  assert.equal(source.open, 1, 'not reopened when visible again');
  assert.equal(timers.delays.length, 0, 'the reopen waited for a backoff delay');
  // A subscriber that needs the data while hidden keeps the shared connection up.
  const worker = subs.stream({ key: 'feed', connect: source.connect, displayOnly: false });
  doc.show('hidden');
  await tick();
  assert.equal(source.open, 1);
  worker.close();
  view.dispose();
  await tick();
  assert.deepEqual(subs.stats(), idle);
  assert.equal(doc.listenerCount, 0);
});

test('reconnect waits follow the bounded backoff: inside [ceiling/2, ceiling], never above the cap, reset by a delivery', async () => {
  const timers = fakeTimers(), doc = fakeDocument(), random = randomSource(3);
  const subs = createSubscriptions({ timers, doc, random: random.next });
  const source = manualConnect();
  const subscription = subs.stream({ key: 'feed', connect: source.connect });
  const ceiling = retry => Math.min(SUBSCRIPTION_BACKOFF.capMs, SUBSCRIPTION_BACKOFF.baseMs * SUBSCRIPTION_BACKOFF.factor ** (retry - 1));
  for (let failure = 1; failure <= 14; failure++) {
    await tick();
    source.connections.at(-1).fail(new Error('down'));
    await tick();
    const delay = timers.delays.at(-1), top = ceiling(failure);
    assert.equal(timers.delays.length, failure, 'one wait per failure');
    assert.ok(delay >= top / 2 && delay <= top && delay <= SUBSCRIPTION_BACKOFF.capMs, `failure ${failure} waited ${delay}, ceiling ${top}`);
  }
  await tick();
  source.connections.at(-1).emit('hello');
  source.connections.at(-1).fail(new Error('down again'));
  await tick();
  assert.ok(timers.delays.at(-1) <= ceiling(1), `after a delivery the wait starts over, got ${timers.delays.at(-1)}`);
  subscription.close();
  await tick();
  assert.deepEqual(subs.stats(), idle);
});

test('what a replaced connection emits is dropped', async () => {
  const { subs } = setup(), source = manualConnect(), seen = [];
  const subscription = subs.stream({ key: 'feed', connect: source.connect, onEvent: value => seen.push(value) });
  await tick();
  const old = source.connections[0];
  old.emit('a');
  old.fail(new Error('down'));
  await tick(6);
  assert.equal(source.connections.length, 2);
  old.emit('late from the old connection');
  source.connections[1].emit('b');
  assert.deepEqual(seen, ['a', 'b']);
  subscription.close();
});

test('poll: reads never overlap, wait the interval after each answer, stop while hidden and with the owner', async () => {
  const timers = heldTimers(), doc = fakeDocument();
  const subs = createSubscriptions({ timers, doc, random: () => 0.5 });
  let active = 0, peak = 0, reads = 0;
  const releases = [];
  const read = () => new Promise(resolve => { active += 1; peak = Math.max(peak, active); reads += 1; releases.push(() => { active -= 1; resolve(reads); }); });
  const values = [], view = createScope();
  subs.poll({ key: 'status', owner: view, read, intervalMs: 5000, onValue: value => values.push(value) });
  subs.poll({ key: 'status', owner: view, read, intervalMs: 5000, onValue: () => {} });
  await tick();
  assert.equal(reads, 1, 'two polls of one key read twice');
  assert.equal(timers.live, 0, 'the next read was scheduled before this one answered');
  releases.shift()();
  await tick();
  assert.deepEqual(values, [1]);
  assert.deepEqual(timers.delays, [5000]);
  timers.fire();
  await tick();
  assert.equal(reads, 2);
  releases.shift()();
  await tick();
  doc.show('hidden');
  timers.fire();
  await tick();
  assert.equal(reads, 2, 'read while hidden');
  doc.show('visible');
  await tick();
  assert.equal(reads, 3, 'did not read at once when visible again');
  assert.equal(peak, 1);
  releases.shift()();
  await tick();
  assert.deepEqual(values, [1, 2, 3]);
  assert.equal(timers.live, 1, 'resting until the next read');
  view.dispose();
  assert.equal(timers.live, 0, 'the rest timer outlived its owner');
  // An answer that arrives after the owner ended is not delivered.
  const late = createScope();
  subs.poll({ key: 'status', owner: late, read, intervalMs: 5000, onValue: value => values.push(value) });
  await tick();
  late.dispose();
  releases.shift()();
  await tick();
  assert.deepEqual(values, [1, 2, 3], 'delivered after its owner ended');
  assert.deepEqual(subs.stats(), idle);
  assert.equal(timers.live, 0);
  assert.equal(doc.listenerCount, 0);
});

test('50 open-and-close cycles leave no subscription, timer or listener behind', async () => {
  const { subs, doc, timers } = setup(), source = manualConnect();
  for (let cycle = 0; cycle < 50; cycle++) {
    const view = createScope();
    subs.stream({ key: 'feed', owner: view, connect: source.connect, displayOnly: true });
    subs.stream({ key: 'feed', owner: view, connect: source.connect, displayOnly: true });
    subs.poll({ key: 'status', owner: view, read: async () => cycle, intervalMs: 1000, onValue: () => {} });
    subs.stream({ key: 'failing', owner: view, connect: async () => { throw new Error('down'); } });
    await tick();
    if (cycle % 3 === 0) { doc.show('hidden'); await tick(); doc.show('visible'); }
    view.dispose();
    await tick();
    assert.deepEqual(subs.stats(), idle, `cycle ${cycle}`);
    assert.equal(timers.live, 0, `cycle ${cycle}: a timer outlived its owner`);
    assert.equal(doc.listenerCount, 0, `cycle ${cycle}: a visibility listener outlived its owner`);
  }
  assert.equal(source.open, 0, 'a connection outlived its owner');
});

class FakeEventSource {
  static all = [];
  constructor(url) { this.url = url; this.closed = false; this.listeners = new Map(); FakeEventSource.all.push(this); }
  addEventListener(type, callback) { this.listeners.set(type, callback); }
  close() { this.closed = true; }
  send(type, data) { this.listeners.get(type)?.({ data: JSON.stringify(data), lastEventId: '' }); }
}

test('eventSourceConnect closes the source on error and on abort, so the browser never reconnects on its own', async () => {
  FakeEventSource.all = [];
  const connect = eventSourceConnect('/events', { events: ['invalidate'], factory: url => new FakeEventSource(url) });
  const controller = new AbortController(), seen = [];
  const ended = connect({ signal: controller.signal, emit: value => seen.push(value.type), opened() {} }).catch(error => error.kind);
  FakeEventSource.all[0].send('invalidate', {});
  FakeEventSource.all[0].onerror();
  assert.equal(await ended, 'network');
  assert.equal(FakeEventSource.all[0].closed, true);
  const second = connect({ signal: controller.signal, emit() {}, opened() {} }).catch(error => error.kind);
  controller.abort();
  assert.equal(await second, 'aborted');
  assert.equal(FakeEventSource.all[1].closed, true);
  assert.deepEqual(seen, ['invalidate']);
});

test('shared text stream: re-reads on open and on every hint, reconnects after a disconnect, closes its source', async () => {
  FakeEventSource.all = [];
  const { subs, timers } = setup();
  const statuses = [], snapshots = [];
  let version = 0, currentWindow = true;
  const stream = openSharedTextStream({
    publicationID: 'a'.repeat(32), isCurrent: () => currentWindow, readCurrent: async () => `text v${++version}`,
    onSnapshot: value => snapshots.push(value), onStatus: status => statuses.push(status),
    eventSourceFactory: url => new FakeEventSource(url), subscriptions: subs,
  });
  const second = openSharedTextStream({
    publicationID: 'a'.repeat(32), isCurrent: () => true, readCurrent: async () => 'other window', onSnapshot() {},
    eventSourceFactory: url => new FakeEventSource(url), subscriptions: subs,
  });
  await tick();
  assert.equal(FakeEventSource.all.length, 1, 'two windows on one publication opened two event sources');
  assert.match(FakeEventSource.all[0].url, /publication_id=a{32}$/);
  FakeEventSource.all[0].onopen();
  await tick();
  assert.deepEqual(snapshots, ['text v1']);
  FakeEventSource.all[0].send('invalidate', { version: 1, kind: 'invalidate' });
  await tick();
  assert.deepEqual(snapshots, ['text v1', 'text v2']);
  FakeEventSource.all[0].onerror();
  await tick(6);
  assert.equal(statuses.includes('disconnected'), true);
  assert.equal(FakeEventSource.all.length, 2, 'no reconnect after the disconnect');
  assert.equal(timers.delays.length, 1);
  FakeEventSource.all[1].onopen();
  await tick();
  assert.deepEqual(snapshots, ['text v1', 'text v2', 'text v3'], 'the reopen did not re-read');
  second.close();
  assert.equal(FakeEventSource.all[1].closed, false);
  currentWindow = false; // the window that showed it is gone
  FakeEventSource.all[1].send('gap', { version: 1, kind: 'gap' });
  await tick();
  assert.equal(FakeEventSource.all[1].closed, true, 'the source outlived its window');
  assert.equal(snapshots.length, 3);
  assert.deepEqual(subs.stats(), idle);
  stream.close();
});
