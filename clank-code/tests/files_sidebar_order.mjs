// Production Files sidebar, isolated facade and disposable disk fixture.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';
const disk=fs.mkdtempSync(path.join(os.tmpdir(),'files-sidebar-order-'));
fs.mkdirSync(path.join(disk,'destination'));
for(let i=0;i<65;i++)fs.writeFileSync(path.join(disk,`file-${i}.txt`),String(i));
const folder=(id,name)=>({id,ref:'rr-'+id,provider:'host',kind:'folder',name,capabilities:['children','write','stat'],revision:{kind:'hostFingerprint',value:id}});
const file=i=>({id:'file-'+i,ref:'rr-file-'+i,provider:'host',kind:'file',name:`file-${i}.txt`,capabilities:['open','move','stat','read','download'],revision:{kind:'hostFingerprint',value:String(i)}});
let transfers=0, refused=0;
const page=`<!doctype html><link rel="stylesheet" href="/static/style.css"><body style="display:block"><main id="fixture" style="position:fixed;inset:0"></main><script type="module">import('/static/js/files.js').then(async m=>{window.browser=m.createFilesBrowser({container:document.querySelector('#fixture')});await window.browser.open();window.ready=true;}).catch(e=>window.error=String(e.stack));</script>`;
try{await withCopalBrowser({page,request:async(req,res)=>{
 const url=new URL(req.url,'http://fixture');if(!url.pathname.startsWith('/api/'))return false;
 let raw='';for await(const chunk of req)raw+=chunk;const command=raw?JSON.parse(raw):{};
 let body={};const api=url.pathname;
 if(api==='/api/auth/status')body={authenticated:true,account_id:'sidebar-fixture-account',username:'sidebar-order-fixture'};
 else if(api==='/api/files-v1/roots')body={entries:[folder('host','Host')],policy_generation:4};
 else if(api==='/api/files-v1/children'){
  const ref=command.parent_ref,offset=Number(command.cursor||0);
  if(ref==='rr-host')body={entries:[folder('location','Fixture location')],next_cursor:null};
  else if(ref==='rr-location'){const all=[folder('destination','Destination'),...Array.from({length:65},(_,i)=>file(i)).filter(e=>fs.existsSync(path.join(disk,e.name)))];body={entries:all.slice(offset,offset+35),next_cursor:all.length>offset+35?String(offset+35):null};}
  else if(ref==='rr-destination')body={entries:fs.readdirSync(path.join(disk,'destination')).map(name=>file(Number(name.match(/\d+/)[0]))),next_cursor:null};
  else body={entries:[],next_cursor:null};
 }else if(api==='/api/files-v1/places'||api==='/api/files-v1/workspaces')body={entries:[]};
 else if(api==='/api/files-v1/transfers/root-requirement')body={root_required:false};
 else if(api==='/api/files-v1/transfers'){
  assert.equal(command.destination_ref,'rr-destination');
  if(command.sources.some(source=>source.resource_ref==='rr-file-2')) {refused++;body={operation_id:command.operation_id,generation:4,state:'partial',items:command.sources.map(source=>({item_id:source.item_id,outcome:'denied',code:'permission_denied'}))};}
  else {
  for(const source of command.sources){const i=Number(source.resource_ref.replace('rr-file-',''));fs.renameSync(path.join(disk,`file-${i}.txt`),path.join(disk,'destination',`file-${i}.txt`));}
  transfers++;body={operation_id:command.operation_id,generation:4,state:'complete',items:command.sources.map(s=>({item_id:s.item_id,outcome:'committed'}))};
  }
 }else if(api==='/api/files-v1/stat')body={resource:command.resource_ref==='rr-destination'?folder('destination','Destination'):folder('location','Fixture location')};
 res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(body));return true;
}},async({evaluate,until,cdp,url})=>{
 await until('window.ready||window.error');assert.equal(await evaluate('window.error||null'),null);
 const base='[data-files-tree]';
 const row=id=>`${base} [data-explorer-id="${id}"] > [data-explorer-row]`;
 await until(`document.querySelector('${row('location')}')`);
 await evaluate(`(()=>{const item=document.querySelector('${base} [data-explorer-id="location"]');if(item.getAttribute('aria-expanded')!=='true')item.querySelector('[data-explorer-toggle]').click();})()`);
 await until(`document.querySelector('${row('file-0')}')`);
 await evaluate(`document.querySelector('${base} [data-explorer-continuation]')?.scrollIntoView()`);
 await until(`document.querySelector('${row('file-64')}')`);
 const ids=`[...document.querySelector('${base} [data-explorer-id="location"] > [role="group"]').children].map(e=>e.dataset.explorerId).filter(Boolean)`;
 const drag=async(source,target,inside)=>evaluate(`(()=>{const source=document.querySelector(${JSON.stringify(row(source))});const target=document.querySelector(${JSON.stringify(row(target))});const dt=new DataTransfer();source.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:dt}));const box=target.getBoundingClientRect();const y=box.top+${inside?'box.height/2':'1'};target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt,clientY:y}));target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt,clientY:y}));})()`);
 await drag('file-64','file-0',false);let order=await evaluate(ids);assert(order.indexOf('file-64')<order.indexOf('file-0'),JSON.stringify(order));
 await cdp('Page.navigate',{url});await until('window.ready||window.error');await until(`document.querySelector('${row('file-0')}')`);
 await evaluate(`document.querySelector('${base} [data-explorer-continuation]')?.scrollIntoView()`);await until(`document.querySelector('${row('file-64')}')`);
 order=await evaluate(ids);assert(order.indexOf('file-64')<order.indexOf('file-0'));
 await drag('file-0','destination',true);
 await until(`!document.querySelector('${row('file-0')}')`);
 assert.equal(transfers,1);assert.equal(fs.existsSync(path.join(disk,'file-0.txt')),false);assert.equal(fs.readFileSync(path.join(disk,'destination','file-0.txt'),'utf8'),'0');
 await evaluate(`document.querySelector('${row('file-1')} [data-explorer-action="sidebar-move"]').click()`);
 await until(`document.querySelector('.copal-resource-picker [data-files-selection-key]')`);
 for (const ref of ['rr-host','rr-location']) {
  await until(`document.querySelector('.copal-resource-picker [data-files-selection-key][data-resource-ref="${ref}"]')`);
  await evaluate(`document.querySelector('.copal-resource-picker [data-files-selection-key][data-resource-ref="${ref}"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}))`);
 }
 await until(`document.querySelector('.copal-resource-picker [data-files-selection-key][data-resource-ref="rr-destination"]')`);
 await evaluate(`document.querySelector('.copal-resource-picker [data-files-selection-key][data-resource-ref="rr-destination"]').dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}))`);
 await until(`!document.querySelector('[data-resource-picker-confirm]').disabled`);
 await evaluate(`document.querySelector('[data-resource-picker-confirm]').click()`);
 await until(`!document.querySelector('${row('file-1')}')`);
 assert.equal(transfers,2);assert.equal(fs.existsSync(path.join(disk,'file-1.txt')),false);assert.equal(fs.readFileSync(path.join(disk,'destination','file-1.txt'),'utf8'),'1');
 await drag('file-2','destination',true);
 await until(`document.querySelector('.files-pane-status')?.classList.contains('error')`);
 assert.equal(refused,1);assert.equal(fs.existsSync(path.join(disk,'file-2.txt')),true);assert.equal(await evaluate(`!!document.querySelector('${row('file-2')}')`),true);
 console.log('Files sidebar: multi-page drag reorder, persisted reload, physical temp-file moves through drop and explicit picker command; denied move preserved source passed');
});}finally{fs.rmSync(disk,{recursive:true,force:true});}
