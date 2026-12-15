/**
 * Single scene owner — one animation loop per canvas.
 *
 * Hex: a duplicate animation loop or canvas remount presents as flicker.
 * This module is the only place allowed to schedule requestAnimationFrame for
 * a graphics surface. Palette/intensity updates and backend swaps reuse the
 * same owner; they never start a second loop.
 *
 * Honors visibility, optional window focus and prefers-reduced-motion. Reduced motion still paints
 * one frame after a setting/data change, then stops the loop. dispose()
 * cancels frames, timers and listeners and frees the owner slot.
 *
 * Frame clock: every owner of one window shares a single requestAnimationFrame
 * chain and a single wake timer (`frameClock`). An owner holds at most one
 * ticket; the chain stops when no ticket is waiting, so a hidden tab (which
 * includes a minimized window where the browser reports it) schedules nothing.
 * Losing window focus does not pause an owner unless it asks with pauseOnBlur.
 *
 * Checkpoint B: this registry (`__openClankGraphicsSceneOwners`) and theme.js
 * `__openClankBackgroundOwner` are separate single-owner guards. When theme
 * scenes adopt this consumer, integration must reconcile them so one surface
 * never keeps both owners live — a duplicate loop or canvas remount flickers.
 */

const OWNER_KEY = '__openClankGraphicsSceneOwners';
// Longest step handed to a scene. It must cover one paint period plus one
// display frame on slow displays (a 20 fps budget on a 30 Hz screen wakes every
// 66.7 ms); a shorter clamp makes speed depend on the refresh rate.
export const MAX_FRAME_STEP_MS = 100;
// A wait shorter than this is not handed to the wake timer: the frame chain
// keeps running instead. A timer that fires a few milliseconds late would
// otherwise cost a whole display frame, which halves a 60 fps budget.
const MIN_TIMER_WAIT_MS = 20;
// The timer wakes a sleeping ticket this long before its frame is due, so an
// ordinary late timer still catches the intended display frame. An early wake
// costs one frame callback that paints nothing.
const TIMER_LEAD_MS = 4;
// How early a paint may come, as a part of its period and as a part of one
// display frame (the smaller applies). Where the refresh rate is not a multiple
// of the budget, the paint then takes the nearer display frame when that is at
// most 12.5% above the budget, instead of always the later one: a 30 budget
// paints 33.3 times per second on a 100 Hz display (rounding down gave 25).
// Less than half a display frame, so a refresh rate that is a multiple of the
// budget still meets it exactly; the choice is the same every period, so
// frames stay evenly spaced.
export const EARLY_PERIOD_PART = 1 / 9;
export const EARLY_FRAME_PART = 0.45;
// Longest time between two display frames that is taken as one frame (10 Hz).
const MAX_DISPLAY_FRAME_MS = 100;
// Kept on the window, like the owner registry: duplicate module URLs get
// separate scopes and must still share the one chain.
const CLOCK_KEY = '__openClankFrameClock';

/**
 * Refresh-rate-independent smoothing factor: `value += (target - value) * easingAlpha(dt, tau)`.
 * A per-frame constant k tuned at 60 Hz converts as tau = -16.667 / ln(1 - k).
 */
export function easingAlpha(deltaMs, timeConstantMs) {
  if (!(deltaMs > 0)) return 0;
  if (!(timeConstantMs > 0)) return 1;
  return 1 - Math.exp(-deltaMs / timeConstantMs);
}

/**
 * The one frame source of a window. `request(run, at)` queues `run(time)` for
 * the first display frame at or after `at` (performance.now() time base; 0
 * means the next frame) and returns a ticket for `cancel`.
 */
export function frameClock(win) {
  let clock = win[CLOCK_KEY];
  if (clock) return clock;
  const waiting = new Set();
  const sleeping = new Set();
  let raf = 0;
  let timer = 0;
  let timerAt = 0;
  let ticks = 0;
  let lastTick = 0;
  // Shortest time seen between two consecutive display frames: the display's
  // frame time. Unknown until two frames in a row have run.
  let interval = Infinity;
  const calibration = { run() {}, at: 0 };
  const now = () => (win.performance && typeof win.performance.now === 'function'
    ? win.performance.now() : Date.now());

  function tick(time = 0) {
    raf = 0;
    ticks += 1;
    const sinceLast = time - lastTick;
    if (lastTick && sinceLast > 1 && sinceLast < Math.min(interval, MAX_DISPLAY_FRAME_MS)) interval = sinceLast;
    lastTick = time;
    const due = [...waiting];
    waiting.clear();
    let failure = null;
    for (const ticket of due) {
      // One owner's paint error must not starve the other owners of this frame.
      try { ticket.run(time); } catch (error) { failure ||= { error }; }
    }
    // The frame time is measured once: one more frame directly after this one.
    if (interval === Infinity && (waiting.size || sleeping.size)) waiting.add(calibration);
    arm();
    if (failure) throw failure.error;
  }

  function wake() {
    timer = 0;
    const current = now();
    for (const ticket of sleeping) {
      if (ticket.at <= current + 1) { sleeping.delete(ticket); waiting.add(ticket); }
    }
    arm();
  }

  function arm() {
    // The measuring frame is not kept alive without an owner's ticket.
    if (waiting.size === 1 && !sleeping.size) waiting.delete(calibration);
    if (waiting.size) {
      if (!raf) raf = win.requestAnimationFrame(tick);
    } else if (raf && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(raf);
      raf = 0;
    }
    let next = Infinity;
    for (const ticket of sleeping) next = Math.min(next, ticket.at);
    if (timer && timerAt === next) return;
    if (timer) win.clearTimeout(timer);
    timer = 0;
    if (next === Infinity) return;
    timerAt = next;
    timer = win.setTimeout(wake, Math.max(0, next - now()));
  }

  clock = {
    request(run, at = 0) {
      const ticket = { run, at: at - TIMER_LEAD_MS };
      const sleeps = ticket.at > now() + MIN_TIMER_WAIT_MS && typeof win.setTimeout === 'function';
      (sleeps ? sleeping : waiting).add(ticket);
      arm();
      return ticket;
    },
    cancel(ticket) {
      if (waiting.delete(ticket) || sleeping.delete(ticket)) arm();
    },
    /** Tickets queued, frames requested and timers armed right now (diagnostics/tests). */
    get pending() { return waiting.size + sleeping.size; },
    get chains() { return raf ? 1 : 0; },
    get timers() { return timer ? 1 : 0; },
    get ticks() { return ticks; },
    /** The display's frame time in ms, or Infinity while it is not known. */
    get frameInterval() { return interval; },
  };
  win[CLOCK_KEY] = clock;
  return clock;
}

function ownerRegistry(host = null) {
  const root = host && typeof host === 'object' ? host : globalThis;
  if (!root[OWNER_KEY]) root[OWNER_KEY] = new Map();
  return root[OWNER_KEY];
}

/**
 * @param {object} options
 * @param {string} options.id Stable owner slot key (usually the canvas id).
 * @param {(time:number, reduced:boolean, scene:object|null, deltaMs:number)=>void} options.paint
 *   deltaMs is the clamped time advanced since this owner's previous paint
 *   (0 on the first paint, under reduced motion and in demand mode).
 * @param {()=>boolean} [options.isAlive] Return false to auto-dispose.
 * @param {object} [options.scene] Scene state (optional, passed to paint).
 * @param {object} [options.host] Global/host object holding the owner registry.
 * @param {object} [options.win] Window-like object (tests inject).
 * @param {object} [options.doc] Document-like object (tests inject).
 * @param {boolean} [options.pauseOnBlur] Keep decorative scenes idle outside the focused window.
 * @param {'continuous'|'demand'} [options.renderMode='continuous'] Demand
 *   paints on invalidation only; does not advance simulation or wall time.
 */
export function createSceneOwner(options = {}) {
  const {
    id,
    paint,
    isAlive = () => true,
    scene = null,
    host = globalThis,
    win = typeof window !== 'undefined' ? window : globalThis,
    doc = typeof document !== 'undefined' ? document : null,
    renderMode = 'continuous',
    maxFps = 0,
    pauseOnBlur = false,
  } = options;

  if (!id) throw new Error('scene owner requires an id');
  if (typeof paint !== 'function') throw new Error('scene owner requires a paint function');
  if (!['continuous', 'demand'].includes(renderMode)) throw new Error('invalid graphics render mode');
  const demand = renderMode === 'demand';

  const registry = ownerRegistry(host);
  // Enforce a single running owner per id: any previous owner is disposed first.
  const previous = registry.get(id);
  if (previous && typeof previous.dispose === 'function') {
    try { previous.dispose(); } catch (_) { /* previous owner already gone */ }
  }

  const motionQuery = typeof win.matchMedia === 'function'
    ? win.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  let localReduced=false,animationUntil=0,requestedFps=60,lastPaintTime=0;
  const reducedMotionOf = () => localReduced || !!(motionQuery && motionQuery.matches);

  // Tickets on the window's shared frame clock; null when nothing is queued.
  let animationFrame = null;
  let paintOnceFrame = null;
  let paintOnceToken = 0;
  let disposed = false;
  let suspended = false;
  let started = false;
  let painting = false;
  let repaintAfterPaint = false;
  let lastTime = 0;
  let paintDelta = 0;
  let frames = 0;
  let unfocused = false;
  const inactive = () => suspended || doc?.hidden || unfocused;

  function cancelFrame() {
    if (animationFrame) frameClock(win).cancel(animationFrame);
    animationFrame = null;
    if (paintOnceFrame && paintOnceFrame !== true) frameClock(win).cancel(paintOnceFrame);
    paintOnceFrame = null;
    paintOnceToken += 1;
  }

  // Shortest time between two paints of a budgeted owner (see EARLY_PERIOD_PART).
  // While the display's frame time is unknown the paint waits for the full period.
  function paintGap() {
    const period = 1000 / maxFps;
    const frameMs = frameClock(win).frameInterval;
    return period - (frameMs < Infinity ? Math.min(period * EARLY_PERIOD_PART, frameMs * EARLY_FRAME_PART) : 1);
  }

  function scheduleFrame() {
    if (disposed || inactive()) return;
    if (demand && animationUntil<=performanceNow()) return; // finite work only
    if (animationFrame || paintOnceFrame) return; // already scheduled — never stack loops
    if (reducedMotionOf()) return;
    if (typeof win.requestAnimationFrame !== 'function') return;
    // A throttled scene should let the browser compositor sleep between
    // paints. Polling RAF every refresh still wakes software compositors, so
    // the clock holds this ticket on its timer until the paint is due.
    const due = !demand && maxFps > 0 && lastTime ? lastPaintTime + paintGap() : 0;
    animationFrame = frameClock(win).request(frame, due);
  }

  function frame(time = 0) {
    animationFrame = null;
    if (disposed) return;
    if (typeof isAlive === 'function' && !isAlive()) {
      owner.dispose();
      return;
    }
    if (inactive()) return;
    const reduced = reducedMotionOf();
    if(demand&&animationUntil&&time<animationUntil&&requestedFps>0&&lastPaintTime&&time-lastPaintTime<1000/requestedFps-1){scheduleFrame();return;}
    if (!demand && !reduced && lastTime) {
      const step = Math.min(MAX_FRAME_STEP_MS, Math.max(0, time - lastTime));
      paintDelta += step;
      if (scene && typeof scene.advance === 'function') scene.advance(step, false);
    } else if (!demand && reduced && scene && typeof scene.advance === 'function') {
      scene.advance(0, true);
    }
    const skipPaint = !demand && !reduced && maxFps > 0 && lastTime && lastPaintTime
      && time - lastPaintTime < paintGap();
    lastTime = demand ? 0 : time;
    if (skipPaint) {
      scheduleFrame();
      return;
    }
    painting = true;
    try {
      const delta = reduced ? 0 : paintDelta;
      paintDelta = 0;
      paint(demand && !animationUntil ? 0 : time, reduced, scene, delta);
      lastPaintTime=time;
      frames += 1;
      if (scene && typeof scene.markPainted === 'function' && !(demand && repaintAfterPaint)) scene.markPainted();
    } finally {
      painting = false;
    }
    if ((demand || reduced) && repaintAfterPaint && !disposed && !suspended) {
      repaintAfterPaint = false;
      paintOnce();
    } else {
      repaintAfterPaint = false;
    }
    if(animationUntil<=time||reduced)animationUntil=0;
    scheduleFrame();
  }

  /**
   * Demand and reduced motion need one repaint after a setting/data change.
   * This is the only path that paints without starting a continuous loop.
   */
  function paintOnce() {
    if (disposed) return;
    if (inactive()) return;
    if (typeof isAlive === 'function' && !isAlive()) {
      owner.dispose();
      return;
    }
    const reduced = reducedMotionOf();
    if (demand || reduced) {
      if (painting) {
        repaintAfterPaint = true;
        return;
      }
      // Defer the one-shot paint. Consumers can call owner.start() while
      // their draw callback is still being assigned; a synchronous reduced
      // paint would re-enter that callback before construction completes.
      if (paintOnceFrame || animationFrame) return;
      const token = ++paintOnceToken;
      if (typeof win.requestAnimationFrame !== 'function') {
        paintOnceFrame = true;
        Promise.resolve().then(() => {
          if (token !== paintOnceToken || disposed || suspended || !(demand || reducedMotionOf())) return;
          paintOnceFrame = null;
          frame(performanceNow());
        });
        return;
      }
      paintOnceFrame = frameClock(win).request((time) => {
        if (token !== paintOnceToken) return;
        paintOnceFrame = null;
        if (disposed || suspended || !(demand || reducedMotionOf())) return;
        frame(time);
      });
      return;
    }
    scheduleFrame();
  }

  function performanceNow() {
    if (win.performance && typeof win.performance.now === 'function') return win.performance.now();
    return Date.now();
  }

  function handleVisibilityChange() {
    if (disposed) return;
    unfocused = pauseOnBlur && !doc.hasFocus();
    if (inactive()) {
      cancelFrame();
      lastTime = 0;
      paintDelta = 0;
      return;
    }
    lastTime = 0;
    paintDelta = 0;
    if (demand || reducedMotionOf()) paintOnce();
    else scheduleFrame();
  }

  function handleMotionChange() {
    if (disposed) return;
    cancelFrame();
    lastTime = 0;
    if (demand || reducedMotionOf()) paintOnce();
    else scheduleFrame();
  }

  function handleHostEvent() {
    if (disposed) return;
    paintOnce();
    if (!reducedMotionOf()) scheduleFrame();
  }

  const owner = {
    id,
    get disposed() { return disposed; },
    get suspended() { return suspended; },
    get running() { return !!(animationFrame || demand && paintOnceFrame) && !disposed && !suspended; },
    get renderMode() { return renderMode; },
    get frames() { return frames; },
    get reducedMotion() { return reducedMotionOf(); },

    /** Start the single loop (idempotent). */
    start() {
      if (disposed || started) {
        if (!disposed) scheduleFrame();
        return owner;
      }
      started = true;
      registry.set(id, owner);
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', handleVisibilityChange);
      }
      if (pauseOnBlur) {
        unfocused = !doc.hasFocus();
        win.addEventListener('focus', handleVisibilityChange);
        win.addEventListener('blur', handleVisibilityChange);
      }
      if (motionQuery) {
        if (typeof motionQuery.addEventListener === 'function') {
          motionQuery.addEventListener('change', handleMotionChange);
        } else if (typeof motionQuery.addListener === 'function') {
          motionQuery.addListener(handleMotionChange);
        }
      }
      // Settings/data changes request a repaint; consumers call invalidate().
      scheduleFrame();
      if (demand || reducedMotionOf()) paintOnce();
      return owner;
    },

    /** Request a repaint without creating another owner or loop. */
    invalidate() {
      if (disposed) return owner;
      if (scene && typeof scene.invalidate === 'function') scene.invalidate();
      if (demand || reducedMotionOf()) paintOnce();
      else scheduleFrame();
      return owner;
    },

    // A demand consumer may request finite presentation work without becoming
    // a continuous scene or allocating a competing RAF owner.
    animate(duration=0,{fps=60,reduced=false}={}) {
      if(disposed)return owner;localReduced=reduced===true;
      requestedFps=Number.isFinite(fps)&&fps>=0?fps:60;
      animationUntil=reducedMotionOf()?0:Math.max(animationUntil,performanceNow()+Math.max(0,Math.min(5000,duration)));
      paintOnce();return owner;
    },
    finishAnimation(){animationUntil=0;localReduced=false;cancelFrame();paintOnce();return owner;},

    /** Suspend the loop (keep owner and state). */
    suspend() {
      if (disposed) return owner;
      suspended = true;
      cancelFrame();
      lastTime = 0;
      return owner;
    },

    /** Resume the same owner (never a second loop). */
    resume() {
      if (disposed) return owner;
      if (!suspended) {
        scheduleFrame();
        return owner;
      }
      suspended = false;
      lastTime = 0;
      if (demand || reducedMotionOf()) paintOnce();
      else scheduleFrame();
      return owner;
    },

    /** Cancel loops/listeners and free the owner slot. */
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelFrame();
      if (doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (pauseOnBlur) {
        win.removeEventListener('focus', handleVisibilityChange);
        win.removeEventListener('blur', handleVisibilityChange);
      }
      if (motionQuery) {
        if (typeof motionQuery.removeEventListener === 'function') {
          motionQuery.removeEventListener('change', handleMotionChange);
        } else if (typeof motionQuery.removeListener === 'function') {
          motionQuery.removeListener(handleMotionChange);
        }
      }
      if (registry.get(id) === owner) registry.delete(id);
    },
  };

  // Expose handleHostEvent for consumers that repaint on custom host events.
  owner.onHostSignal = handleHostEvent;
  registry.set(id, owner);
  return owner;
}

/** Read the live owner for an id, if any (diagnostics/tests). */
export function getSceneOwner(id, host = globalThis) {
  return ownerRegistry(host).get(id) || null;
}

/** Count live owners (must stay 0 or 1 per surface). */
export function countSceneOwners(host = globalThis) {
  return ownerRegistry(host).size;
}
