import test from 'node:test';
import assert from 'node:assert/strict';
import { installHumanActivity, beginNoteCreation } from '../static/js/humanActivity.js';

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

function tab(t, { storage = new Map(), offline = false } = {}) {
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
  const settings = {
    doc, win, isPrivate: () => doc.private === true,
    async send(url, init) {
      requests.push({ url, method: init.method, body: JSON.parse(init.body) });
      if (offline) throw new Error('offline');
      return { ok: true, status: 200 };
    },
  };
  const collector = installHumanActivity(settings);
  t.after(() => collector.dispose());

  function fire(type, selector = '', fields = {}) {
    const target = {
      ownerDocument: doc,
      closest(css) { return css.split(',').some(s => s.trim() === selector) ? this : null; },
    };
    const event = { type, target, isTrusted: true, ...fields };
    doc.dispatch(event);
    return event;
  }
  return { doc, win, settings, fire, collector, requests };
}

test('one trusted action per event, with no typed content or key identity in the batch', async t => {
  const { fire, doc, collector, requests, settings } = tab(t);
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
    expected_account_id: 'alice', batch_id: body.batch_id,
    counts: { typing: 1, clicks: 1, navigation: 1, notes: 0 },
  });
});

test('private, hidden, automated, sensitive and game inputs never fund upgrades', async t => {
  const { fire, doc, win, collector, requests } = tab(t);
  fire('click', '', { isTrusted: false });
  fire('input', '', { isTrusted: false, inputType: 'insertText' });
  fire('click', '.clankshop');
  fire('input', 'input[type="password"]', { inputType: 'insertText' });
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
  const { fire, collector, requests } = tab(t);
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
  const { fire, collector, requests } = tab(t);
  beginNoteCreation(fire('click', '.note-form-save'));
  const confirm = beginNoteCreation(fire('click', '.note-form-save'));
  confirm();
  confirm();
  await collector.flush();
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].body.counts, { typing: 0, clicks: 0, navigation: 0, notes: 1 });
});

test('two tabs post independent batches and concurrent flushes do not replay input', async t => {
  const a = tab(t);
  const b = tab(t);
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
  const a = tab(t, { storage, offline: true });
  a.fire('input', '', { inputType: 'insertText', data: 'secret' });
  await a.collector.flush();
  a.collector.dispose();
  assert.ok(a.requests.length);
  assert.doesNotMatch(JSON.stringify([...storage]), /secret/);
  const b = tab(t, { storage });
  await b.collector.flush();
  assert.deepEqual(b.requests, [a.requests[0]]);
});

test('account change never transfers pending actions to the next account', async t => {
  const { doc, fire, collector, requests } = tab(t);
  fire('click');
  const oldConfirmation = beginNoteCreation(fire('click', '.note-form-save'));
  doc.body.dataset.accountId = 'bob';
  doc.dispatch({ type: 'openclank:auth-context-changed', detail: { accountId: 'bob' } });
  oldConfirmation();
  fire('input', '', { inputType: 'insertText' });
  await collector.flush();
  const bob = requests.filter(r => r.body.expected_account_id === 'bob');
  assert.equal(bob.length, 1);
  assert.deepEqual(bob[0].body.counts, { typing: 1, clicks: 0, navigation: 0, notes: 0 });
});
