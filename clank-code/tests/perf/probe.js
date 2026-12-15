// Measurement probe. Inlined as the first script of a perf page, before any
// application code, by tests/perf/harness.mjs. It wraps scheduling, listener,
// observer and canvas entry points to count what is live, and records frame
// timing. It adds no timer, frame callback or event listener of its own; its
// one PerformanceObserver (long tasks) uses the unwrapped constructor.
// Overhead is measured by tests/perf/run.mjs --scenario probe-overhead.
(() => {
  'use strict';
  const config = window.__perfProbeConfig || {};
  // passive: install nothing. Used only by overhead.mjs as the comparison run.
  if (config.passive) { window.__perf = { config }; return; }
  const now = () => performance.now();

  // Optional call-site table (config.sites). Costs one stack capture per call.
  const sites = config.sites ? { raf: new Map(), interval: new Map(), timeout: new Map(), listener: new Map(), canvas: new Map() } : null;
  const noteSite = kind => {
    const line = (new Error().stack.split('\n')[3] || '').trim().replace(/^at /, '').replace(location.origin, '');
    sites[kind].set(line, (sites[kind].get(line) || 0) + 1);
  };

  // Seeded Math.random (mulberry32) so scenes start from the same state.
  if (Number.isInteger(config.seed)) {
    let s = config.seed >>> 0;
    Math.random = () => {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---- window counters (cleared by reset) ---------------------------------
  let w;
  const reset = () => {
    w = { t0: now(), rafCalls: 0, rafRequests: 0, intervalFires: 0, timeoutFires: 0, timeoutsSet: 0,
      draws: 0, frames: [], callsPerFrame: [], drawFrames: [], listenerAdds: 0, listenerRemoves: 0,
      longTasks: 0, longTaskMs: 0, longTaskMaxMs: 0 };
  };
  reset();
  let frameStamp = -1;
  let drawStamp = -1;
  const ranWithDraws = (before, stamp) => {
    if (w.draws !== before && stamp !== drawStamp) { drawStamp = stamp; w.drawFrames.push(stamp); }
  };

  // ---- requestAnimationFrame ----------------------------------------------
  const raf = window.requestAnimationFrame;
  const caf = window.cancelAnimationFrame;
  const pendingRaf = new Set();
  window.requestAnimationFrame = function (callback) {
    if (typeof callback !== 'function') return raf.call(window, callback);
    w.rafRequests++;
    if (sites) noteSite('raf');
    const id = raf.call(window, function (time) {
      pendingRaf.delete(id);
      w.rafCalls++;
      if (time !== frameStamp) { frameStamp = time; w.frames.push(time); w.callsPerFrame.push(1); }
      else w.callsPerFrame[w.callsPerFrame.length - 1]++;
      const before = w.draws;
      try { return callback.call(this, time); } finally { ranWithDraws(before, time); }
    });
    pendingRaf.add(id);
    return id;
  };
  window.cancelAnimationFrame = function (id) { pendingRaf.delete(id); return caf.call(window, id); };

  // ---- timers --------------------------------------------------------------
  const nativeSetInterval = window.setInterval;
  const nativeSetTimeout = window.setTimeout;
  const nativeClearInterval = window.clearInterval;
  const nativeClearTimeout = window.clearTimeout;
  const liveIntervals = new Map();
  const pendingTimeouts = new Set();
  window.setInterval = function (handler, delay, ...args) {
    if (typeof handler !== 'function') return nativeSetInterval.call(window, handler, delay, ...args);
    if (sites) noteSite('interval');
    const id = nativeSetInterval.call(window, function () {
      w.intervalFires++;
      const before = w.draws;
      try { return handler.apply(this, arguments); } finally { if (w.draws !== before) ranWithDraws(before, now()); }
    }, delay, ...args);
    liveIntervals.set(id, Number(delay) || 0);
    return id;
  };
  window.setTimeout = function (handler, delay, ...args) {
    if (typeof handler !== 'function') return nativeSetTimeout.call(window, handler, delay, ...args);
    w.timeoutsSet++;
    if (sites) noteSite('timeout');
    const id = nativeSetTimeout.call(window, function () {
      pendingTimeouts.delete(id);
      w.timeoutFires++;
      const before = w.draws;
      try { return handler.apply(this, arguments); } finally { if (w.draws !== before) ranWithDraws(before, now()); }
    }, delay, ...args);
    pendingTimeouts.add(id);
    return id;
  };
  // The two clear functions share one id space in browsers.
  const forget = id => { liveIntervals.delete(id); pendingTimeouts.delete(id); };
  window.clearInterval = function (id) { forget(id); return nativeClearInterval.call(window, id); };
  window.clearTimeout = function (id) { forget(id); return nativeClearTimeout.call(window, id); };

  // ---- event listeners -----------------------------------------------------
  // Tracked count: distinct (target, type, capture, listener) added and not
  // explicitly removed. Listeners that remove themselves (once, signal) stay
  // counted; they are reported separately. The engine's own live count comes
  // from CDP Performance.getMetrics (JSEventListeners) in harness.mjs.
  const nativeAdd = EventTarget.prototype.addEventListener;
  const nativeRemove = EventTarget.prototype.removeEventListener;
  const listenerSets = new WeakMap();
  const listenerTypes = new Map();
  const listeners = { tracked: 0, onceAdds: 0, signalAdds: 0 };
  const listenerKey = (type, options) => `${type}|${options === true || (options && options.capture) ? 1 : 0}`;
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (listener && (typeof listener === 'function' || typeof listener === 'object')) {
      let byKey = listenerSets.get(this);
      if (!byKey) listenerSets.set(this, byKey = new Map());
      const key = listenerKey(type, options);
      let set = byKey.get(key);
      if (!set) byKey.set(key, set = new WeakSet());
      if (!set.has(listener)) {
        set.add(listener);
        w.listenerAdds++;
        listeners.tracked++;
        listenerTypes.set(type, (listenerTypes.get(type) || 0) + 1);
        if (options && options.once) listeners.onceAdds++;
        if (options && options.signal) listeners.signalAdds++;
        if (sites) noteSite('listener');
      }
    }
    return nativeAdd.call(this, type, listener, options);
  };
  EventTarget.prototype.removeEventListener = function (type, listener, options) {
    const set = listener && listenerSets.get(this)?.get(listenerKey(type, options));
    if (set && set.has(listener)) {
      set.delete(listener);
      w.listenerRemoves++;
      listeners.tracked--;
      listenerTypes.set(type, listenerTypes.get(type) - 1);
    }
    return nativeRemove.call(this, type, listener, options);
  };

  // ---- observers -----------------------------------------------------------
  // live = instances with at least one active observation. Targets are held
  // weakly so the probe never keeps a removed node alive.
  const NativePerformanceObserver = window.PerformanceObserver;
  const observers = {};
  for (const name of ['ResizeObserver', 'MutationObserver', 'IntersectionObserver', 'PerformanceObserver']) {
    const Native = window[name];
    if (typeof Native !== 'function') continue;
    const stat = observers[name] = { created: 0, live: 0 };
    const states = new WeakMap();
    const Wrapped = { [name]: class extends Native {
      constructor(...args) { super(...args); stat.created++; states.set(this, { targets: new WeakSet(), count: 0 }); }
      observe(target, ...rest) {
        const result = super.observe(target, ...rest);
        const state = states.get(this);
        if (name === 'PerformanceObserver') { if (!state.count) { state.count = 1; stat.live++; } }
        else if (target && !state.targets.has(target)) { state.targets.add(target); if (!state.count++) stat.live++; }
        return result;
      }
      disconnect() {
        const state = states.get(this);
        if (state.count) { state.count = 0; state.targets = new WeakSet(); stat.live--; }
        return super.disconnect();
      }
    } }[name];
    if (typeof Native.prototype.unobserve === 'function') {
      Wrapped.prototype.unobserve = function (target) {
        const state = states.get(this);
        if (target && state.targets.has(target)) { state.targets.delete(target); if (!--state.count) stat.live--; }
        return Native.prototype.unobserve.call(this, target);
      };
    }
    window[name] = Wrapped;
  }

  // ---- canvases and draw calls --------------------------------------------
  const canvasRefs = [];
  const canvasSeen = new WeakSet();
  let canvasesCreated = 0;
  const wrapGetContext = Canvas => {
    if (typeof Canvas !== 'function') return;
    const nativeGetContext = Canvas.prototype.getContext;
    Canvas.prototype.getContext = function (type, ...rest) {
      const context = nativeGetContext.call(this, type, ...rest);
      if (context && !canvasSeen.has(this)) {
        canvasSeen.add(this);
        canvasesCreated++;
        canvasRefs.push({ ref: new WeakRef(this), type: String(type) });
        if (sites) noteSite('canvas');
      }
      return context;
    };
  };
  wrapGetContext(window.HTMLCanvasElement);
  wrapGetContext(window.OffscreenCanvas);
  if (config.countDraws !== false) {
    const count = (Context, names) => {
      if (typeof Context !== 'function') return;
      for (const name of names) {
        const native = Context.prototype[name];
        if (typeof native !== 'function') continue;
        Context.prototype[name] = function (...args) { w.draws++; return native.apply(this, args); };
      }
    };
    const draw2d = ['fillRect', 'strokeRect', 'clearRect', 'fill', 'stroke', 'drawImage', 'fillText', 'strokeText', 'putImageData'];
    const drawGl = ['clear', 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'];
    count(window.CanvasRenderingContext2D, draw2d);
    count(window.OffscreenCanvasRenderingContext2D, draw2d);
    count(window.WebGLRenderingContext, drawGl);
    count(window.WebGL2RenderingContext, drawGl);
  }

  // ---- long tasks ----------------------------------------------------------
  try {
    new NativePerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        w.longTasks++;
        w.longTaskMs += entry.duration;
        if (entry.duration > w.longTaskMaxMs) w.longTaskMaxMs = entry.duration;
      }
    }).observe({ entryTypes: ['longtask'] });
  } catch (_) { /* long task entries unavailable: counts stay 0 and harness.mjs says so */ }

  // ---- reports -------------------------------------------------------------
  const round = (value, digits = 2) => Number(value.toFixed(digits));
  const intervals = stamps => {
    const out = [];
    for (let i = 1; i < stamps.length; i++) out.push(stamps[i] - stamps[i - 1]);
    return out.sort((a, b) => a - b);
  };
  const percentile = (sorted, p) => sorted.length ? round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]) : null;
  const timing = (stamps, seconds) => {
    const sorted = intervals(stamps);
    return { perSecond: round(stamps.length / seconds), p50Ms: percentile(sorted, 0.5), p95Ms: percentile(sorted, 0.95),
      p99Ms: percentile(sorted, 0.99), maxMs: sorted.length ? round(sorted[sorted.length - 1]) : null };
  };
  const top = map => [...map].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([key, n]) => ({ key, n }));

  // Everything that is live right now. Call after a garbage collection so
  // released canvases are not counted.
  const live = () => {
    const canvases = [];
    for (let i = canvasRefs.length - 1; i >= 0; i--) {
      const canvas = canvasRefs[i].ref.deref();
      if (!canvas) { canvasRefs.splice(i, 1); continue; }
      canvases.push({ id: canvas.id || '', width: canvas.width, height: canvas.height, context: canvasRefs[i].type,
        connected: canvas instanceof HTMLCanvasElement ? canvas.isConnected : false,
        offscreen: !(canvas instanceof HTMLCanvasElement) });
    }
    canvases.reverse();
    const connected = canvases.filter(canvas => canvas.connected);
    const pixels = list => list.reduce((sum, canvas) => sum + canvas.width * canvas.height, 0);
    const liveObservers = {};
    let observersLive = 0;
    for (const [name, stat] of Object.entries(observers)) { liveObservers[name] = { ...stat }; observersLive += stat.live; }
    return {
      rafPending: pendingRaf.size,
      intervals: liveIntervals.size,
      intervalDelaysMs: [...liveIntervals.values()].sort((a, b) => a - b),
      timeoutsPending: pendingTimeouts.size,
      listenersTracked: listeners.tracked,
      listenersOnceAdds: listeners.onceAdds,
      listenersSignalAdds: listeners.signalAdds,
      listenerTypes: top(listenerTypes),
      observersLive,
      observers: liveObservers,
      canvases: canvases.length,
      canvasesConnected: connected.length,
      canvasPixels: pixels(canvases),
      canvasPixelsConnected: pixels(connected),
      canvasesCreated,
      canvasList: canvases.slice(0, 40),
      domElements: document.getElementsByTagName('*').length,
      sites: sites ? Object.fromEntries(Object.entries(sites).map(([kind, map]) => [kind, top(map)])) : undefined,
    };
  };

  // Activity since the last reset().
  const snapshot = () => {
    const seconds = Math.max(0.001, (now() - w.t0) / 1000);
    const calls = [...w.callsPerFrame].sort((a, b) => a - b);
    return {
      seconds: round(seconds, 3),
      rafFrames: timing(w.frames, seconds),
      drawFrames: timing(w.drawFrames, seconds),
      rafLoops: calls.length ? calls[Math.floor(calls.length / 2)] : 0,
      rafLoopsMax: calls.length ? calls[calls.length - 1] : 0,
      rafCallsPerSecond: round(w.rafCalls / seconds),
      drawCallsPerSecond: round(w.draws / seconds),
      intervalFiresPerSecond: round(w.intervalFires / seconds),
      timeoutFiresPerSecond: round(w.timeoutFires / seconds),
      timeoutsSetPerSecond: round(w.timeoutsSet / seconds),
      listenerAdds: w.listenerAdds,
      listenerRemoves: w.listenerRemoves,
      longTasks: w.longTasks,
      longTaskMs: round(w.longTaskMs),
      longTaskMaxMs: round(w.longTaskMaxMs),
    };
  };

  window.__perf = { reset, snapshot, live, config };
})();
