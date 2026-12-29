// Call testWorkshopAndIdle in a disposable blank tab served at the project root.
import { actorRunKey } from '../static/js/copal/clankshopModes.js';
import { createWorkshopNavigator } from '../static/js/copal/clankshopWorkshop.js';
import { createIdleGallery } from '../static/js/copal/clankshopIdle.js';
import { factoryBackdrop, factoryRobot, idleHousing } from '../static/js/copal/clankshopScenes.js';
import { placeUnits, sceneUnits } from '../static/js/copal/clankshopModel.js';

function check(condition,message) {
  if (!condition) throw new Error(message);
}
function el(tag,props={},...children) {
  const node=document.createElement(tag);
  for (const [key,value] of Object.entries(props)) {
    if (key==='text') node.textContent=value;
    else node.setAttribute(key,value);
  }
  node.append(...children);
  return node;
}

export function testWorkshopAndIdle() {
  const stage=el('div',{class:'clankshop-stage'});
  stage.innerHTML='<svg class="cs-scene" viewBox="0 0 480 1036">'+factoryBackdrop()+
    '<g class="cs-worker-sprite"><g></g><text text-anchor="middle"/></g></svg>';
  const root=el('div',{class:'clankshop','data-clankshop-mode':'workshop'},stage,el('ul',{class:'clankshop-list'}));
  root.dir='rtl';
  document.body.append(root);
  const workers=Array.from({length:12},(_,i)=>({
    id:'id'+i,name:'متطابق طويل جداً',accountId:'a',chatId:'c',actorId:'actor'+i,
    executionRevision:1,sessionId:'s',state:i<2?'permission':'working',live:true,currentStation:'assembly',
  }));
  let placed, reduced=false;
  function redraw() {
    const {drawn}=sceneUnits(workers,8);
    placed=placeUnits(drawn,placed);
    nav.update({all:workers,placed,selectedUnitId:null,reduced,preview:false});
  }
  const nav=createWorkshopNavigator({stage,root,el,redraw});
  try {
    redraw();
    const labels=stage.querySelectorAll('[data-workshop-station] > text');
    check(labels.length===8 && [...labels].every(label=>label.getBBox().x>=0),
      'fixed station labels must stay within their bay in RTL');
    const select=root.querySelector('select');
    select.focus();
    select.value='assembly';
    select.dispatchEvent(new Event('change'));
    check(workers.filter(nav.includes).length===10 && placed.length===8,'overflow roster');
    check(document.activeElement===select && root.querySelector('.cs-station-summary').textContent.includes('4 in list'),'focus and overflow');
    root.querySelector('.cs-fit-board').click();
    check(workers.every(nav.includes),'fit');
    stage.querySelector('[data-workshop-station="5"]').dispatchEvent(new MouseEvent('click',{bubbles:true}));
    check(workers.filter(nav.includes).length===2,'tap attention');
    root.querySelector('.cs-fit-board').click();
    const node=stage.querySelector('.cs-worker-sprite'), [body,label]=node.children;
    body.innerHTML=factoryRobot({state:'working',room:'assembly'});
    function paint(x,y) {
      nav.paint({unit:placed.find(row=>row.id==='id2'),node,body,label,x,y,selected:false});
    }
    paint(280,359);
    check(label.textContent.length>0 && body.querySelector('.cs-crest'),'RTL label and crest');
    const peer=node.cloneNode(true);
    node.after(peer);
    const [peerBody,peerLabel]=peer.children;
    const parent=workers[2],child=workers[3];
    child.parentRef={nativeId:parent.actorId,sessionId:'s'};
    nav.paint({unit:placed.find(row=>row.id===child.id),node:peer,body:peerBody,label:peerLabel,x:330,y:359,selected:false});
    const event={...parent,sourceRef:{session_handle:'h',message_id:'m',part_id:'p'},sourceRevision:2,
      callId:'call',effectIdentity:'proof',rootOperationId:'root',state:'progress',outcome:null,coverage:'qualified_activity',
      actorTransfer:{version:1,kind:'handoff',actorId:child.actorId,executionRevision:1}};
    const key=JSON.stringify([actorRunKey(parent),'h','m','p']);
    const activity=new Map([['c',{sampled:true,state:'delta',events:new Map([[key,event]])}]]);
    nav.receipts([], [event]);
    nav.update({all:workers,placed,activity,reduced});
    check(stage.querySelector('[data-workshop-order="handoff"]') && peerBody.getAnimations().length,'paired handoff');
    child.executionRevision++;
    redraw();
    check(!stage.querySelector('[data-workshop-order]') && !peerBody.getAnimations().length,'reassignment cancels');
    child.executionRevision--;
    child.state='done';
    Object.assign(event,{state:'terminal',outcome:'success',coverage:'qualified_terminal'});
    event.actorTransfer.kind='return';
    nav.receipts([], [event]);
    placed=placeUnits(placed.map(row=>workers.find(w=>w.id===row.id)),placed);
    nav.update({all:workers,placed,activity,reduced});
    const receiver=stage.querySelector('[data-workshop-station="1"]');
    check(receiver.getAnimations().length && !stage.querySelector('[data-workshop-order]'),'distant result at recipient');
    nav.stopTransfers();
    check(!receiver.getAnimations().length,'stop cancels marker');
    child.state='working';
    peer.remove();
    redraw();
    workers[2].currentStation='intake';
    redraw(); paint(48,359);
    check(node.style.transform.includes('280px'),'short burst held');
    workers[2].state='question';
    redraw(); paint(380,839);
    check(node.style.transform.includes('839px'),'attention interrupt');
    workers[2].state='working';
    nav.receipts([{...workers[2],cue:'completion',coverage:'qualified_terminal',state:'terminal',outcome:'success'}]);
    redraw(); paint(48,359);
    check(body.getAnimations().length===1,'one verified completion');
    reduced=true;
    redraw(); paint(48,359);
    check(!node.getAnimations({subtree:true}).length,'reduced motion');
    workers.splice(2,1);
    redraw();
    check(workers.length===11 && !node.getAnimations({subtree:true}).length,'disappearance stays quiet');

    const machine=el('div',{class:'cs-machine'}), status=el('div',{},el('h3'));
    machine.innerHTML='<div class="cs-idle-housing">'+idleHousing()+'</div>';
    root.replaceChildren(machine,status);
    root.dataset.clankshopMode='idle';
    const gallery=createIdleGallery();
    gallery.mount(status,machine);
    const totals=calls=>({account_id:'a',tools:{completed_calls:calls,coverage:{state:'complete'}},human:{total:0}});
    gallery.update(totals(9));
    check(!status.querySelector('output').textContent,'quiet baseline');
    gallery.update(totals(10));
    check(!machine.querySelector('.cs-idle-wheel').hidden,'flywheel installed');
    gallery.update(totals(50));
    check(status.querySelector('output').textContent.includes('+40'),'grouped gain');
    const count=machine.getAnimations({subtree:true}).length;
    gallery.update(totals(50));
    check(machine.getAnimations({subtree:true}).length===count,'no duplicate reveal');
    machine.querySelector('[data-idle-part="4"]').dispatchEvent(new MouseEvent('click',{bubbles:true}));
    check(document.activeElement.textContent.includes('Twin pistons'),'tap part');
    status.querySelector('.cs-idle-strip button').click();
    check(document.activeElement.textContent.includes('Copper coil'),'keyboard alternative');
    status.querySelector('.cs-idle-counter button').click();
    check(machine.hasAttribute('data-idle-boost') && machine.dataset.idleLevel==='5','session boost only');
    gallery.advance(4);
    check(!machine.hasAttribute('data-idle-boost'),'boost expired');
    gallery.update({...totals(0),tools:{state:'unavailable'}});
    check(machine.dataset.idleLevel==='5','known parts survive gap');
    gallery.update(totals(50),true);
    check(machine.dataset.idleLevel==='0','isolated preview');
    gallery.update(totals(50));
    check(machine.dataset.idleLevel==='5' && !status.querySelector('output').textContent,'restore quietly');
    root.classList.add('cs-reduced');
    gallery.update(totals(250000));
    check(status.querySelectorAll('.cs-idle-strip .installed').length===16 && !machine.querySelector('[data-next]'),'last tier');
    gallery.update({...totals(0),account_id:'b'});
    check(machine.dataset.idleLevel==='0','account isolation');
    gallery.unmount();
    return 'Workshop and Idle interactions passed';
  } finally {
    nav.dispose();
    root.remove();
  }
}
