import assert from 'node:assert/strict';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

const page = `<main style="width:310px"><section id="panel"><details id="plan"><summary>Metaplan</summary></details></section><div id="settings"></div></main>
<script type="module">
import {mountWorkflowResume} from '/static/js/workflowResume.js';
import {mountWorkflowLimits} from '/static/js/workflowLimits.js';
const scope = {account:'account',chat:'chat',workspace:'workspace'};
const current = {state:'current',metaplanPath:'.clanker/futures/ship.md',slice:'prove',assignee:'worker',
  assignmentDigest:'bound-assignment',checkpointRevision:0,taskRef:{taskID:'T1',sessionID:'engine'},
  objective:'Ship the reviewed change.',criteria:{platform:'Check macOS and Linux.'},
  verification:[{criterionID:'platform',state:'satisfied'}]};
window.requestLog = [];
window.deny = true;
window.assignment = current;
window.settings = {maxDescendants:null,maxElapsedSeconds:null};
window.fetch = async (url, options={}) => {
  requestLog.push(url);
  if (url === '/api/orchestration/workflow-limits') {
    if (options.method === 'PATCH') settings = JSON.parse(options.body);
    return Response.json(settings);
  }
  if (!url.startsWith('/api/orchestration/chat/task-contributions?')) throw Error('Unexpected action');
  const params = new URL(url, location.origin).searchParams;
  const result = {hostChatID:'chat',workspaceID:'workspace',resume:assignment};
  if (params.has('review')) result.review = {state:'current',metaplanPath:current.metaplanPath,items:[
    {kind:'deferral',reason:'Mac offline',status:'recorded',followUp:'open'}]};
  if (options.method === 'PATCH') {
    if (deny) return new Response(null,{status:409});
    const checkpoint = JSON.parse(options.body);
    result.resume = {...current,state:'paused',checkpointRevision:1,checkpoint};
  }
  return Response.json(result);
};
const host = document.querySelector('#panel');
const settingsContainer = document.querySelector('#settings');
mountWorkflowResume(host,{scope,path:current.metaplanPath,signal:new AbortController().signal,isCurrent:()=>true,
  planDetails:document.querySelector('#plan'),drafts:new Map(),openWorker:(actor,session)=>{window.worker=[actor,session]},
  openTask:()=>{},openHomework:()=>{},openFile:()=>{}});
mountWorkflowLimits(settingsContainer);
window.find = (tag,text)=>[...document.querySelectorAll(tag)].find(node=>node.textContent.trim()===text);
window.reloadSettings = ()=>{ settingsContainer.replaceChildren(); mountWorkflowLimits(settingsContainer); };
window.ready = true;
</script>`;

await withCopalBrowser({page}, async ({evaluate, until, cdp}) => {
  await until('window.ready');
  assert.equal(await evaluate("requestLog.filter(url=>url.includes('task-contributions')).length"), 0);
  await cdp('Page.bringToFront');
  await evaluate("find('summary','Resume work').focus()");
  await cdp('Input.dispatchKeyEvent', {type:'keyDown', key:' ', code:'Space', text:' ', windowsVirtualKeyCode:32});
  await cdp('Input.dispatchKeyEvent', {type:'keyUp', key:' ', code:'Space', windowsVirtualKeyCode:32});
  await until("document.body.innerText.includes('Check macOS and Linux.')");
  await evaluate("find('button','Open worker chat').click()");
  assert.deepEqual(await evaluate('worker'), ['worker','engine']);
  await evaluate("find('summary','Review plan').click()");
  await until("document.body.innerText.includes('Mac offline')");
  await evaluate(`find('summary','Park work').click();
    document.querySelectorAll('textarea').forEach((input,index)=>input.value=['Linux','macOS','Plan slice','Wait for the Mac'][index]);
    find('button','Save checkpoint').click()`);
  await until("document.body.innerText.includes('Your draft is still here')");
  assert.equal(await evaluate("document.querySelector('textarea[name=nextAction]').value"), 'Wait for the Mac');
  await evaluate("deny = false; find('button','Save checkpoint').click()");
  await until("document.body.innerText.includes('Parked by the owner')");
  await evaluate("find('summary','Resume work').click(); assignment={state:'partial'}");
  await until("!document.body.innerText.includes('Check macOS and Linux.')");
  await evaluate("find('summary','Resume work').click()");
  await until("document.body.innerText.includes('Some plan evidence is unavailable.')");
  await evaluate("document.querySelector('#settings input').value='4'; find('button','Save limits').click()");
  await until("settings.maxDescendants === 4");
  await evaluate('reloadSettings()');
  await until("document.querySelector('#settings input').value === '4'");
  assert(await evaluate("requestLog.every(url=>url.includes('task-contributions') || url==='/api/orchestration/workflow-limits')"));
});
console.log('Workflow Resume and Settings fixture passed.');
