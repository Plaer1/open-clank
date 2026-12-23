// Measure signed-in app lifetime, including when the shop is closed.
// The small shared window merges overlaps before a tab can spend a cycle.
const CYCLE_MS = 30_000;
const WINDOW_MS = 3 * CYCLE_MS;
const CHECKPOINT_MS = 15_000;
let owner = '', startedAt = 0, timer = null;

async function checkpoint(account, start, end, spend = false) {
  if (!account || !start || !globalThis.navigator?.locks) return false;
  const key = 'openclank-clankshop-ambient:scope:' + encodeURIComponent(account);
  try {
    return await navigator.locks.request(key, () => {
      if (spend && owner !== account) return false;
      const stored = JSON.parse(localStorage.getItem(key) || '{}');
      const cutoff = Math.max(Date.now() - WINDOW_MS, stored.spentThrough || 0);
      const intervals = [...(stored.intervals || []), [start, end]]
        .map(([from, to]) => [Math.max(cutoff, from), to])
        .filter(([from, to]) => to > from)
        .sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const interval of intervals) {
        const last = merged.at(-1);
        if (last && last[1] >= interval[0]) last[1] = Math.max(last[1], interval[1]);
        else merged.push(interval);
      }
      let remaining = CYCLE_MS, spentThrough = cutoff;
      if (spend) {
        for (const [from, to] of merged) {
          if (to - from >= remaining) {
            spentThrough = from + remaining;
            remaining = 0;
            break;
          }
          remaining -= to - from;
        }
      }
      localStorage.setItem(key, JSON.stringify({
        spentThrough, intervals: merged.filter(([, to]) => to > spentThrough),
      }));
      return remaining === 0;
    });
  } catch {
    return false;
  }
}

function flush(spend = false) {
  if (!startedAt) return Promise.resolve(false);
  const start = startedAt, now = Date.now();
  startedAt = now;
  return checkpoint(owner, start, now, spend);
}

function start() {
  if (!owner || startedAt) return;
  startedAt = Date.now();
  timer = setInterval(flush, CHECKPOINT_MS);
}

function stop() {
  void flush();
  startedAt = 0;
  clearInterval(timer);
  timer = null;
}

export function spendClankshopAmbient(account) {
  return account && owner === account ? flush(true) : Promise.resolve(false);
}

globalThis.document?.addEventListener('openclank:auth-context-changed', event => {
  const account = String(event.detail?.accountId || '');
  if (account === owner) return;
  stop();
  owner = account;
  start();
});
globalThis.window?.addEventListener('pagehide', stop);
globalThis.window?.addEventListener('pageshow', start);
