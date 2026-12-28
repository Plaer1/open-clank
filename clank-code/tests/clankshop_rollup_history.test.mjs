import test from 'node:test';
import assert from 'node:assert/strict';
import { createShopRollup } from '../static/js/copal/clankshopRollup.js';

// The rollup accepts an element factory. Keep its tree and event listeners observable.
function el(tag, attrs, ...children) {
  return {
    tag, attrs, value: '', listeners: {},
    childNodes: attrs.text == null ? children : [attrs.text],
    addEventListener(type, handler) { this.listeners[type] = handler; },
    append(...items) { this.childNodes.push(...items); },
    replaceChildren(...items) { this.childNodes = items; },
    set textContent(text) { this.replaceChildren(text); },
    get textContent() { return this.childNodes.map(child => child.textContent ?? child).join(''); },
    find(key) {
      if (this.tag === key || this.attrs.class === key) return this;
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
  assert.equal(node.find('button'), undefined);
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
  ownerDocument.activeElement = node.find('button');
  update({...report, actors:[{...report.actors[0], key:'other'}, ...report.actors]});
  assert.equal(ownerDocument.activeElement, node.find('cs-history-roster').childNodes[1].find('button'));
  update({...report, actors:[]});
  assert.equal(ownerDocument.activeElement, node.find('input'));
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
  node.find('input').value = 'Sprockets';
  update(null);
  assert.equal(node.find('input').value, '');
  assert.equal(node.open, false);
  assert.equal(node.find('cs-human-history').open, false);
  assert.doesNotMatch(node.textContent, /Sprockets|2026-12-21|13 typing/);
  update({ tools:{ coverage:{ state:'unavailable' }, completed_calls:0 } });
  for (const name of ['cs-lifetime-human', 'cs-lifetime-tools']) assert.equal(node.find(name).textContent, 'Unavailable');
  update({ tools:{ coverage:{ state:'complete' }, calls:0, completed_calls:0 }, human:{ total:0, history:[] } });
  for (const name of ['cs-lifetime-human', 'cs-lifetime-tools']) assert.equal(node.find(name).textContent, '0');
  assert.equal(node.find('cs-human-history').hidden, true);
});
