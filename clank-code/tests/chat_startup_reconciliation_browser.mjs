import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

const page = readFileSync('static/index.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
await withCopalBrowser({page},async({evaluate,until})=>{
  await evaluate(`(async()=>{
    const sessions=(await import('/static/js/sessions.js')).default;
    const chat=(await import('/static/js/chat.js')).default;
    const files=(await import('/static/js/fileHandler.js')).default;
    Object.assign(window,{sessions,chat,files,chatModule:chat,calls:[],rows:[],saved:[],postId:'',mode:'absent',probes:0});
    const json=value=>Response.json(value);
    window.fetch=async(input,init={})=>{
      const path=new URL(String(input),location.origin).pathname;
      calls.push([init.method||'GET',path,init.headers?.['X-Client-Turn-ID']||'']);
      if(path==='/api/models')return json({items:[{endpoint_id:'connection-one',url:'https://example.invalid/model',models:['model-one']}]});
      if(path==='/api/sessions') return json(rows);
      if(path==='/api/chat_stream'){
        postId=init.headers['X-Client-Turn-ID'];
        if(mode==='gap') {
          const frames = ['replay_gap','replay_settled'].map(type =>
            'data: ' + JSON.stringify({type, run_id:'original-run', status:'done'}) + '\\n\\n');
          return new Response(frames.join(''), {headers:{'X-Agent-Run-ID':'original-run'}});
        }
        if(mode==='defer') await new Promise(resolve=>window.releasePost=resolve);
        throw new TypeError('Failed to fetch');
      }
      if(path.includes('/stream_status/')){
        if(!init.headers?.['X-Client-Turn-ID'])return json({status:window.unmarkedStatus || 'idle'});
        probes++;
        if(mode==='offline') throw new TypeError('Host unavailable');
        if(mode==='preparing' || mode==='interrupted')return json({status:mode,client_turn_id:postId,root_id:'root-fixture'});
        if(mode==='saved')return json({status:'saved',client_turn_id:postId,message_id:'saved'});
        if(mode==='active')return json({status:'streaming',client_turn_id:postId,run_id:'original-run'});
        if(mode==='legacy')return json({status:'streaming',run_id:'wrong-run',query:'same text'});
        return new Response(null,{status:404});
      }
      if(path.includes('/api/chat/resume/')){
        if(init.headers?.['X-Agent-Run-ID']!=='original-run')throw Error('Wrong run');
        return new Response('data: {"delta":"Recovered answer"}\\n\\ndata: [DONE]\\n\\n',{headers:{'X-Agent-Run-ID':'original-run'}});
      }
      if(path.includes('/api/history/') && window.historyFailure==='http')return new Response(null,{status:503});
      if(path.includes('/api/history/') && window.historyFailure==='network')throw new TypeError('history offline');
      if(path.includes('/api/history/'))return json({history:saved,model:'model-one'});
      if(path.includes('/model-options'))return json({route_id:'route-one',catalog_revision:1,descriptors:[],selection:null});
      if(path.includes('/orchestration/'))return json({receipts:[],mapRevision:1});
      return json({});
    };
    document.body.dataset.accountId='fixture'; files.init(location.origin); chat.init(location.origin);
    rows=[{id:'chat-one',name:'Test',owner:'fixture',model:'model-one',endpoint_id:'connection-one',endpoint_url:'https://example.invalid/model',message_count:0}]; await sessions.loadSessions(); await sessions.selectSession('chat-one',{showLoading:false,checkStream:false});
    window.compose=value=>{const el=document.getElementById('message');el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));};
    window.send=async text=>{compose(text);await chat.handleChatSubmit({preventDefault(){}})};
    window.seedDraft=(text,id)=>chat.restoreComposerDraft({available:true,content_kind:'text',raw_content:text,attachment_refs:[{type:'attachment_ref',attachment_id:id}]},{sid:'chat-one',expected:chat.captureComposerDraftState()});
  })()`);
  await evaluate("send('same text')");
  await until("probes>0 && document.querySelector('.startup-recovery [role=status]')?.textContent.includes('has not confirmed')");
  assert.match(await evaluate('postId'),/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i);
  assert.equal(await evaluate("document.getElementById('message').value"),'same text');

  // Old servers may answer the scoped GET with a different active run.
  await evaluate("mode='legacy';saved=[{role:'user',content:'same text',metadata:{_db_id:'old'}}];window.dispatchEvent(new Event('online'))");
  await until("probes>=2 && !document.querySelector('.startup-recovery button:last-child').disabled");
  assert.equal(await evaluate("calls.some(([,p])=>p.includes('/api/chat/resume/'))"),false);

  // A restarted Host can recover the committed user row after losing its run registry.
  await evaluate("compose('my newer draft');historyFailure='http';mode='saved';saved=[{role:'user',content:'same text',metadata:{_db_id:'saved',client_turn_id:postId}},{role:'assistant',content:'persisted answer',metadata:{_db_id:'a'}}];window.dispatchEvent(new Event('online'))");
  await until("document.querySelector('.startup-recovery [role=status]')?.textContent.includes('History could not be loaded') && !document.querySelector('.startup-recovery button:last-child').disabled");
  const savedProbes=await evaluate('probes');
  assert.equal(await evaluate("document.getElementById('message').value"),'my newer draft');
  await evaluate("historyFailure='network';document.querySelector('.startup-recovery button:last-child').click()");
  await until("!document.querySelector('.startup-recovery button:last-child').disabled");
  assert.match(await evaluate("document.querySelector('.startup-recovery [role=status]').textContent"),/message was saved/);
  await evaluate("historyFailure='';document.querySelector('.startup-recovery button:last-child').click()");
  await until("document.querySelector('#chat-history').textContent.includes('persisted answer') && !document.querySelector('.startup-recovery')");
  assert.equal(await evaluate("document.getElementById('message').value"),'my newer draft');

  assert.equal(await evaluate('probes'),savedProbes);
  await evaluate("mode='offline';send('another turn')");
  await until("document.querySelector('.startup-recovery [role=status]')?.textContent.includes('unavailable')");
  assert.equal(await evaluate("document.getElementById('message').value"),'another turn');
  await evaluate("mode='active';window.dispatchEvent(new Event('online'))");
  await until("document.querySelector('#chat-history').textContent.includes('Recovered answer')");
  assert.equal(await evaluate("document.getElementById('message').value"),'');
  // A newer edit made before the failed POST returns is independent. Its
  // text and attachment references must survive even when the draft matches by text.
  await evaluate("mode='defer';seedDraft('attachment turn','original-file');window.inFlight=send('attachment turn');true");
  await until("typeof releasePost==='function'");
  await evaluate("seedDraft('another draft','new-file');mode='absent';releasePost();inFlight");
  await until("document.querySelector('.startup-recovery [role=status]')?.textContent.includes('current draft was kept')");
  assert.deepEqual(await evaluate("({text:chat.captureComposerDraftState().text,refs:chat.captureComposerDraftState().attachments})"),
    {text:'another draft',refs:['new-file']});
  // Automatic restoration after an unknown outcome keeps the exact uploaded references.
  await evaluate("mode='offline';seedDraft('keep attachments','wanted-file');send('keep attachments')");
  await until("document.querySelectorAll('.startup-recovery').length>=2 && chat.captureComposerDraftState().text==='keep attachments'");
  assert.deepEqual(await evaluate("chat.captureComposerDraftState().attachments"),['wanted-file']);
  await evaluate("mode='preparing';send('accepted request')");
  await until("Array.from(document.querySelectorAll('.startup-recovery [role=status]')).some(n=>n.textContent.includes('preparing this turn'))");
  await evaluate("mode='interrupted';window.dispatchEvent(new Event('online'))");
  await until("Array.from(document.querySelectorAll('.startup-recovery [role=status]')).some(n=>n.textContent.includes('no saved message or running turn'))");
  assert.equal(await evaluate("document.getElementById('message').value"),'accepted request');
  await evaluate("saved=[{role:'user',content:'replay gap',metadata:{_db_id:'u-gap'}},{role:'assistant',content:'Recovered from durable storage',metadata:{_db_id:'a-gap'}}]; mode='gap'; send('replay gap')");
  await until("document.querySelector('#chat-history').textContent.includes('Recovered from durable storage')");
  // Whole-page refresh has no pending POST marker, and still checks the exact latest native receipt.
  await evaluate("window.unmarkedStatus='native_unknown';compose('keep this draft');sessions.selectSession('chat-one',{preserveComposer:true})");
  await until("document.querySelector('[data-native-turn-recovery]')?.textContent.includes('outcome could not be verified')");
  await evaluate("window.unmarkedStatus='native_saved';saved=[{role:'assistant',content:'Native reply recovered after restart',metadata:{_db_id:'native-reply'}}];document.querySelector('[data-native-turn-recovery] button').click()");
  await until("document.querySelector('#chat-history').textContent.includes('Native reply recovered after restart')");
  assert.equal(await evaluate("document.getElementById('message').value"),'keep this draft');

  const probeCount = await evaluate("calls.filter(([,p,id])=>p.includes('/stream_status/')&&id).length");
  await evaluate("document.dispatchEvent(new CustomEvent('openclank:auth-context-changed',{detail:{accountId:'other'}}));window.dispatchEvent(new Event('online'))");
  assert.equal(await evaluate("calls.filter(([,p,id])=>p.includes('/stream_status/')&&id).length"),probeCount);
  assert.equal(await evaluate("calls.filter(([m,p])=>m==='POST'&&p==='/api/chat_stream').length"),6);
});
