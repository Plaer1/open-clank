// node --test tests/data_request.mjs
// The request layer's guarantees (static/js/util/request.js), each stated as
// a property or a scripted race. Every case fails when its guarantee is
// removed from request.js; the note lists the edit used to show that.
import assert from 'node:assert/strict';
import test from 'node:test';
import { forAll, randomSource } from './perf/property.mjs';
import { fakeTimers, heldTimers, fakeFetch, reply, UNREADABLE, tick, never, later, countedSignal } from './data_fakes.mjs';
import {
  BACKOFF, RETRY_STATUS, backoffDelay, RequestError, isAborted, createScope, createRequestClient,
  confirmSessionOrRedirect, optimistic,
} from '../static/js/util/request.js';

const ceiling = (retry, policy) => Math.min(policy.capMs, policy.baseMs * policy.factor ** (retry - 1));
const client = (script, extra = {}) => {
  const timers = extra.timers || fakeTimers(), fetch = fakeFetch(script);
  return { timers, fetch, ...createRequestClient({ fetch, timers, random: extra.random || (() => 0.5), ...extra }) };
};
const settle = promise => promise.then(value => ({ value }), error => ({ error }));

test('backoff: every delay is inside [ceiling/2, ceiling], never above the cap, and the ceiling never falls', () => {
  forAll({ seed: 11, runs: 400, generate: random => ({
    baseMs: random.int(1, 2000), factor: random.float(1, 4), capMs: random.int(1, 60000), retry: random.int(1, 40), roll: random.next(),
  }), accept: value => value.baseMs >= 1 && value.factor >= 1 && value.capMs >= 1 && value.retry >= 1 && value.roll >= 0 && value.roll < 1 },
  ({ baseMs, factor, capMs, retry, roll }) => {
    const policy = { baseMs, factor, capMs };
    const delay = backoffDelay(retry, () => roll, policy), top = ceiling(retry, policy);
    assert.ok(delay >= top / 2 && delay <= top, `delay ${delay} outside [${top / 2}, ${top}]`);
    assert.ok(delay <= capMs, `delay ${delay} above the cap ${capMs}`);
    assert.ok(ceiling(retry + 1, policy) >= top, 'the ceiling fell with a later retry');
  });
  // Jitter spans the whole half-open range, it is not a constant.
  assert.equal(backoffDelay(3, () => 0, BACKOFF), 500);
  assert.ok(backoffDelay(3, () => 0.999999, BACKOFF) > 999);
});

test('reads retry on the listed failures, at most BACKOFF.attempts fetches, with the stated delays', async () => {
  for (const failure of ['network', ...RETRY_STATUS]) {
    const random = randomSource(7 + (Number(failure) || 0));
    const c = client(() => { if (failure === 'network') throw new TypeError('fetch failed'); return reply(failure, { detail: 'busy' }); }, { random: random.next });
    const { error } = await settle(c.request('/api/thing'));
    assert.equal(c.fetch.calls.length, BACKOFF.attempts, `${failure}: fetch count`);
    assert.equal(error.attempts, BACKOFF.attempts);
    assert.equal(c.timers.delays.length, BACKOFF.attempts - 1);
    c.timers.delays.forEach((delay, index) => {
      const top = ceiling(index + 1, BACKOFF);
      assert.ok(delay >= top / 2 && delay <= top, `${failure}: retry ${index + 1} waited ${delay}`);
    });
    assert.deepEqual(c.stats(), { pending: 0, waiting: 0, lanes: 0, latest: 0 });
  }
  // A failure that retrying cannot mend is not retried.
  for (const status of [400, 403, 404, 409, 500]) {
    const c = client(() => reply(status, {}));
    await settle(c.request('/api/thing'));
    assert.equal(c.fetch.calls.length, 1, `HTTP ${status} was retried`);
  }
  // A read that recovers returns the value and stops retrying.
  const c = client(call => (call.index < 2 ? reply(503) : reply(200, { ok: 1 })));
  assert.deepEqual(await c.request('/api/thing'), { ok: 1 });
  assert.equal(c.fetch.calls.length, 3);
});

test('a write is never retried, whatever fails and whatever the caller passes', async () => {
  const failures = [() => { throw new TypeError('fetch failed'); }, () => reply(503), () => reply(429, {}, { 'retry-after': '0' }), () => reply(408), () => reply(502), () => reply(504)];
  await Promise.all(Array.from({ length: 60 }, async (_, run) => {
    const random = randomSource(run + 1);
    const method = random.pick(['POST', 'PUT', 'PATCH', 'DELETE']);
    const c = client(random.pick(failures));
    const { error } = await settle(c.request(`/api/thing/${run}`, { method, body: { n: run }, retry: true }));
    assert.ok(error instanceof RequestError);
    assert.equal(c.fetch.calls.length, 1, `${method} was sent ${c.fetch.calls.length} times`);
    assert.equal(c.timers.delays.length, 0, `${method} scheduled a retry wait`);
  }));
});

test('Retry-After is honoured up to the cap and ends the retries above it', async () => {
  const waits = client(call => (call.index === 0 ? reply(429, {}, { 'retry-after': '2' }) : reply(200, { ok: 1 })));
  await waits.request('/api/thing');
  assert.equal(waits.timers.delays[0], 2000);
  const tooLong = client(() => reply(503, {}, { 'retry-after': String(BACKOFF.retryAfterCapMs / 1000 + 1) }));
  const { error } = await settle(tooLong.request('/api/thing'));
  assert.equal(tooLong.fetch.calls.length, 1);
  assert.equal(error.retryAfterMs, BACKOFF.retryAfterCapMs + 1000);
});

test('an abort during a backoff wait ends the request: no further fetch, nothing left behind', async () => {
  const timers = heldTimers();
  const c = client(() => reply(503), { timers });
  const scope = createScope();
  const outcome = settle(c.request('/api/thing', { owner: scope }));
  await tick();
  assert.equal(c.fetch.calls.length, 1);
  assert.equal(timers.live, 1, 'the retry wait is pending');
  scope.dispose();
  const { error } = await outcome;
  assert.equal(error.kind, 'aborted');
  assert.equal(error.name, 'AbortError');
  await tick();
  assert.equal(c.fetch.calls.length, 1);
  assert.equal(timers.live, 0);
  assert.deepEqual(c.stats(), { pending: 0, waiting: 0, lanes: 0, latest: 0 });
});

test('identical reads in flight share one fetch; writes and different reads do not', async () => {
  const c = client(call => later(reply(200, { url: call.url, n: call.index }), 2));
  const answers = await Promise.all([c.request('/api/a'), c.request('/api/a'), c.request('/api/a'), c.request('/api/b'), c.request('/api/a', { headers: { 'X-Scope': 'other' } })]);
  assert.equal(c.fetch.calls.length, 3, 'three distinct reads');
  assert.deepEqual(answers.slice(0, 3).map(answer => answer.n), [0, 0, 0]);
  await c.request('/api/a');
  assert.equal(c.fetch.calls.length, 4, 'a finished read is not a cache');
  const w = client(() => later(reply(200, {}), 2));
  await Promise.all([w.request('/api/a', { method: 'POST', body: { n: 1 } }), w.request('/api/a', { method: 'POST', body: { n: 1 } })]);
  assert.equal(w.fetch.calls.length, 2, 'two POSTs are two operations');
});

test('a shared fetch is aborted only when its last caller aborts', async () => {
  const c = client(() => never());
  const first = createScope(), second = createScope();
  const a = settle(c.request('/api/a', { owner: first })), b = settle(c.request('/api/a', { owner: second }));
  await tick();
  first.dispose();
  assert.equal((await a).error.kind, 'aborted');
  assert.equal(c.fetch.calls[0].aborted, false, 'the other caller still waits on it');
  second.dispose();
  assert.equal((await b).error.kind, 'aborted');
  await tick();
  assert.equal(c.fetch.calls[0].aborted, true);
  assert.deepEqual(c.stats(), { pending: 0, waiting: 0, lanes: 0, latest: 0 });
  // An owner that is already gone starts nothing.
  await settle(c.request('/api/a', { owner: first }));
  assert.equal(c.fetch.calls.length, 1);
});

test('every failure is a RequestError with its kind', async () => {
  const kind = async (script, options) => (await settle(client(script, { timers: fakeTimers() }).request('/api/x', { retry: false, ...options }))).error;
  const network = await kind(() => { throw new TypeError('fetch failed'); });
  assert.deepEqual([network.kind, network.name, network.url, network.method], ['network', 'RequestError', '/api/x', 'GET']);
  assert.equal((await kind(() => never(), { timeoutMs: 50 })).kind, 'timeout');
  const http = await kind(() => reply(409, { detail: { message: 'Already changed' } }), { method: 'PUT', body: {} });
  assert.deepEqual([http.kind, http.status, http.message, http.payload.detail.message], ['http', 409, 'Already changed', 'Already changed']);
  assert.equal((await kind(() => reply(500, UNREADABLE))).message, 'Request failed (HTTP 500)');
  assert.equal((await kind(() => reply(200, UNREADABLE))).kind, 'parse');
  const scope = createScope(); scope.dispose();
  const gone = await kind(() => reply(200), { owner: scope });
  assert.ok(isAborted(gone) && gone.kind === 'aborted' && gone.name === 'AbortError');
  const offline = (await settle(client(() => { throw new TypeError('x'); }, { online: () => false }).request('/api/x', { retry: false }))).error;
  assert.equal(offline.offline, true);
  assert.equal(network.offline, false);
});

test('latest(): an older answer never replaces a newer one, in any arrival order (A to B to A included)', async () => {
  await Promise.all(Array.from({ length: 40 }, async (_, run) => {
    const random = randomSource(100 + run);
    const accounts = run === 0 ? ['A', 'B', 'A'] : random.array(random.int(2, 6), r => r.pick(['A', 'B', 'C']));
    const delays = accounts.map(() => random.int(1, 6));
    const c = client(call => later(reply(200, { account: call.url.slice(-1), serial: call.index }), delays[call.index]));
    const applied = [];
    const outcomes = accounts.map(account => settle(c.latest('theme', signal => c.request(`/api/prefs/theme?account=${account}`, { signal }))
      .then(value => { applied.push(value); return value; })));
    const results = await Promise.all(outcomes);
    const last = accounts.length - 1;
    assert.deepEqual(applied, [{ account: accounts[last], serial: applied[0]?.serial }], `applied ${JSON.stringify(applied)} for ${accounts} with delays ${delays}`);
    assert.equal(applied[0].serial, c.fetch.calls.length - 1, 'the applied answer is the newest fetch, not an earlier one for the same account');
    results.slice(0, last).forEach(result => assert.equal(result.error?.kind, 'aborted'));
    await tick(8);
    assert.deepEqual(c.stats(), { pending: 0, waiting: 0, lanes: 0, latest: 0 });
  }));
});

test('writes to one resource reach the server in call order, one at a time; a failed write does not stop the next', async () => {
  await Promise.all(Array.from({ length: 30 }, async (_, run) => {
    const random = randomSource(500 + run);
    const count = random.int(2, 7), delays = Array.from({ length: count }, () => random.int(0, 5)), fails = Array.from({ length: count }, () => random.next() < 0.3);
    let active = 0, overlap = false;
    const c = client(async call => {
      active += 1; overlap ||= active > 1;
      await tick(delays[call.index]);
      active -= 1;
      return fails[call.index] ? reply(500) : reply(200, { n: JSON.parse(call.init.body).n });
    });
    const results = await Promise.all(Array.from({ length: count }, (_, n) => settle(c.request('/api/doc/7', { method: 'PUT', body: { n } }))));
    assert.deepEqual(c.fetch.calls.map(call => JSON.parse(call.init.body).n), Array.from({ length: count }, (_, n) => n), 'sent out of call order');
    assert.equal(overlap, false, 'two writes to one resource were in flight together');
    results.forEach((result, n) => assert.equal(Boolean(result.error), fails[n]));
    assert.deepEqual(c.stats(), { pending: 0, waiting: 0, lanes: 0, latest: 0 });
  }));
  // POST has no resource of its own: without `resource` two POSTs run together, with it they queue.
  let active = 0, peak = 0;
  const c = client(async () => { active += 1; peak = Math.max(peak, active); await tick(2); active -= 1; return reply(200, {}); });
  await Promise.all([c.request('/api/act', { method: 'POST', body: {} }), c.request('/api/act', { method: 'POST', body: {} })]);
  assert.equal(peak, 2);
  peak = 0;
  await Promise.all([c.request('/api/act', { method: 'POST', body: {}, resource: 'chat:1' }), c.request('/api/other', { method: 'POST', body: {}, resource: 'chat:1' })]);
  assert.equal(peak, 1);
});

test('Stop wins: preempt aborts the send in flight and the queued sends, then runs, and only its answer is delivered', async () => {
  const c = client(call => (call.url.endsWith('/stop') ? later(reply(200, { state: 'stopped' }), 1) : never()));
  const shown = [];
  const lane = c.lane('chat:42');
  const send = n => settle(lane.submit(signal => c.request('/api/chat/42/send', { method: 'POST', body: { n }, signal })).then(answer => { shown.push(answer); return answer; }));
  const sends = [send(1), send(2), send(3)];
  await tick();
  assert.equal(c.fetch.calls.length, 1, 'only the first send is in flight');
  const stop = lane.preempt(signal => c.request('/api/chat/42/stop', { method: 'POST', body: {}, signal })).then(answer => { shown.push(answer); return answer; });
  assert.deepEqual(await stop, { state: 'stopped' });
  for (const result of await Promise.all(sends)) assert.equal(result.error?.kind, 'aborted');
  assert.equal(c.fetch.calls[0].aborted, true, 'the send in flight was not aborted');
  assert.deepEqual(c.fetch.calls.map(call => call.url), ['/api/chat/42/send', '/api/chat/42/stop'], 'a queued send was still sent');
  assert.deepEqual(shown, [{ state: 'stopped' }]);
  assert.deepEqual(c.stats(), { pending: 0, waiting: 0, lanes: 0, latest: 0 });
});

test('a 401 is handled in one place, once per response', async () => {
  const seen = [];
  const c = client(() => later(reply(401, { detail: 'Not authenticated' })), { onUnauthorized: (url, response) => seen.push([url, response.status]) });
  const results = await Promise.all([settle(c.request('/api/a')), settle(c.request('/api/a')), settle(c.request('/api/b', { auth: 'local' }))]);
  assert.deepEqual(results.map(result => result.error.status), [401, 401, 401]);
  assert.deepEqual(seen, [['/api/a', 401]]);
  // The shell leaves only when the server confirms the session is gone, with one status lookup.
  const location = { href: '/' }, lookups = [];
  const status = authenticated => async url => { lookups.push(url); return reply(200, { authenticated }); };
  const first = reply(401), second = reply(401);
  await Promise.all([
    confirmSessionOrRedirect('/api/a', first, { fetch: status(false), location }),
    confirmSessionOrRedirect('/api/b', second, { fetch: status(false), location }),
    confirmSessionOrRedirect('/api/a', first, { fetch: status(false), location }),
  ]);
  assert.deepEqual(lookups, ['/api/auth/status']);
  assert.equal(location.href, '/login');
  const stays = { href: '/' };
  await confirmSessionOrRedirect('/api/a', reply(401), { fetch: status(true), location: stays });
  assert.equal(stays.href, '/');
  for (const exempt of ['/api/auth/login', '/api/model-shares/list']) assert.equal(confirmSessionOrRedirect(exempt, reply(401), { fetch: status(false), location: stays }), null);
  assert.equal(stays.href, '/');
});

test('optimistic(): the server answer becomes the state; a failure rolls back and tells the user once', async () => {
  let state = { starred: false, revision: 1 };
  const notices = [];
  const toggle = send => optimistic({
    apply: () => { const before = state; state = { ...state, starred: true }; return () => { state = before; }; },
    send, reconcile: answer => { state = answer; }, notify: text => notices.push(text), message: 'Star was not saved.',
  });
  const pending = toggle(() => later({ starred: true, revision: 2 }, 2));
  assert.equal(state.starred, true, 'the change is visible before the server answers');
  await pending;
  assert.deepEqual(state, { starred: true, revision: 2 });
  state = { starred: false, revision: 1 };
  const failed = await settle(toggle(() => later(0, 1).then(() => { throw new RequestError('http', 'Disk is full', { status: 507 }); })));
  assert.equal(failed.error.status, 507);
  assert.deepEqual(state, { starred: false, revision: 1 }, 'not rolled back');
  assert.deepEqual(notices, ['Star was not saved. Disk is full']);
  const gone = await settle(toggle(() => Promise.reject(new RequestError('aborted', 'x'))));
  assert.ok(isAborted(gone.error));
  assert.deepEqual(state, { starred: false, revision: 1 });
  assert.equal(notices.length, 1, 'an abort is not announced');
});

test('50 open-and-close cycles of an owner leave no request, wait, queue, timer or listener behind', async () => {
  const timers = fakeTimers();
  const c = client(call => (call.url.includes('slow') ? never() : call.url.includes('flaky') ? reply(503) : later(reply(200, {}), 1)), { timers });
  const shell = countedSignal(); // an owner that outlives every cycle
  for (let cycle = 0; cycle < 50; cycle++) {
    const view = createScope(shell.signal);
    const work = [
      c.request('/api/slow', { owner: view }), c.request('/api/slow', { owner: view }), c.request('/api/flaky', { owner: view }),
      c.request('/api/doc/1', { method: 'PUT', body: { cycle }, owner: view }), c.request('/api/slow-write', { method: 'PUT', body: {}, owner: view }),
      c.request('/api/slow-write', { method: 'PUT', body: {}, owner: view }),
      c.latest('list', signal => c.request('/api/slow?list', { signal }), view),
      c.request('/api/quick', { owner: shell.signal }),
    ].map(settle);
    await tick(2);
    view.dispose();
    const results = await Promise.all(work);
    assert.equal(results.filter(result => result.error?.kind === 'aborted').length, 6, `cycle ${cycle}`);
  }
  await tick(4);
  assert.deepEqual(c.stats(), { pending: 0, waiting: 0, lanes: 0, latest: 0 });
  assert.equal(timers.live, 0, 'a timer outlived its owner');
  assert.equal(shell.live, 0, 'listeners accumulated on the long-lived owner');
  assert.equal(c.fetch.calls.filter(call => call.url.includes('slow') && !call.aborted).length, 0, 'a fetch outlived its owner');
});
