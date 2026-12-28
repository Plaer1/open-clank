import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

const paths = new Set(['Empty']);
const binder = {accountId:'account-a', workspace:'default', catalogRevision:1, descriptor:{id:'default-journal', enabled:true, provider:'copal', displayName:'Journal', revision:1, source:{workspaceId:'default', corpus:'notes',root:[]}}};
const doc = (id,name,extra={}) => ({id,name,kind:'note',text:'Fixture',head:'h1',properties:{},links:[],relations:[],...extra});
const docs = [doc('built','OpenClank/Readme',{builtin:true}),doc('deep','Parent/Nested/Note'),
  doc('course','TreeHouse/Courses/courses/math-0123456789ab/course.json'),doc('personal','TreeHouse/Ideas'),doc('a','Alpha'),doc('b','Bravo'),doc('c','Charlie')];
let metadataCalls=0;
let rejectMove=false;
const page = '<script type="module">import Copal,{fixture} from "/static/js/copal.js";window.Copal=Copal;window.fixture=fixture;</script>';
const overrides = {'/static/js/copal.js':readFileSync('static/js/copal.js','utf8')+'\nexport const fixture={state,notesFeature};'};
const request = async (req,res) => {
  if(req.url === '/editor') {res.setHeader('content-type','text/html');res.end(page);return true;}
  if (!req.url.startsWith('/api/')) return false;
  const json = obj => {res.setHeader('content-type','application/json');res.end(JSON.stringify(obj));};
  if (req.url.includes('/binders/folders')) {
    let raw='';for await(const part of req) raw+=part;
    const {operation,path}=JSON.parse(raw);
    if(operation==='add') paths.add(path.join('/'));
    if(operation==='remove') paths.delete(path.join('/'));
    json({paths:[...paths]});
  } else if(req.url.includes('/rename')) {
    let raw='';for await(const part of req) raw+=part;
    if(rejectMove) {res.statusCode=409;json({detail:'Duplicate destination'});}
    else {const id=decodeURIComponent(req.url.split('/documents/')[1].split('/')[0]);const item=docs.find(d=>d.id===id);item.name=JSON.parse(raw).name;item.head+='n';json(item);}
  } else if(req.url.includes('projection=metadata')) {
    metadataCalls++;
    const cursor=new URL(req.url,'http://fixture').searchParams.get('cursor');
    const rows=cursor==='two' ? docs.slice(6) : cursor==='one' ? docs.slice(5,6) : docs.slice(0,5);
    json({projection:'metadata',snapshot:'journal-fixture',next_cursor:cursor==='two' ? null : cursor==='one' ? 'two' : 'one',docs:rows.map(({text,...metadata})=>metadata)});
  }
  else if(req.url.includes('/documents')) json({docs});
  else if(req.url.includes('/status')) json({account_id:'account-a',storage_namespace:'user:a'});
  else if(req.url.includes('/events')) {res.writeHead(200,{'content-type':'text/event-stream'});res.write(': fixture\n\n');}
  else json({value:{},tracks:[],floatingTodos:[]});
  return true;
};
await withCopalBrowser({page,request,overrides}, async ({evaluate,until,cdp}) => {
  await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await until('!!window.fixture');await evaluate("Copal.init(); Copal.open('notes')");
  await until("fixture.state.accountId==='account-a' && fixture.state.docs.some(d=>d.id==='deep')");
  await evaluate(`fixture.notesFeature.showJournal(${JSON.stringify(binder)},null,null);fixture.notesFeature.showExplorer(true)`);
  await until('document.querySelector(\'[data-note-tree-key="folder:Empty"]\')');
  await evaluate(`window.row=key=>document.querySelector('[data-note-tree-key="'+CSS.escape(key)+'"]');window.more=()=>document.querySelector('.copal-editor-explorer-overflow');window.command=label=>[...more().querySelectorAll('button')].find(b=>b.textContent===label)`);
  await until("!!row('document:c')");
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
  await until("!!row('document:c')");
  assert(metadataCalls>=3);
  assert.equal(await evaluate("[...document.querySelectorAll('[data-journal-explorer] button')].some(b=>b.textContent==='Load more')"),false);
  await evaluate(`window.order=()=>[...document.querySelectorAll('[data-note-parent=""][data-document-id]')].map(r=>r.dataset.documentId).filter(id=>['a','b','c'].includes(id));window.drop=(id,target,after=false)=>{const data=new DataTransfer();data.setData('text/x-copal-document',id);const r=row('document:'+target).parentElement;const bounds=r.getBoundingClientRect();r.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:data,clientY:bounds.top+(after?bounds.height+1:-1)}));r.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}));};drop('c','a')`);
  await until("order().join() === 'c,a,b'");
  await evaluate("drop('c','b',true)");
  await until("order().join() === 'a,b,c'");
  await evaluate("drop('a','c',true)");
  await until("order().join() === 'b,c,a'");
  await evaluate("row('document:a').parentElement.querySelector('details').open=true");
  await until("[...row('document:a').parentElement.querySelectorAll('button')].some(b=>b.textContent==='Move up (manual order)')");
  await evaluate("[...row('document:a').parentElement.querySelectorAll('button')].find(b=>b.textContent==='Move up (manual order)').click()");
  await until("order().join() === 'b,a,c'");
  await evaluate("row('document:a').parentElement.querySelector('details').open=true");
  await until("[...row('document:a').parentElement.querySelectorAll('button')].some(b=>b.textContent==='Move down (manual order)')");
  await evaluate("[...row('document:a').parentElement.querySelectorAll('button')].find(b=>b.textContent==='Move down (manual order)').click()");
  await until("order().join() === 'b,c,a'");
  await evaluate('fixture.notesFeature.invalidateJournalDocuments()');
  await until("order().join() === 'b,c,a'");
  await evaluate(`fixture.notesFeature.showJournal(${JSON.stringify(binder)},null,null);fixture.notesFeature.showExplorer(true)`);
  await until("order().join() === 'b,c,a'");
  await evaluate("row('folder:Parent').click();row('folder:Parent/Nested').click()");
  await until("!!row('document:deep')");
  await evaluate("{const data=new DataTransfer();data.setData('text/x-copal-document','deep');row('folder:Empty').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}))}");
  await until("fixture.state.docs.find(d=>d.id==='deep').name==='Empty/Note'");
  assert.equal(docs.find(d=>d.id==='deep').name,'Empty/Note');
  rejectMove=true;
  await evaluate("{const data=new DataTransfer();data.setData('text/x-copal-document','b');row('folder:Empty').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}))}");
  await until("document.body.textContent.includes('Duplicate destination')");
  assert.equal(docs.find(d=>d.id==='b').name,'Bravo');
  await cdp('Page.reload');
  // CDP can acknowledge reload while the old execution context is retiring.
  await new Promise(resolve=>setTimeout(resolve,100));
  await until('!!window.fixture');
  await evaluate("Copal.init(); Copal.open('notes')");
  await until("fixture.state.accountId==='account-a' && fixture.state.docs.some(d=>d.id==='b')");
  await evaluate(`fixture.notesFeature.showJournal(${JSON.stringify(binder)},null,null);fixture.notesFeature.showExplorer(true)`);
  await until("[...document.querySelectorAll('[data-note-parent=\"\"][data-document-id]')].map(r=>r.dataset.documentId).filter(id=>['a','b','c'].includes(id)).join()==='b,c,a'");

  console.log('Passed automatic three-page continuation, persistent bidirectional sibling drops, folder document move, failed move rollback; Journal guide and course provenance, lazy row identity, shared folder actions, nested creation, destination, removal and root action.');
});
