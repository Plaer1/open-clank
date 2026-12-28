import { actorRunKey } from './clankshopModes.js';
import { BODY_COLOURS } from './clankshopModel.js';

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
