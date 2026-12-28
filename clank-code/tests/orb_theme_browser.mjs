import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

// Component fixture: production window/Files mounting, theme switching and
// stylesheet loading. No live application, user profile or document writes.
const page = `<!doctype html><html data-public-login-theme="true"><meta charset="utf-8"><meta name="theme-color" content="#191a1e">
<link rel="stylesheet" href="/static/style.css"><style>
html,body{display:block!important;margin:0;overflow:auto}#outside{padding:8px}
.copal-tool-modal.fixture-window{position:relative;inset:auto!important;display:block!important;width:100%;height:auto;background:none;padding:0}
.fixture-window>.copal-workspace{position:relative!important;inset:auto!important;width:100%!important;height:520px!important;transform:none!important;max-width:none!important;max-height:none!important;box-sizing:border-box}
.fixture-content{display:flex;flex-direction:column;gap:8px;padding:12px;min-width:0}.fixture-content>*{max-width:100%;box-sizing:border-box}
.fixture-content>.copal-editor-activity-rail{display:flex;flex-direction:row;gap:4px;width:auto;flex:none;height:auto;overflow:auto}
.fixture-content .copal-empty{margin:0;padding:10px}.fixture-content .copal-popover-menu{position:static!important}
*,*::before,*::after{transition:none!important;animation:none!important}
</style><button id="outside">Outside Orb</button><main id="files-cold"></main>
<script type="module">
import * as theme from '/static/js/theme.js';
import { createFilesBrowser } from '/static/js/files.js';
window.theme=theme;
theme.applyTheme('clanker-dark',null,{persist:false,storedOptions:{bgPattern:'none'}});
window.files=createFilesBrowser({id:'theme-cold-files',container:document.getElementById('files-cold'),pickerMode:true});
window.coldFilesSheetCount=document.querySelectorAll('link[data-orb-visuals]').length;
const {createOpenClankWindow}=await import('/static/js/copal/windows.js');
window.mountThemeSurface=(view)=>{
 document.querySelector('#files-cold').hidden=true;
 window.themeWindow?.destroy();
 const win=createOpenClankWindow({id:'theme-'+view,label:view,className:'copal-view-window copal-'+view+'-window fixture-window',navigationChrome:false});
 win.root.classList.remove('hidden');
 win.body.innerHTML='<div class="fixture-content"><nav class="copal-editor-activity-rail"><button data-editor-mode-button="notes" aria-current="page">Text</button><button data-editor-journal-button>Journal</button><button data-editor-mode-button="graph">Graph</button><button data-editor-mode-button="wiki">Wiki</button><button data-editor-mode-button="image">Images</button></nav><div class="copal-note-tabs">'+view+' · Open Clank</div><p>Readable document content and <a href="#">a document link</a>.</p><div><button class="copal-btn primary">Save</button> <button class="copal-btn danger">Delete</button> <button disabled class="copal-btn">Disabled</button></div><label>Search <input type="search" value="Find a page"></label><button class="files-entry selected">Selected document</button><p class="copal-empty" role="status">No more documents</p><p class="files-error" role="alert">Could not load this item. Retry.</p><details open><summary>File menu</summary><div class="copal-popover-menu"><button class="copal-btn">Open</button></div></details><button id="focus-probe" class="copal-btn">Keyboard focus</button></div>';
 window.themeWindow=win;
 return document.querySelectorAll('link[data-orb-visuals]').length;
};
window.ready=true;
</script>`;

const luminance = rgb => rgb.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
const contrast = (a,b) => { const values=[luminance(a),luminance(b)].sort((x,y)=>y-x); return (values[0]+.05)/(values[1]+.05); };
const artifacts=process.env.ORB_THEME_ARTIFACTS;
if(artifacts)fs.mkdirSync(artifacts,{recursive:true});
await withCopalBrowser({page,request(req,res){
 if(!req.url.startsWith('/api/')&&!req.url.startsWith('/status'))return false;
 res.setHeader('content-type','application/json');res.end(JSON.stringify({account_id:'fixture',storage_namespace:'theme-fixture',roots:[],entries:[],items:[],places:[],workspaces:[],value:{}}));return true;
}},async({evaluate,until,cdp})=>{
 await until('window.ready && document.querySelector("link[data-orb-visuals]")?.sheet');
 assert.equal(await evaluate('window.coldFilesSheetCount'),1,'embedded Files cold entry installs theme before any Orb graph');
 const outside=await evaluate('getComputedStyle(document.getElementById("outside")).backgroundColor');
 await evaluate('document.querySelector("link[data-orb-visuals]").remove()');
 const receipts=[];
 for(const width of [1280,390]){
  await cdp('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:false});
  for(const view of ['notes','wiki','graph','timeline','treehouse','clankshop','achievements','todo']){
   assert.equal(await evaluate(`window.mountThemeSurface(${JSON.stringify(view)})`),1,'one sheet after repeated window creation');
   await until('Boolean(document.querySelector("link[data-orb-visuals]")?.sheet)');
   for(const name of ['clanker-light','clanker-dark']){
    await evaluate(`theme.applyTheme(${JSON.stringify(name)},null,{persist:false,storedOptions:{bgPattern:'none'}})`);
    const receipt=await evaluate(`(()=>{
      const root=themeWindow.root,content=root.querySelector('.copal-view'),primary=root.querySelector('.primary'),error=root.querySelector('[role=alert]');
      const rgb=color=>{const c=document.createElement('canvas');c.width=c.height=1;const x=c.getContext('2d');x.fillStyle=color;x.fillRect(0,0,1,1);return Array.from(x.getImageData(0,0,1,1).data)};
      const style=getComputedStyle(root),tokens=Object.fromEntries(['--orb-paper','--orb-rail','--orb-toolbar','--orb-accent','--orb-selection','--orb-divider'].map(k=>[k,style.getPropertyValue(k).trim()]));
      const background=rgb(getComputedStyle(content).backgroundColor);
      return {tokens,ink:rgb(getComputedStyle(content).color),background,primaryInk:rgb(getComputedStyle(primary).color),primary:rgb(getComputedStyle(primary).backgroundColor),error:rgb(getComputedStyle(error).color),modeColors:[...root.querySelectorAll('[data-editor-mode-button],[data-editor-journal-button]')].map(n=>getComputedStyle(n).getPropertyValue('--orb-mode-color').trim()),overflow:root.querySelector('.fixture-content').scrollWidth>root.querySelector('.fixture-content').clientWidth};
    })()`);
    assert(Object.values(receipt.tokens).every(Boolean),`${view} ${name}: resolved palette`);
    assert(contrast(receipt.ink,receipt.background)>=4.5,`${view} ${name}: document contrast`);
    assert(contrast(receipt.primaryInk,receipt.primary)>=4.5,`${view} ${name}: primary contrast`);
    assert(contrast(receipt.error,receipt.background)>=4.5,`${view} ${name}: error contrast`);
    assert(new Set(receipt.modeColors).size>=5,`${view} ${name}: multicolor mode markers`);
    assert.equal(receipt.overflow,false,`${view} ${width}: fixture controls fit`);
    await evaluate('document.querySelector("#focus-probe").focus()');
    const focus=await evaluate('getComputedStyle(document.querySelector("#focus-probe")).outlineWidth');
    assert.equal(focus,'2px','visible keyboard focus');
    assert.equal(await evaluate('getComputedStyle(themeWindow.root.querySelector("button:disabled")).opacity'),'0.5','disabled control is visibly distinct');
    const buttonRect=await evaluate('(()=>{const b=themeWindow.root.querySelector(".primary");b.scrollIntoView({block:"center"});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...buttonRect});
    assert.equal(await evaluate('themeWindow.root.querySelector(".primary").matches(":hover")'),true,'primary hover exercised');
    const hoverBackground=await evaluate('getComputedStyle(themeWindow.root.querySelector(".primary")).backgroundColor');
    assert.notEqual(hoverBackground,'rgba(0, 0, 0, 0)','hover retains opaque readable surface');
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:width-1,y:849});
    const dialog=await evaluate(`(()=>{const d=document.createElement('dialog');d.className='copal-dialog';d.innerHTML='<button class="copal-btn primary">Confirm</button><p role="alert">Could not save</p>';document.body.append(d);d.showModal();const s=getComputedStyle(d),result={paper:s.getPropertyValue('--orb-paper').trim(),accent:s.getPropertyValue('--orb-accent').trim(),background:s.backgroundColor};d.close();d.remove();return result})()`);
    assert(dialog.paper&&dialog.accent&&dialog.background!=='rgba(0, 0, 0, 0)','portal dialog receives palette');
    if(artifacts){const shot=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(artifacts,`${view}-${name}-${width}.png`),Buffer.from(shot.data,'base64'));}
    receipts.push({view,name,width,documentContrast:+contrast(receipt.ink,receipt.background).toFixed(2),errorContrast:+contrast(receipt.error,receipt.background).toFixed(2)});
   }
  }
 }
 await evaluate(`theme.applyTheme('clanker-dark',null,{persist:false,storedOptions:{bgPattern:'none'}})`);
 assert.equal(await evaluate('getComputedStyle(document.getElementById("outside")).backgroundColor'),outside,'outside Orb retains host styling');
 console.log(JSON.stringify({passed:receipts.length,coldFiles:true,idempotent:true,liveSwitch:true,scoped:true,minimumDocumentContrast:Math.min(...receipts.map(r=>r.documentContrast)),minimumErrorContrast:Math.min(...receipts.map(r=>r.errorContrast)),artifacts:artifacts||null}));
});

// Mounted Editor integration: retain the real index, Editor tabs, explorer,
// document renderer and host styles. Only backend responses are fixtures.
const copal=fs.readFileSync('static/js/copal.js','utf8')+'\nexport const themeFixture={state,get notesFeature(){return notesFeature;}};\n';
const html=fs.readFileSync('static/index.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<html\b/,'<html data-public-login-theme="true"');
const mountedPage=html.replace('</body>',`<script type="module">
import Copal,{themeFixture} from '/static/js/copal.js';
import * as theme from '/static/js/theme.js';
window.mounted={Copal,...themeFixture,theme};window.getNotes=()=>themeFixture.notesFeature;
</script></body>`);
await withCopalBrowser({page:mountedPage,overrides:{'/static/js/copal.js':copal},request(req,res){
 if(!req.url.startsWith('/api/')&&!req.url.startsWith('/status'))return false;
 res.setHeader('content-type','application/json');
 res.end(JSON.stringify(req.url.includes('/status')?{account_id:'orb-theme-mounted',storage_namespace:'user:orb-theme'}:{value:{},tracks:[],floatingTodos:[],items:[],documents:[]}));return true;
}},async({evaluate,until,cdp})=>{
 await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await until('Boolean(window.mounted)');
 await evaluate(`(async()=>{
  document.querySelector('#app-loader')?.remove();
  await mounted.Copal.init();
  mounted.state.docs=[{id:'First',name:'Theme review.md',kind:'markdown',text:'# Theme review\\n\\nReadable document text with **bold**, [a link](https://example.com) and a list.\\n\\n- Journal\\n- Wiki\\n- Files',readOnly:true,properties:{},relations:[],links:[]}];
  mounted.state.documentsLoaded=true;
  await mounted.Copal.open('notes',false,{deferDocumentIndex:true});
  getNotes().open('First');
  const editor=mounted.state.windows.get('notes');
  editor.noteWorkspace.right.open=false;
  getNotes().render();
 })()`);
 await until('Boolean(document.querySelector("#copal-notes-modal .copal-note-group")) && Boolean(document.querySelector("link[data-orb-visuals]")?.sheet)');
 const mountedReceipts=[];
 for(const width of [1280,390]){
  await cdp('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<500});
  for(const name of ['clanker-light','clanker-dark']){
   await evaluate(`mounted.theme.applyTheme(${JSON.stringify(name)},null,{persist:false,storedOptions:{bgPattern:'none'}})`);
   await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>{for(const a of document.getAnimations()){try{a.finish()}catch{}}requestAnimationFrame(resolve)}))`);
   const receipt=await evaluate(`(()=>{
    const root=document.querySelector('#copal-notes-modal'),work=root.querySelector('.copal-notes-workspace'),reading=root.querySelector('.copal-rendered-article-scroll'),rail=root.querySelector('.copal-editor-activity-rail');
    const s=getComputedStyle(root),w=getComputedStyle(work),r=reading&&getComputedStyle(reading);
    const rgb=color=>{const c=document.createElement('canvas');c.width=c.height=1;const x=c.getContext('2d');x.fillStyle=color;x.fillRect(0,0,1,1);return Array.from(x.getImageData(0,0,1,1).data)};
    return {rootAccent:s.getPropertyValue('--orb-accent').trim(),workspaceAccent:w.getPropertyValue('--accent').trim(),paper:w.getPropertyValue('--bg').trim(),ink:r?.color,articleInk:r&&rgb(r.color),articlePaper:rgb(w.getPropertyValue('--bg').trim()),link:reading&&getComputedStyle(reading.querySelector('a')).color,rail:getComputedStyle(rail).backgroundColor,tabs:root.querySelectorAll('.copal-note-tab').length,text:root.textContent.includes('Readable document text'),horizontalOverflow:document.documentElement.scrollWidth>innerWidth};
   })()`);
   assert(receipt.rootAccent&&receipt.workspaceAccent&&receipt.paper,`${name}: mounted tokens resolve`);
   assert.equal(receipt.rootAccent,name==='clanker-light'?'#0E3B7A':'#62C7E8',`${name}: requested palette remains active`);
   assert.equal(receipt.workspaceAccent,receipt.rootAccent,`${name}: host specificity retains shared accent`);
   assert(receipt.tabs>0&&receipt.text,`${name}: actual document and tabs render`);
   assert(receipt.articleInk&&contrast(receipt.articleInk,receipt.articlePaper)>=4.5,`${name}: mounted article contrast`);
   assert.equal(receipt.horizontalOverflow,false,`${name} ${width}: no page overflow`);
   if(artifacts){const shot=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(artifacts,`mounted-editor-${name}-${width}.png`),Buffer.from(shot.data,'base64'));}
   mountedReceipts.push({name,width,...receipt});
  }
 }
 console.log(JSON.stringify({mountedEditor:mountedReceipts}));
});
