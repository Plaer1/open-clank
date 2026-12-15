// The Orb's one owner for what a mounted view starts: listeners, observers,
// timers, frame tickets, abort controllers and child owners. `dispose()` stops
// all of it, newest first, and is safe to call again. After disposal a late
// `add` runs its cleanup at once, so an async step that finishes after the
// view closed cannot leak what it starts.
import { frameClock } from '../graphics/scene-owner.js';

export function createDisposer() {
  const cleanups = [];
  let disposed = false;
  const run = cleanup => {
    try { cleanup(); } catch (error) { console.error('[orb] cleanup failed', error); }
  };
  const scope = {
    get disposed() { return disposed; },
    get size() { return cleanups.length; },
    /** Registers a cleanup. The returned function runs it early, once. */
    add(cleanup) {
      if (typeof cleanup !== 'function') return () => {};
      if (disposed) { run(cleanup); return () => {}; }
      let done = false;
      const release = () => {
        if (done) return;
        done = true;
        const index = cleanups.indexOf(release);
        if (index >= 0) cleanups.splice(index, 1);
        run(cleanup);
      };
      cleanups.push(release);
      return release;
    },
    listen(target, type, handler, options) {
      target.addEventListener(type, handler, options);
      return scope.add(() => target.removeEventListener(type, handler, options));
    },
    /** Takes a Resize, Mutation or Intersection observer; disconnects it on disposal. */
    observe(observer) {
      scope.add(() => observer.disconnect());
      return observer;
    },
    timeout(callback, ms) {
      const id = setTimeout(() => { release(); callback(); }, ms);
      const release = scope.add(() => clearTimeout(id));
      return release;
    },
    interval(callback, ms) {
      const id = setInterval(callback, ms);
      return scope.add(() => clearInterval(id));
    },
    /** One callback on the window's frame clock, at or after `at` (0: next frame). */
    frame(callback, at = 0, win = window) {
      const clock = frameClock(win);
      const ticket = clock.request(time => { release(); callback(time); }, at);
      const release = scope.add(() => clock.cancel(ticket));
      return release;
    },
    /** An AbortController that is aborted on disposal. */
    abortController() {
      const controller = new AbortController();
      scope.add(() => controller.abort());
      return controller;
    },
    child() {
      const child = createDisposer();
      const release = scope.add(() => child.dispose());
      child.add(release);
      return child;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const release of cleanups.splice(0).reverse()) release();
    },
  };
  return scope;
}
