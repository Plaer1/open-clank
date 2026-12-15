import { createWikiAuthoring } from './wikiAuthoring.js';


let stylesInstalled = false;
function installStyles() {
  if (stylesInstalled) return;
  stylesInstalled = true;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = '/static/css/copalWiki.css';
  document.head.append(link);
}

/** Wiki presentation over the shared Editor dispatcher. Documents, buffers,
 * selections, pins, recent history and native properties remain core-owned. */
export function createWikiWorkspace({ h, core }) {
  installStyles();
  let query = '', collection = 'all';
  let backlinkPanel = null, backlinkKey = null;
  let sidebarBody = null, sidebarScope = null;
  const authoring = createWikiAuthoring({ h,
    capture:() => core.capture(), isCurrent:target => core.isCurrent(target),
    documents:() => core.documents(), notify:message => core.notify(message),
    insertMedia:target => core.insertMedia(target),
  });
  function button(text, run, attrs = {}) {
    return h('button', { type:'button', class:'copal-btn', text, onclick:run, ...attrs });
  }
  function pages() {
    const docs = core.documents().filter(doc => doc.kind === 'wiki' || doc.recordKind === 'wikiArticle' || core.isOfficial?.(doc));
    const ids = collection === 'pinned' ? core.pinned() : collection === 'recent' ? core.recent() : null;
    return (ids ? ids.map(id => docs.find(doc => doc.id === id)).filter(Boolean) : docs)
      .filter(doc => `${doc.name}\n${doc.text || ''}\n${JSON.stringify(doc.properties || {})}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
      .sort((a, b) => ids ? ids.indexOf(a.id) - ids.indexOf(b.id) : String(a.name).localeCompare(String(b.name)));
  }
  function renderNavigation(nav) {
    const current = core.capture();
    const list = h('div', { class:'copal-wiki-pages', role:'list', 'aria-label':'Wiki pages' });
    for (const doc of pages()) list.append(h('button', { type:'button', class:'copal-wiki-page', role:'listitem',
      'aria-current':doc.id === current?.docId ? 'page' : null, onclick:() => core.open(doc.id) },
      h('strong', { text:doc.name }), h('span', { text:doc.readOnly || doc.builtin ? 'Read-only' : doc.properties?.summary || 'Article' })));
    if (!list.childElementCount) list.append(h('p', { class:'copal-empty-inline', text:query ? 'No matching pages.' : 'No pages in this collection.' }));
    nav.replaceChildren(list);
  }
  function navigation() {
    const target = core.capture();
    if (target.scope !== sidebarScope) {
      query = ''; collection = 'all';
      sidebarScope = target.scope;
    }
    const nav = h('div', { class:'copal-wiki-navigation-results' });
    const search = h('input', { type:'search', class:'copal-wiki-search', placeholder:'Search pages and content', 'aria-label':'Search Wiki', value:query });
    search.addEventListener('input', () => { query = search.value; renderNavigation(nav); });
    const collections = h('div', { class:'copal-wiki-collections', role:'group', 'aria-label':'Page collection' });
    for (const [id, label] of [['all','All pages'], ['recent','Recent'], ['pinned','Pinned']]) collections.append(button(label, () => {
      collection = id;
      for (const child of collections.children) child.setAttribute('aria-pressed', String(child.dataset.collection === id));
      renderNavigation(nav);
    }, { 'data-collection':id, 'aria-pressed':String(collection === id) }));
    const aside = h('nav', { class:'copal-wiki-navigation', 'aria-label':'Wiki navigation' },
      button('New page', core.create), search, collections, nav);
    renderNavigation(nav);
    const key = target?.docId ? JSON.stringify([target.scope,target.generation,target.docId,target.head]) : null;
    if (!key || key !== backlinkKey) {
      backlinkKey = key;
      backlinkPanel = key ? core.connections(target) : h('span');
    }
    if (key) aside.append(backlinkPanel);
    if (target?.readOnly) aside.append(h('span', { class:'copal-wiki-readonly', text:'This article is read-only.' }));
    if (core.manualFooter) aside.append(core.manualFooter());
    return aside;
  }

  function commands(target, add) {
    const missing = target.docId ? '' : 'Choose a page';
    add('wiki-pin', core.pinned().includes(target.docId) ? 'Unpin' : 'Pin', 'Go', () => core.pin(target.docId), missing);
    if (core.canCopy(target.doc)) add('wiki-editable-copy', 'Make editable copy', 'File', () => core.copy(target.doc));
    add('wiki-properties', 'Page properties', 'View', core.properties, missing);
    add('wiki-links', 'Links and relations', 'View', core.links, missing);
    const editing = target.editor && !target.readOnly ? '' : 'Open an editable page in Rich or Source view first.';
    for (const [id, label, run] of authoring.actions) add('wiki-' + id, label, 'Edit', run, editing);
  }

  function setEditorSidebar(body) {
    if (sidebarBody === body) return;
    const previous = sidebarBody?.querySelector(':scope > .copal-wiki-navigation');
    sidebarBody = body;
    if (!body) {
      previous?.remove();
      return;
    }
    body.replaceChildren(previous || navigation());
  }

  function decorate(shell) {
    shell?.classList.add('copal-wiki-workspace');
    if (sidebarBody?.isConnected) sidebarBody.replaceChildren(navigation());
  }
  return { decorate, commands, setEditorSidebar };
}
