import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const page = `<button data-copal-view="notes">Editor</button><a href="/editor" data-copal-view="notes">Editor</a><link rel="stylesheet" href="/static/style.css"><link rel="stylesheet" href="/static/js/workbenchMenu.css"><script type="module">
  import Copal, { fixture } from '/static/js/copal.js';
  Object.assign(window, { Copal, fixture });
</script>`;
const copal = readFileSync('static/js/copal.js', 'utf8');
const browser = `
window.browserCalls = [];
export function createFilesBrowser({id, container, isVisible, onClose, navigationOnly}) {
  if (navigationOnly) return {open:async () => {},getCurrentDirectory:() => null,cancelReveal(){},dispose(){}};
  const entry = { id, location:'Home', selection:null, isVisible, onClose, window:{get visible() { return isVisible(); }} };
  const event = name => window.browserCalls.push({id, name});
  entry.open = async () => {
    event('open');
    if (window.holdFilesOpen) {
      window.holdFilesOpen = false;
      await new Promise(resolve => { window.releaseFilesOpen = resolve; });
    }
    if (isVisible()) container.textContent = id;
  };
  entry.activate = () => event('activate');
  entry.deactivate = () => event('deactivate');
  entry.dispose = () => event('dispose');
  entry.currentPane = () => entry;
  return entry;
}`;
const docs = [
  {id:'note',name:'Keep.md',kind:'note',head:'1',text:'Kept text',properties:{},links:[],relations:[]},
  {id:'other',name:'Other.md',kind:'note',head:'2',text:'Other text',properties:{},links:[],relations:[]},
];
const request = (req, res) => {
  if (!req.url.startsWith('/api/')) return false;
  if (req.url.includes('/events')) {
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    res.write(': fixture\n\n');
    return true;
  }
  const value = req.url.includes('/documents') ? {docs}
    : req.url.includes('/status') ? {account_id:'account-a',storage_namespace:'user:a'}
    : {value:{},entries:[],tracks:[],floatingTodos:[]};
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify(value));
  return true;
};

await withCopalBrowser({ page, request, overrides:{
  '/static/js/copal.js':copal + '\nexport const fixture = { state, notesFeature };',
  '/static/js/files.js':browser,
} }, async ({ cdp, evaluate, until }) => {
  const resize = width => cdp('Emulation.setDeviceMetricsOverride', {width, height:820, mobile:false, deviceScaleFactor:1});
  await resize(1280);
  const start = async () => {
    await until('Boolean(window.Copal)');
    await evaluate("Copal.open('notes', false)");
    await until("fixture.state.docs.some(doc => doc.id === 'note') && !!document.querySelector('[data-editor-new-files-tab]')");
  };
  await start();
  await evaluate("fixture.notesFeature.open('note'); document.querySelector('[data-editor-mode-button=notes]').click()");
  await until("!!document.querySelector('[data-editor-text-landing]') && !document.querySelector('dialog[open]')");
  assert.equal(await evaluate("document.querySelector('[data-editor-text-landing] h2').textContent"), 'Open a file');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.copal-text-start-actions button')].map(button => button.textContent)"), ['Open file…', 'Open folder…', 'Browse files']);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.copal-text-start-recent button')].map(button => button.textContent)"), ['Keep']);
  await evaluate("document.querySelector('.copal-text-start-recent button').click()");
  await until(`!!document.querySelector('.copal-note-tab.active .copal-note-tab-label[title="Keep.md"]') && !document.querySelector('[data-editor-text-landing]')`);
  await evaluate("document.querySelector('[data-editor-mode-button=notes]').click()");
  await evaluate("document.querySelector('[data-editor-mode-button=graph]').click()");
  await until("!!document.querySelector('[data-editor-graph-tab].active') && !!document.querySelector('.copal-note-group-body > .copal-editor-graph:not([hidden])')");
  await evaluate("Copal.open('graph', false)");
  assert.equal(await evaluate("document.querySelectorAll('[data-editor-graph-tab]').length"), 1);
  for (const launcher of ['button[data-copal-view=notes]', 'a[data-copal-view=notes]']) {
    await evaluate(`document.querySelector('${launcher}').click()`);
    await until("!!document.querySelector('[data-editor-text-tab].active') && !!document.querySelector('[data-editor-text-landing]')");
    assert.equal(await evaluate("location.pathname + location.search"), '/editor');
    await evaluate("document.querySelector('[data-editor-graph-tab] button').click()");
    await until("!!document.querySelector('[data-editor-graph-tab].active')");
  }
  await evaluate("document.querySelector('[data-editor-text-tab] button').click()");
  await until("!!document.querySelector('[data-editor-text-landing]')");
  await evaluate("document.querySelector('[data-editor-graph-tab] button').click()");
  await until("document.querySelector('.copal-editor-graph-body').childElementCount > 0");
  await evaluate("document.querySelector('[data-editor-graph-tab] .copal-note-tab-close').click()");
  await until("!document.querySelector('[data-editor-graph-tab]') && !document.querySelector('.copal-editor-graph:not([hidden])')");
  await evaluate("fixture.notesFeature.open('note'); document.querySelector('[data-editor-files-button]').click()");
  await until('!!Copal.getActiveFilesBrowser()');
  const first = await evaluate(`(() => {
    const browser = Copal.getActiveFilesBrowser();
    Object.assign(browser,{location:'Private fixture folder',selection:'fixture-sealed-reference'});
    return browser.id;
  })()`);
  const folderShortcut = '.copal-editor-mode-buttons > :is([data-editor-files-button],[data-editor-explorer-button])';
  assert.equal(await evaluate(`document.querySelectorAll('${folderShortcut}').length`), 1);
  assert.equal(await evaluate(`document.querySelector('${folderShortcut}').matches(':first-child.active[aria-current="page"]')`), true);

  await evaluate("document.querySelector('[data-editor-new-files-tab]').click()");
  await until(`Copal.getActiveFilesBrowser()?.id !== ${JSON.stringify(first)} && !!Copal.getActiveFilesBrowser()`);
  const second = await evaluate("Copal.getActiveFilesBrowser().id");
  assert.equal(await evaluate("Copal.getActiveFilesBrowser().location"), 'Home');
  await evaluate("Copal.getActiveFilesBrowser().location = 'Second folder'");

  await evaluate("document.querySelector('[data-editor-tab-empty]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
  await until("document.querySelectorAll('[data-editor-files-tab]').length === 3 && !!Copal.getActiveFilesBrowser()");
  const third = await evaluate("Copal.getActiveFilesBrowser().id");
  assert.notEqual(third, second);
  await evaluate("document.querySelector('[data-editor-files-tab].active .copal-note-tab-close').click()");
  await until("document.querySelectorAll('[data-editor-files-tab]').length === 2 && !!Copal.getActiveFilesBrowser()");
  assert.equal(await evaluate(`window.browserCalls.filter(event => event.id === ${JSON.stringify(third)} && event.name === 'dispose').length`), 1);

  await evaluate(`document.querySelector('[data-editor-files-tab="${first}"] .copal-note-tab-label').click()`);
  await until(`Copal.getActiveFilesBrowser()?.id === ${JSON.stringify(first)}`);
  assert.deepEqual(await evaluate("(({location,selection}) => [location,selection])(Copal.getActiveFilesBrowser())"), ['Private fixture folder','fixture-sealed-reference']);
  assert.equal(await evaluate("document.querySelectorAll('[data-editor-files-panel]').length"), 1);

  await evaluate("document.querySelector('.copal-note-tab-label[title=\"Keep.md\"]').click()");
  await until("!Copal.getActiveFilesBrowser() && !document.querySelector('[data-editor-files-panel]')");
  await evaluate(`document.querySelector('[data-editor-files-tab="${second}"] .copal-note-tab-label').click()`);
  await until(`Copal.getActiveFilesBrowser()?.id === ${JSON.stringify(second)}`);
  assert.equal(await evaluate("Copal.getActiveFilesBrowser().location"), 'Second folder');
  await evaluate("fixture.state.windows.get('notes').window.minimize()");
  await until("!Copal.getActiveFilesBrowser()");
  await evaluate("Copal.open('notes', false)");
  await until(`Copal.getActiveFilesBrowser()?.id === ${JSON.stringify(second)}`);
  assert.equal(await evaluate("Copal.getActiveFilesBrowser().location"), 'Second folder');

  await evaluate("window.holdFilesOpen = true; window.pendingFilesOpen = Copal.openFilesTab({newTab:true}); true");
  await until("typeof window.releaseFilesOpen === 'function'");
  await evaluate("document.querySelector('[data-editor-files-tab].active .copal-note-tab-close').click()");
  await until("document.querySelectorAll('[data-editor-files-tab]').length === 2");
  assert.equal(await evaluate("window.releaseFilesOpen(); window.pendingFilesOpen"), null);
  await until(`Copal.getActiveFilesBrowser()?.id === ${JSON.stringify(second)}`);
  await evaluate("Copal.close('notes', false)");
  await until("!fixture.state.windows.get('notes').window.visible && !Copal.getActiveFilesBrowser()");
  await evaluate("Copal.open('notes', false)");
  await until(`Copal.getActiveFilesBrowser()?.id === ${JSON.stringify(second)}`);
  assert.equal(await evaluate("Copal.getActiveFilesBrowser().location"), 'Second folder');

  const saved = await evaluate(`(() => {
    const value = Object.entries(localStorage).find(([key]) => key.includes('openclank-copal-notes-layout'))?.[1];
    return value && JSON.parse(value);
  })()`);
  assert.deepEqual(saved.root.tabs.filter(leaf => leaf.view === 'files'),
    [first,second].map(id => ({type:'leaf',id,docId:null,view:'files',pinned:false})));
  assert.equal(saved.activeLeafId, second);
  assert.doesNotMatch(JSON.stringify(saved), /fixture-sealed-reference|Private fixture folder|Second folder/);

  await evaluate("history.replaceState(null, '', '/')"); // The static fixture serves its shell at /.
  const previousTimeOrigin = await evaluate('performance.timeOrigin');
  await cdp('Page.reload');
  await until(`performance.timeOrigin !== ${previousTimeOrigin} && Boolean(window.Copal)`);
  await start();
  await until(`Copal.getActiveFilesBrowser()?.id === ${JSON.stringify(second)}`);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-editor-files-tab]')].map(el => el.dataset.editorFilesTab)"), [first, second]);
  assert.equal(await evaluate("Copal.getActiveFilesBrowser().location"), 'Home');
  await evaluate("fixture.notesFeature.open('note'); document.querySelector('.active-group [data-orb-split-menu]').click()");
  await until("document.querySelector('.active-group [data-orb-split=right]').getClientRects().length");
  await evaluate("document.querySelector('.active-group [data-orb-split=right]').click()");
  await until("document.querySelectorAll('.copal-note-group').length===2 && document.querySelector('[data-stored-orientation=horizontal]')");
  assert.equal(await evaluate("document.activeElement.closest('[data-group-id]')?.getAttribute('aria-label')"),'Editor pane 2');
  await evaluate("document.querySelector('.active-group [data-orb-split-menu]').click();document.querySelector('.active-group [data-orb-split=below]').click()");
  await until("document.querySelectorAll('.copal-note-group').length===3 && document.querySelector('[data-stored-orientation=vertical]')");
  for (const width of [768,375,320]) {
    await resize(width);
    await until("document.querySelectorAll('.copal-note-group').length===1 && document.querySelector('.orb-pane-picker')?.options.length===3");
    assert.equal(await evaluate("!!document.querySelector('.copal-notes-explorer')"), false);
    assert.equal(await evaluate("document.body.scrollWidth <= innerWidth && [...document.querySelectorAll('.copal-notes-main,.copal-note-tabs,.copal-note-view-header')].every(e => e.scrollWidth <= e.clientWidth + 1)"), true);
    await evaluate("document.querySelector('[data-orb-sidebar-toggle]').click()");
    await until("document.querySelector('.copal-shell-scrim') && document.querySelector('.copal-notes-explorer')");
    if (width === 768) {
      await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    } else await evaluate("document.querySelector('.copal-shell-scrim').click()");
    await until("document.activeElement.matches('[data-orb-sidebar-toggle]')");
    await evaluate("{ const p=document.querySelector('.orb-pane-picker'); p.selectedIndex="+(width===375?0:2)+";p.dispatchEvent(new Event('change')); }");
    assert.equal(await evaluate("document.querySelector('.active-group').getAttribute('aria-label')"), width===375?'Editor pane 1':'Editor pane 3');
  }
  await resize(1280);
  await until("document.querySelectorAll('.copal-note-group').length===3");
  await evaluate("history.replaceState(null,'','/')");
  const splitOrigin = await evaluate('performance.timeOrigin');
  await cdp('Page.reload');
  await until(`performance.timeOrigin !== ${splitOrigin} && Boolean(window.Copal)`);
  await start();
  await until("document.querySelectorAll('.copal-note-group').length===3");
  await evaluate("document.querySelector('.active-group [data-orb-split-menu]').click();document.querySelector('.active-group [data-orb-focus-pane]').click()");
  assert.equal(await evaluate("document.activeElement.closest('[data-group-id]')?.getAttribute('aria-label')"),'Editor pane 1');
  await until("!!document.querySelector('.active-group .cm-content')");
  await evaluate("document.querySelector('.active-group .cm-content').focus()");
  await cdp('Input.insertText',{text:'split draft fixture'});
  await until("document.querySelector('.active-group .cm-content').textContent.includes('split draft fixture')");
  for (const pane of [3,2]) {
    await evaluate(`(() => {const pane = document.querySelector('[aria-label="Editor pane ${pane}"]');pane.querySelector('[data-orb-split-menu]').click();pane.querySelector('[data-orb-close-pane]').click();})()`);
    await until('document.querySelectorAll(".copal-note-group").length===' + (pane-1));
  }
  assert.equal(await evaluate("document.querySelector('.active-group .cm-content').textContent.includes('split draft fixture')"), true);
  const originating = await evaluate(`(async () => {
    const { splitWorkspaceGroup, groupForLeaf, findWorkspaceLeaf } = await import('/static/js/copal/notesWorkspace.js');
    const context = fixture.state.windows.get('notes');
    const workspace = context.noteWorkspace;
    const siblingLeaf = splitWorkspaceGroup(workspace,workspace.root.id,fixture.state.docs.find(doc => doc.id === 'note'));
    context.selected = 'note';
    fixture.notesFeature.render();
    const sibling = groupForLeaf(context.noteWorkspace,siblingLeaf.id);
    const opened = await fixture.notesFeature.openFilesTab({groupId:sibling.id,newTab:true});
    const fileLeaf = findWorkspaceLeaf(context.noteWorkspace,opened.id);
    const doc = fixture.notesFeature.open('other',{intent:'current'});
    return {
      sameGroup:groupForLeaf(context.noteWorkspace,doc.id)?.id === sibling.id,
      retained:findWorkspaceLeaf(context.noteWorkspace,opened.id)?.id === fileLeaf.id,
      active:findWorkspaceLeaf(context.noteWorkspace)?.docId,
    };
  })()`);
  assert.deepEqual(originating,{sameGroup:true,retained:true,active:'other'});
  await evaluate("Copal.open('graph',false)");
  await until("fixture.state.view === 'graph' && !!document.querySelector('.copal-editor-graph-body > *')");
  await evaluate(`(() => {
    const primary = [...document.querySelectorAll('.copal-note-group')].find(group => !group.querySelector('.copal-editor-graph'));
    primary.querySelector('.copal-note-tab-label[title="Keep.md"]').click();
  })()`);
  await until("fixture.state.view === 'notes' && !!document.querySelector('.copal-editor-graph:not([hidden]) .copal-editor-graph-body > *')");
  await evaluate("document.querySelector('.copal-editor-graph-body').focus()");
  await until("fixture.state.view === 'graph' && fixture.state.windows.get('notes').graphMode.graphMenu.element.hidden === false");
  await evaluate("document.querySelector('.copal-note-group:not(.active-group) .copal-note-leaf').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
  await until("fixture.state.view === 'notes' && document.querySelector('.copal-editor-graph-body').getClientRects().length && fixture.state.windows.get('notes').graphMode.graphMenu.element.hidden");
  console.log('Passed Files rail, plus, blank strip, warm tabs, close during open, minimize/restore, cold restore, and document activation in the originating group.');
});
