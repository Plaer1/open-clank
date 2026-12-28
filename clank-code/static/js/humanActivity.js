// A tab owns its pending counters. Only immutable, idempotent batches survive
// reload (or a browser cloning sessionStorage into a second tab).
const collectors = new WeakMap();
const empty = () => ({ typing: 0, clicks: 0, navigation: 0, notes: 0 });
const maxAge = 180000;
const batchId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const excluded = [
  '.clankshop', '[data-clankshop-game]', '[data-copal-view="clankshop"]',
  '#copal-clankshop-modal', '.workbench-palette[aria-labelledby^="workbench-clankshop-"]',
  '#incognito-btn', '#incognito-toggle', '#incognito-indicator', '[data-private]',
  'input[type="password"]', '[autocomplete*="password"]', '[autocomplete="one-time-code"]',
].join(',');
const navigation = '.session-item,.list-item[data-session-id],.icon-rail-btn,a[href],[role="tab"],[data-copal-view],.note-card[data-note-id]';

function newBatchId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // LAN origins may expose getRandomValues without randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (byte, i) =>
    ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('');
}

function validBatch(item) {
  const age = Date.now() - item?.time;
  return age >= 0 && age < maxAge && typeof item.id === 'string' && batchId.test(item.id)
    && Object.keys(empty()).every(key => Number.isInteger(item.counts?.[key])
      && item.counts[key] >= 0 && item.counts[key] <= 10000);
}

// Capture the initiating gesture, then credit once, after the save succeeds.
// Do not retain the DOM event or read key identifiers, values or input data.
export function beginNoteCreation(event) {
  const doc = event?.target?.ownerDocument || globalThis.document;
  return collectors.get(doc)?.beginNote(event) || (() => {});
}

export function installHumanActivity({ doc = document, win = window, send = fetch, isPrivate } = {}) {
  if (collectors.has(doc)) return collectors.get(doc);
  const seen = new WeakSet();
  const noteEvents = new WeakSet();
  const listeners = [];
  let account = '', epoch = 0, counts = empty(), queue = [], timer, delivery;
  const storageKey = () => 'openclank:human:pending:' + account;
  function persist() {
    try {
      if (queue.length) win.sessionStorage.setItem(storageKey(), JSON.stringify(queue));
      else win.sessionStorage.removeItem(storageKey());
    } catch { /* Storage denied. Continue with in-memory delivery. */ }
  }
  function schedule(delay) {
    if (!timer) timer = setTimeout(() => void flush(), delay);
  }
  function record(kind) {
    counts[kind]++;
    if (counts[kind] === 10000) void flush();
    else schedule(4000);
  }
  function allowed(event) {
    return account && event?.isTrusted === true && !doc.hidden && doc.visibilityState !== 'hidden'
      && !win.navigator?.webdriver && isPrivate?.(event.target) === false
      && !doc.getElementById?.('incognito-toggle')?.checked
      && event.target?.closest && !event.target.closest(excluded);
  }
  function beginNote(event) {
    if (!allowed(event) || !['click', 'keydown'].includes(event.type) || noteEvents.has(event)) return;
    noteEvents.add(event);
    const generation = epoch;
    let confirmed = false;
    return () => {
      if (confirmed || generation !== epoch) return;
      confirmed = true;
      record('notes');
    };
  }
  function capture(event) {
    if (!allowed(event) || seen.has(event)) return;
    seen.add(event);
    if (event.type === 'click') {
      const target = event.target;
      if (target.closest('.note-form-save,[data-human-note-create]')) return;
      // Browser activation forwards the label click to its control.
      const label = target.closest('label');
      if (label?.control && !label.control.contains(target)) return;
      record(target.closest(navigation) ? 'navigation' : 'clicks');
    } else if (event.type === 'compositionend') {
      // Canceled IME sessions commit nothing. Never retain the composition.
      if (event.data) record('typing');
    } else if (!event.isComposing && ['insertText', 'insertLineBreak', 'insertParagraph',
        'deleteContentBackward', 'deleteContentForward'].includes(event.inputType)) {
      record('typing');
    }
  }
  async function deliver(generation) {
    while (generation === epoch && queue.length) {
      const item = queue[0];
      if (validBatch(item)) {
        const { typing, clicks, navigation, notes } = item.counts;
        const body = { expected_account_id: account, batch_id: item.id, counts: { typing, clicks, navigation, notes } };
        try {
          const response = await send('/api/stats/v1/clankshop/human', {
            method: 'POST', credentials: 'same-origin', keepalive: true,
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
          });
          if (generation !== epoch) return;
          if (!response.ok && ![400, 409, 422].includes(response.status)) return;
          if (response.ok && response.json) {
            const detail = await response.json();
            if (generation !== epoch) return;
            if (detail?.account_id === account && detail.human && win.CustomEvent) {
              doc.dispatchEvent(new win.CustomEvent('openclank:human-activity', { detail }));
            }
          }
        } catch { return; }
      }
      if (generation !== epoch) return;
      if (item === queue[0]) queue.shift();
      persist();
    }
  }
  function seal() {
    if (!account || !Object.values(counts).some(Boolean)) return;
    queue.push({ id: newBatchId(), time: Date.now(), counts });
    counts = empty();
    queue = queue.slice(-48);
    persist();
  }
  function flush() {
    clearTimeout(timer);
    timer = null;
    seal();
    if (!delivery && queue.length) {
      const generation = epoch;
      delivery = deliver(generation).finally(() => {
        if (generation !== epoch) return;
        delivery = null;
        if (queue.length) schedule(15000);
      });
    }
    return delivery;
  }
  function adopt(next) {
    if (next === account) return;
    clearTimeout(timer);
    seal();
    epoch++;
    timer = delivery = null;
    account = next;
    counts = empty();
    queue = [];
    if (!account) return;
    try {
      const saved = JSON.parse(win.sessionStorage.getItem(storageKey()));
      if (Array.isArray(saved)) queue = saved.slice(-48).filter(validBatch);
    } catch { /* No pending receipts. */ }
    persist();
    if (queue.length) void flush();
  }
  function listen(target, type, fn) {
    target.addEventListener(type, fn, true);
    listeners.push(() => target.removeEventListener(type, fn, true));
  }
  const collector = { beginNote, flush, dispose() {
    listeners.forEach(remove => remove());
    adopt('');
    collectors.delete(doc);
  } };
  collectors.set(doc, collector);
  for (const type of ['click', 'input', 'compositionend']) listen(doc, type, capture);
  listen(doc, 'openclank:auth-context-changed', event => adopt(event.detail?.accountId || ''));
  listen(doc, 'visibilitychange', () => { if (doc.hidden) void flush(); });
  listen(win, 'pagehide', flush);
  listen(win, 'online', flush);
  adopt(doc.body?.dataset.accountId || '');
  return collector;
}
