import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE_TEXT, chatUnits, unitState } from '../static/js/copal/clankshopModel.js';
import {
  workerStatus, workshopCalls, workshopContribution, workshopTarget,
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
  assert.match(summary({ state: 'complete' }), /0 calls seen/);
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
