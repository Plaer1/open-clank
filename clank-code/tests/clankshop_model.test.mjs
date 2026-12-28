import test from 'node:test';
import assert from 'node:assert/strict';
import { colourFor, BODY_COLOURS, chooseChats, chatUnits, sceneUnits, placeUnits, unitState, MAX_CLANKS, liveLine } from '../static/js/copal/clankshopModel.js';
import { sceneSvg, unitsSvg } from '../static/js/copal/clankshopArt.js';
import { createPresentation } from '../static/js/copal/clankshopModes.js';

const chat = (id, extra = {}) => ({ id, name: `Chat ${id}`, updated_at: `2026-11-${String(10 + Number(id.slice(1)) % 18).padStart(2, '0')}`, ...extra });
const actor = (id, status, outcome, label) => ({ sourceRef: { kind: 'native_actor', sessionId: 's', executionRevision: 1, nativeId: id }, nativeStatus: status, ...(outcome ? { nativeOutcome: outcome } : {}), title: label || id, ...(label ? { actorDisplay: { label } } : {}) });
const observation = (...items) => ({ scope: {hostChatId:'c1',mapRevision:1,mappingRevision:1}, sources: { native_actor: { items } } });
const binding = { mapRevision:1, bindingRevision:1 };

test('colour is stable per id and comes from the palette', () => {
  assert.equal(colourFor('c1/main'), colourFor('c1/main'));
  for (const id of ['a', 'b', 'c1/main', 'c2/helper', '']) assert.ok(BODY_COLOURS.includes(colourFor(id)));
  assert.ok(new Set(Array.from({ length: 40 }, (_, i) => colourFor(`id-${i}`))).size > 1);
});

test('private chats never occupy a followed slot or increment the overflow count', () => {
  const rows = [chat('private', {is_incognito: true, is_important: true}),
    chat('legacy', {incognito: true}), chat('hidden'), chat('visible')];
  const {shown, more} = chooseChats(rows, {limit: 1, incognitoIds: ['hidden']});
  assert.deepEqual(shown.map(row => row.id), ['visible']);
  assert.equal(more, 0);
});

test('chats: private, archived, assistant and nameless-incognito chats never appear; favourites first; cap of 8', () => {
  const rows = [chat('c1'), chat('c2', { archived: true }), chat('c3', { incognito: true }), chat('c4', { folder: 'Assistant' }), chat('c5', { name: 'Incognito' }),
    chat('c6'), chat('c7', { is_important: true }), chat('c8'), chat('c9'), chat('c10'), chat('c11'), chat('c12'), chat('c13'), chat('c14'), chat('c15'), { id: '' }, null];
  const { shown, more } = chooseChats(rows, { incognitoIds: ['c8'] });
  const ids = shown.map((c) => c.id);
  assert.equal(shown.length, MAX_CLANKS);
  for (const hidden of ['c2', 'c3', 'c4', 'c5', 'c8']) assert.ok(!ids.includes(hidden), hidden);
  assert.equal(ids[0], 'c7');
  assert.equal(shown.length + more, 10);
});

test('state mapping from the observation and companion shapes', () => {
  assert.equal(unitState({ status: 'running' }), 'working');
  assert.equal(unitState({ status: 'pending' }), 'starting');
  assert.equal(unitState({ status: 'idle' }), 'idle');
  assert.equal(unitState({ status: 'idle', outcome: 'success' }), 'done');
  assert.equal(unitState({ status: 'idle', outcome: 'failure' }), 'failed');
  assert.equal(unitState({ status: 'running', companionState: 'error' }), 'failed');
  assert.equal(unitState({ status: 'running', question: true }), 'question');
  assert.equal(unitState({ status: 'running', question: true, permission: true }), 'permission');
  assert.equal(unitState({}), 'unavailable');
});

test('live units are named by the actor display name; a failed read or no data is one resting clank carrying the chat title', () => {
  const c = chat('c1', { name: 'My chat' });
  const units = chatUnits(c, { actors: observation(actor('main', 'running', null, 'Chief Clank'), actor('a2', 'idle', 'success', 'Rivet')),
    companion: { source: binding, actors: [ {sourceRef:actor('main').sourceRef,state:'working'}, { sourceRef:actor('a2').sourceRef, state: 'idle' }], requests: { items: [{ observedState: 'inputneeded', actorRef: actor('main').sourceRef, requestRef:'question-1' }] } } });
  assert.deepEqual(units.map((u) => [u.name, u.state]), [['Chief Clank', 'question'], ['Rivet', 'done']]);
  const off = chatUnits(c, {});
  assert.deepEqual(off.map((u) => [u.name, u.state, u.live]), [['My chat', 'unavailable', false]]);
  assert.equal(chatUnits(c, { permission: { request_id: 'r' } })[0].state, 'permission');
  assert.equal(chatUnits(c, { actors: observation(actor('main', 'idle')), companion:{source:binding}, permission: { request_id: 'r', actor_id: 'main', session_id:'s' } })[0].state, 'permission');
});

test('scene cap: at most 8 drawn, those needing the owner first, the rest counted; every unit stays in the list', () => {
  const units = Array.from({ length: 11 }, (_, i) => ({ id: `u${i}`, name: `U${i}`, state: i === 10 ? 'permission' : i === 9 ? 'failed' : 'idle', colour: '#F6BE48', chatId: 'c', chatTitle: 'c' }));
  const { drawn, extra, all } = sceneUnits(units);
  assert.equal(drawn.length, 8); assert.equal(extra, 3); assert.equal(all.length, 11);
  assert.deepEqual(drawn.slice(0, 2).map((u) => u.id), ['u10', 'u9']);
  const placed = placeUnits(drawn);
  assert.equal(placed.find((u) => u.id === 'u10').room, 'attention');
  assert.equal(placed.find((u) => u.id === 'u9').room, 'repair');
  assert.deepEqual(placed.filter((u) => u.room === 'rest').map((u) => u.slot), [0, 1, 2, 3, 4, 5]);
});

test('scene text: names are escaped and the off-state line says where to turn live states on', () => {
  const svg = unitsSvg(placeUnits([{ id: 'x', name: '<img onerror=1>"', state: 'working', colour: '#FF776E' }]));
  assert.ok(!svg.includes('<img') && svg.includes('&lt;img'));
  assert.ok(sceneSvg([], { extra: 3 }).includes('+3 listed'));
  assert.match(liveLine({ enabled: false, loaded: false, failures: 0 }), /Turn it on to load worker states/);
});

function drive(panel, seconds) {
  for (let i = 0; i < Math.ceil(seconds / .016); i++) panel.advance(.016, 'normal', true);
}

test('Drift only queues fresh activity and drops pending pickups on suspension', () => {
  const panel = createPresentation();
  const { road } = panel;
  const event = { chatId: 'c1', sessionId: 's', actorId: 'a', executionRevision: 1, callId: 'tool1' };
  for (const invalid of [0, -1, 1.5, Infinity, '1']) assert.equal(panel.human(invalid), false);
  drive(panel, 10);
  assert.equal(road.gates.length, 0);
  assert.equal(road.pickups, 0);
  panel.apply([event], 1);
  assert.equal(road.gates.length, 1);
  const first = road.gates[0].remaining;
  panel.apply([event, { ...event, cue: 'completion' }], 1);
  assert.equal(road.gates.length, 1);
  for (let i = 0; i < 20; i++) panel.human(10000);
  assert.equal(road.gates.length, 8);
  assert.equal(road.gates[0].remaining, first);
  assert.equal(road.actions, 1);
  panel.suspend();
  panel.apply([event], 1);
  drive(panel, 10);
  assert.equal(road.gates.length, 0);
  assert.equal(road.pickups, 0);
  assert.equal(road.actions, 1);
});

test('Drift scores a timed tap once, breaks streaks on a miss and keeps game points separate', () => {
  const panel = createPresentation();
  const { road } = panel;
  const usage = panel.reading().usage;
  panel.human(2);
  const [first, second] = road.gates;
  drive(panel, first.remaining - .08);
  panel.steer(first.pickup);
  panel.steer(first.pickup);
  drive(panel, .1);
  assert.equal(road.judgement, 'perfect');
  assert.equal(road.streak, 1);
  assert.equal(road.pickups, 1);
  const score = road.score;
  assert.ok(score > 0);
  panel.steer((second.pickup + 1) % 3);
  drive(panel, second.remaining + .2);
  assert.equal(road.judgement, 'miss');
  assert.equal(road.streak, 0);
  assert.equal(road.pickups, 1);
  panel.steer(null);
  panel.human(1);
  drive(panel, road.gates[0].remaining + .2);
  assert.equal(road.judgement, 'auto');
  assert.equal(road.pickups, 2);
  assert.equal(road.score, score);
  assert.equal(road.actions, 0);
  assert.equal(panel.tracks.size, 0);
  assert.deepEqual(panel.reading().usage, usage);
});
