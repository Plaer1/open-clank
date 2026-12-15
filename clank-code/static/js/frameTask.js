// One coalesced pass per display frame on the window's frame clock
// (graphics/scene-owner.js). Layout work that many events ask for (resize,
// mutation, drag) goes through a task: any number of request() calls before
// the next frame run the work once, and nothing is requested from the clock
// while the document is hidden. Work asked for while hidden runs once, on the
// first frame after the document is visible again.

import { frameClock } from './graphics/scene-owner.js';

// Resume callbacks of tasks waiting for the document to become visible, per
// document. The visibilitychange listener exists only while one is waiting.
const waitingByDocument = new WeakMap();

function waitForVisible(doc, resume) {
  let waiting = waitingByDocument.get(doc);
  if (!waiting) {
    waiting = { resumes: new Set(), listener: null };
    waitingByDocument.set(doc, waiting);
  }
  waiting.resumes.add(resume);
  if (waiting.listener) return;
  waiting.listener = () => {
    if (doc.hidden) return;
    const due = [...waiting.resumes];
    waiting.resumes.clear();
    stopListening(doc, waiting);
    for (const item of due) item();
  };
  doc.addEventListener('visibilitychange', waiting.listener);
}

function stopWaiting(doc, resume) {
  const waiting = waitingByDocument.get(doc);
  if (!waiting) return;
  waiting.resumes.delete(resume);
  if (!waiting.resumes.size) stopListening(doc, waiting);
}

function stopListening(doc, waiting) {
  if (waiting.listener) doc.removeEventListener('visibilitychange', waiting.listener);
  waiting.listener = null;
}

/**
 * @param {(time:number)=>void} run The work; receives the frame time.
 * @returns {{request:(at?:number)=>void, cancel:()=>void, readonly pending:boolean}}
 *   request(at): run once on the first frame at or after `at` (performance.now()
 *   time base; omitted means the next frame). A request while one is pending
 *   is absorbed. cancel(): drop a pending request; safe to repeat.
 */
// `win` defaults to the global object, which is the window in a page.
export function frameTask(run, { win = globalThis, doc = document } = {}) {
  let ticket = null;
  let deferred = false;
  const resume = () => { deferred = false; task.request(); };
  const defer = () => { deferred = true; waitForVisible(doc, resume); };
  function fire(time) {
    ticket = null;
    // Requested while visible, delivered after the document was hidden.
    if (doc.hidden) defer();
    else run(time);
  }
  const task = {
    request(at = 0) {
      if (ticket || deferred) return;
      if (doc.hidden) defer();
      else ticket = frameClock(win).request(fire, at);
    },
    cancel() {
      if (ticket) frameClock(win).cancel(ticket);
      ticket = null;
      if (!deferred) return;
      deferred = false;
      stopWaiting(doc, resume);
    },
    get pending() { return !!ticket || deferred; },
  };
  return task;
}
