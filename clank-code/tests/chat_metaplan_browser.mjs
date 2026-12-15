import assert from 'node:assert/strict';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';
const js = '/static/js/';
const fixture = {
  'sessions.js': "export default {getSessions:()=>[{id:window.sid,workspace_id:window.ws}],isCurrentSessionIncognito:()=>false,getSessionNavigationToken:()=>window.sid}",
  'workspace.js': "export const getWorkspace=()=>'/repo';",
  'chatContinuityPanel.js': "export const captureContinuityScope=()=>({account:'acct',chat:window.sid,workspace:window.ws}),continuityScopeCurrent=s=>s.chat===window.sid && s.workspace===window.ws;",
  'filesFacadeClient.js': `const rev={kind:'hostFingerprint',value:'a'};
    export const filesFacadeClient={async workspaceResource(id,path){
      const name=path.split('/').pop();return {workspace:{id,revision:1},generation:1,parent:{id:'futures'},
       resource:{provider:'host',id:name,ref:name||'root',kind:name.endsWith('.md')?'file':'folder',name,revision:rev,size:20}};},
    async openResource(name){return {resource:{id:name,revision:rev},payload:{kind:'text',text:'# Active plan\\nA slice',resource:{key:{resourceId:name,accountId:'acct'},revision:rev}}};}};`,
  'fileHandler.js': 'export const getPendingRaw=()=>[];',
  'taskWorkload.js': 'export const mountTaskWorkload=()=>{};',
  'chatRenderer.js': 'export const renderActorAccounting=()=>{};',
  'historyFolderModel.js': 'export const validFolderChanges=()=>false,folderChangeLabel=()=>"";',
  'agentRunInspector.js':'export const openAgentRunInspector=()=>{};',
};
const overrides=Object.fromEntries(Object.entries(fixture).map(([name,src])=>[js+name,src]));
const page='<main id="chat-container"><button id="chat-workspace-button">Status</button><dialog id="chat-workspace-panel"></dialog><div id="chat-history"></div></main><script>window.sid="one";window.ws="ws";window.planReads=0;window.fetch=async url=>{if(url.endsWith("/mimo-state")){window.planReads++;if(window.delayPlan && window.sid==="one")await new Promise(r=>window.resume=r);return Response.json({plan_state:{path:".clanker/futures/alpha.md"}});}return Response.json({scope:{hostChatId:sid},sources:{native_task:{availability:"available",items:[{hostChatId:sid,title:"Check fixture",nativeStatus:"pending",sourceRef:{kind:"native_task"}}]}}});}</script><script type="module" src="/static/js/chatWorkspacePanel.js"></script>';
await withCopalBrowser({page,overrides},async({evaluate,until})=>{
  await evaluate(`window.modes = {one:'plan', two:'agent'};
    window.__odysseusGetChatMode = sid => modes[sid];
    window.setMode = (sessionId, mode) => {
      modes[sessionId] = mode;
      document.dispatchEvent(new CustomEvent('openclank:interaction-mode-changed', {detail:{sessionId, mode}}));
    }`);
  const planningVisible = () => evaluate(`Boolean(document.querySelector('[data-i18n-key="ui.plan.mode.on"]')?.getClientRects().length)`);
  await evaluate('import("/static/js/chatWorkspacePanel.js").then(() => document.querySelector("button").click())');
  await until('document.querySelector("dialog pre")?.textContent.includes("A slice")');
  assert.equal(await planningVisible(), true);
  await evaluate("setMode('one','agent')");
  assert.equal(await planningVisible(), false);
  await evaluate("setMode('one','plan')");
  assert.equal(await planningVisible(), true);
  assert.match(await evaluate('document.querySelector("dialog").innerText'), /Check fixture/);
  assert.match(await evaluate('document.querySelector("dialog").innerText'), /Referenced by this chat/);
  await evaluate('window.delayPlan=true; Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="Refresh").click()');
  await until('typeof window.resume==="function"');
  await evaluate('window.sid="two";window.ws="";document.dispatchEvent(new Event("odysseus:session-selected"));window.resume();document.querySelector("button").click()');
  await until('document.querySelector("dialog").open && document.querySelector("dialog").textContent.includes("Check fixture")');
  assert.doesNotMatch(await evaluate('document.querySelector("dialog").textContent'),/Active plan/);
  await until('document.querySelector("dialog").textContent.includes("No current metaplan.")');
  await evaluate("setMode('one','plan')");
  assert.equal(await planningVisible(), false);
  assert.equal(await evaluate('window.planReads'),3);
});
console.log('Chat status: plan beside native tasks, stale navigation rejected, no folder reads for unscoped chat.');
