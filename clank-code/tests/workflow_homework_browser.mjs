import assert from 'node:assert/strict';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';
import {decodeToonSubset} from '../packages/mimo-code/packages/cli/src/util/toon-subset.ts';

const modules = {
  'sessions': "export default {getSessions:()=>[{id:'one'}],isCurrentSessionIncognito:()=>false,getSessionNavigationToken:()=>1}",
  'workspace': 'export const getWorkspace=()=>null',
  'chatContinuityPanel': "export const captureContinuityScope=()=>({account:'acct',chat:'one',workspace:''}),continuityScopeCurrent=()=>true",
  'filesFacadeClient': 'export const filesFacadeClient={}',
  'fileHandler': 'export const getPendingRaw=()=>[]',
  'taskWorkload': 'export const mountTaskWorkload=()=>{}',
  'chatRenderer': 'export const renderActorAccounting=()=>{}',
  'historyFolderModel': 'export const validFolderChanges=()=>false,folderChangeLabel=()=>""',
  'agentRunInspector':'export const openAgentRunInspector=()=>{}'
};
const overrides = Object.fromEntries(Object.entries(modules).map(([name,src])=>['/static/js/'+name+'.js',src]));
const page = `<link rel="stylesheet" href="/static/css/chatWorkspacePanel.css">
<style>:root{--panel:#123456;--fg:white;--bg:#1b2345;--border:gray;--accent:orange;--font-family:monospace}</style>
<main id="chat-container"><button id="chat-workspace-button">Status</button><dialog id="chat-workspace-panel"></dialog><div id="chat-history"></div></main>
<script>
window.btn=text=>Array.from(document.querySelectorAll('button')).find(el=>el.textContent===text);
window.downloads={};
HTMLAnchorElement.prototype.click=async function(){downloads[this.download]=await (await nativeFetch(this.href)).text()};
const nativeFetch=window.fetch;
let question;
window.fetch=async (url, opts={})=>{
  if(!url.includes('/homework')) return Response.json({});
  if(!url.startsWith('/api/session/one/homework')) throw Error('wrong scope');
  if(opts.method==='POST') {
    question={...JSON.parse(opts.body),yes:false,no:false,maybe:false,text:'',revision:1};
  } else if(opts.method==='PATCH') {
    const {revision,...changes}=JSON.parse(opts.body);
    if(window.conflict){question.text='Other answer';question.revision++;window.conflict=false;}
    if(revision!==question.revision) return Response.json({},{status:409});
    Object.assign(question,changes,{revision:revision+1});
  } else return Response.json({questions:question?[question]:[]});
  return Response.json({question});
}
</script><script type="module" src="/static/js/chatWorkspacePanel.js"></script>`;
await withCopalBrowser({page,overrides},async({evaluate,until})=>{
  await evaluate('import("/static/js/chatWorkspacePanel.js").then(()=>btn("Status").click())');
  await evaluate('btn("Open homework").click()');
  await until('!!btn("Add question")');
  await evaluate('btn("Export TOON").click()');
  await until('typeof downloads["homework.toon"]==="string"');
  assert.deepEqual(JSON.parse(decodeToonSubset(await evaluate('downloads["homework.toon"]')).json), {questions:[]});
  await evaluate('delete downloads["homework.toon"]');
  await evaluate('document.querySelector("form textarea").value="Pick, review?";btn("Add question").click()');
  await until('!!document.querySelector("fieldset")');
  const answer = 'First, "yes".\nMaybe too.';
  await evaluate(`document.querySelectorAll('fieldset input').forEach(el=>el.click());const input=document.querySelector('fieldset textarea');input.value=${JSON.stringify(answer)};input.dispatchEvent(new Event('input'))`);
  await until('question.revision===2 && document.querySelector("fieldset [role=status]").textContent==="Saved"');
  await evaluate('for(const kind of ["TOON","Markdown","JSON"]) btn("Export "+kind).click()');
  await until('Object.keys(downloads).length===3');
  const files=await evaluate('downloads');
  const data=JSON.parse(files['homework.json']);
  assert.equal(data.questions[0].text,answer);
  assert(data.questions[0].yes && data.questions[0].no && data.questions[0].maybe);
  assert.deepEqual(JSON.parse(decodeToonSubset(files['homework.toon']).json),data);
  assert.match(files['homework.md'],/\[x\] maybe/);
  await evaluate('window.conflict=true;input.value="Keep mine";input.dispatchEvent(new Event("input"))');
  await until('!btn("Apply my edits").parentElement.hidden');
  assert.match(await evaluate('document.querySelector("fieldset").innerText'), /Other answer/);
  assert(await evaluate('btn("Export JSON").disabled'));
  await evaluate('btn("Apply my edits").click()');
  await until('question.text==="Keep mine" && !btn("Export JSON").disabled');
  await evaluate('btn("Status").click();btn("Status").click();btn("Open homework").click()');
  await until('document.querySelector("fieldset textarea")?.value==="Keep mine"');
  const before = await evaluate('getComputedStyle(document.querySelector("dialog")).backgroundColor');
  await evaluate('document.documentElement.style.setProperty("--panel","#224466");document.documentElement.style.setProperty("--bg","#abcdef")');
  assert.notEqual(await evaluate('getComputedStyle(document.querySelector("dialog")).backgroundColor'),before);
  assert.equal(await evaluate('getComputedStyle(document.querySelector("fieldset textarea")).backgroundColor'),'rgb(171, 205, 239)');
});
console.log('Status homework creation, independent answers, autosave, conflict resolution, theme override and three exports passed.');
