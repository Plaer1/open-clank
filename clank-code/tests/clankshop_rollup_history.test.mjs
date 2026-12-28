import test from 'node:test';
import assert from 'node:assert/strict';
import { createShopRollup } from '../static/js/copal/clankshopRollup.js';
import { dailyWorkshopScene } from '../static/js/copal/clankshopScenes.js';

// The rollup accepts an element factory. Keep its tree and event listeners observable.
function el(tag, attrs, ...children) {
  return {
    tag, attrs, value: attrs.value ?? '', hidden: !!attrs.hidden, listeners: {},
    childNodes: attrs.text == null ? children : [attrs.text],
    setAttribute(key, value) { this.attrs[key] = String(value); },
    addEventListener(type, handler) { this.listeners[type] = handler; },
    append(...items) { this.childNodes.push(...items); },
    replaceChildren(...items) { this.childNodes = items; },
    set textContent(text) { this.replaceChildren(text); },
    get textContent() { return this.childNodes.map(child => child.textContent ?? child).join(''); },
    find(key) {
      if (this.tag === key || this.attrs.type === key || this.attrs.class?.split(' ').includes(key)) return this;
      for (const child of this.childNodes) {
        const match = child.find?.(key);
        if (match) return match;
      }
    },
  };
}

const day = { date:'2026-12-21', typing:3, clicks:2, navigation:1, notes:2, total:8 };
const report = {
  tools: { coverage:{ state:'partial' }, calls:12, completed_calls:7 },
  actors: [{ key:'actor-12345', scope:'Sprockets', session:'s1', tools:3, completed_tools:2 }],
  sessions: [{ key:'s1', label:'Sprockets', openable:true, tools:3 }],
  unattributed_tools:9,
  human: { typing:13, clicks:2, navigation:1, notes:2, total:18, history:[day] },
};

test('actor share uses all recorded calls, including unattributed work, and links to its chat', () => {
  const visits = [];
  const { node, update } = createShopRollup({ el, openChat:key => visits.push(key) });
  update(report);
  assert.equal(node.find('cs-lifetime-tools').textContent, '7');
  assert.match(node.find('cs-history-coverage').textContent, /partial/);
  const [actor, session] = node.find('cs-history-roster').childNodes;
  assert.ok(actor.find('cs-actor-share').textContent.includes((0.25).toLocaleString(undefined, {style:'percent'})));
  assert.equal(session.find('cs-actor-share'), undefined);
  actor.find('button').listeners.click();
  assert.deepEqual(visits, ['s1']);
  update({ ...report, sessions:[{ ...report.sessions[0], openable:false }] });
  assert.equal(node.find('cs-history-roster').find('button'), undefined);
});

test('refresh restores focus by actor identity and falls back to search if removed', () => {
  const ownerDocument = {};
  const factory = (...args) => Object.assign(el(...args), {
    ownerDocument,
    focus(options) {
      assert.equal(options.preventScroll, true);
      ownerDocument.activeElement = this;
    },
  });
  const {node, update} = createShopRollup({el:factory});
  node.open = true;
  update(report);
  ownerDocument.activeElement = node.find('cs-history-roster').find('button');
  update({...report, actors:[{...report.actors[0], key:'other'}, ...report.actors]});
  assert.equal(ownerDocument.activeElement, node.find('cs-history-roster').childNodes[1].find('button'));
  update({...report, actors:[]});
  assert.equal(ownerDocument.activeElement, node.find('search'));
});

test('daily activity refresh replaces rows and keeps human and completed totals independent', () => {
  const { node, update, updateHuman } = createShopRollup({ el });
  update(report);
  assert.equal(node.find('cs-lifetime-human').textContent, '18');
  const days = node.find('cs-human-days');
  assert.equal(days.find('time').attrs.datetime, day.date);
  assert.deepEqual(days.find('p').textContent.match(/\d+/g), ['3', '2', '1', '2']);
  assert.match(days.find('strong').textContent, /8/);
  updateHuman({ ...report.human, total:19, typing:14, history:[{ ...day, total:9, typing:4 }] });
  assert.equal(days.childNodes.length, 1);
  assert.match(days.find('strong').textContent, /9/);
  assert.deepEqual(days.find('p').textContent.match(/\d+/g), ['4', '2', '1', '2']);
  assert.equal(node.find('cs-lifetime-human').textContent, '19');
  assert.equal(node.find('cs-lifetime-tools').textContent, '7');
});

test('account reset clears search, roster, dates and totals, distinguishing unavailable from zero', () => {
  const { node, update } = createShopRollup({ el });
  update(report);
  node.open = node.find('cs-human-history').open = true;
  node.find('search').value = 'Sprockets';
  update(null);
  assert.equal(node.find('search').value, '');
  assert.equal(node.open, false);
  assert.equal(node.find('cs-human-history').open, false);
  assert.doesNotMatch(node.textContent, /Sprockets|2026-12-21|13 typing/);
  update({ tools:{ coverage:{ state:'unavailable' }, completed_calls:0 } });
  for (const name of ['cs-lifetime-human', 'cs-lifetime-tools']) assert.equal(node.find(name).textContent, 'Unavailable');
  update({ tools:{ coverage:{ state:'complete' }, calls:0, completed_calls:0 }, human:{ total:0, history:[] } });
  for (const name of ['cs-lifetime-human', 'cs-lifetime-tools']) assert.equal(node.find(name).textContent, '0');
  assert.equal(node.find('cs-human-history').hidden, true);
});

const account = {
  ...report, account_id:'account-a',
  human:{ ...report.human, enabled:false, generation:1 },
};

function controls(t, respond) {
  const posts = [];
  const changes = [];
  const view = createShopRollup({ el });
  const previous = globalThis.document;
  globalThis.document = new EventTarget();
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  document.addEventListener('openclank:human-tracking', ({ detail }) => {
    changes.push(detail);
    view.updateHuman(detail.human);
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    posts.push({ url, method:options.method, body });
    return respond(body);
  });
  view.update(account);
  const find = key => view.node.find('cs-tracking-' + key);
  return { ...view, posts, changes, find, click:key => find(key).listeners.click() };
}

test('tracking requires opt-in and a separate confirmation to clear only human totals', async t => {
  const { node, posts, changes, find, click } = controls(t, ({ action, generation }) => Response.json({
    account_id:account.account_id,
    human:{
      ...account.human, enabled:action === 'enable', generation:generation + 1,
      ...(action === 'clear' && { total:0, typing:0, clicks:0, notes:0, navigation:0, history:[] }),
    },
  }));
  assert.equal(posts.length, 0);
  assert.equal(find('toggle').disabled, false);
  await click('toggle');
  assert.equal(changes[0].human.enabled, true);
  await click('toggle');
  assert.equal(changes[1].human.enabled, false);
  click('clear');
  assert.equal(find('prompt').hidden, false);
  click('cancel');
  assert.equal(find('prompt').hidden, true);
  assert.equal(posts.length, 2);
  click('clear');
  await click('confirm');
  assert.deepEqual(posts, ['enable', 'pause', 'clear'].map((action, index) => ({
    url:'/api/stats/v1/clankshop/human', method:'POST',
    body:{ expected_account_id:account.account_id, action, generation:index + 1 },
  })));
  assert.equal(node.find('cs-lifetime-human').textContent, '0');
  assert.equal(node.find('cs-human-days').childNodes.length, 0);
  assert.equal(node.find('cs-lifetime-tools').textContent, '7');
});

test('a conflicting clear refreshes consent without replaying the destructive action', async t => {
  const { posts, changes, click } = controls(t, ({ action }) => action === 'status'
    ? Response.json({ account_id:account.account_id, human:{ ...account.human, generation:3 } })
    : new Response(null, { status:409 }));
  click('clear');
  await click('confirm');
  assert.deepEqual(posts.map(post => post.body), [
    { expected_account_id:account.account_id, action:'clear', generation:1 },
    { expected_account_id:account.account_id, action:'status' },
  ]);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].human.generation, 3);
});

test('an in-flight opt-in cannot overwrite the next account', async t => {
  let finish;
  const reply = new Promise(resolve => { finish = resolve; });
  const { node, changes, click, update, find } = controls(t, () => reply);
  const pending = click('toggle');
  assert.equal(find('toggle').disabled, true);
  update(null);
  update({ account_id:'account-b', human:{ enabled:false, generation:1, total:0, history:[] } });
  finish(Response.json({ account_id:account.account_id, human:{ ...account.human, enabled:true, generation:2 } }));
  await pending;
  assert.deepEqual(changes, []);
  assert.equal(node.find('cs-lifetime-human').textContent, '0');
  assert.equal(find('toggle').disabled, false);
});

test('UTC chart shows calendar gaps and filters tool history by identity across same-name workers', () => {
  const { node, update } = createShopRollup({ el, now:() => Date.UTC(2026, 11, 22, 0, 1) });
  const history = [{ date:day.date, completed_calls:7, failures:2 }];
  const actors = [0, 7].map((completed_calls, i) => ({
    ...account.actors[0], key:'worker-' + i,
    history:[{ date:day.date, completed_calls, failures:1 }],
  }));
  update({ ...account, actors, tools:{ ...account.tools, history } });
  const table = node.find('cs-history-table');
  const rows = () => table.find('tbody').childNodes;
  const range = node.find('cs-history-range');
  const worker = node.find('cs-history-worker');
  const values = () => ['human', 'completed', 'failed'].map(key => rows()[1].find('cs-day-' + key).textContent);
  assert.match(table.find('caption').textContent, /UTC/);
  assert.match(node.find('cs-history-coverage-note').textContent, /partial/i);
  assert.equal(rows().length, 7);
  assert.equal(rows()[0].find('time').attrs.datetime, '2026-12-22');
  assert.equal(rows()[0].find('cs-day-human').textContent, '—');
  assert.equal(rows()[0].find('cs-day-completed').find('meter'), undefined);
  assert.deepEqual(values(), ['8', '7', '2']);
  for (const [count, oldest] of [[30, '2026-11-23'], [90, '2026-09-24']]) {
    range.value = String(count);
    range.listeners.change();
    assert.equal(rows().length, count);
    assert.equal(rows().at(-1).find('time').attrs.datetime, oldest);
  }
  worker.value = actors[0].key;
  worker.listeners.change();
  assert.deepEqual(values(), ['8', '0', '1']);
  worker.value = actors[1].key;
  worker.listeners.change();
  assert.deepEqual(values(), ['8', '7', '1']);
  update(null);
  assert.equal(rows().length, 0);
  assert.equal(worker.value, '');
  assert.equal(range.value, '7');
  assert.doesNotMatch(worker.textContent, /Sprockets/);
});

function playback() {
  const view = createShopRollup({ el, now:() => Date.UTC(2026, 11, 22, 0, 1) });
  const history = [{ date:day.date, completed_calls:4, failures:2 }];
  view.update({ ...account, tools:{ ...account.tools, history } });
  const get = key => view.node.find('cs-history-' + key);
  view.node.open = get('chart').open = true;
  function scrub(index) {
    get('scrub').value = String(index);
    get('scrub').listeners.input();
  }
  return { ...view, get, scrub, summary:get('summary') };
}

test('daily workshop gauges share tool scale, leave gaps unfilled and render a known zero', () => {
  const scene = dailyWorkshopScene({human:0, completed:3, failed:null}, 5, 6);
  assert.match(scene, /data-gauge="human" data-state="known"[\s\S]+x="28" y="48" width="0"/);
  assert.match(scene, /data-gauge="completed" data-state="known"[\s\S]+x="28" y="48" width="23.5"/);
  const gap = scene.slice(scene.indexOf('data-gauge="failed"'));
  assert.match(gap, /data-state="unknown"/);
  assert.doesNotMatch(gap, /x="28" y="48"/);
  assert.doesNotMatch(scene, /<animate|cs-worker|<script|NaN|Infinity/);
});

test('scrubbing daily aggregates leaves lifetime figures alone and clears on return to live or account reset', () => {
  const { node, get, scrub, summary, update } = playback();
  assert.equal(summary.hidden, true);
  scrub(5);
  assert.equal(summary.hidden, false);
  assert.match(summary.find('cs-history-scene').innerHTML, /data-gauge="completed" data-state="known"/);
  assert.match(summary.textContent, /2026-12-21.*8.*4.*2/);
  assert.equal(node.find('cs-lifetime-human').textContent, '18');
  assert.equal(node.find('cs-lifetime-tools').textContent, '7');
  scrub(0);
  assert.equal(summary.find('cs-history-scene').innerHTML.match(/data-state="unknown"/g).length, 3);
  assert.match(summary.textContent, /2026-12-16/);
  get('live').listeners.click();
  assert.equal(summary.hidden, true);
  assert.equal(summary.find('cs-history-scene'), undefined);
  scrub(5);
  update(null);
  assert.equal(summary.hidden, true);
  assert.doesNotMatch(node.textContent, /2026-12-21/);
});

test('daily playback holds a snapshot during live refresh but drops it when consent changes', () => {
  const { node, scrub, summary, updateHuman } = playback();
  scrub(5);
  updateHuman({ ...account.human, total:19, history:[{ ...day, total:9 }] });
  assert.equal(node.find('cs-lifetime-human').textContent, '19');
  assert.equal(summary.find('cs-day-human').textContent, '8');
  assert.equal(node.find('cs-history-table').find('tbody').childNodes[1].find('cs-day-human').textContent, '9');
  updateHuman({ generation:2, enabled:false, total:0, history:[] });
  assert.equal(summary.hidden, true);
  assert.equal(summary.textContent, '');
  scrub(5);
  assert.equal(summary.find('cs-day-human').textContent, '—');
});

test('daily playback respects speed, stops on return to live, and cancels on account reset', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const { get, summary, update } = playback();
  const date = () => get('scrub').attrs['aria-valuetext'];
  for (const speed of [0.5, 1, 2]) {
    get('speed').value = String(speed);
    get('speed').listeners.change();
    get('play').listeners.click();
    assert.match(date(), /2026-12-16/);
    t.mock.timers.tick(1000 / speed - 1);
    assert.match(date(), /2026-12-16/);
    t.mock.timers.tick(1);
    assert.match(date(), /2026-12-17/);
    get('live').listeners.click();
    t.mock.timers.tick(3000);
    assert.equal(summary.hidden, true);
    assert.equal(Number(get('scrub').value), 6);
  }
  get('play').listeners.click();
  update(null);
  t.mock.timers.tick(3000);
  assert.equal(summary.hidden, true);
  assert.doesNotMatch(summary.textContent, /2026-12-/);
});
