import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const page = `<!doctype html><link rel="stylesheet" href="/static/style.css"><main id="app"></main>
<script type="module">
import Copal, { fixtureState } from '/static/js/copal.js';
import { initCustomContextMenu } from '/static/js/custom-context-menu.js';
window.uiModule = { showToast:message => { window.lastToast=message; } };
await initCustomContextMenu(); await Copal.init(location.origin); await Copal.open('notes');
window.ctx = fixtureState; window.explorer = () => fixtureState.windows.get('notes')?.noteFilesExplorer?.browser;
</script>`;
const source = readFileSync(new URL('../static/js/copal.js', import.meta.url),'utf8');
const folder = (id, caps = ['stat','children','read','write','rename']) => ({
  id, ref:'ref-' + id, name:id, provider:'host', kind:'folder', capabilities:caps,
});
const rows = [folder('project')];
let savedPlace = null;
let created = null;
let revealCount = 0;
let inside = true;
const children = [folder('nested'),folder('readonly',['stat','children','read']), { ...folder('sample.md',['stat','open','rename']), kind:'file' }];
await withCopalBrowser({ page, overrides:{ '/static/js/copal.js':source+'\nexport {state as fixtureState};' }, request:async (req,res) => {
  const path = new URL(req.url,'http://fixture').pathname;
  if (!path.startsWith('/api/')) return false;
  let body = {};
  if (req.method === 'POST') { let raw=''; for await (const chunk of req) raw+=chunk; body=JSON.parse(raw||'{}'); }
  let value={};
  if (path === '/api/auth/status') value={username:'tester',account_id:'a',authenticated:true};
  if (path === '/api/copal/status') value={account_id:'a',storage_namespace:'test'};
  if (path === '/api/copal/documents') value={docs:[]};
  if (path === '/api/copal/events') {res.writeHead(200,{'content-type':'text/event-stream'});res.end(': hello\n\n');return true;}
  if (path === '/api/files-v1/roots') value={entries:[folder('host',['children','read'])],policy_generation:1};
  if (path === '/api/files-v1/children') value={entries:body.parent_ref==='ref-host'?rows:body.parent_ref==='ref-project'?children:body.parent_ref==='ref-nested'&&created?[created]:[],next_cursor:null,sort_keys:['name']};
  if (path === '/api/files-v1/workspaces') value={entries:[]};
  if (path === '/api/files-v1/places') {
    if (req.method === 'POST') { assert.equal(body.resource_ref,'ref-nested');savedPlace={...folder('nested'),place_id:'place-0123456789abcdef0123456789abcdef'};value={resource:savedPlace}; }
    else value={entries:savedPlace?[savedPlace]:[]};
  }
  if (path === '/api/files-v1/create-directory') {
    assert.equal(body.parent_ref,'ref-nested');
    assert.equal(body.name,'inside');
    created=folder('inside');value={resource:created,items:[{outcome:'committed'}]};
  }
  if (path === '/api/files-v1/reveal') { ++revealCount;value={ancestors:[rows[0],inside ? children[0] : children[1]],resource:{id:'draft'}}; }
  if (path === '/api/files-v1/stat') value={resource:children.find(row=>row.ref===body.resource_ref)};
  if (path === '/api/files-v1/action') { assert.equal(body.resource_ref,'ref-nested'); children[0]={...children[0],name:'renamed'};value={resource:children[0]}; }
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value));return true;
}},async ({evaluate,until})=>{
  await until('typeof window.explorer === "function" && !!window.explorer()');
  await until('!!document.querySelector(\'[data-tree-resource-id="nested"] > .files-tree-row\')');
  const menu = async selector => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:80,clientY:100}))`);
    await until('!!document.getElementById("openclank-context-menu")');
    return evaluate(`Array.from(document.querySelectorAll('#openclank-context-menu [data-command]'),n=>n.dataset.command)`);
  };
  const nested = '[data-files-tree] [data-tree-resource-id="nested"]';
  for (const suffix of [' > .files-tree-row .files-tree-toggle',' > .files-tree-row .files-tree-icon',' > .files-tree-row .files-tree-label','',' > .files-tree-row']) {
    const ids=await menu(nested+suffix);
    for (const id of ['editor-tree-new-folder','editor-tree-new-file','editor-tree-rename','editor-tree-favorite']) assert(ids.includes(id),suffix+' '+id+' '+ids);
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
  }
  await evaluate(`const focusedItem=document.querySelector(${JSON.stringify(nested)}); focusedItem.focus(); focusedItem.dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true}));`);
  await until('!!document.querySelector("#openclank-context-menu [data-command=editor-tree-favorite]")');
  await evaluate('document.querySelector("[data-command=editor-tree-favorite]").click()');
  await until(`!!document.querySelector('[data-files-favorites] [data-tree-resource-id="nested"]')`);
  assert(savedPlace);
  await menu(nested+' > .files-tree-row');
  await evaluate('document.querySelector("[data-command=editor-tree-new-folder]").click()');
  await until('!!document.querySelector("#styled-prompt-input")');
  await evaluate('document.querySelector("#styled-prompt-input").value="inside";document.querySelector("#styled-prompt-ok").click()');
  await until(`document.querySelector('[data-files-tree] [data-tree-resource-id="nested"]').getAttribute('aria-expanded') === 'true'`);
  await until(`!!document.querySelector('[data-files-tree] [data-tree-resource-id="inside"]')`);
  await evaluate(`ctx.docs.push({id:'scratch',sourceKind:'host',resourceRef:'ref-draft'}); const owner=ctx.windows.get('notes'); (owner.noteDrafts ||= new Map()).set('scratch',{});`);
  await menu(nested+' > .files-tree-row');
  await evaluate('document.querySelector("[data-command=editor-tree-rename]").click()');
  await until('document.querySelector("#styled-prompt-title")?.textContent === "Rename folder"');
  await evaluate('document.querySelector("#styled-prompt-input").value="blocked";document.querySelector("#styled-prompt-ok").click()');
  await until("window.lastToast === 'Close the files open in this folder before renaming it.'");
  assert.equal(children[0].name,'nested');
  assert.equal(revealCount,1);
  inside=false;
  await menu(nested+' > .files-tree-row');
  await evaluate('document.querySelector("[data-command=editor-tree-rename]").click()');
  await until('document.querySelector("#styled-prompt-title")?.textContent === "Rename folder"');
  await evaluate('document.querySelector("#styled-prompt-input").value="renamed";document.querySelector("#styled-prompt-ok").click()');
  await until(`document.querySelector('[data-files-tree] [data-tree-resource-id="nested"] > .files-tree-row .files-tree-label').textContent === 'renamed'`);
  const fileActions=await menu('[data-files-tree] [data-tree-resource-id="sample.md"] > .files-tree-row');
  assert(fileActions.includes('editor-tree-rename') && !fileActions.includes('editor-tree-new-folder') && !fileActions.includes('editor-tree-favorite'));
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
  const readonly=await menu('[data-files-tree] [data-tree-resource-id="readonly"] > .files-tree-row');
  assert(!readonly.includes('editor-tree-new-folder') && !readonly.includes('editor-tree-rename'));
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
  await evaluate(`explorer().setEditorRoot({id:'project',ref:'ref-project',provider:'host',kind:'folder',name:'project',capabilities:['children','stat','write']},true)`);
  await until(`!!document.querySelector('[data-files-editor-root] [data-tree-resource-id="project"]')`);
  const blank=await menu('[data-files-editor-root]');
  assert(blank.includes('editor-tree-new-folder') && !blank.includes('editor-tree-rename'));
  console.log('Mounted Editor Explorer passed full-row and focused-item context capture, nested creation, Places, and read-only restrictions.');
});
