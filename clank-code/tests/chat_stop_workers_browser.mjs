import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

const page = readFileSync('static/index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const idle = {main_active:false, active_workers:0, run_id:null};
let work = {...idle, active_workers:2}, refuse = false;
const stops = [];
const request = async (req,res) => {
  const path = req.url.split('?')[0];
  if (!path.startsWith('/api/')) return false;
  const json = value => {res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(value));};
  if (path.includes('/chat/activity/')) json(path.endsWith('/parent') ? work : idle);
  else if (path.includes('/chat/stop/')) {
    stops.push({path,scope:req.headers['x-chat-stop-scope'],run:req.headers['x-agent-run-id']});
    if (refuse) {res.statusCode=409; json({detail:'Activity changed'});}
    else {work = idle; json({stopped:true});}
  } else if (path.includes('/api/history/')) json({history:[],model:'fixture'});
  else if (path.endsWith('/follow-ups')) json({receipts:[]});
  else if (path.endsWith('/api/sessions')) json(['parent','other'].map(id=>({id,name:id,model:'fixture'})));
  else json({});
  return true;
};

await withCopalBrowser({page,request,disableGpu:true}, async({evaluate,until,cdp,url}) => {
  const load = () => evaluate(`(async()=>{
    document.body.dataset.accountId='fixture';
    window.sessions=(await import('/static/js/sessions.js')).default;
    const chat=(await import('/static/js/chat.js')).default;
    chat.init(location.origin);
    window.select=id=>sessions.selectSession(id,{showLoading:false,checkStream:false});
    window.stopWork=document.querySelector('#chat-stop-work');
    await select('parent');
  })()`);
  await load();
  await until('!stopWork.hidden');
  await evaluate("select('other')");
  await until('stopWork.hidden');
  assert.equal(stops.length,0);
  await cdp('Page.navigate',{url});
  await until('!window.sessions && !!document.querySelector("#chat-stop-work")');
  await load();
  await until('!stopWork.hidden');
  await evaluate("document.querySelector('#message').value='Unsent draft'; stopWork.click()");
  await until('stopWork.hidden');
  assert.deepEqual(stops[0],{path:'/api/chat/stop/parent',scope:'workers',run:undefined});
  assert.equal(await evaluate("document.querySelector('#message').value"),'Unsent draft');

  work = {main_active:true,active_workers:1,run_id:'current'};
  refuse = true;
  await evaluate("window.dispatchEvent(new Event('odysseus:chat-busy-change'))");
  await until('!stopWork.hidden');
  await evaluate('stopWork.click()');
  await until("!stopWork.disabled && document.body.textContent.includes('Activity changed')");
  assert.deepEqual(stops[1],{path:'/api/chat/stop/parent',scope:undefined,run:'current'});
});
console.log('Composer Stop: worker-only activity, navigation, refresh, draft preservation, scoped retry and failure feedback passed.');
