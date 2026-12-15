import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

const page = readFileSync('static/index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const chatPath = 'static/js/chat.js';
const chatSource = readFileSync(chatPath, 'utf8') + `
export const readerFixture = {
  probe: _probeStaleLocalStream,
  set(chat, runId, age) {
    const reader = {runId, lastActivity:Date.now()-age, owner:_inputOwner, authEpoch:_codeEvidenceAuthEpoch, abortCtrl:new AbortController()};
    _activeStreams.set(chat, reader);
    return reader;
  },
  busy(value) { if (value !== undefined) _sendInFlight = value; return _sendInFlight; },
};`;
await withCopalBrowser({page, overrides:{['/' + chatPath]:chatSource}}, async ({evaluate, until}) => {
  await evaluate(`(async () => {
    const json = value => Response.json(value);
    window.calls = [];
    window.saved = [{role:'user', content:'original task', metadata:{_db_id:'user-1'}}];
    window.frames = '';
    window.fallbackProbe = 0;
    window.fetch = async (input, init={}) => {
      const path = new URL(input, location.origin).pathname;
      calls.push([init.method || 'GET', path]);
      if (path.includes('/api/history/')) return json({history:saved, model:'fixture'});
      if (path.includes('/api/chat/stream_status/')) {
        if (window.fallbackProbe === 1) { window.fallbackProbe++; return json({status:'streaming'}); }
        if (window.fallbackProbe === 2) { window.fallbackProbe++; throw new TypeError('disconnected'); }
        return json({status:'idle'});
      }
      if (path.includes('/api/chat/resume/') && window.fallbackProbe) return new Response(null,{status:404});
      if (path.includes('/api/chat/resume/')) return new Response(frames, {headers:{'Content-Type':'text/event-stream', 'X-Agent-Run-ID':'original'}});
      if (path === '/api/sessions') return json([{id:'chat-one', name:'Test', model:'fixture'}]);
      return json({});
    };
    document.body.dataset.accountId = 'fixture';
    window.sessions = (await import('/static/js/sessions.js')).default;
    const chatModule = await import('/static/js/chat.js'); window.chat = chatModule.default; window.fixture = chatModule.readerFixture;
    window.chatModule = chat;
    chat.init(location.origin);
    await sessions.selectSession('chat-one', {showLoading:false});
  })()`);
  const resume = async frames => {
    await evaluate(`window.frames = ${JSON.stringify(frames)}; chat.resumeStream('chat-one')`);
  };
  const bubbles = () => evaluate("document.querySelectorAll('#chat-history .msg-ai').length");
  await resume('data: {"delta":"partial draft"}\n\n');
  assert.equal(await bubbles(), 1);
  assert.match(await evaluate("document.querySelector('#chat-history').textContent"), /partial draft[\s\S]*Connection lost/);
  assert.equal(await evaluate("document.querySelector('#chat-history .stopped-indicator button')?.textContent"), 'Reconnect to original');

  await evaluate("sessions.selectSession('chat-one', {showLoading:false})");
  const failure = 'The selected endpoint has no available model.';
  const frame = 'event: error\r\ndata: ' + JSON.stringify({error:failure, message_id:'assistant-1'}) + '\r\n\r\n';
  await resume(frame);
  assert.equal(await bubbles(), 1);
  assert.equal(await evaluate("document.querySelector('#chat-history .stream-error').textContent"), failure);
  assert.equal(await evaluate("document.querySelector('#chat-history .stopped-indicator')"), null);
  await evaluate(`saved.push({role:'assistant',content:${JSON.stringify(failure)},metadata:{_db_id:'assistant-1',agent_status:'error'}}); sessions.selectSession('chat-one', {showLoading:false})`);
  assert.match(await evaluate("document.querySelector('#chat-history').textContent"), /no available model/);
  await resume(frame);
  assert.equal(await bubbles(), 1, 'replay of the saved failure is deduplicated by message id');

  const priorChecks = await evaluate("calls.filter(([,p])=>p.includes('/stream_status/')).length");
  await resume('data: {"type":"tool_start","id":"t","tool":"read"}\n\ndata: [DONE]\n\n');
  await until("!chat.hasActiveStream('chat-one')");
  assert.equal(await evaluate("calls.filter(([,p])=>p.includes('/stream_status/')).length"), priorChecks,
    'canonical rich-history reload does not start another stream check');
  await evaluate("window.fallbackProbe = 1; sessions.selectSession('chat-one', {showLoading:false})");
  await until("!!document.querySelector('#chat-history [role=status]')?.textContent.includes('Reopen this chat')");
  assert.equal(await evaluate('fallbackProbe'), 3);
  assert.equal(await evaluate("calls.filter(([,p])=>p.includes('/stream_status/')).length"), priorChecks + 2,
    'an unverified poll disconnect does not recursively select the session');
  assert.equal(await evaluate("calls.filter(([m,p])=>m==='POST' && p==='/api/chat_stream').length"), 0);
  await evaluate("fallbackProbe = 0; saved.push({role:'assistant',content:'complete saved answer',metadata:{_db_id:'saved-final'}}); document.querySelector('#message').value='keep my draft'");
  const gap = 'data: {"type":"replay_gap","run_id":"original","requested_after":0,"first_available":4}\n\n';
  const settled = 'data: {"type":"replay_settled","run_id":"original","status":"done","cleanup_unresolved":false}\n\n';
  await resume(gap + settled);
  assert.match(await evaluate("document.querySelector('#chat-history').textContent"), /complete saved answer/);
  assert.equal(await evaluate("document.querySelector('#message').value"), 'keep my draft');
  assert.equal(await evaluate("calls.filter(([m,p])=>m==='POST' && p==='/api/chat_stream').length"), 0);

  // Hold the actual Host status read across a tab switch and same-chat replacement.
  await evaluate(`window.baseFetch = fetch; window.statusReads = 0;
    window.fetch = async (url, options) => {
      if (!String(url).includes('/stream_status/')) return baseFetch(url, options);
      statusReads++;
      return new Promise(resolve => window.finishProbe = () => resolve(new Response(null, {status:404})));
    };
    chat.initListeners();
    window.a = fixture.set('chat-one','a',60000);
    document.dispatchEvent(new Event('visibilitychange'));`);
  await until('statusReads === 1');
  await evaluate(`sessions.selectSession('chat-two',{checkStream:false})`);
  await evaluate("window.b = fixture.set('chat-two','b',8000); fixture.busy(true); finishProbe()");
  await evaluate('fixture.probe()');
  assert.equal(await evaluate('statusReads'), 1, 'a normal heartbeat gap does not trigger a probe');
  assert.equal(await evaluate("b.abortCtrl.signal.aborted || !chat.hasActiveStream('chat-two') || !fixture.busy()"), false);

  await evaluate("b.lastActivity = Date.now()-60000; window.check = fixture.probe(); true");
  await until('statusReads === 2');
  await evaluate("window.c = fixture.set('chat-two','c',3000); finishProbe(); check");
  assert.equal(await evaluate("b.abortCtrl.signal.aborted || c.abortCtrl.signal.aborted || !chat.hasActiveStream('chat-two') || !fixture.busy()"), false);

  // Positive control: a heartbeat during the probe invalidates its result;
  // a stale same-owner 404 aborts only that HTTP reader for reconciliation.
  await evaluate("c.lastActivity = Date.now()-60000; window.check = fixture.probe(); true");
  await until('statusReads === 3');
  await evaluate("c.lastActivity = Date.now(); finishProbe(); check");
  assert.equal(await evaluate('c.abortCtrl.signal.aborted'), false);
  await evaluate("c.lastActivity = Date.now()-60000; window.check = fixture.probe(); true");
  await until('statusReads === 4');
  await evaluate("finishProbe(); check");
  assert.equal(await evaluate('c.abortCtrl._reason'), 'stale-local');
  assert.equal(await evaluate('c.abortCtrl.signal.aborted && fixture.busy()'), true);
});
