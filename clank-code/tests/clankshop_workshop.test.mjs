import { actorRunKey } from '../static/js/copal/clankshopModes.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE_TEXT, chatUnits, unitState } from '../static/js/copal/clankshopModel.js';
import {
  workerStatus, workshopCalls, workshopContribution, workshopTarget,
  workshopGroup, workshopParent, workshopRun, workshopTransfer,
} from '../static/js/copal/clankshopWorkshop.js';

const worker = {
  id: 'row', live: true, accountId: 'owner', chatId: 'chat', sessionId: 'session',
  actorId: 'helper', executionRevision: 3, name: 'Buddy',
};

test('Workshop labels distinguish waiting, blocked, finished and unavailable workers', () => {
  assert.deepEqual(Object.keys(workerStatus).sort(), Object.keys(STATE_TEXT).sort());
  const states = [
    { status: 'pending' }, { status: 'running' }, { question: true }, { permission: true },
    { outcome: 'failure' }, { status: 'idle', outcome: 'success' }, { status: 'idle' }, {},
  ];
  const labels = states.map(input => workerStatus[unitState(input)]);
  assert.ok(labels.every(label => label.trim().length > 0));
  assert.equal(new Set(labels).size, states.length);
});

test('active, blocked and inactive workers have separate textual roster groups', () => {
  const groups = {
    Active: ['working', 'starting'],
    'Needs attention': ['permission', 'question', 'failed'],
    Inactive: ['idle', 'done', 'unavailable'],
  };
  for (const [group, states] of Object.entries(groups)) {
    for (const state of states) assert.equal(workshopGroup({ state }), group);
  }
});

test('a parent in another chat must be uniquely identified within the same account', () => {
  const parent = { ...worker, id: 'parent', actorId: 'main', chatId: 'parent-chat' };
  const child = { ...worker, parentRef: { nativeId: parent.actorId, sessionId: parent.sessionId } };
  const unrelated = [
    { ...parent, accountId: 'other' }, { ...parent, sessionId: 'other' },
    { ...parent, actorId: 'other' }, { ...parent, live: false }, child,
  ];
  assert.equal(workshopParent(child, unrelated), null);
  assert.equal(workshopParent(child, [...unrelated, parent]), parent);
  assert.equal(workshopParent(child, [parent, { ...parent, id: 'duplicate', chatId: 'other' }]), null);
  assert.equal(workshopParent(worker, [parent]), null);
  const chats = [{ id: worker.chatId }, { id: parent.chatId }];
  const model = { account: worker.accountId, chats, units: [child, parent] };
  assert.equal(workshopTarget(model, workshopParent(child, model.units).id, false).chatId, parent.chatId);
});

const receipt = (sourceSequence, overrides = {}) => ({
  ...worker, sourceSequence, sourceRef: { session_handle: 'history' },
  state: 'terminal', outcome: 'success', ...overrides,
});
const snapshotOf = (...events) => ({
  state: 'baseline', events: new Map(events.map(event => [event.sourceSequence, event])),
});

test('details count only terminal results for this run and choose the latest event by sequence', () => {
  const last = receipt(8, { state: 'progress', outcome: null });
  const snapshot = snapshotOf(last, receipt(1), receipt(2, { outcome: 'failure' }), receipt(3),
    receipt(4, { outcome: 'cancelled' }), receipt(9, { executionRevision: 2 }),
    receipt(10, { accountId: 'other' }), receipt(11, { actorId: 'other' }));
  assert.deepEqual(workshopRun(worker, snapshot), { completed: 2, failed: 1, last, session: null });
  assert.deepEqual(workshopRun(worker, snapshotOf()), { completed: 0, failed: 0, last: null, session: null });
  assert.deepEqual(workshopRun(worker, null), { completed: null, failed: null, last: null, session: null });
  const success = receipt(3);
  assert.deepEqual(workshopRun(worker, { ...snapshotOf(success), state: 'partial' }),
    { completed: 1, failed: null, last: success, session: null });
});

test('lifetime chat totals require unambiguous session handles and a matching account', () => {
  const session = { key: 'history', name: worker.name, tools: 17 };
  const other = { key: 'other', name: worker.name, tools: 31 };
  const totals = { account_id: worker.accountId, sessions: [other, session] };
  const snapshot = snapshotOf(receipt(1), receipt(2));
  assert.equal(workshopRun(worker, snapshot, totals).session, session);
  assert.equal(workshopRun(worker, snapshot, { ...totals, account_id: 'other' }).session, null);
  assert.equal(workshopRun(worker, snapshot, { ...totals, sessions: [other] }).session, null);
  for (const sourceRef of [null, {}, { session_handle: 'other' }]) {
    const ambiguous = snapshotOf(receipt(1), receipt(2, { sourceRef }));
    assert.equal(workshopRun(worker, ambiguous, totals).session, null);
  }
});

test('observed calls belong to one execution, even when names match', () => {
  const events = new Map([['first', worker], ['second', { ...worker }]]);
  for (const field of ['accountId', 'chatId', 'sessionId', 'actorId', 'executionRevision']) {
    events.set(field, { ...worker, [field]: field === 'executionRevision' ? 2 : 'other' });
  }
  const snapshot = { state: 'partial', events };
  const calls = workshopCalls(new Map([['chat', snapshot]]));
  assert.equal(calls.size, 6);
  const line = workshopContribution(worker, snapshot, calls);
  assert.match(line, /2 calls seen/);
  assert.match(line, /Partial/);
});

test('unknown usage stays distinct from zero, and preview never claims live work', () => {
  const calls = new Map();
  const summary = (snapshot, extra) => workshopContribution({ ...worker, ...extra }, snapshot, calls);
  assert.match(summary(null), /Calls unavailable/);
  assert.match(summary({ state: 'partial' }), /Calls unavailable/);
  assert.match(summary({ state: 'baseline' }), /0 calls seen/);
  assert.match(summary(null, { reportedTokens: 0 }), /0 reported tokens/);
  for (const reportedTokens of [null, undefined, -1, Infinity]) {
    assert.match(summary(null, { reportedTokens }), /Tokens unavailable/);
  }
  assert.equal(summary(null, { live: false }), '');
  assert.equal(summary(null, { preview: true }), '');
});

test('Follow resolves the latest worker and refuses stale, private or preview destinations', () => {
  const chat = { id: worker.chatId, name: 'Build' };
  const model = { account: worker.accountId, chats: [chat], units: [worker] };
  const follow = (changes = {}, preview = false) => workshopTarget({ ...model, ...changes }, worker.id, preview);
  assert.equal(follow(), worker);
  const updated = { ...worker, executionRevision: 4, permissionRef: 'new' };
  assert.equal(follow({ units: [updated] }), updated);
  assert.equal(follow({}, true), null);
  assert.equal(follow({ account: null }), null);
  assert.equal(follow({ account: 'other' }), null);
  assert.equal(follow({ chats: [{ id: 'other' }] }), null);
  assert.equal(follow({ units: [] }), null);
  const [placeholder] = chatUnits(chat, { account: model.account });
  assert.equal(workshopTarget({ ...model, units: [placeholder] }, placeholder.id, false), placeholder);
});

test('fresh current delegation only, adjacent pass or station mark, explicit return', () => {
  const parent={...worker,id:'p',actorId:'main',state:'working',currentStation:'assembly'};
  const child={...worker,state:'working',parentRef:{sessionId:'session',nativeId:'main'},currentStation:'assembly'};
  const event={...parent,effectIdentity:'identity',callId:'call',rootOperationId:'root',sourceRevision:3,
    sourceRef:{session_handle:'h',message_id:'m',part_id:'i'},state:'progress',coverage:'qualified_activity',outcome:null,
    actorTransfer:{version:1,kind:'handoff',actorId:'helper',executionRevision:3}};
  const key=JSON.stringify([actorRunKey(event),'h','m','i']);
  const snapshot={state:'delta',sampled:true,events:new Map([[key,event]])};
  const pair=(receipt=event,units=[parent,child],slot=1)=>workshopTransfer(receipt,snapshot,units,
    [{...parent,room:'assembly',slot:0},{...child,room:'assembly',slot}]);
  assert.deepEqual(pair(),{sender:parent,recipient:child,close:true,room:'assembly'});
  assert.equal(pair(event,undefined,2).close,false);
  for (const delta of [{executionRevision:4},{parentRef:null},{state:'idle'},{state:'failed'},{accountId:'other'}])
    assert.equal(pair(event,[parent,{...child,...delta}]),null);
  assert.equal(pair({...event,actorTransfer:null}),null);
  assert.equal(pair({...event,sourceRevision:1}),null);
  snapshot.sampled=false;
  assert.equal(pair(),null);
  snapshot.sampled=true;
  event.actorTransfer.kind='return';
  child.state='done';
  assert.equal(pair(),null);
  Object.assign(event,{state:'terminal',outcome:'success',coverage:'qualified_terminal'});
  assert.equal(pair().recipient,parent);
  event.outcome='failure';
  assert.equal(pair(),null);
});
