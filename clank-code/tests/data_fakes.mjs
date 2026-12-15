// Deterministic doubles for the data-plumbing tests: timers that record the
// delay they were asked for and fire on the next turn of the event loop, a scripted fetch,
// and a document whose visibility the test flips.
export function fakeTimers() {
  const live = new Map(), delays = [];
  let next = 1;
  return {
    delays,
    get live() { return live.size; },
    setTimeout(callback, ms) {
      const id = next++;
      delays.push(ms);
      live.set(id, setImmediate(() => { live.delete(id); callback(); }));
      return id;
    },
    clearTimeout(id) { clearImmediate(live.get(id)); live.delete(id); },
  };
}

// Timers that never fire on their own: the test decides when.
export function heldTimers() {
  const live = new Map(), delays = [];
  let next = 1;
  return {
    delays,
    get live() { return live.size; },
    setTimeout(callback, ms) { const id = next++; delays.push(ms); live.set(id, callback); return id; },
    clearTimeout(id) { live.delete(id); },
    fire() { const [id, callback] = live.entries().next().value || []; if (id) { live.delete(id); callback(); } return Boolean(id); },
  };
}

export const tick = (times = 3) => new Promise(resolve => {
  const step = left => (left ? setImmediate(() => step(left - 1)) : resolve());
  step(times);
});

export const UNREADABLE = Symbol('unreadable body');
export function reply(status = 200, body = {}, headers = {}) {
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get: name => headers[name.toLowerCase()] ?? null },
    async json() { if (body === UNREADABLE) throw new SyntaxError('Unexpected end of JSON input'); return body; },
    async text() { return typeof body === 'string' ? body : JSON.stringify(body); },
  };
}

// script(call) returns a Response-like value, throws, or returns a promise.
// A pending call rejects with an AbortError when its signal aborts.
export function fakeFetch(script) {
  const calls = [];
  const fetch = (url, init = {}) => {
    const call = { url, init, index: calls.length, aborted: false };
    calls.push(call);
    return new Promise((resolve, reject) => {
      const abort = () => { call.aborted = true; reject(new DOMException('The operation was aborted.', 'AbortError')); };
      if (init.signal?.aborted) return abort();
      init.signal?.addEventListener('abort', abort, { once: true });
      Promise.resolve().then(() => script(call)).then(resolve, reject);
    });
  };
  fetch.calls = calls;
  return fetch;
}

export const never = () => new Promise(() => {});
export const later = (value, turns = 1) => tick(turns).then(() => value);

export function fakeDocument() {
  const listeners = new Set();
  return {
    visibilityState: 'visible',
    get listenerCount() { return listeners.size; },
    addEventListener(type, callback) { if (type === 'visibilitychange') listeners.add(callback); },
    removeEventListener(type, callback) { listeners.delete(callback); },
    show(state) { this.visibilityState = state; for (const callback of [...listeners]) callback(); },
  };
}

// Counts listeners left on a signal: add minus remove minus fired-once.
export function countedSignal(controller = new AbortController()) {
  const { signal } = controller;
  let live = 0;
  const add = signal.addEventListener.bind(signal), remove = signal.removeEventListener.bind(signal);
  const wrapped = new Map();
  signal.addEventListener = (type, callback, options) => {
    live += 1;
    const once = (...values) => { if (wrapped.delete(callback)) live -= 1; callback(...values); };
    wrapped.set(callback, once);
    // A listener registered with { signal } leaves when that signal aborts.
    options?.signal?.addEventListener('abort', () => { if (wrapped.delete(callback)) live -= 1; }, { once: true });
    add(type, once, options);
  };
  signal.removeEventListener = (type, callback) => {
    const once = wrapped.get(callback);
    if (once) { wrapped.delete(callback); live -= 1; remove(type, once); }
  };
  return { controller, signal, get live() { return live; } };
}
