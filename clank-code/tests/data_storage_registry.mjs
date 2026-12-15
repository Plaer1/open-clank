// node --test tests/data_storage_registry.mjs
// The storage key registry (static/js/storageKeys.js) against the code: every
// key the UI reads or writes is declared once, and storage.js and platform.js
// answer from it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { scanStorageKeys } from './data_storage_scan.mjs';
import { STORAGE_KEYS, describeKey, survivesUserSwitch } from '../static/js/storageKeys.js';
import { capability } from '../static/js/platform.js';

const STATIC = fileURLToPath(new URL('../static', import.meta.url));

// Uses whose key the text scan cannot follow (a key built by a function or
// passed in as a parameter). Each was read by hand on 2026-12-07 and its key
// is declared, or listed in the note as not resolvable by reading. A new use
// of this kind raises the count: declare its key, then raise this number.
const UNRESOLVED_USES = 217;

function memoryStorage({ failWith = null } = {}) {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: index => [...map.keys()][index] ?? null,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem(key, value) { if (failWith) throw failWith; map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
  };
}

test('every storage key used under static/js is declared in the registry', () => {
  const uses = scanStorageKeys(STATIC);
  assert.ok(uses.length > 500, `the scan found only ${uses.length} uses: it is not reading the tree`);
  const missing = [];
  for (const use of uses) {
    if (use.kind === 'exact' && !describeKey(use.key, use.area)) missing.push(`${use.file}:${use.line} ${use.area} '${use.key}'`);
    if (use.kind === 'prefix' && !STORAGE_KEYS.some(row => row[1] === use.area && (row[0].startsWith(use.key) || use.key.startsWith(row[0])))) missing.push(`${use.file}:${use.line} ${use.area} '${use.key}…'`);
    if (use.kind === 'member') assert.ok(STORAGE_KEYS.some(row => row[7] === use.key), `${use.file}:${use.line} uses KEYS.${use.key}, which the registry does not define`);
  }
  assert.deepEqual(missing, [], 'declare these keys in static/js/storageKeys.js');
  const unresolved = uses.filter(use => use.kind === 'unresolved');
  assert.ok(unresolved.length <= UNRESOLVED_USES, `${unresolved.length} storage uses cannot be followed by the scan (${UNRESOLVED_USES} known); the new ones are among: ${[...new Set(unresolved.map(use => use.file))].join(', ')}`);
});

test('the registry is well formed: one row per key and area, known field values, unique ids', () => {
  const seen = new Set(), ids = new Set();
  for (const [key, area, match, scope, shape, version, owner, id] of STORAGE_KEYS) {
    assert.ok(typeof key === 'string' && key.length > 0);
    assert.ok(!seen.has(`${area} ${key}`), `declared twice: ${area} ${key}`);
    seen.add(`${area} ${key}`);
    assert.ok(['local', 'session'].includes(area) && ['exact', 'prefix'].includes(match) && ['browser', 'account', 'workspace', 'chat'].includes(scope) && ['text', 'json'].includes(shape), key);
    assert.ok(Number.isInteger(version) && version >= 1 && typeof owner === 'string' && owner.endsWith('.js'), key);
    if (id) { assert.ok(!ids.has(id), `id used twice: ${id}`); ids.add(id); }
  }
  assert.equal(ids.size, 24, 'storage.js KEYS has 24 members');
});

test('describeKey: exact before prefix, longest prefix, area kept apart; the user-switch rule', () => {
  assert.equal(describeKey('openclank-theme').match, 'exact');
  assert.equal(describeKey('openclank-theme:scope:abc:pending').key, 'openclank-theme:scope:');
  assert.equal(describeKey('openclank-custom-themes:scope:abc').key, 'openclank-custom-themes:scope:');
  assert.equal(describeKey('openclank-custom-themes').match, 'exact');
  assert.equal(describeKey('ody-prefetch-sessions'), null, 'a session key answered for localStorage');
  assert.equal(describeKey('ody-prefetch-sessions', 'session').owner, 'js/sessions.js');
  assert.equal(describeKey('not-a-key-of-ours'), null);
  assert.equal(survivesUserSwitch('openclank-theme:scope:abc'), true);
  assert.equal(survivesUserSwitch('openclank.usage.scope.v2:abc'), false);
});

test('storage.js: KEYS comes from the registry, writes report failure, inventory() names what is not registered', async () => {
  const quota = Object.assign(new Error('full'), { name: 'QuotaExceededError', code: 22 });
  globalThis.localStorage = memoryStorage();
  globalThis.sessionStorage = memoryStorage();
  const warn = console.warn; console.warn = () => {};
  try {
    const Storage = await import('../static/js/storage.js');
    assert.equal(Storage.KEYS.THEME, 'openclank-theme');
    assert.equal(Storage.KEYS.WORKSPACE_ID, 'openclank-workspace-id');
    assert.equal(Object.isFrozen(Storage.KEYS), true);
    assert.equal(Storage.set('openclank-theme', 'x'), true);
    assert.equal(Storage.setJSON('stray-key', { a: 1 }), true);
    sessionStorage.setItem('ody-session-active', '1');
    const rows = Storage.inventory();
    assert.deepEqual(rows.map(row => [row.key, row.area, row.bytes, row.declared?.owner ?? null]), [
      ['openclank-theme', 'local', 2 * ('openclank-theme'.length + 1), 'js/theme.js'],
      ['stray-key', 'local', 2 * ('stray-key'.length + 7), null],
      ['ody-session-active', 'session', 2 * ('ody-session-active'.length + 1), 'js/sessions.js'],
    ]);
    globalThis.localStorage = memoryStorage({ failWith: quota });
    assert.equal(Storage.set('openclank-theme', 'y'), false);
    assert.equal(Storage.setJSON('openclank-theme', {}), false);
  } finally { console.warn = warn; delete globalThis.localStorage; delete globalThis.sessionStorage; }
});

test('capability(): one typed answer per capability and reason', () => {
  const quota = Object.assign(new Error('full'), { name: 'QuotaExceededError', code: 22 });
  const blocked = Object.assign(new Error('denied'), { name: 'SecurityError' });
  const answers = (name, env) => { const answer = capability(name, env); assert.ok(Object.isFrozen(answer)); return [answer.available, answer.reason]; };
  assert.deepEqual(answers('localStorage', { localStorage: memoryStorage() }), [true, '']);
  assert.deepEqual(answers('localStorage', { localStorage: memoryStorage({ failWith: quota }) }), [false, 'full']);
  assert.deepEqual(answers('localStorage', { localStorage: memoryStorage({ failWith: Object.assign(new Error('x'), { code: 1014 }) }) }), [false, 'full']);
  assert.deepEqual(answers('sessionStorage', { sessionStorage: memoryStorage({ failWith: blocked }) }), [false, 'unavailable']);
  assert.deepEqual(answers('localStorage', { get localStorage() { throw blocked; } }), [false, 'unavailable']);
  assert.deepEqual(answers('localStorage', {}), [false, 'unavailable']);
  const probe = memoryStorage(); capability('localStorage', { localStorage: probe });
  assert.equal(probe.length, 0, 'the probe key was left behind');
  assert.deepEqual(answers('serviceWorker', { navigator: { serviceWorker: {} }, isSecureContext: true }), [true, '']);
  assert.deepEqual(answers('serviceWorker', { navigator: { serviceWorker: {} }, isSecureContext: false }), [false, 'insecure-context']);
  assert.deepEqual(answers('serviceWorker', { navigator: {} }), [false, 'unsupported']);
  assert.deepEqual(answers('online', { navigator: { onLine: false } }), [false, 'offline']);
  assert.deepEqual(answers('online', { navigator: { onLine: true } }), [true, '']);
  assert.deepEqual(answers('online', {}), [true, '']);
  assert.deepEqual(answers('clipboard', { navigator: { clipboard: { writeText() {} } } }), [true, '']);
  assert.deepEqual(answers('clipboard', { navigator: {}, isSecureContext: false }), [false, 'insecure-context']);
  assert.deepEqual(answers('clipboard', { navigator: {}, isSecureContext: true }), [false, 'unsupported']);
  assert.deepEqual(answers('notifications', { Notification: { permission: 'granted' } }), [true, '']);
  assert.deepEqual(answers('notifications', { Notification: { permission: 'denied' } }), [false, 'denied']);
  assert.deepEqual(answers('notifications', { Notification: { permission: 'default' } }), [false, 'permission-needed']);
  assert.deepEqual(answers('notifications', {}), [false, 'unsupported']);
  assert.throws(() => capability('telepathy'), TypeError);
});
