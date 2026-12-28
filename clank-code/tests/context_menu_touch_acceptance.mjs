// Disposable static Chromium fixture; no live app or real mobile/native qualification.
import assert from 'node:assert/strict';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

const page = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/static/style.css"><link rel="stylesheet" href="/static/js/workbenchMenu.css">
<body style="padding:30px"><button id="file" draggable="true" data-copal-context-object="file" style="display:block;width:240px;height:80px">File</button>
<button id="journal" draggable="true" data-copal-context-object="copal-document" style="display:block;width:240px;height:80px">Journal</button>
<textarea id="edit">copy this text</textarea><script type="module">
const menu = await import('/static/js/custom-context-menu.js');
window.fixture = {opened:0, executed:0, clicked:0, menu};
for (const id of ['file','journal']) {
 const el = document.getElementById(id);
 el.addEventListener('click', () => fixture.clicked++);
 menu.registerAdapter(el, {ownsObjectCommands:true, capture:() => ({}), isCurrent:() => true,
   commands:() => { fixture.opened++; return [{id:'inspect',label:'Inspect'}]; }, execute:() => {fixture.executed++; return true;} });
}
menu.initCustomContextMenu(); window.ready = true;
</script>`;

await withCopalBrowser({page}, async ({cdp, evaluate, until}) => {
  await until('window.ready');
  await cdp('Emulation.setDeviceMetricsOverride', {width:390, height:844, deviceScaleFactor:1, mobile:true});
  await cdp('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:1});
  const point = async id => evaluate(`(() => { const r=document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  const touch = (type, pos) => cdp('Input.dispatchTouchEvent', {type, touchPoints:pos ? [{...pos, id:1}] : []});
  const wait = () => evaluate('new Promise(resolve => setTimeout(resolve, 650))');
  for (const id of ['file','journal']) {
    const before = await evaluate('fixture.opened');
    await touch('touchStart', await point(id)); await wait();
    await until('!!document.getElementById("openclank-context-menu")');
    assert.equal(await evaluate('fixture.opened'), before + 1, `${id}: one menu`);
    await touch('touchEnd');
    assert.equal(await evaluate('fixture.clicked'), 0, 'release does not open object');
    await evaluate('window.openClankContextMenu.close()');
    await touch('touchStart', await point(id)); await wait(); await touch('touchEnd');
    assert.equal(await evaluate('fixture.opened'), before + 2, `${id}: reopen`);
    await evaluate('window.openClankContextMenu.close()');
  }
  const pos = await point('file'), before = await evaluate('fixture.opened');
  await touch('touchStart', pos); await touch('touchMove', {...pos, y:pos.y+40}); await wait(); await touch('touchEnd');
  assert.equal(await evaluate('fixture.opened'), before, 'moving finger does not hold-open');
  await touch('touchStart', await point('file')); await touch('touchEnd');
  await until('fixture.clicked === 1');
  await touch('touchStart', await point('edit')); await wait(); await touch('touchEnd');
  assert.equal(await evaluate('fixture.opened'), before, 'editable hold stays native');
  assert.equal(await evaluate('getComputedStyle(document.getElementById("file")).userSelect'), 'none');
  assert.notEqual(await evaluate('getComputedStyle(document.getElementById("edit")).userSelect'), 'none');
  await evaluate("localStorage.setItem('openclank-custom-context-menu','off');window.dispatchEvent(new Event('odysseus-context-menu-changed'))");
  assert.equal(await evaluate("document.documentElement.hasAttribute('data-openclank-custom-context-menu')"), false);
});
console.log('Touch menu browser fixture passed: held file/Journal, reopen, move, tap, editing and opt-out. Real mobile native callouts remain unqualified.');
