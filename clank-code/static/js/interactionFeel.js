// Interaction feel: the timing rules of the shared components, in one place.
//
// Three roles, named after the game-feel terms the owner uses:
//   coyote time   a grace period in which a slightly late or slightly off
//                 action still counts (hover-intent delays, drag slop, the
//                 window in which a click after a gesture is swallowed);
//   hitstop       the short hold when something lands, before it settles;
//   impact frame  the brief high-contrast accent that marks the landing.
//
// Every rule here is elapsed time (milliseconds from performance.now() or the
// frame clock's delta), never a count of frames, so it lasts the same on a
// 30, 60, 100 or 144 Hz display. Smoothing uses time constants with
// easingAlpha(delta, tau); a per-frame factor k tuned at 60 Hz is
// tau = -16.667 / ln(1 - k).

import { frameClock, easingAlpha } from './graphics/scene-owner.js';

export const FEEL = Object.freeze({
  // ── Coyote time ──
  submenuOpenMs: 140,        // pointer rests on a submenu row before it opens
  submenuSwitchMs: 260,      // an open submenu survives this long while the pointer crosses other rows
  typeaheadMs: 600,          // gap after which typed letters start a new menu search
  longPressMs: 550,          // touch hold that opens the context menu
  longPressSlopPx: 8,        // finger drift allowed during that hold
  heldTouchMs: 900,          // after a long-press menu opens, the lifting finger's click is ignored this long
  dragSlopPx: 4,             // window header: movement below this is still a click
  dragClickGuardMs: 50,      // after a real drag, the click the browser sends next is swallowed this long
  tileDragSlopPx: 6,         // tiled window or chat title: movement below this does not unsnap or drag
  chipLongPressCueMs: 180,   // dock chip: the hold cue appears after this
  chipLongPressMs: 380,      // dock chip: hold that peels one chip off the chain
  chipDragSlopPx: 5,         // dock chip: mouse movement below this is a click
  chipDragSlopTouchPx: 14,   // dock chip: the same for touch and narrow screens
  chipClickGuardMs: 350,     // dock chip: clicks ignored after a long-press drag
  sortLongPressMs: 400,      // sortable list: touch hold that starts a drag
  sortLongPressSlopPx: 10,   // sortable list: finger drift allowed during that hold
  touchBackdropGraceMs: 400, // a touch inside a sheet shields the backdrop from its synthetic click this long
  ghostClickMs: 400,         // emoji picker: the duplicate click a touch sends right after opening is ignored
  // ── Hitstop ──
  sortSettleMs: 80,          // sortable list: dropped row holds over its slot before it is put down
  trashDropMs: 360,          // dock trash zone: the catch pose is held this long
  toastFlingMs: 180,         // swiped toast leaves before it is hidden
  sheetSnapBackMs: 250,      // bottom sheet returns after a short swipe
  // ── Impact frame (addition, see impact()) ──
  impactHoldMs: 42,          // rim held at full strength
  impactReleaseMs: 120,      // rim fades out
  // ── Smoothing time constants (ms) ──
  scrollFollowTau: 74.7,     // chat auto-scroll, desktop (0.2 per 60 Hz frame)
  scrollFollowTouchTau: 32.6,// chat auto-scroll, narrow screens (0.4 per 60 Hz frame)
  chainHeadTau: 8.79,        // dock chip chain: grabbed chip follows the pointer (0.85)
  chainFollowerTau: 43.2,    // dock chip chain: each link follows the one before (0.32)
  chainTrailTau: 130.4,      // dock chip chain: trail direction turns (0.12)
});

const clockNow = (win) => (win.performance && typeof win.performance.now === 'function'
  ? win.performance.now() : Date.now());

/** Smoothing factor for one step of `deltaMs`: value += (target - value) * smoothing(delta, tau). */
export const smoothing = easingAlpha;

/** True while `nowMs` is inside the grace window that started at `sinceMs`. */
export function withinGrace(sinceMs, windowMs, nowMs) {
  return Number.isFinite(sinceMs) && nowMs - sinceMs < windowMs;
}

/** Position 0..1 of `nowMs` inside a duration that began at `startMs`. */
export function progress(startMs, durationMs, nowMs) {
  if (!(durationMs > 0)) return 1;
  return Math.min(1, Math.max(0, (nowMs - startMs) / durationMs));
}

/**
 * Run `run` on the first display frame at or after `delayMs` from now, on the
 * window's frame clock. Returns a cancel function (safe to repeat). Nothing
 * fires while the document is hidden; the callback then runs on the first
 * frame after it is visible again.
 */
export function after(delayMs, run, { win = globalThis } = {}) {
  const clock = frameClock(win);
  const due = clockNow(win) + Math.max(0, delayMs);
  let ticket = null;
  let done = false;
  const fire = (time) => {
    ticket = null;
    if (done) return;
    // The clock may deliver a frame a few milliseconds before the due time.
    if (Math.max(time, clockNow(win)) + 0.5 < due) { ticket = clock.request(fire, due); return; }
    done = true;
    run(time);
  };
  ticket = clock.request(fire, due);
  return () => {
    done = true;
    if (ticket) clock.cancel(ticket);
    ticket = null;
  };
}

/**
 * Impact frame with hitstop: an accent rim on `element`, held at full strength
 * for impactHoldMs and released over impactReleaseMs. It draws with an
 * outline, so the element's box, shadow and layout are untouched. No effect
 * under prefers-reduced-motion. Returns the Animation, or null.
 */
export function impact(element, { win = globalThis, color = 'var(--accent-primary, var(--red, currentColor))' } = {}) {
  if (!element?.isConnected || typeof element.animate !== 'function') return null;
  if (typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  const total = FEEL.impactHoldMs + FEEL.impactReleaseMs;
  const rim = { outlineStyle: 'solid', outlineWidth: '3px', outlineColor: color };
  return element.animate([
    { ...rim, outlineOffset: '0px' },
    { ...rim, outlineOffset: '0px', offset: FEEL.impactHoldMs / total },
    { outlineStyle: 'solid', outlineWidth: '3px', outlineColor: 'transparent', outlineOffset: '5px' },
  ], { duration: total, easing: 'ease-out' });
}
