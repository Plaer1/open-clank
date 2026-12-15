// Streams and polling with explicit lifecycles, beside util/request.js.
//
//   Owner      `owner` (an AbortSignal or anything with `.signal`) or the
//              returned close() ends a subscription. The connection, its
//              timer and its listeners end with the last subscriber.
//   One each   A `key` names a resource. A second subscription to a live key
//              joins the first connection; it does not open another.
//   Hidden     With displayOnly, the connection is closed while the document
//              is hidden and reopened at once when it is visible again. A
//              shared connection pauses only when every subscriber is
//              displayOnly.
//   Reconnect  After a failure, or a stream that ended without delivering
//              anything, the wait is backoffDelay(failures) with the cap of
//              SUBSCRIPTION_BACKOFF. There is no attempt limit: a subscription
//              keeps trying, at most once per cap, until its owner ends it.
//   Order      Events reach every subscriber synchronously, in arrival order,
//              subscribers in the order they joined. One connection is live
//              at a time; anything a replaced connection emits is dropped.
import { BACKOFF, backoffDelay, RequestError, signalOf } from './request.js';

export const SUBSCRIPTION_BACKOFF = Object.freeze({ ...BACKOFF, capMs: 30000 });

export function createSubscriptions({
  timers = globalThis, random = Math.random, doc = globalThis.document, policy = SUBSCRIPTION_BACKOFF,
} = {}) {
  const live = new Map(); // key -> entry
  let timersPending = 0, watching = false;

  const hidden = () => doc?.visibilityState === 'hidden';
  const pausable = (entry) => [...entry.subscribers].every((subscriber) => subscriber.displayOnly);

  function onVisibility() {
    for (const entry of live.values()) {
      if (!pausable(entry)) continue;
      if (hidden()) entry.controller?.abort();
      else entry.wake?.();
    }
  }
  function watch() {
    const wanted = [...live.values()].some(pausable);
    if (wanted === watching || !doc?.addEventListener) return;
    watching = wanted;
    if (wanted) doc.addEventListener('visibilitychange', onVisibility);
    else doc.removeEventListener('visibilitychange', onVisibility);
  }

  function tell(entry, method, ...values) {
    for (const subscriber of [...entry.subscribers]) {
      try { subscriber[method]?.(...values); } catch (error) { console.error('[subscriptions]', entry.key, error); }
    }
  }
  function setStatus(entry, status, error = null) {
    entry.status = status;
    tell(entry, 'onStatus', status, error);
  }

  // Resolves after `ms`, or earlier when the entry is woken (close, visible).
  const rest = (entry, ms) => new Promise((resolve) => {
    let id = null;
    const done = () => {
      if (id !== null) { timers.clearTimeout(id); timersPending -= 1; id = null; }
      entry.wake = null;
      resolve();
    };
    entry.wake = done;
    if (ms !== Infinity) { timersPending += 1; id = timers.setTimeout(done, ms); }
  });

  async function loop(entry) {
    let failures = 0;
    while (!entry.closed) {
      if (pausable(entry) && hidden()) { setStatus(entry, 'paused'); await rest(entry, Infinity); continue; }
      const controller = entry.controller = new AbortController();
      let delivered = false;
      const emit = (value) => {
        if (entry.closed || entry.controller !== controller || controller.signal.aborted) return;
        delivered = true;
        failures = 0;
        tell(entry, 'onEvent', value);
      };
      const opened = () => { if (!entry.closed && entry.controller === controller) setStatus(entry, 'open'); };
      try {
        setStatus(entry, 'connecting');
        await entry.connect({ signal: controller.signal, emit, opened });
        if (controller.signal.aborted && !entry.closed) continue; // paused, not ended
        if (!delivered) failures += 1;
      } catch (error) {
        if (entry.closed) break;
        if (controller.signal.aborted) continue; // paused, not failed
        failures += 1;
        setStatus(entry, 'disconnected', error);
      }
      controller.abort();
      if (entry.closed) break;
      // A stream that ended after delivering reconnects after the first backoff step.
      await rest(entry, failures ? backoffDelay(failures, random, entry.policy) : entry.restMs || backoffDelay(1, random, entry.policy));
    }
  }

  function subscribe({ key, owner = null, connect, onEvent = null, onStatus = null, displayOnly = false, restMs = 0, policy: own = policy }) {
    if (typeof key !== 'string' || !key || typeof connect !== 'function') throw new TypeError('A subscription needs a key and connect()');
    const outer = signalOf(owner);
    const subscriber = { onEvent, onStatus, displayOnly };
    if (outer?.aborted) return Object.freeze({ close() {} });
    let entry = live.get(key);
    if (entry) {
      entry.subscribers.add(subscriber);
      // A late subscriber learns the state it joined.
      if (entry.status) { try { onStatus?.(entry.status, null); } catch (error) { console.error('[subscriptions]', key, error); } }
      if (!pausable(entry) && entry.status === 'paused') entry.wake?.();
    } else {
      entry = { key, connect, restMs, policy: own, subscribers: new Set([subscriber]), controller: null, wake: null, closed: false, status: '' };
      live.set(key, entry);
      void loop(entry);
    }
    watch();
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      outer?.removeEventListener('abort', close);
      entry.subscribers.delete(subscriber);
      if (!entry.subscribers.size) {
        entry.closed = true;
        if (live.get(key) === entry) live.delete(key);
        entry.controller?.abort();
        entry.wake?.();
      }
      watch();
    };
    outer?.addEventListener('abort', close, { once: true });
    return Object.freeze({ close });
  }

  return Object.freeze({
    // connect({ signal, emit, opened }) resolves when the stream ends and
    // rejects when it fails; it must stop when `signal` aborts.
    stream: subscribe,
    // read(signal) is awaited, its value delivered, then the next read
    // starts intervalMs later: reads never overlap.
    poll: ({ read, onValue, intervalMs, displayOnly = true, ...rest }) => subscribe({
      ...rest, displayOnly, onEvent: onValue, restMs: intervalMs,
      policy: { ...policy, capMs: Math.max(policy.capMs, intervalMs) },
      connect: async ({ signal, emit, opened }) => { const value = await read(signal); opened(); emit(value); },
    }),
    // Live counts for lifecycle tests: all return to zero when idle.
    stats: () => ({ subscriptions: live.size, timers: timersPending, visibilityListeners: watching ? 1 : 0 }),
  });
}

// connect() for a server-sent event stream. The browser's own fixed-delay
// reconnect is switched off (the source is closed on its first error) so the
// bounded backoff above is the only reconnect.
export function eventSourceConnect(url, { events = ['message'], factory = (target) => new EventSource(target, { withCredentials: true }) } = {}) {
  return ({ signal, emit, opened }) => new Promise((resolve, reject) => {
    const source = factory(url);
    const stop = () => { source.close(); reject(new RequestError('aborted', 'The operation was aborted.', { url })); };
    signal.addEventListener('abort', stop, { once: true });
    source.onopen = opened;
    for (const type of events) source.addEventListener(type, (event) => emit({ type, data: event.data, lastEventId: event.lastEventId }));
    source.onerror = () => {
      signal.removeEventListener('abort', stop);
      source.close();
      reject(new RequestError('network', 'The event stream disconnected.', { url }));
    };
  });
}

export const subscriptions = createSubscriptions();
