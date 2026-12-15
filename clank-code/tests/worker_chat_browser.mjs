import assert from 'node:assert/strict';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const overrides = Object.fromEntries(Object.entries({
  'sessions.js': "export default {getSessions:()=>[{id:'parent'}],isCurrentSessionIncognito:()=>false,getSessionNavigationToken:()=>1}",
  'workspace.js': "export const getWorkspace=()=>''",
  'chatContinuityPanel.js': "export const captureContinuityScope=()=>({account:'alice',chat:'parent'}),continuityScopeCurrent=()=>true",
  'filesFacadeClient.js': 'export const filesFacadeClient={}',
  'fileHandler.js': 'export const getPendingRaw=()=>[]',
  'taskWorkload.js': 'export const mountTaskWorkload=()=>{}',
  'chatRenderer.js': 'export const renderActorAccounting=()=>{}',
  'historyFolderModel.js': 'export const validFolderChanges=()=>false,folderChangeLabel=()=>""',
}).map(([file,source]) => ['/static/js/'+file,source]));

const page = `<link rel="stylesheet" href="/static/css/chatWorkspacePanel.css">
<main id="chat-container" style="width:1100px;position:relative;height:650px"><button id="chat-workspace-button">Status</button>
<dialog id="chat-workspace-panel"></dialog><div id="chat-history" style="height:80px;overflow:auto"><p style="height:700px">parent history</p></div><textarea id="message">unfinished parent draft</textarea></main>
<script>
window.button = label => [...document.querySelectorAll('dialog button')].find(b=>b.textContent===label);
const actor=(actorID,parentActorID,label)=>({actorID,parentActorID,label,description:label+' slice',slicePath:actorID==='alpha'?'.clanker/futures/alpha/verify.md':null,executionRevision:2,sessionID:'engine-parent',status:'running'});
const asPage=(id)=>({actorID:id,sessionID:'engine-parent',executionRevision:2,status:window.terminal?'idle':'running',canSend:!window.terminal,
messages:[{id:'p1',role:'assistant',text:window.changed?'Finished live':'Reviewing slice'}]});
window.fetch=async (url, opts={})=>{
  if (url.endsWith('/mimo-state')) return Response.json({native_text_v1:{binding:{}}});
  if (url.endsWith('/workers')) return Response.json({items:[actor('alpha','main','Alpha'),{...actor('beta','alpha','Beta'),status:'idle'}]});
  const id=url.split('/').at(-2);
  if (url.endsWith('/inspect')) return Response.json(asPage(id));
  if (url.endsWith('/steer')) {window.steer={id,...JSON.parse(opts.body)};return Response.json({requestID:steer.requestID,state:'persisted'});}
  return Response.json({scope:{hostChatId:'parent'},sources:{native_task:{availability:'available',items:[]}}});
};
</script><script type="module" src="/static/js/chatWorkspacePanel.js"></script>`;
await withCopalBrowser({page,overrides},async({evaluate,until})=>{
  await evaluate('import("/static/js/chatWorkspacePanel.js").then(()=>{document.querySelector("#chat-history").scrollTop=130;document.querySelector("#chat-workspace-button").click()})');
  await until('document.querySelector(".worker-assignment")?.textContent==="Alpha slice"');
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".worker-slice")].map(s=>s.textContent)'), ['Slice · .clanker/futures/alpha/verify.md','Slice unassigned']);
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".chat-worker-group summary")].map(s=>s.textContent)'), ['Active · 1','Inactive · 1']);
  await evaluate('document.querySelectorAll(".chat-worker-group summary")[1].click();document.querySelectorAll(".chat-worker-group button")[1].click()');
  await until('button("Back to Alpha")');
  await evaluate('button("Back to Alpha").click();button("Back to parent chat").click()');
  const open = 'document.querySelector(".worker-assignment").closest("button").click()';
  await evaluate(open);
  await until('document.querySelector(".ari-message p")?.textContent==="Reviewing slice"');
  assert.equal(await evaluate('document.querySelector(".ari-chat .worker-slice").textContent'),'Slice · .clanker/futures/alpha/verify.md');
  await evaluate('document.querySelector(".ari-follow textarea").value="draft for alpha";button("Open Beta").click()');
  await until('button("Back to Alpha") && !document.querySelector(".ari-follow textarea").value');
  await evaluate('button("Back to Alpha").click()');
  await until('document.querySelector(".ari-follow textarea").value==="draft for alpha"');
  await evaluate('button("Send follow-up").click()');
  await until('document.querySelector(".ari-follow textarea").value===""');
  const sent = await evaluate('steer');
  assert.deepEqual([sent.id,sent.text,sent.sessionID,sent.executionRevision],['alpha','draft for alpha','engine-parent',2]);
  assert.ok(sent.requestID);
  await evaluate('window.changed=true;window.terminal=true');
  await until('document.querySelector(".ari-message p")?.textContent==="Finished live" && document.querySelector(".ari-follow textarea").disabled');
  await evaluate('button("Back to parent chat").click()');
  assert.deepEqual(await evaluate('[document.querySelector("#message").value,document.querySelector("#chat-history").scrollTop]'),['unfinished parent draft',130]);
});
console.log('Worker chat browser passed');
