import { actorRunKey } from './clankshopModes.js';
import { stationOrigin } from './clankshopScenes.js';
import { BODY_COLOURS, ROOMS, ROOM_LABELS, stationFor } from './clankshopModel.js';

const custom = new WeakMap();
const details = new WeakMap();
export function workerColour(root, unit) {
  return custom.get(root)?.get(unit.id) || unit.colour;
}

export function workshopGroup(unit) {
  if (['permission','question','failed'].includes(unit.state)) return 'Needs attention';
  if (['starting','working'].includes(unit.state)) return 'Active';
  return 'Inactive';
}

export function workshopParent(unit, all) {
  if (!unit?.parentRef || !unit.accountId) return null;
  const parents = all.filter(candidate => candidate.live && candidate.id !== unit.id &&
    candidate.accountId === unit.accountId && candidate.sessionId === unit.parentRef.sessionId &&
    candidate.actorId === unit.parentRef.nativeId);
  return parents.length === 1 ? parents[0] : null;
}

// A relationship can decorate a helper. Only a fresh signed actor-tool
// revision with a matching child execution may move an order between them.
export function workshopTransfer(event, snapshot, all, placed) {
  const proof=event.actorTransfer;
  if (proof?.version!==1 || !['handoff','return'].includes(proof.kind) ||
      !event.accountId || !event.chatId || !event.sessionId || !event.callId || !event.effectIdentity ||
      !Number.isSafeInteger(proof.executionRevision) || proof.executionRevision<1 ||
      snapshot?.state!=='delta' || !snapshot.sampled) return null;
  const current=snapshot.events.get(JSON.stringify([actorRunKey(event),event.sourceRef?.session_handle,
    event.sourceRef?.message_id,event.sourceRef?.part_id]));
  if (!current || current.sourceRevision!==event.sourceRevision || current.callId!==event.callId ||
      current.rootOperationId!==event.rootOperationId || current.state!==event.state ||
      current.actorTransfer?.kind!==proof.kind || current.actorTransfer.actorId!==proof.actorId ||
      current.actorTransfer.executionRevision!==proof.executionRevision) return null;
  const returned=proof.kind==='return';
  const success=event.state==='terminal' && event.outcome==='success' && event.coverage==='qualified_terminal';
  if (!success && (returned || !['started','progress'].includes(event.state) ||
      event.coverage!=='qualified_activity' || event.outcome!==null)) return null;
  const children=all.filter(row=>row.live && row.accountId===event.accountId && row.chatId===event.chatId &&
    row.sessionId===event.sessionId && row.actorId===proof.actorId && row.executionRevision===proof.executionRevision);
  const child=children.length===1 && children[0];
  const parent=child && workshopParent(child,all);
  if (!parent || actorRunKey(parent)!==actorRunKey(event) ||
      !(parent.state==='working' || returned && parent.state==='done') ||
      !(returned ? child.state==='done' : ['working','starting'].includes(child.state))) return null;
  const [sender,recipient]=returned ? [child,parent] : [parent,child];
  const from=placed.find(row=>row.id===sender.id), to=placed.find(row=>row.id===recipient.id);
  const close=from && to && from.room===to.room && Math.floor(from.slot/4)===Math.floor(to.slot/4) &&
    Math.abs(from.slot-to.slot)===1;
  return {sender,recipient,close:!!close,room:stationFor(recipient)};
}

export function workshopRun(unit, snapshot, totals) {
  const key = actorRunKey(unit), handles = new Set();
  let completed = 0, failed = 0, last = null;
  for (const event of snapshot?.events?.values() || []) {
    if (actorRunKey(event) !== key) continue;
    handles.add(event.sourceRef?.session_handle);
    if (!last || event.sourceSequence > last.sourceSequence) last = event;
    if (event.state !== 'terminal') continue;
    if (event.outcome === 'success') completed++;
    if (event.outcome === 'failure') failed++;
  }
  const handle = handles.size === 1 && handles.values().next().value;
  const session = handle && unit.accountId && unit.accountId === totals?.account_id
    ? totals.sessions?.find(row => row.key === handle) : null;
  const gap = !snapshot || snapshot.state === 'partial';
  return { completed: gap && !completed ? null : completed, failed: gap && !failed ? null : failed,
    last, session: session || null };
}

// Local to this mounted workshop. No account identifiers, task names or
// appearance preferences are written to browser storage.
export function workshopDetails({el,root,node,unit,snapshot,totals,calls,redraw}) {
  const {completed,failed,last,session} = workshopRun(unit,snapshot,totals);
  const count = value => Number.isSafeInteger(value) ? value.toLocaleString() : '—';
  const lines = [
    [unit.actorId === 'main' ? 'Main worker' : 'Session worker', unit.name],
    ['Chat', unit.chatTitle],
    ['Task', unit.task || unit.currentAction || 'Unavailable'],
    ['Observed', workshopContribution(unit,snapshot,calls)],
    ['Completed', count(completed)], ['Failed', count(failed)],
    ['Last activity', last ? [last.label, last.outcome || last.state].join(' · ') : 'Unavailable'],
    ['All time · chat calls', count(session?.tools)],
  ];
  if (session && (totals.partial_roster || totals.tools?.coverage?.state === 'partial'))
    lines.push(['Coverage', 'Partial']);
  const key = JSON.stringify([unit.id,lines]);
  if (details.get(node) === key && node.querySelector('select')) return;
  details.set(node,key);
  const focused = node.contains(document.activeElement);
  const picker = el('select',{'aria-label':'Worker color'});
  ['Default','Gold','Coral','Pink','Lilac'].forEach((label,index)=>{
    picker.append(el('option',{value:BODY_COLOURS[index-1] || '',text:label}));
  });
  picker.value = custom.get(root)?.get(unit.id) || '';
  picker.addEventListener('change',()=>{
    if (!custom.has(root)) custom.set(root,new Map());
    const colors = custom.get(root);
    if (BODY_COLOURS.includes(picker.value)) colors.set(unit.id,picker.value);
    else colors.delete(unit.id);
    redraw();
  });
  node.replaceChildren(...lines.map(([label,value])=>el('span',{class:'cs-worker-fact'},
    el('strong',{text:label}),el('bdi',{'data-user-content':'',text:value}))),
    el('label',{class:'cs-worker-fact'},el('span',{text:'Worker color'}),picker));
  if (focused) picker.focus({preventScroll:true});
}

export const workerStatus = Object.freeze({
  permission: 'Approval needed', question: 'Answer needed', failed: 'Failed',
  working: 'Working', starting: 'Waiting', done: 'Completed', idle: 'Resting',
  unavailable: 'Unavailable',
});

// Look up the actor at click time so newer requests replace stale ones.
export function workshopTarget(model, id, preview) {
  if (preview || !model.account) return null;
  const unit = model.units.find(item => item.id === id);
  if (!unit || unit.preview || (unit.live || unit.accountId) && unit.accountId !== model.account) return null;
  return model.chats.some(chat => chat.id === unit.chatId) ? unit : null;
}

// activityFor already deduplicates tool revisions. Only count receipts retained
// by the live observer, never presentation effects or a similarly named worker.
export function workshopCalls(activity) {
  const calls = new Map();
  for (const snapshot of activity.values()) {
    for (const event of snapshot.events.values()) {
      const key = actorRunKey(event);
      calls.set(key, (calls.get(key) ?? 0) + 1);
    }
  }
  return calls;
}

export function workshopContribution(unit, snapshot, calls) {
  if (!unit.live || unit.preview) return '';
  const seen = calls.get(actorRunKey(unit));
  const partial = snapshot?.state === 'partial';
  const count = seen ?? (snapshot && !partial ? 0 : null);
  const tokens = unit.reportedTokens;
  return [
    count === null ? 'Calls unavailable' : count.toLocaleString() + ' calls seen',
    Number.isSafeInteger(tokens) && tokens >= 0 ? tokens.toLocaleString() + ' reported tokens' : 'Tokens unavailable',
    partial ? 'Partial' : '',
  ].filter(Boolean).join(' · ');
}

const purposes = {
  intake:'Read and search files', assembly:'Write and edit files', calibration:'Run shell tools',
  bench:'Other work in progress', dispatch:'Waiting to start', attention:'Approval or answer needed',
  rest:'Resting, finished or unavailable', repair:'Failed runs',
};
const accessories = ['M-12-69h9v-5h-9Z','M-13-68l6-9 5 9Z','M-13-68v-8l5 4 5-4v8Z','M-13-68l5-9 5 9-5 3Z'];

function decorate(body, unit) {
  const installed=body.lastElementChild;
  if (installed?.classList.contains('cs-crest')) {
    if (installed.hasAttribute('data-helper')===!!unit.parentRef) return;
    installed.remove();
  }
  let hash = 0;
  for (const letter of unit.id) hash = (hash * 31 + letter.codePointAt(0)) >>> 0;
  const crest = document.createElementNS(body.namespaceURI,'path');
  crest.classList.add('cs-crest');
  crest.toggleAttribute('data-helper',!!unit.parentRef);
  crest.setAttribute('d', accessories[hash % accessories.length] +
    (unit.parentRef ? ' M-19-57l-9-6v15l9-5Z' : ''));
  body.append(crest);
}

// Keep captions on their own deck. Use the browser's glyph widths, including
// RTL runs, instead of assuming one character is one fixed-width cell.
function captionFor(label, unit, placed, selected) {
  const key = JSON.stringify([unit.name,unit.room,unit.slot,selected,
    placed.filter(row=>row.room===unit.room).map(row=>row.slot)]);
  if (label.dataset.layout === key) return;
  label.dataset.layout = key;
  const peers = placed.filter(row=>row.room===unit.room && row.id!==unit.id &&
    Math.floor(row.slot/4)===Math.floor(unit.slot/4));
  const column = unit.slot%4;
  const left = Math.min(27+column*50, ...peers.filter(row=>row.slot<unit.slot).map(row=>(unit.slot-row.slot)*50-27));
  const right = Math.min(179-column*50, ...peers.filter(row=>row.slot>unit.slot).map(row=>(row.slot-unit.slot)*50-27));
  const chars = Array.from(unit.name);
  const short = chars.length>5 ? chars.slice(0,4).join('')+'…' : unit.name;
  const offset = Number(label.getAttribute('x')) || 0;
  const centre = (right-left)/2;
  for (const text of [unit.name, short, selected ? '◆' : '●']) {
    label.textContent=text;
    const half = label.getComputedTextLength()/2;
    for (const x of [offset, centre]) {
      if (half-x<=left && half+x<=right) {
        label.setAttribute('x', String(x));
        return;
      }
    }
  }
}

export function createWorkshopNavigator({stage,root,el,redraw}) {
  const scene = stage.querySelector('.cs-scene');
  const full = scene.getAttribute('viewBox');
  const stations = [...scene.querySelectorAll('[data-workshop-station]')];
  const select = el('select',{'aria-label':'Station'});
  const fit = () => el('button',{type:'button',class:'copal-btn',text:'All stations'});
  const resetButton = fit(), overlay = fit();
  const summary = el('span',{class:'cs-station-summary'});
  const tools = el('div',{class:'cs-stations'},select,resetButton,summary);
  const positions = new Map(), successes = new Set();
  let room = '', chosen, still = true, simulated = false;
  let pending=[], order=null;
  function cancelOrder() {
    if (!order) return;
    for (const animation of order.animations) animation.cancel();
    order.badge?.remove();
    order=null;
  }
  function pass(event,pair) {
    const {sender,recipient,close,room:target}=pair;
    const a=positions.get(sender.id), b=positions.get(recipient.id);
    const station=stations.find(node=>ROOMS[Number(node.dataset.workshopStation)]===target);
    if (!station) return;
    const animations=[];
    order={event,animations};
    const ready=item=>item?.body?.isConnected && item.paintedRun===item.run && item.point &&
      item.paintedSlot===item.slot && item.paintedRoom===target && item.room===target &&
      item.travel?.playState!=='running' && item.travel?.playState!=='pending';
    if (!close || !ready(a) || !ready(b) || a.point.y!==b.point.y || Math.abs(a.point.x-b.point.x)!==50) {
      animations.push(station.animate([{filter:'brightness(1)'},{filter:'brightness(1.55) sepia(.4)'},{filter:'brightness(1)'}],680));
    } else {
      const direction=Math.sign(b.point.x-a.point.x);
      const badge=document.createElementNS(scene.namespaceURI,'path');
      badge.setAttribute('d','M-7-5H7V5H-7Z M-4-2H4M-4 1H1');
      badge.setAttribute('stroke','#402810');
      badge.setAttribute('fill','#ffcc64');
      badge.setAttribute('pointer-events','none');
      badge.setAttribute('aria-hidden','true');
      badge.setAttribute('data-workshop-order',event.actorTransfer.kind);
      scene.append(badge);
      order.badge=badge;
      const at=(x,y)=>({transform:'translate('+x+'px,'+y+'px)'});
      const y=a.point.y-21;
      animations.push(badge.animate([at(a.point.x+12*direction,y),at((a.point.x+b.point.x)/2,y-8),
        at(b.point.x-12*direction,y)],{duration:680,easing:'ease-in-out',fill:'both'}));
      for (const [item,side] of [[a,direction],[b,-direction]])
        animations.push(item.body.animate([{scale:side+' 1',rotate:'0deg'},
          {scale:side+' 1',rotate:(side*7)+'deg'},{scale:side+' 1',rotate:'0deg'}],680));
    }
    animations[0].onfinish=()=>{ if (order?.event===event) cancelOrder(); };
  }
  select.append(el('option',{value:'',text:'All stations'}),
    ...ROOMS.map(value=>el('option',{value,text:ROOM_LABELS[value]})));
  overlay.classList.add('cs-fit-board');
  overlay.hidden = true;
  stage.append(overlay);
  function focus(value) {
    room = value;
    select.value = value;
    overlay.hidden = !value;
    scene.toggleAttribute('data-focused',!!value);
    if (!value) scene.setAttribute('viewBox',full);
    else {
      const i=ROOMS.indexOf(value), origin=stationOrigin(i%4,i>=4);
      const height=i>=4 ? 162 : 306;
      scene.style.setProperty('--cs-station-ratio',String(228/height));
      scene.setAttribute('viewBox', [origin.x-6,origin.y-8,228,height].join(' '));
    }
  }
  function choose(value) {
    focus(value);
    redraw();
  }
  select.onchange = () => choose(select.value);
  resetButton.onclick = () => choose('');
  overlay.onclick = () => {
    choose('');
    if (document.activeElement===document.body) resetButton.focus({preventScroll:true});
  };
  for (const station of stations) station.onclick = () => choose(ROOMS[Number(station.dataset.workshopStation)]);
  function clear() {
    cancelOrder(); pending=[];
    for (const item of positions.values()) {
      item.travel?.cancel();
      item.flash?.cancel();
    }
    positions.clear();
    successes.clear();
    chosen=null;
    focus('');
    summary.textContent='';
  }
  function update({all,placed,selectedUnitId,reduced,preview,activity}) {
    cancelOrder();
    if (!tools.parentElement) root.querySelector('.clankshop-list')?.before(tools);
    if (simulated!==!!preview) clear();
    simulated=!!preview;
    still=reduced || root.classList.contains('cs-still') || !!preview?.paused;
    const selected=all.find(unit=>unit.id===selectedUnitId);
    if (selected && chosen!==selected.id && room) focus(stationFor(selected));
    chosen=selectedUnitId;
    const counts=new Map(ROOMS.map(key=>[key,0]));
    for (const unit of all) counts.set(stationFor(unit),counts.get(stationFor(unit))+1);
    for (const station of stations) {
      const key=ROOMS[Number(station.dataset.workshopStation)];
      station.toggleAttribute('data-occupied',counts.get(key)>0);
    }
    const count=room ? counts.get(room) : all.length;
    const extra=count-placed.filter(unit=>!room || unit.room===room).length;
    const text=[room && purposes[room],count.toLocaleString()+' workers',
      extra>0 && extra.toLocaleString()+' in list only',
      selected && !placed.some(row=>row.id===selected.id) && 'Selected worker in list only'].filter(Boolean).join(' · ');
    if (summary.textContent!==text) summary.textContent=text;
    const now=performance.now();
    const active=new Set(placed.map(unit=>unit.id));
    for (const [id,item] of positions) if (!active.has(id)) {
      item.travel?.cancel(); item.flash?.cancel();
      positions.delete(id);
    }
    // Logical assignments always win. A robot can linger only on a deck
    // nobody else is about to use. Facts and station counts already changed.
    const occupied=new Set(placed.map(unit=>unit.room+unit.slot));
    for (const unit of placed) {
      const item=positions.get(unit.id) || {};
      const run=actorRunKey(unit);
      const urgent=['permission','question','failed','unavailable'].includes(unit.state);
      const instant=still || urgent || item.run!==run || !!room || unit.id===chosen;
      if (instant) item.travel?.cancel();
      if (instant || item.state!=='working' || unit.state!=='working' ||
          now-item.moved>=6000 || occupied.has(item.room+item.slot)) {
        if (item.room!==unit.room || item.slot!==unit.slot) item.moved=now;
        item.room=unit.room; item.slot=unit.slot;
      }
      occupied.add(item.room+item.slot);
      if (instant || unit.room!==item.target) item.flash?.cancel();
      item.success=!simulated && !urgent && successes.has(run);
      item.run=run; item.instant=instant; item.state=unit.state; item.target=unit.room;
      item.layoutDirty=true;
      positions.set(unit.id,item);
    }
    const peers=placed.map(unit=>{
      const {room,slot}=positions.get(unit.id);
      return {room,slot,id:unit.id};
    });
    for (const item of positions.values()) item.peers=peers;
    successes.clear();
    if (!still && !simulated) for (const event of pending.reverse()) {
      const pair=workshopTransfer(event,activity?.get(event.chatId),all,placed);
      if (pair) { pass(event,pair); break; }
    }
    pending=[];
  }
  function paint({unit,node,body,label,x,y,selected}) {
    const item=positions.get(unit.id);
    if (!item) return;
    item.body=body; item.paintedRun=item.run; item.paintedRoom=item.room; item.paintedSlot=item.slot;
    decorate(body,unit);
    const holding=item.room!==unit.room || item.slot!==unit.slot;
    if (holding && item.point) ({x,y}=item.point);
    const from=item.point;
    const move=(a,b)=>({transform:'translate('+a+'px,'+b+'px)'});
    if (!from || from.x!==x || from.y!==y) {
      item.travel?.cancel();
      node.style.transform=move(x,y).transform;
      if (from && !item.instant) {
        const walk=[move(from.x,from.y)];
        if (from.y!==y) walk.push(move(240,from.y),move(240,y));
        walk.push(move(x,y));
        item.travel=node.animate(walk,{duration:from.y===y?380:850,easing:'ease-in-out',delay:115,fill:'backwards'});
      }
      item.point={x,y};
    }
    if (item.success) {
      item.success=false;
      item.flash?.cancel();
      if (!still) item.flash=body.animate([{translate:'0 0'},{translate:'0 -6px',filter:'brightness(1.5)'},{translate:'0 0'}],460);
    }
    if (item.label!==label || item.selected!==selected || item.layoutDirty) {
      captionFor(label,holding ? {...unit,room:item.room,slot:item.slot} : unit,item.peers,selected);
      item.label=label; item.selected=selected; item.layoutDirty=false;
    }
  }
  return {update,paint,includes:unit=>!room || stationFor(unit)===room,
    receipts(events,transfers=[]) {
      pending=transfers.slice();
      successes.clear();
      for (const event of events) if (event.cue==='completion' && event.state==='terminal' &&
        event.coverage==='qualified_terminal' && event.outcome==='success') successes.add(actorRunKey(event));
    },
    stopTransfers() { cancelOrder(); pending=[]; },
    reset() { clear(); custom.delete(root); },
    dispose() { clear(); tools.remove(); overlay.remove(); for (const station of stations) station.onclick=null; },
  };
}
