// Lifecycle of registered backgrounds in a real (disposable, headless) browser:
// setup and teardown are idempotent, one canvas and one owner at a time, and
// nothing started by a background survives it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';
import { BACKGROUNDS } from '../static/js/graphics/backgrounds/registry.js';

const CANVAS_IDS = BACKGROUNDS.filter(entry => entry.create).map(entry => entry.id);
const ALL_IDS = BACKGROUNDS.map(entry => entry.id);

// Installed before any module runs: counts what the page keeps alive.
const instrument = `<script>(() => {
  const listeners = new Map();
  const tracked = target => target === window || target === document || (typeof MediaQueryList === 'function' && target instanceof MediaQueryList);
  const add = EventTarget.prototype.addEventListener, remove = EventTarget.prototype.removeEventListener;
  const keyOf = (target, type) => (target === window ? 'window' : target === document ? 'document' : 'media') + ':' + type;
  EventTarget.prototype.addEventListener = function (type, fn, options) {
    if (tracked(this) && fn) { const key = keyOf(this, type); if (!listeners.has(key)) listeners.set(key, new Set()); listeners.get(key).add(fn); }
    return add.call(this, type, fn, options);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, options) {
    if (tracked(this)) listeners.get(keyOf(this, type))?.delete(fn);
    return remove.call(this, type, fn, options);
  };
  const observers = new Set();
  for (const name of ['MutationObserver', 'ResizeObserver', 'IntersectionObserver']) {
    const Native = window[name];
    if (!Native) continue;
    window[name] = class extends Native {
      observe(...args) { observers.add(this); return super.observe(...args); }
      disconnect() { observers.delete(this); return super.disconnect(); }
    };
  }
  const timers = new Set(), intervals = new Set(), frames = new Set();
  let frameCalls = 0;
  const nativeTimeout = window.setTimeout, nativeClear = window.clearTimeout;
  const origin = () => new Error().stack.split('\\n').slice(3, 6).map(line => line.trim().replace(/^at /, '').replace(/https?:\\/\\/[^/]+/, '')).join(' < ');
  const timerOrigins = new Map();
  window.setTimeout = (fn, delay, ...args) => { const id = nativeTimeout(() => { timers.delete(id); timerOrigins.delete(id); fn(...args); }, delay); timers.add(id); timerOrigins.set(id, origin()); return id; };
  window.clearTimeout = id => { timers.delete(id); timerOrigins.delete(id); return nativeClear(id); };
  const nativeInterval = window.setInterval, nativeClearInterval = window.clearInterval;
  window.setInterval = (...args) => { const id = nativeInterval(...args); intervals.add(id); return id; };
  window.clearInterval = id => { intervals.delete(id); return nativeClearInterval(id); };
  const nativeFrame = window.requestAnimationFrame, nativeCancel = window.cancelAnimationFrame;
  const frameOrigins = new Map();
  window.requestAnimationFrame = fn => { const id = nativeFrame.call(window, time => { frames.delete(id); frameOrigins.delete(id); frameCalls++; fn(time); }); frames.add(id); frameOrigins.set(id, new Error().stack.split('\\n').slice(2, 5).map(line => line.trim().replace(/^at /, '').replace(/https?:\\/\\/[^/]+/, '')).join(' < ')); return id; };
  window.cancelAnimationFrame = id => { frames.delete(id); frameOrigins.delete(id); return nativeCancel.call(window, id); };
  // The window's frame clock is shared with shell modules (frameTask.js), so a pending
  // frame request says nothing about who asked. Tickets are followed to their requester.
  const clockTickets = new Map();
  let frameClockObject;
  Object.defineProperty(window, '__openClankFrameClock', { configurable: true, get: () => frameClockObject, set(clock) {
    const request = clock.request, cancel = clock.cancel;
    clock.request = (run, at) => {
      const ticket = request(time => { clockTickets.delete(ticket); run(time); }, at);
      clockTickets.set(ticket, new Error().stack.split('\\n').slice(2, 4).map(line => line.trim().replace(/^at /, '').replace(/https?:\\/\\/[^/]+/, '')).join(' < '));
      return ticket;
    };
    clock.cancel = ticket => { clockTickets.delete(ticket); return cancel(ticket); };
    frameClockObject = clock;
  } });
  window.__life = () => ({
    listeners: [...listeners].flatMap(([key, set]) => set.size ? [key + '=' + set.size] : []).sort().join(' '),
    observers: observers.size, timers: timers.size, intervals: intervals.size, frames: frames.size, frameCalls,
    canvases: [...document.querySelectorAll('body > canvas')].map(canvas => canvas.id || '(static)').join(' '),
    owners: window.__openClankGraphicsSceneOwners?.size || 0,
    pattern: window.__openClankBackgroundOwner?.pattern || '',
    host: document.body.classList.contains('background-effect-host'),
    frameOrigins: [...frameOrigins.values()],
    // Shell modules (window resize, tile manager) also ask the clock for frames on resize; these are
    // the tickets a graphics module asked for, and the timers graphics modules set beside the clock's own.
    graphicsFrames: [...clockTickets.values()].filter(origin => origin.split(' < ')[0].includes('/static/js/graphics/')).length,
    graphicsTickets: [...clockTickets.values()].filter(origin => origin.split(' < ')[0].includes('/static/js/graphics/')),
    graphicsTimers: [...timerOrigins.values()].filter(origin => origin.includes('/static/js/graphics/') && !origin.includes('scene-owner.js')).length,
    variant: window.__openClankBackgroundOwner?.variant || '',
    classes: [...document.body.classList].filter(name => name.startsWith('bg-')).join(' '),
  });
})();</script>`;

const page = `<!doctype html><body><main id="chat-container"></main>${instrument}
  <script type="module">
    import * as theme from '/static/js/theme.js';
    window.theme = theme;
    window.applyPattern = theme.applyBgPattern;
    window.sceneOwner = () => window.__openClankGraphicsSceneOwners?.values().next().value;
  </script></body>`;
const overrides = { '/static/js/ui.js': 'export default { showToast() {}, closeAllDropdowns() {} };' };
const request = (req, res) => {
  if (req.url === '/api/theme-emoji/google/catalog') { res.end('{"entries":[]}'); return true; }
  if (req.url === '/api/theme-emoji/kitchen/catalog') { res.end(''); return true; }
  return false;
};
const ready = `typeof window.applyPattern === 'function' && document.body.classList.contains('theme-clanker-dark')`;
const settle = () => new Promise(resolve => setTimeout(resolve, 250));

test('re-applying any live background keeps its one canvas, owner and frame chain', async () => {
  await withCopalBrowser({ page, overrides, request }, async ({ evaluate, until }) => {
    await until(ready);
    for (const pattern of CANVAS_IDS) {
      const selector = JSON.stringify(`#${pattern}-canvas`);
      await evaluate(`window.applyPattern(${JSON.stringify(pattern)})`);
      await until(`document.querySelector(${selector})?.isConnected && sceneOwner()?.frames >= 1`);
      const result = await evaluate(`(() => {
        const canvas = document.querySelector(${selector});
        const background = window.__openClankBackgroundOwner;
        const owner = sceneOwner();
        const before = __life();
        for (let i = 0; i < 10; i++) window.applyPattern(${JSON.stringify(pattern)});
        const after = __life();
        return {
          sameCanvas: document.querySelector(${selector}) === canvas,
          sameBackground: window.__openClankBackgroundOwner === background,
          sameOwner: sceneOwner() === owner,
          canvases: after.canvases === before.canvases,
          owners: after.owners,
          kept: after.listeners === before.listeners && after.observers === before.observers
            && after.timers === before.timers && after.frames === before.frames,
        };
      })()`);
      assert.deepEqual(result, { sameCanvas: true, sameBackground: true, sameOwner: true, canvases: true, owners: 1, kept: true }, pattern);
    }
  });
});

test('switching through every background twice leaves one canvas and one owner, then nothing', async () => {
  await withCopalBrowser({ page, overrides, request }, async ({ evaluate, until }) => {
    await until(ready);
    const cycle = async () => {
      for (const pattern of ALL_IDS) {
        const mounts = CANVAS_IDS.includes(pattern);
        await evaluate(`window.applyPattern(${JSON.stringify(pattern)})`);
        if (mounts) await until(`sceneOwner()?.frames >= 1`);
        const live = await evaluate(`(() => { window.dispatchEvent(new Event('resize')); return __life(); })()`);
        // The pattern canvas, plus at most one static layer below it.
        assert.match(live.canvases, mounts ? new RegExp(`^(\\(static\\) )?${pattern}-canvas$`) : /^$/, `${pattern}: canvases "${live.canvases}"`);
        assert.equal(live.owners, mounts ? 1 : 0, `${pattern}: scene owners`);
        assert.equal(live.pattern, mounts ? pattern : '', `${pattern}: background owner`);
        assert.equal(live.classes.split(' ').filter(name => name.startsWith('bg-pattern-')).join(' '), `bg-pattern-${pattern}`);
        if (pattern === 'clanker-lcars') {
          // The second renderer behind the same id replaces the first.
          await evaluate(`(() => { theme.applyBackgroundEffectControls({ 'clanker-lcars': { visualMode: 'status-sweep' } }); window.applyPattern('clanker-lcars'); })()`);
          await until(`sceneOwner()?.frames >= 1 && document.body.classList.contains('bg-mode-lcars-status-sweep')`);
          const sweep = await evaluate(`__life()`);
          assert.deepEqual([live.variant, sweep.variant, sweep.canvases, sweep.owners], ['classic', 'status-sweep', 'clanker-lcars-canvas', 1]);
          await evaluate(`theme.applyBackgroundEffectControls({})`);
        }
      }
      // Tear down in the same task as a pending resize: nothing may be left armed.
      const immediate = await evaluate(`(() => { window.applyPattern('none'); return __life(); })()`);
      assert.deepEqual([immediate.canvases, immediate.owners, immediate.pattern, immediate.host, immediate.classes, immediate.graphicsFrames, immediate.graphicsTimers],
        ['', 0, '', false, '', 0, 0], `state right after the last background was removed; graphics tickets: ${immediate.graphicsTickets.join(' ; ')}`);
      await settle();
      return { immediate, settled: await evaluate(`__life()`) };
    };
    const first = await cycle();
    const second = await cycle();
    // Right after teardown the shell's own resize frames may or may not have run yet,
    // so only the graphics modules' frames are compared at that instant.
    for (const key of ['listeners', 'observers', 'timers', 'intervals', 'graphicsFrames']) {
      assert.equal(second.immediate[key], first.immediate[key], `${key} right after teardown grew between cycle 1 and cycle 2`);
    }
    for (const key of ['listeners', 'observers', 'timers', 'intervals', 'frames']) {
      assert.equal(second.settled[key], first.settled[key], `${key} grew between cycle 1 and cycle 2`);
    }
    assert.equal(second.settled.frames, 0);
    const calls = second.settled.frameCalls;
    await settle();
    assert.equal((await evaluate(`__life()`)).frameCalls, calls, 'a frame callback ran with no background');
  });
});

test('a hidden tab stops every frame callback; window blur does not', async () => {
  await withCopalBrowser({ page, overrides, request }, async ({ cdp, evaluate, until }) => {
    await until(ready);
    const id = (await cdp('Target.getTargetInfo')).targetInfo.targetId;
    // One background per mount style: registry scene, older pattern, graphics consumer.
    for (const pattern of ['clanker-starfield', 'embers', 'clanker-matrix-rain']) {
      await evaluate(`window.applyPattern(${JSON.stringify(pattern)})`);
      await until('sceneOwner()?.frames >= 2');
      const blurred = await evaluate(`(() => {
        document.hasFocus = () => false;
        window.dispatchEvent(new FocusEvent('blur'));
        return sceneOwner().frames;
      })()`);
      await until(`sceneOwner().frames >= ${blurred + 3}`);
      assert.deepEqual(await evaluate('[document.hidden, document.hasFocus(), sceneOwner().running]'), [false, false, true], pattern);
      await evaluate(`delete document.hasFocus; window.dispatchEvent(new FocusEvent('focus'))`);

      const other = await cdp('Target.createTarget', { url: 'about:blank' });
      try {
        await cdp('Target.activateTarget', { targetId: other.targetId });
        await until('document.hidden && !sceneOwner().running');
        const state = `(() => { const life = __life(); return [life.graphicsFrames, life.frameCalls, sceneOwner().frames]; })()`;
        const hidden = await evaluate(state);
        assert.equal(hidden[0], 0, `${pattern}: a frame is still requested in a hidden tab`);
        await evaluate(`(() => { window.dispatchEvent(new Event('resize')); window.__openClankBackgroundOwner.repaint(); })()`);
        await settle();
        assert.deepEqual(await evaluate(state), hidden, pattern);
        await cdp('Target.activateTarget', { targetId: id });
        await until(`!document.hidden && sceneOwner().frames > ${hidden[2]}`);
      } finally {
        await cdp('Target.closeTarget', { targetId: other.targetId });
      }
    }
  });
});

test('the picker is filled from the registry', async () => {
  const picker = `<!doctype html><body><main id="chat-container"></main>
    <div id="themeGrid"></div><div><select id="theme-bg-pattern-select"><option value="none">stale</option><option value="embers">stale</option></select></div>
    <script type="module">
      import * as theme from '/static/js/theme.js';
      theme.initThemeUI();
      window.rows = () => [...document.querySelectorAll('#theme-bg-pattern-select option')].map(option => [option.value, option.textContent, option.hidden && option.disabled]);
      window.ready = true;
    </script></body>`;
  await withCopalBrowser({ page: picker, overrides, request }, async ({ evaluate, until }) => {
    await until('window.ready === true');
    const { BACKGROUND_PICKER } = await import('../static/js/graphics/backgrounds/registry.js');
    assert.deepEqual(await evaluate('rows()'), BACKGROUND_PICKER.map(row => [row.id, row.label, row.hidden]));
  });
});
