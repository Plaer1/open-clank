import assert from 'node:assert/strict';
import { createDocumentSources } from '../static/js/copal/documentSources.js';
import { createJournalDocuments } from '../static/js/copal/journalDocuments.js';

const scope = { accountId:'alice', workspace:'default', storageNamespace:'user:alice', epoch:1 };
let activeScope = scope;
let failPlanning;
const planning = new Promise((resolve, reject) => { failPlanning = reject; });
const binder = { accountId:'alice', workspace:'default', catalogRevision:1,
  descriptor:{ id:'my-journal', revision:3, source:{ workspaceId:'default', corpus:'notes', root:['Journal'] } } };
let catalogCalls = 0;
let bodyCalls = 0;
let pendingBody;
const sources = createDocumentSources({ currentScope:() => activeScope, binders:() => { catalogCalls += 1; return Promise.resolve({ accountId:'alice' }); },
  api(path, options) {
    if (path === '/planning') return planning;
    if (path === '/documents?hidden=include') return Promise.resolve({ docs:[{ id:'elsewhere' }] });
    if (path === '/documents/read-selected') {
      assert.equal(options.readOnly, true);
      const { ids } = JSON.parse(options.body);
      return Promise.resolve({docs:[{id:'other-tab',head:'its-head',text:'Saved tab'}], missing:ids.filter(id => id === 'gone')});
    }
    if (path.startsWith('/documents/b?')) {
      bodyCalls += 1;
      assert.match(path, /expected_head=head-b$/);
      return new Promise(resolve => { pendingBody = resolve; });
    }
    const query = new URL(path, 'http://test').searchParams;
    assert.equal(query.get('directory'), 'Journal');
    assert.equal(query.get('hidden'), 'exclude');
    const second = query.get('cursor') !== null;
    if (second) assert.equal(query.get('snapshot'), 'snapshot');
    return Promise.resolve({ projection:'metadata', snapshot:'snapshot', next_cursor:second ? null : '1',
      docs:[second ? {id:'b', head:'head-b'} : {id:'a', head:'head-a'}] });
  },
});

const seen = [];
const callbacks = Object.fromEntries(['documents','planning','binders'].map(source => [source, result => seen.push([source,result.status])]));
const refresh = sources.refresh(scope, callbacks);
await Promise.all([refresh.documents, refresh.binders, sources.binders(scope)]);
assert.deepEqual(seen.sort(), [['binders','fulfilled'], ['documents','fulfilled']]);
assert.equal(catalogCalls, 1);
assert.deepEqual((await sources.selected(scope, ['other-tab','gone'])).map(doc => doc.id), ['other-tab']);
await assert.rejects(sources.selected(scope, ['other-tab','unexpected']), /could not be verified/);

let redraw;
let activeBinder = binder;
const journal = createJournalDocuments({ loadPage:(...args) => sources.journalPage(scope, ...args),
  render:() => redraw(), isCurrent:selection => selection === activeBinder });
const firstPage = new Promise(resolve => { redraw = resolve; });
const pages = journal.get(binder, { hidden:false, sort:'name' });
activeBinder = structuredClone(binder);
assert.equal(journal.get(activeBinder, { hidden:false, sort:'name' }), pages);
await firstPage;
assert.deepEqual(pages.docs.map(doc => doc.id), ['a']);
await pages.more();
assert.deepEqual(pages.docs.map(doc => doc.id), ['a','b']);
assert.equal(pages.cursor, null);
assert.equal(bodyCalls, 0);

const later = sources.body(scope, 'b', 'head-b');
const duplicate = sources.body(scope, 'b', 'head-b');
await Promise.resolve();
assert.equal(bodyCalls, 1);
pendingBody({ id:'b', head:'head-b', text:'selected text only' });
assert.equal((await later).text, 'selected text only');
assert.equal(await duplicate, await later);

const oldScope = sources.body(scope, 'b', 'head-b');
await Promise.resolve();
activeScope = { ...scope, accountId:'bob', epoch:2 };
sources.invalidate();
pendingBody({ id:'b', head:'head-b', text:'old scope' });
await assert.rejects(oldScope, error => error.code === 'stale_scope');
failPlanning(new Error('Planning offline'));
await refresh.planning;
assert.deepEqual(seen.at(-1), ['planning','rejected']);

const forbidden = Object.assign(new Error('Forbidden'), {status:403});
let authorityChanges = 0;
const restricted = createDocumentSources({ currentScope:() => activeScope,
  binders:() => Promise.reject(forbidden), api:() => Promise.reject(forbidden),
  onAuthorityFailure:() => { authorityChanges += 1; } });
await assert.rejects(restricted.binders(activeScope), forbidden);
assert.equal(authorityChanges, 0);
await assert.rejects(restricted.body(activeScope, 'b', 'head-b'), forbidden);
assert.equal(authorityChanges, 1);
