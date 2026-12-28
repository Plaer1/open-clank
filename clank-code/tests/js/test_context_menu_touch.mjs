import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync('static/js/custom-context-menu.js', 'utf8');
const start = source.indexOf('function onContextMenu(event) {');
const end = source.indexOf('\nexport function registerAdapter(', start);
function fixture() {
  const listeners = new Map(), windowListeners = new Map(), timers = [];
  class Element {
    constructor(parent = null, flags = {}) { this.parentElement = parent; this.flags = flags; this.isConnected = true; }
    attributes = new Map();
    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
    matches(selector) { return this.closest(selector) === this; }
    contains(node) { return node === this || !!node?.parentElement && this.contains(node.parentElement); }
    closest(selector) {
      if (selector === '[data-copal-context-object]' && this.flags.object) return this;
      if (selector.includes('[draggable="true"]') && this.flags.draggable) return this;
      if (selector.includes('input[type="password"]') && this.flags.protected) return this;
      if (selector === '.openclank-context-menu' && this.flags.menu) return this;
      return this.parentElement?.closest(selector) || null;
    }
  }
  const owner = new Element(null, {object:true, draggable:true});
  const child = new Element(owner), sibling = new Element(owner), other = new Element();
  const scope = {
    Element, active:null, heldTouch:null, longPressOrigin:null, cancelLongPressTimer:null,
    FEEL:{heldTouchMs:900, longPressMs:550, longPressSlopPx:8}, Date, Math,
    PROTECTED_TARGETS:'input[type="password"],iframe,[data-openclank-native-context-menu]',
    withinGrace:(time, duration, now) => now - time < duration,
    enabled:() => true, editableTarget:target => target.flags.editable,
    capture:event => event, renders:[], closeMenu:() => { scope.active = null; },
    renderMenu:request => {
      if (!request.target.isConnected || scope.reject) return false;
      scope.renders.push(request); scope.active = request; return true;
    },
    after:(_delay, run) => { const timer = {run, cancelled:false}; timers.push(timer); return () => { timer.cancelled = true; }; },
    document:{documentElement:{toggleAttribute(){}}, addEventListener:(type, fn) => listeners.set(type, [...(listeners.get(type) || []), fn])},
    window:{addEventListener:(type, fn) => windowListeners.set(type, fn)},
    registerAdapter(){}, openContextActionMenu(){}, repositionMenu(){}, dismissTopMenu(){}, closeChild(){},
  };
  vm.createContext(scope);
  vm.runInContext(source.slice(start, end).replace('export function initCustomContextMenu', 'function initCustomContextMenu') + '\ninitCustomContextMenu();', scope);
  const send = (type, fields = {}) => {
    const event = {target:child, pointerType:'touch', pointerId:1, isPrimary:true, clientX:20, clientY:20,
      detail:1, defaultPrevented:false, stopped:false,
      preventDefault(){ this.defaultPrevented = true; }, stopImmediatePropagation(){ this.stopped = true; }, ...fields};
    for (const fn of listeners.get(type)) fn(event); return event;
  };
  const hold = () => { for (const timer of timers.splice(0)) if (!timer.cancelled) timer.run(); };
  return {scope, owner, child, sibling, other, send, hold, timers};
}

test('draggable object hold opens once; native retargeted sibling and release click are suppressed', () => {
  const f = fixture(); f.send('pointerdown'); f.hold();
  assert.equal(f.scope.renders.length, 1);
  assert.equal(f.send('contextmenu', {target:f.sibling, pointerType:''}).defaultPrevented, true);
  assert.equal(f.send('pointerup').defaultPrevented, true);
  assert.equal(f.send('click', {target:f.sibling}).stopped, true);
  assert.equal(f.send('contextmenu', {target:f.sibling, pointerType:''}).defaultPrevented, true);
  assert.equal(f.scope.renders.length, 1);
  f.send('pointerdown'); f.hold(); assert.equal(f.scope.renders.length, 2);
});
test('native contextmenu before timer, including missing pointerType, claims the same hold once', () => {
  for (const pointerType of ['touch', '']) {
    const f = fixture(); f.send('pointerdown');
    assert.equal(f.send('contextmenu', {pointerType}).defaultPrevented, true);
    f.hold(); assert.equal(f.scope.renders.length, 1);
    assert.equal(f.scope.renders[0].pointerType, 'touch');
  }
});
test('movement, scrolling, cancellation, release and a second finger cancel a pending hold', () => {
  for (const [type, fields] of [['pointermove',{clientX:28}], ['scroll',{}], ['pointercancel',{}], ['pointerup',{}], ['pointerdown',{isPrimary:false,pointerId:2}]]) {
    const f = fixture(); f.send('pointerdown'); f.send(type, fields); f.hold();
    assert.equal(f.scope.renders.length, 0, type);
  }
});
test('unrelated clicks and keyboard clicks survive a held touch', () => {
  const f = fixture(); f.send('pointerdown'); f.hold();
  assert.equal(f.send('click', {target:f.other}).defaultPrevented, false);
  assert.equal(f.send('click', {detail:0}).defaultPrevented, false);
});
test('a replaced target cannot open and expired holds do not suppress later clicks', () => {
  const f = fixture(); f.send('pointerdown'); f.child.isConnected = false; f.hold();
  assert.equal(f.scope.renders.length, 0);
  f.child.isConnected = true; f.send('pointerdown'); f.hold();
  f.scope.heldTouch.time -= 1000;
  assert.equal(f.send('click').defaultPrevented, false);
});
test('editable, protected, off, removed and unsupported targets retain native gestures', () => {
  for (const configure of [f => {f.child.flags.editable = true;}, f => {f.child.flags.protected = true;},
    f => {f.scope.enabled = () => false;}, f => {f.child.isConnected = false;}, f => {f.scope.reject = true;}]) {
    const f = fixture(); configure(f); f.send('pointerdown'); f.hold(); assert.equal(f.scope.renders.length, 0);
  }
});
test('desktop right click still opens the custom menu', () => {
  const f = fixture(); const event = f.send('contextmenu', {pointerType:'mouse'});
  assert.equal(event.defaultPrevented, true); assert.equal(f.scope.renders.length, 1);
});

test('native drag is suspended only for the active touch on an owned row', () => {
  for (const end of ['pointerup', 'pointercancel']) {
    const f = fixture();
    f.send('pointerdown', {pointerType:'mouse'});
    assert.equal(f.owner.attributes.has('data-orb-touch-hold'), false);
    f.send('pointerdown');
    assert.equal(f.owner.attributes.has('data-orb-touch-hold'), true);
    f.hold();
    assert.equal(f.owner.attributes.has('data-orb-touch-hold'), true);
    f.send(end);
    assert.equal(f.owner.attributes.has('data-orb-touch-hold'), false);
  }
});
