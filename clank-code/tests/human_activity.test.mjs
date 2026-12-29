import test from 'node:test';
import assert from 'node:assert/strict';
import { installHumanActivity, beginNoteCreation, confirmedNote, recordSessionNavigation } from '../static/js/humanActivity.js';

// Dispatch directly to the registered listeners so we can model the browser's
// read-only isTrusted flag, including repeat delivery of the very same event.
function surface() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(event) { listeners.get(event.type)?.forEach(fn => fn(event)); },
  };
}

async function tab(t, { storage = new Map(), offline = false, enabled = true, generation = 1, reply } = {}) {
  const doc = {
    ...surface(), hidden: false, visibilityState: 'visible',
    body: { dataset: { accountId: 'alice' } },
    getElementById(id) { return id === 'incognito-toggle' ? { checked: this.incognito } : null; },
  };
  const win = {
    ...surface(), navigator: { webdriver: false }, crypto: globalThis.crypto,
    setTimeout, clearTimeout, setInterval, clearInterval,
    sessionStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
  };
  const requests = [];
  const statuses = [];
  const human = { enabled, generation };
  const settings = {
    doc, win, isPrivate: target => doc.private === true || target?.private === true,
    async send(url, init) {
      const body = JSON.parse(init.body);
      if (body.action === 'status') {
        statuses.push(body);
        return { ok: true, status: 200, json: async () => ({ account_id: body.expected_account_id, human }) };
      }
      requests.push({ url, method: init.method, body });
      if (reply) return reply(init);
      if (offline) throw new Error('offline');
      return { ok: true, status: 200 };
    },
  };
  const collector = installHumanActivity(settings);
  t.after(() => collector.dispose());
  await collector.ready;

  function fire(type, selector = '', fields = {}, attributes = {}) {
    const target = {
      ...attributes,
      ownerDocument: doc,
      closest(css) { return css.split(',').some(s => s.trim() === selector) ? this : null; },
    };
    const event = { type, target, isTrusted: true, ...fields };
    doc.dispatch(event);
    return event;
  }
  function consent(enabled, generation) {
    Object.assign(human, { enabled, generation });
    doc.dispatch({ type: 'openclank:human-tracking', detail: { account_id: 'alice', human } });
  }
  return { doc, win, settings, fire, collector, requests, statuses, consent, human };
}

test('one trusted action per event, with no typed content or key identity in the batch', async t => {
  const { fire, doc, collector, requests, settings } = await tab(t);
  installHumanActivity(settings);
  doc.dispatch(fire('click'));
  fire('click', '.session-item');
  fire('keydown', '', { key: 's', code: 'KeyS' });
  fire('input', '', { inputType: 'insertText', data: 'secret' });
  await collector.flush();
  assert.equal(requests.length, 1);
  const { url, method, body } = requests[0];
  assert.equal(url, '/api/stats/v1/clankshop/human');
  assert.equal(method, 'POST');
  assert.match(body.batch_id, /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i);
  assert.deepEqual(body, {
    expected_account_id: 'alice', generation: 1, batch_id: body.batch_id,
    counts: { typing: 1, clicks: 1, navigation: 1, notes: 0 },
  });
});

test('direct session navigation counts once without reading keys or admitting private destinations', async t => {
  const { fire, doc, collector, requests } = await tab(t);
  const destination = { closest: () => null };
  const event = fire('keydown', '.session-item');
  Object.defineProperty(event, 'key', { get() { throw new Error('key access'); } });
  recordSessionNavigation(event, destination);
  recordSessionNavigation(event, destination);
  recordSessionNavigation(fire('keydown', '.session-item'), { ...destination, private: true });
  recordSessionNavigation(fire('keydown', '.session-item', { isTrusted: false }), destination);
  doc.private = true;
  recordSessionNavigation(fire('keydown', '.session-item'), destination);
  doc.private = false;
  const action = { ownerDocument: doc, closest(css) {
    return css.split(',').some(s => s === '.session-item' || s === '.hamburger') ? this : null;
  } };
  fire('click', '', { target: action });
  fire('click', '.session-item', {}, { querySelector: () => ({}) });
  await collector.flush();
  assert.deepEqual(requests[0].body.counts, { typing: 0, clicks: 2, navigation: 1, notes: 0 });
});

test('private, hidden, automated, sensitive and game inputs never fund upgrades', async t => {
  const { fire, doc, win, collector, requests } = await tab(t);
  fire('click', '', { isTrusted: false });
  fire('input', '', { isTrusted: false, inputType: 'insertText' });
  fire('click', '.clankshop');
  fire('input', 'input[type="password"]', { inputType: 'insertText' });
  for (const selector of ['.cm-editor', '.CodeMirror', '.monaco-editor', '[data-code-editor]', '[autocomplete="one-time-code"]']) {
    fire('input', selector, { inputType: 'insertText' });
    fire('click', selector);
  }
  doc.private = true;
  fire('click', '.session-item');
  fire('input', '', { inputType: 'insertText' });
  doc.private = false;
  doc.incognito = true;
  fire('click');
  doc.incognito = false;
  doc.hidden = true;
  doc.visibilityState = 'hidden';
  fire('click');
  doc.hidden = false;
  doc.visibilityState = 'visible';
  win.navigator.webdriver = true;
  fire('click');
  await collector.flush();
  assert.deepEqual(requests, []);
});

test('detached shop palette, window controls and canceled IME never contribute', async t => {
  const { fire, collector, requests } = await tab(t);
  for (const selector of ['.workbench-palette[aria-labelledby^="workbench-clankshop-"]',
    '#copal-clankshop-modal', '[data-clankshop-game]', '[data-copal-view="clankshop"]']) {
    fire('click', selector);
    fire('input', selector, { inputType: 'insertText' });
    fire('compositionend', selector, { data: 'preview' });
  }
  fire('input', '', { inputType: 'insertText', isComposing: true });
  fire('compositionend', '', { data: '' });
  await collector.flush();
  assert.deepEqual(requests, []);
  fire('compositionend', '', { data: 'private text' });
  await collector.flush();
  assert.equal(requests[0].body.counts.typing, 1);
  assert.doesNotMatch(JSON.stringify(requests), /private text/);
});

test('only successful note creation earns credit, once per gesture', async t => {
  const { fire, collector, requests } = await tab(t);
  beginNoteCreation(fire('click', '.note-form-save'));
  const confirm = beginNoteCreation(fire('click', '.note-form-save'));
  confirm();
  confirm();
  await collector.flush();
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].body.counts, { typing: 0, clicks: 0, navigation: 0, notes: 1 });
});

test('only fresh Copal creations with a document and revision count', () => {
  const created = { outcome:'created', doc:{ id:'page', head:'h1' } };
  assert.equal(confirmedNote(created), true);
  for (const change of [{ replayed:true }, { outcome:'partial' }, { outcome:'committed' }, { doc:{ id:'page' } }, { doc:null }]) {
    assert.equal(confirmedNote({ ...created, ...change }), false);
  }
});

test('two tabs post independent batches and concurrent flushes do not replay input', async t => {
  const a = await tab(t);
  const b = await tab(t);
  a.fire('click');
  b.fire('click');
  await Promise.all([a.collector.flush(), b.collector.flush(), a.collector.flush()]);
  assert.equal(a.requests.length, 1);
  assert.equal(b.requests.length, 1);
  assert.notEqual(a.requests[0].body.batch_id, b.requests[0].body.batch_id);
  for (const { requests } of [a, b]) assert.equal(requests[0].body.counts.clicks, 1);
});

test('reload after uncertain delivery retries the same immutable batch', async t => {
  const storage = new Map();
  const a = await tab(t, { storage, offline: true });
  a.fire('input', '', { inputType: 'insertText', data: 'secret' });
  await a.collector.flush();
  a.collector.dispose();
  assert.ok(a.requests.length);
  assert.doesNotMatch(JSON.stringify([...storage]), /secret/);
  const b = await tab(t, { storage });
  await b.collector.flush();
  assert.deepEqual(b.requests, [a.requests[0]]);
});

test('account change never transfers pending actions to the next account', async t => {
  const { doc, fire, collector, requests } = await tab(t);
  fire('click');
  const oldConfirmation = beginNoteCreation(fire('click', '.note-form-save'));
  doc.body.dataset.accountId = 'bob';
  doc.dispatch({ type: 'openclank:auth-context-changed', detail: { accountId: 'bob' } });
  await collector.ready;
  oldConfirmation();
  fire('input', '', { inputType: 'insertText' });
  await collector.flush();
  const bob = requests.filter(r => r.body.expected_account_id === 'bob');
  assert.equal(bob.length, 1);
  assert.deepEqual(bob[0].body.counts, { typing: 1, clicks: 0, navigation: 0, notes: 0 });
});

test('disabled boot sends only a status request, opt-in starts from zero', async t => {
  const { fire, collector, requests, statuses, consent } = await tab(t, { enabled: false });
  fire('click');
  fire('input', '', { inputType: 'insertText' });
  beginNoteCreation(fire('click', '.note-form-save'))();
  await collector.flush();
  assert.deepEqual(statuses, [{ expected_account_id: 'alice', action: 'status' }]);
  assert.deepEqual(requests, []);
  consent(true, 2);
  fire('click');
  await collector.flush();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.generation, 2);
  assert.deepEqual(requests[0].body.counts, { typing: 0, clicks: 1, navigation: 0, notes: 0 });
});

test('pause and clear discard pending, queued, stale-tab and late note actions', async t => {
  const storage = new Map();
  const { fire, collector, requests, consent } = await tab(t, { storage, offline: true });
  fire('click');
  await collector.flush();
  const stale = new Map(storage);
  assert.equal(stale.size, 1);
  fire('click');
  consent(false, 2);
  assert.equal(storage.size, 0);
  consent(true, 1);
  fire('click');
  await collector.flush();
  assert.equal(requests.length, 1);
  consent(true, 3);
  const confirm = beginNoteCreation(fire('click', '.note-form-save'));
  fire('click');
  await collector.flush();
  assert.equal(requests.length, 2);
  consent(true, 4);
  confirm();
  await collector.flush();
  assert.equal(storage.size, 0);
  assert.equal(requests.length, 2);
  const restored = await tab(t, { storage: stale, generation: 4 });
  await restored.collector.flush();
  assert.deepEqual(restored.requests, []);
  assert.equal(stale.size, 0);
});

test('mobile replacements, keyboard activation and forwarded labels count once, paste and undo do not', async t => {
  const { fire, collector, requests } = await tab(t);
  for (const inputType of ['insertReplacementText', 'insertFromPaste', 'historyUndo', 'historyRedo']) {
    fire('input', '', { inputType });
  }
  fire('keydown', 'a[href]');
  fire('click', 'a[href]', { detail: 0 });
  fire('click', 'label', {}, { control: { contains: () => false } });
  fire('click', 'input');
  await collector.flush();
  assert.deepEqual(requests[0].body.counts, { typing: 1, clicks: 1, navigation: 1, notes: 0 });
});

test('storage denial leaves in-memory 429 retry intact', async t => {
  const storage = new Proxy({}, { get() { throw new Error('access denied'); } });
  let limited = true;
  const { fire, collector, requests } = await tab(t, {
    storage, reply: () => limited ? { ok: false, status: 429 } : { ok: true, status: 200 },
  });
  fire('click');
  await collector.flush();
  limited = false;
  await collector.flush();
  await collector.flush();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
});

test('409 drops the stale request and refreshes consent once', async t => {
  const { fire, collector, requests, statuses, human } = await tab(t, {
    reply: () => ({ ok: false, status: 409 }),
  });
  Object.assign(human, { enabled: false, generation: 2 });
  fire('click');
  await collector.flush();
  await collector.ready;
  fire('click');
  await collector.flush();
  assert.equal(statuses.length, 2);
  assert.equal(requests.length, 1);
});

test('logout aborts in-flight submission and removes the pending receipt', async t => {
  const storage = new Map();
  let signal, finish;
  const { doc, collector, fire, requests } = await tab(t, {
    storage, reply: init => new Promise(resolve => { signal = init.signal; finish = resolve; }),
  });
  fire('click');
  const delivery = collector.flush();
  doc.dispatch({ type: 'openclank:auth-context-changed', detail: { accountId: '' } });
  assert.ok(signal.aborted);
  finish({ ok: true, status: 200 });
  await delivery;
  fire('click');
  await collector.flush();
  assert.equal(storage.size, 0);
  assert.equal(requests.length, 1);
});

test('offline backlog caps at 48 batches, expired items are never replayed', async t => {
  const storage = new Map();
  const a = await tab(t, { storage, offline: true });
  for (let i = 0; i < 50; i++) {
    a.fire('click');
    await a.collector.flush();
  }
  a.collector.dispose();
  const [[key, raw]] = storage;
  const batches = JSON.parse(raw);
  assert.equal(batches.length, 48);
  batches[0].time = Date.now() - 180000;
  storage.set(key, JSON.stringify(batches));
  const b = await tab(t, { storage });
  await b.collector.flush();
  assert.deepEqual(b.requests.map(r => r.body.batch_id), batches.slice(1).map(item => item.id));
  assert.equal(storage.size, 0);
});

test('19, 20 and 21 actions remain raw counts across credit thresholds', async t => {
  const { fire, collector, requests } = await tab(t);
  for (const count of [19, 20, 21]) {
    for (let i = 0; i < count; i++) fire('click');
    await collector.flush();
  }
  assert.deepEqual(requests.map(r => r.body.counts.clicks), [19, 20, 21]);
});

test('touch or paste only confirms notebook creation on a designated textarea', async t => {
  const { fire, collector, requests } = await tab(t);
  beginNoteCreation(fire('input', 'textarea', { inputType:'insertFromPaste' }))();
  const first = fire('input', 'textarea[data-human-note-create]', { inputType:'insertFromPaste' });
  beginNoteCreation(first)();
  beginNoteCreation(first)();
  await collector.flush();
  assert.deepEqual(requests[0].body.counts, { typing:0, clicks:0, navigation:0, notes:1 });
});
