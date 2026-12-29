// A tab owns its pending counters. Only immutable, idempotent batches survive
// reload (or a browser cloning sessionStorage into a second tab).
const collectors = new WeakMap();
const empty = () => ({ typing: 0, clicks: 0, navigation: 0, notes: 0 });
const maxAge = 180000;
const endpoint = '/api/stats/v1/clankshop/human';
const size = counts => counts.typing + counts.clicks + counts.navigation + counts.notes;
const batchId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const excluded = [
  '.clankshop', '[data-clankshop-game]', '[data-copal-view="clankshop"]',
  '#copal-clankshop-modal', '.workbench-palette[aria-labelledby^="workbench-clankshop-"]',
  '#incognito-btn', '#incognito-toggle', '#incognito-indicator', '[data-private]',
  'input[type="password"]', '[autocomplete*="password"]', '[autocomplete="one-time-code"]',
  '.cm-editor', '.CodeMirror', '.monaco-editor', '[data-code-editor]', '[data-code-editor-main]',
  '.code-editor-window', 'input[name*="otp" i]', 'input[name*="code" i]', 'input[id*="code" i]',
].join(',');
const navigation = '.session-item,.list-item[data-session-id],.icon-rail-btn,a[href],[role="tab"],[data-copal-view],.note-card[data-note-id]';
const sessionControl = '.item-drag-handle,.session-fav,.hamburger,.session-rename-input,.session-select-cb';

function newBatchId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // LAN origins may expose getRandomValues without randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (byte, i) =>
    ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('');
}

function validBatch(item, generation) {
  const age = Date.now() - item?.time;
  return item?.generation === generation && age >= 0 && age < maxAge && typeof item.id === 'string' && batchId.test(item.id)
    && Object.keys(empty()).every(key => Number.isInteger(item.counts?.[key])
      && item.counts[key] >= 0) && size(item.counts) > 0 && size(item.counts) <= 200;
}

export function confirmedNote(result) {
  return result?.outcome === 'created' && !!result.doc?.id && !!result.doc.head && !result.replayed;
}

// Capture the initiating gesture, then credit once, after the save succeeds.
// Do not retain the DOM event or read key identifiers, values or input data.
export function beginNoteCreation(event) {
  const doc = event?.target?.ownerDocument || globalThis.document;
  return collectors.get(doc)?.beginNote(event) || (() => {});
}

// Session-list shortcuts select a row directly. Only the session handler
// knows whether a navigation took place. The collector never inspects keys.
export function recordSessionNavigation(event, destination) {
  collectors.get(event?.target?.ownerDocument)?.navigate(event, destination);
}

export function installHumanActivity({ doc = document, win = window, send = fetch, isPrivate } = {}) {
  if (collectors.has(doc)) return collectors.get(doc);
  const seen = new WeakSet();
  const noteEvents = new WeakSet();
  const listeners = [];
  let account = '', epoch = 0, counts = empty(), queue = [], timer, delivery;
  let enabled = false, generation = -1, channel, ready, pendingStatus;
  let abort = new AbortController();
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
    if (size(counts) >= 200) void flush();
    else schedule(4000);
  }
  function allowed(event) {
    return enabled && account && event?.isTrusted === true && !doc.hidden && doc.visibilityState !== 'hidden'
      && !win.navigator?.webdriver && isPrivate?.(event.target) === false
      && !doc.getElementById?.('incognito-toggle')?.checked
      && event.target?.closest && !event.target.closest(excluded);
  }
  function beginNote(event) {
    if (!allowed(event) || noteEvents.has(event)) return;
    if (!['click', 'keydown'].includes(event.type)
      && !(event.type === 'input' && event.target.closest('textarea[data-human-note-create]'))) return;
    noteEvents.add(event);
    const owner = epoch;
    let confirmed = false;
    return () => {
      if (confirmed || owner !== epoch) return;
      confirmed = true;
      record('notes');
    };
  }
  function navigate(event, destination) {
    if (event.type !== 'keydown' || seen.has(event) || !allowed(event) ||
        event.target.closest(sessionControl) || !destination?.closest || destination.closest(excluded) ||
        isPrivate(destination) !== false) return;
    seen.add(event);
    record('navigation');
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
      const row = target.closest('.session-item,.list-item[data-session-id]');
      const rowAction = row && (target.closest(sessionControl) || row.querySelector?.('.session-select-cb'));
      record(!rowAction && target.closest(navigation) ? 'navigation' : 'clicks');
    } else if (event.type === 'compositionend') {
      // Canceled IME sessions commit nothing. Never retain the composition.
      if (event.data) record('typing');
    } else if (!event.isComposing && ['insertText', 'insertReplacementText', 'insertLineBreak', 'insertParagraph',
        'deleteContentBackward', 'deleteContentForward'].includes(event.inputType)) {
      record('typing');
    }
  }
  function post(body, keepalive = false) {
    // A stalled request must not pin every later receipt behind it.
    const signal = AbortSignal.any && AbortSignal.timeout
      ? AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]) : abort.signal;
    return send(endpoint, {
      method: 'POST', credentials: 'same-origin', keepalive, signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  }
  function publish(detail) {
    if (detail?.account_id === account && detail.human && win.CustomEvent) {
      doc.dispatchEvent(new win.CustomEvent('openclank:human-activity', { detail }));
    }
  }
  async function deliver(owner) {
    while (owner === epoch && queue.length) {
      const item = queue[0];
      if (validBatch(item, generation)) {
        const { typing, clicks, navigation, notes } = item.counts;
        const body = { expected_account_id: account, generation, batch_id: item.id, counts: { typing, clicks, navigation, notes } };
        try {
          const response = await post(body, true);
          if (owner !== epoch) return;
          if ([401, 403, 409].includes(response.status)) {
            reset();
            if (response.status === 409) void refresh();
            return;
          }
          if (!response.ok && ![400, 413, 422].includes(response.status)) return;
          if (response.ok && response.json) {
            const detail = await response.json();
            if (owner === epoch && detail?.human?.generation === generation) publish(detail);
          }
        } catch { return; }
      }
      if (owner !== epoch) return;
      if (item === queue[0]) queue.shift();
      persist();
    }
  }
  function seal() {
    if (!enabled || !size(counts)) return;
    queue.push({ id: newBatchId(), time: Date.now(), counts, generation });
    counts = empty();
    queue = queue.slice(-48);
    persist();
  }
  function flush() {
    clearTimeout(timer);
    timer = null;
    seal();
    if (!delivery && queue.length) {
      const owner = epoch;
      delivery = deliver(owner).finally(() => {
        if (owner !== epoch) return;
        delivery = null;
        if (queue.length) schedule(15000);
      });
    }
    return delivery;
  }
  function reset(discard = true) {
    clearTimeout(timer);
    abort.abort();
    abort = new AbortController();
    epoch++;
    timer = delivery = pendingStatus = null;
    enabled = false;
    counts = empty();
    queue = [];
    if (account && discard) persist();
  }
  function applyStatus(detail, broadcast = false) {
    const human = detail?.human;
    if (!account || account !== detail?.account_id || typeof human?.enabled !== 'boolean' ||
      !Number.isSafeInteger(human.generation) || human.generation < 0 || human.generation < generation) return;
    if (human.generation === generation && enabled === human.enabled) return;
    reset(false);
    generation = human.generation;
    enabled = human.enabled;
    if (enabled) {
      try {
        const saved = JSON.parse(win.sessionStorage.getItem(storageKey()));
        if (Array.isArray(saved)) queue = saved.slice(-48).filter(item => validBatch(item, generation));
      } catch { /* No pending receipts. */ }
    }
    persist();
    if (broadcast) channel?.postMessage({ account, generation });
    publish(detail);
    if (queue.length) void flush();
  }
  // Account status is the only request at boot. Never restore a previous
  // account's consent or replay batches until the server confirms this epoch.
  function refresh() {
    if (!account || pendingStatus) return pendingStatus;
    const owner = epoch;
    ready = pendingStatus = post({ expected_account_id: account, action: 'status' })
      .then(async response => {
        if (owner !== epoch) return;
        if ([401, 403, 409].includes(response.status)) return reset();
        if (!response.ok) return;
        const detail = await response.json();
        if (owner === epoch) applyStatus(detail);
      })
      .catch(() => { /* Offline boot stays off. Retry on reconnect. */ })
      .finally(() => { if (owner === epoch) pendingStatus = null; });
    return ready;
  }
  function adopt(next) {
    if (next === account) return;
    reset();
    account = next;
    generation = -1;
    void refresh();
  }
  function listen(target, type, fn) {
    target.addEventListener(type, fn, true);
    listeners.push(() => target.removeEventListener(type, fn, true));
  }
  const collector = { beginNote, navigate, flush, get ready() { return ready; }, dispose() {
    listeners.forEach(remove => remove());
    channel?.close();
    seal();
    reset(false);
    account = '';
    collectors.delete(doc);
  } };
  collectors.set(doc, collector);
  for (const type of ['click', 'input', 'compositionend']) listen(doc, type, capture);
  listen(doc, 'openclank:auth-context-changed', event => adopt(event.detail?.accountId || ''));
  listen(doc, 'openclank:human-tracking', event => applyStatus(event.detail, true));
  try {
    channel = new win.BroadcastChannel('openclank:human-consent');
    channel.onmessage = ({ data }) => {
      if (data?.account !== account || !Number.isSafeInteger(data.generation) || data.generation <= generation) return;
      reset();
      void refresh();
    };
  } catch { /* Status refresh and server-side generation checks still apply. */ }
  listen(doc, 'visibilitychange', () => { if (doc.hidden) void flush(); else void refresh(); });
  listen(win, 'pagehide', flush);
  listen(win, 'online', async () => { await refresh(); await flush(); });
  adopt(doc.body?.dataset.accountId || '');
  return collector;
}
