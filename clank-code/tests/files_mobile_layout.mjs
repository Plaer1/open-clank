// Disposable geometry fixture over production Files styles and shared tree controller.
import assert from 'node:assert/strict';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';
const page = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/static/style.css"><link rel="stylesheet" href="/static/css/filesWorkbench.css">
<body style="display:block!important;margin:0"><main id="fixture" class="files-shell" style="position:fixed;inset:0"></main>
<script type="module">
import {createExplorerTree} from '/static/js/editor/explorerTree.js';
const name='📚資料-Δοκιμή-ملفات-очень-длинное-имя-'.repeat(12)+'.txt';
window.mount=(mode='details')=>{
 const root=document.querySelector('#fixture');root.classList.toggle('files-compact',innerWidth<600);root.classList.toggle('files-navigation-collapsed',innerWidth<600);
 root.innerHTML='<aside class="files-sidebar"><div id="tree"></div></aside><div class="oc-explorer-separator"></div><section class="files-main"><div class="files-toolbar"><button class="files-toolbar-button" aria-label="Navigation"><span class="files-button-glyph">☰</span><span>Navigation</span></button><select class="files-provider-select"><option>Long provider name</option></select><div class="files-search-group"><input class="files-search-input" aria-label="Search"><button class="files-toolbar-button" aria-label="Search">⌕</button></div><select class="files-mode-select"><option>Details</option></select><label class="files-size-label">Size<select class="files-size-select"><option>Extra large</option></select></label></div><nav class="files-path"></nav><div class="files-operation-shelf"><button>Copy selected files</button></div><div class="files-browser-body"></div><div class="files-pane-status">1 selected</div></section>';
 const path=root.querySelector('.files-path');for(let i=0;i<12;i++){const b=document.createElement('button');b.className='files-breadcrumb';b.textContent=name;b.title=name;path.append(b,' / ');}
 const body=root.querySelector('.files-browser-body');body.classList.add('files-mode-'+mode);
 const host=mode==='details'?document.createElement('div'):body;if(mode==='details'){host.className='files-details-grid';body.append(host);const header=document.createElement('div');header.className='files-sort-header';header.innerHTML='<span></span>'+['Name','Type','Size','Modified'].map(t=>'<span class="files-sort-column"><button class="files-sort-header-button">'+t+'</button></span>').join('');host.append(header);}
 if(mode==='columns'){body.innerHTML='<div class="files-columns-browser">'+Array.from({length:3},()=>'<div class="files-column"><div class="files-column-head">Folder</div><div class="files-column-list"><button class="files-column-entry"><span class="files-column-name">'+name+'</span></button></div></div>').join('')+'</div>';}
 else for(let i=0;i<20;i++){const row=document.createElement('button');row.className='files-entry selected'+(mode==='details'?' files-entry-frame':'');row.title=name;row.innerHTML='<span class="files-entry-visual">📄</span><span class="files-entry-name"></span><span class="files-entry-kind">Text</span><span class="files-entry-size">2 KB</span><span class="files-entry-modified">Today</span>';row.querySelector('.files-entry-name').textContent=name;const action=document.createElement('button');action.className='files-row-actions';action.setAttribute('aria-label','Actions for '+name);action.textContent='⋮';action.onclick=()=>{window.actionOpened=true;};if(mode==='details'){host.append(row);row.append(action);}else{const frame=document.createElement('div');frame.className='files-entry-frame';frame.append(row,action);host.append(frame);}}
};
window.mount();window.ready=true;
</script>`;
await withCopalBrowser({page}, async ({evaluate,until,cdp}) => {
 await until('window.ready'); let layouts=0;
 for (const width of [320,360,390,430]) for (const landscape of [false,true]) {
  const height=landscape?width:740, viewportWidth=landscape?740:width;
  for(const mode of ['list','details','grid','gallery','columns']){
   await cdp('Emulation.setDeviceMetricsOverride',{width:viewportWidth,height,deviceScaleFactor:1,mobile:false});
   await evaluate(`window.mount(${JSON.stringify(mode)})`);
   await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
   const geometry=await evaluate(`(()=>{const selectors=['html','#fixture','.files-main','.files-toolbar','.files-path','.files-browser-body',${mode==='details'?"'.files-details-grid'":"'.files-pane-status'"}];return selectors.map(selector=>{const e=document.querySelector(selector);return{selector,width:e.clientWidth,scroll:e.scrollWidth};});})()`);
   for(const g of geometry)assert(g.scroll<=g.width+1, width+' '+(landscape?'landscape':'portrait')+' '+mode+': '+JSON.stringify(g));
   if(mode!=='columns'){
    const action=await evaluate(`(()=>{const e=document.querySelector('.files-row-actions');e.focus();const r=e.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);e.click();return{visible:r.width>0&&r.right<=innerWidth&&r.left>=0,hit:hit===e||e.contains(hit),opened:window.actionOpened,focus:document.activeElement===e};})()`);
    assert(action.visible&&action.hit&&action.opened&&action.focus,JSON.stringify({width,landscape,mode,action}));
   }
   layouts++;
  }
 }
 await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await evaluate("window.mount('details')");
 assert.equal(await evaluate("getComputedStyle(document.querySelector('.files-entry-kind')).display==='none'"),false,'desktop Type remains visible');
 assert.equal(await evaluate("getComputedStyle(document.querySelector('.files-entry-modified')).display==='none'"),false,'desktop Modified remains visible');
 // The same real observer used by Files fills short pages, then loads on scrolling.
 await evaluate(`(async()=>{const {createExplorerTree}=await import('/static/js/editor/explorerTree.js');document.querySelector('#fixture').innerHTML='<aside id="auto" style="height:160px;overflow:auto"></aside>';window.calls=[];window.autoTree=createExplorerTree({container:document.querySelector('#auto'),getId:e=>e.id,autoLoadMore:true,roots:[{id:'0',name:'first'}],rootNextCursor:'1',loadRootPage:async({cursor})=>{window.calls.push(cursor);return{items:Array.from({length:25},(_,i)=>({id:cursor+'-'+i,name:'Page '+cursor+' '+i})),nextCursor:cursor==='1'?'2':null};},loadPage:async()=>({items:[]})});})()`);
 await until('window.calls.length===1');
 await evaluate("document.querySelector('#auto').scrollTop=10000");
 await until('window.calls.length===2');
 assert.equal(await evaluate('window.autoTree.snapshot().roots.length'),51);
 assert.equal(await evaluate("document.querySelectorAll('#auto .oc-explorer-tree__more').length"),0);
 await cdp('Emulation.setDeviceMetricsOverride',{width:320,height:280,deviceScaleFactor:1,mobile:false});
 await evaluate(`(async()=>{window.autoTree.destroy();document.querySelector('#fixture').innerHTML='<aside class="files-sidebar" style="width:180px"><div id="deep"></div></aside>';const {createExplorerTree}=await import('/static/js/editor/explorerTree.js');window.deepTree=createExplorerTree({container:document.querySelector('#deep'),getId:e=>e.id,roots:[{id:'0',name:'📚資料'.repeat(100),kind:'directory'}],loadPage:async e=>({items:[{id:String(Number(e.id)+1),name:'📚資料'.repeat(100),kind:'directory'}]}),classes:{item:'files-tree-item',row:'files-tree-row',label:'files-tree-label',group:'files-tree-group',toggle:'files-tree-toggle',toggleSpacer:'files-tree-toggle-spacer'}});for(let i=0;i<15;i++)await window.deepTree.expand(String(i));window.deepTree.focus('15');})()`);
 assert(await evaluate("(()=>{const e=document.querySelector('.files-sidebar');return e.scrollWidth<=e.clientWidth+1&&document.activeElement.getAttribute('data-explorer-id')==='15';})()"),'deep Unicode tree remains contained and keyboard focusable');
 console.log('Files mobile layout: '+layouts+' portrait/landscape mode checks; desktop columns, deep Unicode tree, and automatic three-page sidebar passed');
});
