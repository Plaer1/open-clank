// The one request layer. Every guarantee below is enforced here, not by callers.
//
//   Owner       Every call may carry `owner`: an AbortSignal or anything with a
//               `.signal` (createScope()). When the owner ends, its requests,
//               queued writes and backoff waits end with kind 'aborted'.
//   Errors      Always a RequestError; branch on `.kind`:
//               'network' (with .offline: the browser reported no connection) |
//               'timeout' | 'http' (with .status, .payload) |
//               'aborted' (name is 'AbortError') | 'parse'.
//   Reads       GET and HEAD. Identical reads in flight share one fetch (the
//               fetch is aborted only when every caller has aborted). A read
//               that timed out is retried too, so the longest wait is
//               attempts x timeoutMs plus the backoff waits. Retried
//               with bounded backoff (BACKOFF) on network failure, timeout and
//               HTTP 408, 429, 502, 503, 504; Retry-After is honoured up to
//               BACKOFF.retryAfterCapMs and ends the retries above it. Reads
//               may resolve out of order: use latest() where an older answer
//               must not replace a newer one.
//   Writes      Every other method. Never retried, never shared. PUT, PATCH and
//               DELETE to one URL, and any write that names a `resource`, run
//               one at a time in call order (a failed write does not stop the
//               ones after it).
//   Commands    lane(resource).preempt(fn) aborts every write of that resource
//               that is in flight or queued, then runs fn. That is the Stop
//               rule: a Stop issued after a send always reaches the server
//               last, and the aborted send never delivers an answer.
//   401         Handled once, in confirmSessionOrRedirect.
import { errorPayloadMessage } from './httpError.js';
import { capability } from '../platform.js';

// Delay before retry n (1 is the first) is uniform in [c/2, c) with
// c = min(capMs, baseMs * factor^(n-1)); at most `attempts` fetches in all.
export const BACKOFF = Object.freeze({ baseMs: 250, factor: 2, capMs: 8000, attempts: 4, retryAfterCapMs: 30000 });
export const RETRY_STATUS = Object.freeze([408, 429, 502, 503, 504]);

export function backoffDelay(retry, random = Math.random, policy = BACKOFF) {
  const ceiling = Math.min(policy.capMs, policy.baseMs * policy.factor ** (Math.max(1, retry) - 1));
  return ceiling / 2 + random() * ceiling / 2;
}

export class RequestError extends Error {
  constructor(kind, message, fields = {}) {
    super(message);
    this.name = kind === 'aborted' ? 'AbortError' : 'RequestError';
    this.kind = kind;
    Object.assign(this, { status: 0, url: '', method: 'GET', payload: null, retryAfterMs: null, attempts: 1, offline: false }, fields);
  }
}

export const isAborted = (error) => error?.kind === 'aborted' || error?.name === 'AbortError';
const aborted = (fields) => new RequestError('aborted', 'The operation was aborted.', fields);

export function signalOf(owner) {
  if (!owner) return null;
  return typeof owner.aborted === 'boolean' ? owner : owner.signal || null;
}

// An explicit owner for views that have no AbortController of their own.
export function createScope(parent = null) {
  const controller = new AbortController();
  const outer = signalOf(parent);
  if (outer?.aborted) controller.abort();
  else outer?.addEventListener('abort', () => controller.abort(), { once: true, signal: controller.signal });
  const { signal } = controller;
  return Object.freeze({
    signal,
    get disposed() { return signal.aborted; },
    onDispose(callback) {
      if (signal.aborted) callback();
      else signal.addEventListener('abort', () => callback(), { once: true });
    },
    dispose() { controller.abort(); },
  });
}

function retryAfterMs(response, now) {
  const raw = response?.headers?.get?.('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - now()) : null;
}

// Authentication loss, the single place. A 401 on its own is a panel-level
// answer; the shell leaves only when the server confirms the session is gone.
let sessionCheck = null;
const handledResponses = new WeakSet();
export function confirmSessionOrRedirect(url, response, { fetch = globalThis.fetch, location = globalThis.location } = {}) {
  const target = String(url);
  if (!location || typeof fetch !== 'function' || target.includes('/api/auth/') || target.includes('/api/model-shares')) return null;
  if (response && typeof response === 'object') {
    if (handledResponses.has(response)) return null;
    handledResponses.add(response);
  }
  sessionCheck ||= Promise.resolve()
    .then(() => fetch.call(globalThis, '/api/auth/status', { credentials: 'same-origin', cache: 'no-store' }))
    .then((status) => (status.ok ? status.json() : null))
    .catch(() => null)
    .finally(() => { sessionCheck = null; });
  return sessionCheck.then((auth) => { if (!auth || auth.authenticated !== true) location.href = '/login'; });
}

const isJsonBody = (body) => body !== null && typeof body === 'object'
  && (Array.isArray(body) || Object.getPrototypeOf(body) === Object.prototype || Object.getPrototypeOf(body) === null);

export function createRequestClient({
  fetch: fetchImpl = null,
  timers = globalThis,
  random = Math.random,
  now = Date.now,
  policy = BACKOFF,
  online = () => capability('online').available,
  // An injected fetch is a test double or a special transport: it gets no
  // session handling unless the caller passes one.
  onUnauthorized = fetchImpl ? null : confirmSessionOrRedirect,
} = {}) {
  const inFlight = new Map();   // dedupe key -> shared entry
  const lanes = new Map();      // resource -> { tail, size, controllers }
  const latestRuns = new Map(); // key -> AbortController of the newest run
  let pending = 0, waiting = 0;

  const doFetch = (url, init) => (fetchImpl || globalThis.fetch).call(globalThis, url, init);

  const sleep = (ms, signal) => new Promise((resolve, reject) => {
    waiting += 1;
    const stop = () => { timers.clearTimeout(id); waiting -= 1; reject(aborted()); };
    const id = timers.setTimeout(() => { signal.removeEventListener('abort', stop); waiting -= 1; resolve(); }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });

  async function attempt(url, init, options, signal) {
    const where = { url, method: init.method };
    if (signal.aborted) throw aborted(where);
    const timeout = new AbortController();
    let timedOut = false;
    const timer = options.timeoutMs > 0
      ? timers.setTimeout(() => { timedOut = true; timeout.abort(); }, options.timeoutMs)
      : null;
    const failure = (cause, kind, text) => (signal.aborted ? aborted(where)
      : timedOut ? new RequestError('timeout', `Request timed out after ${options.timeoutMs} ms`, where)
        : new RequestError(kind, cause?.message || text, { ...where, cause }));
    try {
      let response;
      try {
        response = await doFetch(url, { ...init, signal: timer === null ? signal : AbortSignal.any([signal, timeout.signal]) });
      } catch (cause) {
        const error = failure(cause, 'network', 'Network request failed');
        if (error.kind === 'network') error.offline = !online();
        throw error;
      }
      if (!response.ok) {
        let payload = null;
        try { payload = await response.json(); } catch { /* the status still describes the failure */ }
        if (signal.aborted) throw aborted(where);
        if (response.status === 401 && options.auth !== 'local') onUnauthorized?.(url, response);
        throw new RequestError('http', errorPayloadMessage(payload) || `Request failed (HTTP ${response.status})`,
          { ...where, status: response.status, payload, retryAfterMs: retryAfterMs(response, now) });
      }
      if (options.parse === 'response') return response;
      if (options.parse === 'none' || response.status === 204) return null;
      try {
        return options.parse === 'text' ? await response.text() : await response.json();
      } catch (cause) {
        throw failure(cause, 'parse', 'Response could not be read');
      }
    } finally {
      if (timer !== null) timers.clearTimeout(timer);
    }
  }

  const retryable = (error) => error.kind === 'network' || error.kind === 'timeout'
    || (error.kind === 'http' && RETRY_STATUS.includes(error.status));

  async function run(url, init, options, signal) {
    for (let count = 1; ; count += 1) {
      try {
        return await attempt(url, init, options, signal);
      } catch (error) {
        error.attempts = count;
        if (!options.retry || count >= policy.attempts || !retryable(error)) throw error;
        let delay = backoffDelay(count, random, policy);
        if (error.retryAfterMs !== null) {
          if (error.retryAfterMs > policy.retryAfterCapMs) throw error;
          delay = Math.max(delay, error.retryAfterMs);
        }
        await sleep(delay, signal);
      }
    }
  }

  // One caller's view of a shared fetch. The fetch itself is aborted only
  // when the last caller leaves.
  function subscribe(entry, signal) {
    entry.subscribers += 1;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (callback) => (value) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        entry.subscribers -= 1;
        callback(value);
      };
      const onAbort = () => {
        if (!entry.finished && entry.subscribers <= 1) entry.controller.abort();
        finish(reject)(aborted());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(finish(resolve), finish(reject));
    });
  }

  const NEVER = new AbortController().signal;

  function share(key, start, signal) {
    if (signal?.aborted) return Promise.reject(aborted());
    // A request nobody can join needs no subscriber count: the caller's own
    // signal is the fetch's signal.
    if (key === null) {
      pending += 1;
      return start(signal || NEVER).finally(() => { pending -= 1; });
    }
    let entry = inFlight.get(key);
    if (!entry) {
      const controller = new AbortController();
      entry = { controller, subscribers: 0, finished: false, promise: null };
      pending += 1;
      entry.promise = start(controller.signal).finally(() => {
        entry.finished = true;
        pending -= 1;
        if (inFlight.get(key) === entry) inFlight.delete(key);
      });
      inFlight.set(key, entry);
    }
    return subscribe(entry, signal);
  }

  function lane(resource) {
    let entry = lanes.get(resource);
    const submit = (work, owner = null) => {
      if (!entry || lanes.get(resource) !== entry) {
        entry = lanes.get(resource) || { tail: Promise.resolve(), size: 0, controllers: new Set() };
        lanes.set(resource, entry);
      }
      const mine = entry, controller = new AbortController(), outer = signalOf(owner);
      if (outer?.aborted) return Promise.reject(aborted());
      const leave = () => controller.abort();
      outer?.addEventListener('abort', leave, { once: true });
      mine.controllers.add(controller);
      mine.size += 1;
      const result = mine.tail.then(() => {
        if (controller.signal.aborted) throw aborted();
        return work(controller.signal);
      });
      const done = () => {
        outer?.removeEventListener('abort', leave);
        mine.controllers.delete(controller);
        mine.size -= 1;
        if (mine.size === 0 && lanes.get(resource) === mine) lanes.delete(resource);
      };
      mine.tail = result.then(done, done);
      return result;
    };
    return {
      submit,
      preempt(work, owner = null) {
        for (const controller of lanes.get(resource)?.controllers || []) controller.abort();
        return submit(work, owner);
      },
    };
  }

  // Newest call for `key` wins: an older call still in flight is aborted and
  // rejects with kind 'aborted', so its answer can never be applied late.
  function latest(key, work, owner = null) {
    const outer = signalOf(owner);
    if (outer?.aborted) return Promise.reject(aborted());
    latestRuns.get(key)?.abort();
    const controller = new AbortController();
    const leave = () => controller.abort();
    outer?.addEventListener('abort', leave, { once: true });
    latestRuns.set(key, controller);
    return Promise.resolve().then(() => work(controller.signal)).then(
      (value) => { if (controller.signal.aborted) throw aborted(); return value; },
      (error) => { throw controller.signal.aborted ? aborted() : error; },
    ).finally(() => {
      outer?.removeEventListener('abort', leave);
      if (latestRuns.get(key) === controller) latestRuns.delete(key);
    });
  }

  function request(url, {
    method = 'GET', headers = null, body, parse = 'json', owner = null, signal = null,
    timeoutMs = 0, retry = true, dedupe = true, resource = null, credentials = 'same-origin', cache = null, auth = null,
  } = {}) {
    const verb = String(method || 'GET').toUpperCase();
    const read = verb === 'GET' || verb === 'HEAD';
    const json = isJsonBody(body);
    const allHeaders = { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(headers || {}) };
    const init = {
      method: verb, credentials,
      ...(cache ? { cache } : {}),
      ...(Object.keys(allHeaders).length ? { headers: allHeaders } : {}),
      ...(body === undefined || body === null ? {} : { body: json ? JSON.stringify(body) : body }),
    };
    const options = { parse, timeoutMs, retry: read && retry !== false, auth };
    const outer = signalOf(owner || signal);
    // A raw Response hands its body to the caller, so it is never shared.
    // `dedupe` may name the shared read itself (a string) instead of true.
    const key = !read || dedupe === false || parse === 'response' ? null
      : typeof dedupe === 'string' ? dedupe : `${verb} ${url} ${parse} ${cache || ''} ${JSON.stringify(allHeaders)}`;
    const go = (scope) => share(key, (shared) => run(url, init, options, shared), scope);
    const queue = read ? null : resource || (verb === 'POST' ? null : url);
    return queue ? lane(queue).submit(go, outer) : go(outer);
  }

  return Object.freeze({
    request, latest, lane,
    serial: (resource, work, owner = null) => lane(resource).submit(work, owner),
    // Live counts for lifecycle tests: all four return to zero when idle.
    stats: () => ({ pending, waiting, lanes: lanes.size, latest: latestRuns.size }),
  });
}

export const requestClient = createRequestClient();
export const request = requestClient.request;

// Optimistic update: show the change at once, send it, then let the server's
// answer be the state. `apply` makes the local change and returns its undo.
// On failure the undo runs and `notify` tells the user (not after an abort:
// the owner that would show the notice is gone). The error is rethrown.
export async function optimistic({
  apply, send, reconcile = null, message = 'The change was not saved.',
  notify = (text) => globalThis.uiModule?.showToast?.(text),
}) {
  const undo = apply();
  try {
    const answer = await send();
    reconcile?.(answer);
    return answer;
  } catch (error) {
    undo?.();
    if (!isAborted(error)) notify(error?.message ? `${message} ${error.message}` : message, error);
    throw error;
  }
}
