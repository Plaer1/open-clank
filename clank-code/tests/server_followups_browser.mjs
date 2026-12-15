import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const page = readFileSync('static/index.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
const chatFile = 'static/js/chat.js';
const chat = readFileSync(chatFile,'utf8') + `
export function fixtureBusy() { isStreaming = true; }
`;
const submissions = [], rows = [];
let delayAck, steerRoot = '';
const request = async (req,res) => {
  const path = req.url.split('?')[0];
  if (!path.startsWith('/api/')) return false;
  const json = value => { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(value)); };
  if (path.endsWith('/follow-ups')) {
    if (req.method === 'POST') {
      let body = ''; for await (const bytes of req) body += bytes;
      const value = JSON.parse(body);
      submissions.push(value);
      const row = {requestID:value.requestID,state:'queued',mode:'after-turn',text:value.text,
        attachmentUploadIDs:value.uploadIDs,createdAt:Date.now()};
      rows.push(row);
      if (submissions.length === 1) await new Promise(resolve=>{delayAck=resolve;});
      json({receipt:row});
    } else json({receipts:rows});
  } else if (path.includes('/actor-input/main/receipts')) json({items:[],next:null});
  else if (path.includes('/api/history/')) json({history:[
    {role:'user',content:'original turn',metadata:{_db_id:'origin'}},
    ...rows.filter(r=>r.state==='completed').map(r=>({role:'assistant',content:'Reply to '+r.text,metadata:{_db_id:r.requestID}})),
  ],model:'fixture'});
  else if (path.includes('/api/chat/resume/')) { steerRoot = req.headers['x-agent-run-id']; res.writeHead(404); res.end(); }
  else if (path.includes('/api/chat/stream_status/')) json({status:'idle'});
  else if (path === '/api/prefs/input_queue_enabled') json({value:true,account_id:'fixture'});
  else if (path === '/api/sessions') json([{id:'chat',name:'Fixture',model:'fixture'}]);
  else json({});
  return true;
};
await withCopalBrowser({page,overrides:{['/'+chatFile]:chat},request},async({evaluate,until,cdp,url})=>{
  const load = () => evaluate(`(async()=>{
    document.body.dataset.accountId='fixture';
    window.sessions=(await import('/static/js/sessions.js')).default;
    const module=await import('/static/js/chat.js');
    window.chat=window.chatModule=module.default;
    window.busy=module.fixtureBusy;
    chat.init(location.origin);
    document.querySelector('#chat-form').addEventListener('submit',event => chat.handleChatSubmit(event));
    await sessions.selectSession('chat',{showLoading:false,checkStream:false});
  })()`);
  await load();
  await evaluate(`busy(); const input=document.querySelector('#message'); input.value='Please continue';
    input.dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('#chat-form').requestSubmit();
    document.querySelector('#chat-form').requestSubmit();`);
  await until(`document.querySelector('.chat-input-receipt')?.textContent.includes('Please continue')`);
  for(let i=0;!delayAck && i<100;i++) await new Promise(r=>setTimeout(r,20));
  assert.equal(submissions.length,1);
  assert.equal(submissions[0].turnPolicy.mode,'agent');
  // The server got the POST while another turn was still running. Remove the
  // entire page and its receipt cache before delivering the ACK.
  await evaluate('localStorage.clear()');
  await cdp('Page.navigate',{url});
  delayAck();
  await until('document.readyState==="complete"');
  await load();
  await until('document.querySelector("#chat-composer-queue")?.textContent.includes("Queued on server")');
  assert.equal(submissions.length,1);
  rows[0].state='running';rows[0].runID='followup-run';
  await until('document.querySelector("#chat-composer-queue")?.textContent.includes("In progress")');
  assert.equal(steerRoot,'followup-run');
  await evaluate("document.querySelector('#message').value='next draft'");
  rows[0].state='completed';
  await until('document.querySelector("#chat-history")?.textContent.includes("Reply to Please continue")');
  assert.equal(await evaluate("document.querySelector('#message').value"),'next draft');
  assert.equal(submissions.length,1);
});
console.log('Queue admission, page loss before ACK, empty-cache recovery, active-run identity and saved answer passed.');
