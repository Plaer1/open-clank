import assert from 'node:assert/strict';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

const page=['','Workshop','WorkshopArt','Idle','Drift','Den','Rollup'].map(name=>
  '<link rel="stylesheet" href="/static/css/clankshop'+name+'.css">').join('')+`
<meta name="viewport" content="width=device-width,initial-scale=1"><style>.clankshop{height:100%}body {height:100dvh;margin:0}</style>
<body data-account-id="one"><main style="height:100%"></main>
<script type="module">
import {createClankshopFeature} from '/static/js/copal/clankshop.js';
import sessions from '/static/js/sessions.js';
import {getWorkspaceId} from '/static/js/workspace.js';
const rows=[{id:'s',name:'A',workspace_id:getWorkspaceId()}];
sessions.getSessions=()=>rows;
window.shop=createClankshopFeature();
shop.render(document.querySelector('main'),{visible:true});
window.review=document.querySelector('.cs-review-requests');
window.mode=document.querySelector('[aria-label="View mode"]');
window.cycle=name=>{mode.value=name;mode.dispatchEvent(new Event('change'))};
window.debug=document.querySelector('[aria-controls="clankshop-debug-settings"]');
</script>`;
const sourceRef={kind:'native_actor',sessionId:'s',nativeId:'actor',executionRevision:2};
const question={state:'inputneeded',observedState:'inputneeded',actorRef:sourceRef,
  requestRef:{kind:'native_question',requestID:'q',questionRef:'q@1',revision:1,sessionId:'s',actorId:'actor'}};
const offer={session_id:'s',actor_id:'actor',request_id:'r',revision:1,permission_type:'edit',
  detail:{filepath:'private.txt'},choices:['once',{id:'workspace',scope:'Fixture workspace'},'reject']};
let pending=offer, questions=[question,question], offline=false, owner='one', answers=0;
const request=async(req,res)=>{
  if (!req.url.startsWith('/api/')) return false;
  res.setHeader('content-type','application/json');
  const json=data=>res.end(JSON.stringify(data));
  if (req.url.endsWith('/companion_enabled')) json({value:true,account_id:owner});
  else if (req.url==='/api/prefs/clankshop') json({value:{},account_id:owner});
  else if (req.url.includes('/mimo-state')) {
    if (offline) res.statusCode=503;
    json({available:false,pending_permission:pending});
  } else if (req.url.includes('/observations/native_actor')) {
    json({scope:{hostChatId:'s',mapRevision:1,mappingRevision:1},
      sources:{native_actor:{items:[{sourceRef,nativeStatus:'running'}]}}});
  } else if (req.url.includes('/companion-observation')) {
    json({source:{mapRevision:1,bindingRevision:1},actors:[{sourceRef,state:'working'}],
      requests:{availability:'partial',items:questions}});
  } else if (req.url.endsWith('/permission')) {
    answers++;
    pending=null;
    json({ok:true,remembered_scope:'workspace'});
  } else json({});
  return true;
};
await withCopalBrowser({page,request},async({evaluate,until,cdp})=>{
  await cdp('Emulation.setDeviceMetricsOverride',{width:320,height:700,deviceScaleFactor:1,mobile:true});
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await until("window.review?.textContent.endsWith('2')");
  const hit = () => evaluate(`(()=>{
    const r=review.getBoundingClientRect();
    return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===review;
  })()`);
  for (const name of ['workshop','idle','drift','den']) {
    await evaluate('cycle('+JSON.stringify(name)+')');
    await until("document.querySelector('.clankshop').dataset.clankshopMode==="+JSON.stringify(name));
    assert.equal(await hit(),true,name);
    assert.equal(await evaluate(`[...document.querySelectorAll('.clankshop-visual .cs-landmark')].some(node=>
      node.getBoundingClientRect().width>0 && node.getAttribute('aria-hidden')==='true')`),true,name);
    for (const index of [0,1]) {
      await evaluate("document.querySelectorAll('.cs-view-buttons button')["+index+"].click()");
      assert.equal(await hit(),true,name);
      await evaluate("document.querySelectorAll('.cs-view-buttons button')["+index+"].click()");
    }
  }
  await evaluate("document.querySelector('.cs-den-tap').focus();document.activeElement.click()");
  await until("document.querySelector('.cs-request-chooser').open");
  assert.equal(await evaluate("document.querySelector('.cs-request-chooser').textContent.includes('private.txt')"),false);
  await evaluate("document.querySelector('.cs-request-chooser button:last-child').click()");
  assert.equal(await evaluate("document.activeElement.matches('.cs-den-tap,.cs-review-requests')"),true);
  await evaluate(`Date.prototype.getHours=()=>23;Date.prototype.getMinutes=()=>59;shop.refresh()`);
  const sky=await evaluate("document.querySelector('.clankshop').style.getPropertyValue('--cs-sky')");
  await evaluate(`Object.defineProperty(document,'hidden',{value:true,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
    Date.prototype.getHours=()=>0;Date.prototype.getMinutes=()=>0;delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'))`);
  assert.notEqual(await evaluate("document.querySelector('.clankshop').style.getPropertyValue('--cs-sky')"),sky);
  questions=[];
  await evaluate('shop.refresh()');
  pending={...offer,revision:2,choices:['reject']};
  await evaluate('review.click()');
  await until("document.querySelector('.permission-card')?.permissionPayload.revision===2");
  assert.equal(await evaluate("document.activeElement.matches('.permission-card')"),false);
  await evaluate('review.click()');
  await until("document.activeElement.matches('.permission-card')");
  assert.equal(answers,0);
  pending=null;
  await evaluate("window.stale=document.querySelector('.permission-card button');shop.refresh()");
  await evaluate("stale.click()");
  assert.equal(answers,0);
  offline=true;
  await evaluate('shop.refresh()');
  assert.equal(await evaluate('review.textContent.endsWith("—")'),true);
  offline=false;
  pending={...offer,request_id:'second'};
  await evaluate('shop.refresh()');
  await evaluate('debug.click()');
  assert.equal(await evaluate("review.hidden && !document.querySelector('.permission-card')"),true);
  await evaluate('debug.click()');
  await until("review.textContent.endsWith('1')");
  await evaluate(`const save=[...document.querySelectorAll('.permission-card button')].find(b=>/workspace/i.test(b.textContent));save.click();save.click()`);
  await until('document.querySelector("[data-permission-receipt=true]")');
  assert.equal(answers,1);
  await evaluate('shop.refresh()');
  assert.equal(await evaluate('review.disabled && !!document.querySelector("[data-permission-receipt=true]")'),true);
  await evaluate("document.querySelector('[data-permission-receipt=true] button:last-child').click()");
  assert.equal(await evaluate("!document.querySelector('[data-permission-receipt=true]') && document.activeElement.matches('.cs-view-buttons button')"),true);
  pending={...offer,request_id:'third'};
  await evaluate('shop.refresh()');
  owner='two';
  await evaluate(`document.body.dataset.accountId='two';document.dispatchEvent(new CustomEvent('openclank:auth-context-changed',{detail:{accountId:'two'}}))`);
  assert.equal(await evaluate("!document.querySelector('.permission-card') && review.disabled"),true);
  await evaluate('shop.destroy()');
});
