import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

const page = `<link rel="stylesheet" href="/static/style.css"><body data-account-id="account-a"><button data-copal-launcher="images">Images</button>
<script type="module">import Copal,{getViewContext} from "/static/js/copal.js";
window.editor=()=>getViewContext("notes"); await Copal.init(); await Copal.open('notes');window.ready=true;</script>`;
const overrides = {'/static/js/copal.js':readFileSync('static/js/copal.js','utf8')+'\nexport {getViewContext};'};
function request(req,res) {
  if (!req.url.startsWith('/api/')) return false;
  const path = req.url.split('?')[0];
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify(path.endsWith('/status') ? {account_id:'account-a',storage_namespace:'user:a'} :
    path.endsWith('/documents') ? {docs:[]} : path.endsWith('/planning') ? {tracks:[],floatingTodos:[]} : {value:{}}));
  return true;
}
await withCopalBrowser({page,overrides,request,softwareWebGL:true}, async ({evaluate,until,cdp})=>{
  const rail = 'document.querySelector(\'[data-editor-mode-button="image"]\').click()';
  const main = 'document.querySelector(\'[data-copal-launcher="images"]\').click()';
  const mounted = 'editor().noteImages?.get(editor().selected)?.views.values().next().value?.runtime?.isSceneReady()';
  await until('window.ready');
  await evaluate(rail);
  await until(mounted);
  await until("document.querySelector('iframe.orb-photocraft')?.offsetHeight > 60");
  const original=await evaluate('editor().selected');
  await evaluate("history.replaceState({},'','/'); window.ready=false");
  await cdp('Page.reload');
  await until('window.ready');
  assert.equal(await evaluate("document.body.innerText.includes('Image recovery is unavailable')"),false);
  await until(mounted);
  await until("document.querySelector('iframe.orb-photocraft')?.offsetHeight > 60");
  for (const click of [main,rail,rail]) {
    await evaluate(click);
    await until(mounted);
    await until("document.querySelector('iframe.orb-photocraft')?.offsetHeight > 60");
    assert.equal(await evaluate('editor().selected'),original);
    assert.equal(await evaluate('editor().noteImages.size'),1);
    assert.equal(await evaluate("document.querySelectorAll('iframe.orb-photocraft').length"),1);
  }
});
