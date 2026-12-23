import assert from 'node:assert/strict';
import test from 'node:test';

import { attentionGroups } from '../static/js/workAttention.js';

test('combines a current question, approval and independent channel delivery', () => {
  const pages = new Map([
    ['chat_attention', {items: [{kind:'question',id:'q'}, {kind:'approval',id:'a'}]}],
    ['channel_attention', {value: {receipts:{concluded:1}, reply_parts:{uncertain:1},
      review:[{root:'channel-turn',session_id:'chat'}]}}],
  ]);
  const current = () => attentionGroups(pages, 'chat').find(item => item.key === 'chat:chat');
  assert.deepEqual(current().reasons.map(item => item.kind), ['question','approval','channel']);
  assert.equal(current().action, 'Show question');
  pages.get('chat_attention').items = [];
  assert.deepEqual(current().reasons.map(item => item.kind), ['channel']);
  assert.equal(current().action, 'Open Channels settings');
});

test('leaves ordinary waits, retried jobs, finished runs and child activity out', () => {
  const pages = new Map([
    ['scheduler_wait', {items: [{nativeStatus:'waiting',waitKind:'question',sourceRef:{nativeId:'unverified',taskId:'task',runId:'run'}}]}],
    ['native_task', {items: [{nativeStatus:'blocked'}]}],
    ['scheduler_run', {items: [{nativeStatus:'completed'}, {nativeStatus:'outcome_unknown',title:'Routine',
      sourceRef:{nativeId:'review',taskId:'task'}}]}],
    ['native_actor', {items: [{nativeStatus:'running'}]}],
    ['memory_job', {items: [{nativeStatus:'retry_wait'}]}],
    ['channel_attention', {value:{receipts:{claimed:1},reply_parts:{deferred:1},review:[]}}],
  ]);
  assert.deepEqual(attentionGroups(pages, 'chat'), []);
});

test('groups independently witnessed simultaneous routine reasons by run', () => {
  const pages = new Map([['scheduler_wait', {items: [
    {nativeStatus:'waiting',title:'Routine',attention:{kind:'question',sessionId:'original'},sourceRef:{nativeId:'q',taskId:'task',runId:'run'}},
    {nativeStatus:'waiting',title:'Routine',attention:{kind:'approval',sessionId:'original'},sourceRef:{nativeId:'a',taskId:'task',runId:'run'}},
  ], nextCursor:'more'}]]);
  const [row] = attentionGroups(pages, 'chat');
  assert.deepEqual(row.reasons.map(item => item.kind), ['task_question','task_approval']);
  assert.equal(row.next.sessionId, 'original');
  assert.equal(pages.get('scheduler_wait').nextCursor, 'more');
});
