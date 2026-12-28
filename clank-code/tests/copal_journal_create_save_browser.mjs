import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';
const binder={accountId:'account-a',workspace:'default',catalogRevision:1,descriptor:{id:'journal',revision:1,enabled:true,provider:'copal',source:{workspaceId:'default',corpus:'notes',root:[]}}};
let failNext=false;
const docs=[{id:'seed',name:'Existing',kind:'note',head:'seed-head',text:'Existing',properties:{},relations:[],links:[]}],posts=[],writes=[];
const page='<script type="module">import Copal,{fixture} from "/static/js/copal.js";window.Copal=Copal;window.fixture=fixture;</script>';
const overrides={'/static/js/copal.js':readFileSync('static/js/copal.js','utf8')+'\nexport const fixture={state,notesFeature,acceptJournalCatalog};'};
overrides['/static/js/copal/notesFeature.js']=readFileSync('static/js/copal/notesFeature.js','utf8').replace('updateJournalRow:doc =>','testCreateNew:createNew, testJournalPage:()=>journalPage(ensureWorkspace()), updateJournalRow:doc =>');
const request=async(req,res)=>{
 if(!req.url.startsWith('/api/'))return false;
 const url=new URL(req.url,'http://fixture'),path=url.pathname;
 const json=o=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(o));};
 if(path.endsWith('/status'))json({account_id:'account-a',storage_namespace:'user:a'});
 else if(path.endsWith('/events')){res.writeHead(200,{'content-type':'text/event-stream'});res.write(': fixture\n\n');}
 else if(path.endsWith('/binders/folders'))json({paths:[]});
 else if(path.endsWith('/documents')){
  if(req.method==='POST'){
   let raw='';for await(const part of req)raw+=part;const p=JSON.parse(raw);posts.push(p);
   const id='created-'+posts.length,doc={id,name:p.name,text:p.content,kind:p.kind,head:'h0',properties:{},relations:[],links:[],resource:{key:{accountId:'account-a',workspaceId:'default',provider:'copal',resourceId:id},revision:{kind:'copalHead',value:'h0'},representation:'nativeNote',capabilities:{read:true,edit:true},locator:{displayName:p.name,locationLabel:p.name}}};docs.push(doc);json({doc});
  }else if(url.searchParams.get('projection')==='metadata')json({projection:'metadata',snapshot:'s'+posts.length,next_cursor:null,docs:docs.filter(d=>(d.kind==='wiki'?'wiki':'notes')===url.searchParams.get('corpus')).map(({text,...rest})=>rest)});
  else json({docs});
 }else if(path.includes('/documents/')){
  const doc=docs.find(d=>d.id===path.split('/').at(-1));
  if(req.method==='PUT'){if(failNext){failNext=false;res.statusCode=503;json({detail:'Fixture write unavailable'});return true;}let raw='';for await(const part of req)raw+=part;const p=JSON.parse(raw);writes.push(p);assert.equal(p.base,doc.head);doc.text=p.content;doc.head='h'+writes.length;doc.resource.revision.value=doc.head;json({outcome:'committed',actionId:p.actionId,doc});}else json(doc);
 }else json({value:{},tracks:[],floatingTodos:[]});return true;
};
await withCopalBrowser({page,overrides,request},async({evaluate,until,cdp,url})=>{
 await until('!!window.fixture');await evaluate("Copal.init();Copal.open('notes')");await until("fixture.state.accountId==='account-a' && fixture.state.documentsLoaded");
 await evaluate("fixture.notesFeature.open('seed',{mode:'source',intent:'newTab'})");
 await evaluate(`fixture.acceptJournalCatalog(${JSON.stringify({accountId:'account-a',revision:1,configuredIds:['journal'],descriptors:{journal:binder.descriptor}})});fixture.notesFeature.showJournal(${JSON.stringify(binder)},null,null)`);
 await until("fixture.notesFeature.testJournalPage()?.snapshot");
 await evaluate("fixture.notesFeature.testCreateNew();var d=document.querySelector('dialog[open]');d.querySelector('[name=name]').value='New page';d.querySelector('[name=content]').value='Starting text';d.querySelector('.primary').click()");
 await until("fixture.state.docs.some(d=>d.id==='created-1') && !document.querySelector('dialog[open]')");
 await until("fixture.notesFeature.testJournalPage()?.snapshot");
 assert.equal(await evaluate("fixture.notesFeature.testJournalPage().docs.some(d=>d.id==='created-1')"),true,'committed page appears in Journal immediately');
 await evaluate("fixture.notesFeature.queueSave(fixture.state.docs.find(d=>d.id==='created-1'),'Latest exact text');window.saved=fixture.notesFeature.flushDocument('created-1')");assert.equal(await evaluate('saved'),true);
 assert.equal(docs.find(d=>d.id==='created-1').text,'Latest exact text');assert.equal(posts.length,1);assert.equal(writes.length,1);
 const create = async (name, content) => {
  await evaluate(`fixture.notesFeature.testCreateNew();var d=document.querySelector('dialog[open]');d.querySelector('[name=name]').value=${JSON.stringify(name)};d.querySelector('[name=content]').value=${JSON.stringify(content)};d.querySelector('.primary').click()`);
  await until("!document.querySelector('dialog[open]')");
  await until("fixture.notesFeature.testJournalPage()?.snapshot");
 };
 await create('Folder/Empty','');
 assert.equal(docs.find(d=>d.id==='created-2').text,'');
 failNext=true;
 await evaluate("fixture.notesFeature.queueSave(fixture.state.docs.find(d=>d.id==='created-2'),'Nested latest');window.saved=fixture.notesFeature.flushDocument('created-2')");
 assert.equal(await evaluate('saved'),false,'a failed write cannot report Saved');
 assert.equal(await evaluate("!!fixture.notesFeature.getDraftSnapshot('created-2')"),true,'failed write retains the draft');
 assert.equal(await evaluate("fixture.notesFeature.flushDocument('created-2')"),true,'retry saves the retained draft');
 assert.equal(docs.find(d=>d.id==='created-2').text,'Nested latest');
 const wikiBinder=structuredClone(binder);wikiBinder.descriptor.id='wiki';wikiBinder.descriptor.source.corpus='wiki';wikiBinder.descriptor.source.root=['Wiki'];
 await evaluate(`fixture.notesFeature.showJournal(${JSON.stringify(wikiBinder)},null,null)`);
 await until("fixture.notesFeature.testJournalPage()?.snapshot");
 await create('Page','Wiki starting text');
 assert.equal(posts.at(-1).corpus,'wiki');assert.equal(posts.at(-1).name,'Wiki/Page');
 assert.equal(await evaluate("fixture.notesFeature.testJournalPage().docs.some(d=>d.id==='created-3')"),true);
 // A form must retain its original binder even when another Journal opens.
 await evaluate(`fixture.notesFeature.testCreateNew();fixture.notesFeature.showJournal(${JSON.stringify(binder)},null,null);var d=document.querySelector('dialog[open]');d.querySelector('[name=name]').value='Wrong target';d.querySelector('.primary').click()`);
 await until("!document.querySelector('dialog[open] .primary').disabled");
 assert.equal(posts.length,3,'a stale creation form cannot write into another binder');
 await evaluate("document.querySelector('dialog[open]').close();window.beforeReload=true");
 await cdp('Page.navigate',{url});await wait(100);
 try { await cdp('Page.handleJavaScriptDialog',{accept:true}); } catch { /* Navigation may have no before-unload prompt. */ }
 await wait(150);
 await until("!window.beforeReload && !!window.fixture");
 await evaluate("Copal.init();Copal.open('notes')");
 await until("!window.beforeReload && window.fixture?.state.accountId==='account-a' && fixture.state.docs.some(d=>d.id==='created-2')");
 assert.equal(await evaluate("fixture.state.docs.find(d=>d.id==='created-1').text"),'Latest exact text');
 assert.equal(await evaluate("fixture.state.docs.find(d=>d.id==='created-2').text"),'Nested latest');
 assert.equal(docs.length,4,'creation and Save never duplicate pages');
 console.log('Passed root/nested Journal creation, explicit Save, empty start, Wiki creation, stale binder rejection, failed write/retry and fresh-page readback.');
});
