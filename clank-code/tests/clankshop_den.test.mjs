import test from 'node:test';
import assert from 'node:assert/strict';
import { denScene, quietRoutine } from '../static/js/copal/clankshopDen.js';
import { ACTIVE_MODES, activeMode } from '../static/js/copal/clankshopModes.js';
import { createClankshopAudio } from '../static/js/copal/clankshopAudio.js';

const work = {id:'a',live:true,state:'working',currentAction:'Tool: read',currentArrival:1};
const edit = {...work,id:'b',currentAction:'Tool: edit'};
const failed = {...work,id:'c',state:'failed'};
const input = {accountId:'user',loaded:true,live:true,units:[work,edit,failed]};
test('Den follows Workshop and shares Idle track selection across switches', () => {
  assert.deepEqual(ACTIVE_MODES,['workshop','den','drift','idle']);
  assert.equal(activeMode('blocks'),'workshop');
  const audio = createClankshopAudio();
  audio.setScene('idle');
  audio.setTrack(2);
  audio.setScene('drift');
  audio.setScene('den');
  assert.equal(audio.track(),2);
  audio.setTrack(1);
  audio.setScene('idle');
  assert.equal(audio.track(),1);
});

test('Den prioritizes verified requests, availability, failures, work and quiet', () => {
  const pending = {...input, pending:2, failures:1};
  assert.equal(denScene({...pending,accountId:''}).action,undefined);
  assert.equal(denScene(pending).count,2);
  assert.equal(denScene({...pending,question:true}).pose,'hand');
  assert.equal(denScene({...pending,preview:true}).action,'Wave');
  assert.equal(denScene({...input,failures:1}).action,'Reconnect');
  assert.equal(denScene({...input,live:false}).fact,'Live paused');
  assert.equal(denScene(input).pose,'repair');
  assert.deepEqual(denScene(input).ids,['c']);
  assert.equal(denScene({...input,units:[]},null,'tea').pose,'tea');
});

test('Ties keep the actor, newer activity wins, no private labels leak', () => {
  const pair = {...input,units:[work,edit]};
  assert.equal(denScene(pair,'b').pose,'radio');
  assert.equal(denScene(pair,'a').pose,'manual');
  const latest = denScene({...input,units:[work,{...edit,currentArrival:2,currentAction:'private'}]},'a');
  assert.equal(latest.pose,'dial');
  assert.equal(latest.count,2);
  assert.equal(JSON.stringify(latest).includes('private'),false);
});

test('Quiet choices favor local daylight, exclude recent poses and allow rare flourishes', () => {
  assert.equal(quietRoutine(12,[],()=>.99),'tea');
  assert.equal(quietRoutine(20,[],()=>.99),'dial');
  assert.equal(quietRoutine(12,['tea','water'],()=>.1),'polish');
  assert.equal(quietRoutine(12,['tea','water'],()=>0),'plane');
});
