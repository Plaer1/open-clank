import test from 'node:test';
import assert from 'node:assert/strict';
import { mountLearningExtensions } from '../static/js/copal/learningExtensions.js';
import { installHumanActivity } from '../static/js/humanActivity.js';

const settle = () => new Promise(resolve => setImmediate(resolve));

test('session draft survives failure and retry credits one confirmed creation', async t => {
  const doc = globalThis.document = new EventTarget();
  const win = globalThis.window = new EventTarget();
  doc.body = { dataset: { accountId: 'alice' } };
  win.navigator = {};
  doc.createElement = tag => ({
    tag, ownerDocument: doc, style: {}, dataset: {}, children: [],
    append(node) { this.children.push(node); },
    remove() { this.removed = true; },
    setAttribute() {},
    closest(selector) {
      return selector === 'textarea[data-human-note-create]' && 'humanNoteCreate' in this.dataset ? this : null;
    },
  });
  const notes = [];
  const collector = installHumanActivity({ doc, win, isPrivate: () => false,
    async send(url, init) {
      const { counts } = JSON.parse(init.body);
      if (counts) notes.push(counts.notes);
      return Response.json({ account_id: 'alice', human: { enabled: true, generation: 1 } });
    } });
  t.after(() => {
    collector.dispose();
    delete globalThis.document;
    delete globalThis.window;
  });
  await collector.ready;
  const edits = [];
  const options = {
    chatId: 'chat', accountId: 'alice', isCurrent: () => true,
    async fetcher(path, init) {
      if (init.method === 'GET') return Response.json({ doc: null });
      const edit = JSON.parse(init.body);
      edits.push(edit);
      if (edits.length === 1) return Response.json({}, { status: 503 });
      return Response.json({ outcome: edit.base ? 'committed' : 'created', doc: { id: 'note', head: 'v2' } });
    },
  };
  const root = doc.createElement('div');
  const dispose = mountLearningExtensions(root, options);
  t.after(dispose);
  const panel = root.children[0];
  panel.open = true;
  panel.ontoggle();
  await settle();
  const [, area, status, retry] = panel.children;
  assert.equal(edits.length, 0);
  function edit(text) {
    area.value = text;
    area.oninput({ type: 'input', target: area, isTrusted: true });
    area.onkeydown({ ctrlKey: true, key: 's', preventDefault() {} });
  }
  edit('# Draft');
  await settle();
  assert.match(status.textContent, /failed/);
  assert.equal(area.value, '# Draft');
  await collector.flush();
  assert.deepEqual(notes, []);
  await retry.onclick();
  assert.deepEqual(edits[0], edits[1]);
  assert.equal(status.textContent, 'Saved');
  edit('# Changed');
  await settle();
  assert.equal(edits[2].base, 'v2');
  await collector.flush();
  assert.deepEqual(notes, [1]);
  doc.dispatchEvent(new Event('openclank:auth-context-changed'));
  assert.ok(panel.removed);
});
