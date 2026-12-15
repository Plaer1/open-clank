import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

const paths = new Set(['Empty']);
const binder = {accountId:'account-a', workspace:'default', catalogRevision:1, descriptor:{id:'default-journal', enabled:true, provider:'copal', displayName:'Journal', revision:1, source:{workspaceId:'default', corpus:'notes',root:[]}}};
const doc = (id,name,extra={}) => ({id,name,kind:'note',text:'Fixture',head:'h1',properties:{},links:[],relations:[],...extra});
const docs = [doc('built','OpenClank/Readme',{builtin:true}),doc('deep','Parent/Nested/Note'),
  doc('course','TreeHouse/Courses/courses/math-0123456789ab/course.json'),doc('personal','TreeHouse/Ideas')];
const page = '<script type="module">import Copal,{fixture} from "/static/js/copal.js";window.Copal=Copal;window.fixture=fixture;</script>';
const overrides = {'/static/js/copal.js':readFileSync('static/js/copal.js','utf8')+'\nexport const fixture={state,notesFeature};'};
const request = async (req,res) => {
  if (!req.url.startsWith('/api/')) return false;
  const json = obj => {res.setHeader('content-type','application/json');res.end(JSON.stringify(obj));};
  if (req.url.includes('/binders/folders')) {
    let raw='';for await(const part of req) raw+=part;
    const {operation,path}=JSON.parse(raw);
    if(operation==='add') paths.add(path.join('/'));
    if(operation==='remove') paths.delete(path.join('/'));
    json({paths:[...paths]});
  } else if(req.url.includes('projection=metadata')) json({projection:'metadata',snapshot:'journal-fixture',next_cursor:null,docs:docs.map(({text,...metadata})=>metadata)});
  else if(req.url.includes('/documents')) json({docs});
  else if(req.url.includes('/status')) json({account_id:'account-a',storage_namespace:'user:a'});
  else if(req.url.includes('/events')) {res.writeHead(200,{'content-type':'text/event-stream'});res.write(': fixture\n\n');}
  else json({value:{},tracks:[],floatingTodos:[]});
  return true;
};
await withCopalBrowser({page,request,overrides}, async ({evaluate,until}) => {
  await until('!!window.fixture');await evaluate("Copal.init(); Copal.open('notes')");
  await until("fixture.state.accountId==='account-a' && fixture.state.docs.some(d=>d.id==='deep')");
  await evaluate(`fixture.notesFeature.showJournal(${JSON.stringify(binder)},null,null)`);
  await until('document.querySelector(\'[data-note-tree-key="folder:Empty"]\')');
  await evaluate(`window.row=key=>document.querySelector('[data-note-tree-key="'+CSS.escape(key)+'"]');window.more=()=>document.querySelector('.copal-editor-explorer-overflow');window.command=label=>[...more().querySelectorAll('button')].find(b=>b.textContent===label)`);
  assert.equal(await evaluate("row('folder:OpenClank').textContent"),'Open Clank Guide');
  assert.equal(await evaluate("document.querySelectorAll('.copal-folder-menu').length"),0);
  assert.equal(await evaluate("!!row('folder:Parent/Nested')"),false);
  await evaluate("window.old=row('folder:Empty');row('folder:Parent').click()");
  assert.equal(await evaluate("old===row('folder:Empty') && !!row('folder:Parent/Nested')"),true);
  await evaluate("row('folder:TreeHouse').click()");
  assert.equal(await evaluate("!!row('document:personal') && !row('folder:TreeHouse/Courses')"),true);
  await evaluate("row('folder:Empty').click();more().open=true");
  await until("!!command('New subfolder')");
  await evaluate("command('New subfolder').click();const d=document.querySelector('dialog[open]');d.querySelector('input').value='Child';d.querySelector('.primary').click()");
  await until("!!row('folder:Empty/Child')");
  await evaluate("row('folder:Empty/Child').click();more().open=true");
  await until("!!command('Remove empty folder')");
  assert.match(await evaluate("document.querySelector('[data-journal-destination]').textContent"),/Empty\/Child/);
  assert.equal(await evaluate("!!command('New folder at Journal root')"),true);
  await evaluate("command('Remove empty folder').click()");await until("!row('folder:Empty/Child')");
  assert.deepEqual([...paths],['Empty']);
  console.log('Passed Journal guide and course provenance, lazy row identity, shared folder actions, nested creation, destination, removal and root action.');
});
