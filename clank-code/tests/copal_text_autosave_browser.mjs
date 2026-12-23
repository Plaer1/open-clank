import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

function note(id, name) {
  return {id, name, kind:'note', text:'Start', head:'head-0', properties:{}, relations:[], links:[],
    resource:{key:{accountId:'account-a', workspaceId:'default', provider:'copal', resourceId:id},
      revision:{kind:'copalHead', value:'head-0'}, representation:'nativeNote', capabilities:{read:true,edit:true},
      locator:{displayName:name,locationLabel:name}}};
}
const docs = new Map([note('journal','Diary/Today.md'), note('ordinary','Outside.md')].map(doc=>[doc.id,doc]));
const catalog = {accountId:'account-a', revision:1, configuredIds:['diary'], descriptors:{diary:{
  enabled:true, provider:'copal', source:{workspaceId:'default', corpus:'notes', root:['Diary']}}}};
const writes = [];
let stream, catalogReads = 0, bodyReads = 0;
let hold = false, release = null;
const page = '<html><body><script type="module">import Copal,{fixture} from "/static/js/copal.js"; window.Copal=Copal; window.fixture=fixture;</script></body></html>';
const overrides = {'/static/js/copal.js':readFileSync('static/js/copal.js','utf8')+'\nexport const fixture={state,notesFeature,acceptJournalCatalog};'};
const request = async (req,res) => {
  if (!req.url.startsWith('/api/')) return false;
  const path = new URL(req.url,'http://fixture').pathname;
  const json = data => {res.setHeader('content-type','application/json'); res.end(JSON.stringify(data));};
  if (path.endsWith('/status')) json({account_id:'account-a',storage_namespace:'user:a'});
  else if (path.endsWith('/copal_entry_visibility')) json({value:{}});
  else if (path.endsWith('/planning')) json({tracks:[],floatingTodos:[]});
  else if (path.endsWith('/events')) {res.writeHead(200,{'content-type':'text/event-stream'});stream=res; res.write(': test\n\n');}
  else if (path.endsWith('/documents')) {
    catalogReads++;
    if(req.url.includes('projection=metadata')) json({projection:'metadata',snapshot:'snap-'+catalogReads,docs:[docs.get('journal')]});
    else json({docs:[...docs.values()]});
  }
  else if (path.includes('/documents/') && docs.has(path.split('/').at(-1))) {
    const doc=docs.get(path.split('/').at(-1));
    if (req.method === 'PUT') {
      let raw=''; for await (const part of req) raw+=part;
      const payload=JSON.parse(raw);
      writes.push({id:doc.id,...payload});
      assert.equal(payload.base,doc.head);
      doc.text=payload.content; doc.head='head-'+writes.length; doc.resource.revision.value=doc.head;
      stream?.write('event: document\ndata: '+JSON.stringify({doc,actionId:payload.actionId})+'\n\n');
      if (hold) await new Promise(resolve=>{release=resolve;});
      json({outcome:'committed',actionId:payload.actionId,doc});
    } else { bodyReads++; json(doc); }
  } else json({});
  return true;
};
await withCopalBrowser({page,overrides,request}, async ({evaluate,until,cdp})=>{
  await until('!!window.fixture');
  await evaluate("Copal.init(); Copal.open('notes')");
  await until("fixture.state.accountId==='account-a' && fixture.state.docs.some(d=>d.id==='journal')");
  await evaluate(`fixture.acceptJournalCatalog(${JSON.stringify(catalog)});fixture.notesFeature.open('journal',{mode:'source',intent:'newTab'});`);
  const select = async id => {
    await evaluate(`fixture.notesFeature.open(${JSON.stringify(id)},{mode:'source',reuse:true})`);
    await until("!![...document.querySelectorAll('.cm-content')].find(el=>el.offsetWidth)");
  };
  const type = async text => {
    await evaluate("[...document.querySelectorAll('.cm-content')].find(el=>el.offsetWidth).focus()");
    await cdp('Input.insertText',{text});
  };
  const space = async () => {
    for (const type of ['keyDown','keyUp']) {
      await cdp('Input.dispatchKeyEvent',{type,key:' ',code:'Space',windowsVirtualKeyCode:32,...(type==='keyDown'?{text:' '}:{})});
    }
  };
  const saveShortcut = async () => {
    for (const type of ['keyDown','keyUp']) {
      await cdp('Input.dispatchKeyEvent',{type,key:'s',code:'KeyS',windowsVirtualKeyCode:83,modifiers:2});
    }
  };
  const waitForWrites = async (n, timeout = 3600) => {
    for(let i=0;i<timeout / 20 && writes.length<n;i++) await wait(20);
    assert.equal(writes.length,n);
  };
  await select('journal');
  await evaluate(`fixture.notesFeature.showJournal({accountId:'account-a',workspace:'default',descriptor:${JSON.stringify({...catalog.descriptors.diary,id:'diary'})},catalogRevision:1})`);
  await wait(300);
  const initialReads = [catalogReads,bodyReads];
  // At this cadence the old 80ms layout write and 250ms recovery write
  // would each have serialized storage between successive keystrokes.
  await evaluate(`window.storageWrites=[];const put=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k.includes('-layout')||k.includes('draft'))storageWrites.push(k);return put.call(this,k,v)}`);
  for (const c of ['A','B','C','D','E']) {await type(c);await wait(c === 'C' ? 750 : 290);}
  assert.equal(writes.length,0,'sustained typing must not publish a revision');
  assert.deepEqual(await evaluate('storageWrites'),[],'typing must not serialize the layout or recovery snapshot per key');
  hold=true; await waitForWrites(1);
  assert.match(writes[0].content,/ABCDE/);
  await space(); await cdp('Input.insertText',{text:'F'}); await wait(2200); assert.equal(writes.length,1,'newer text waits for the outstanding receipt');
  await evaluate(`window.editorFocus = document.activeElement; window.savedShell = document.querySelector('.copal-notes-workspace')`);
  hold=false;release(); await waitForWrites(2); assert.match(writes[1].content,/ABCDE F/);
  await wait(1250);
  assert.deepEqual(await evaluate('[editorFocus===document.activeElement,savedShell.isConnected]'),[true,true]);
  assert.deepEqual([catalogReads,bodyReads],initialReads,'local saves should not reload the binder or document');
  await space();
  await cdp('Input.insertText',{text:'G'});
  await select('ordinary'); await waitForWrites(3,400);
  assert.match(writes[2].content,/ABCDE F G/);
  await type('M');await wait(1400);
  assert.equal(writes.length,3,'ordinary files keep their explicit save policy');
  await saveShortcut();
  await waitForWrites(4,400);
  assert.equal(writes[3].id,'ordinary');assert.match(writes[3].content,/M/);
  await select('journal'); await type('H'); await saveShortcut(); await waitForWrites(5,400);
  await wait(2200);
  assert.equal(writes.length,5,'manual Save cancels the scheduled publication for that edit');
  assert.equal(writes[4].id,'journal');assert.match(writes[4].content,/H/);
  const reads = catalogReads + bodyReads;
  stream.write('event: document\ndata: '+JSON.stringify({doc:{id:'journal',head:'remote'},actionId:'other-client'})+'\n\n');
  for (let i=0;i<100 && reads===catalogReads+bodyReads;i++) await wait(20);
  assert.ok(catalogReads+bodyReads>reads,'other clients still invalidate the cached document');
});
