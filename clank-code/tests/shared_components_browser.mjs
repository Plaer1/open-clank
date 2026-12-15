// Shared components in a disposable headless browser: focus return and focus
// trap of the dialogs, the Escape order (menu, then dialog, then window), menu
// roles and keys, toast roles, spinner idling, and window promotion liveness.
// Every check also runs against a deliberately broken copy of the module it
// guards (served through the fixture's overrides) and must fail there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const PAGE = `<!doctype html><meta charset="utf-8">
<style>.hidden{display:none!important}.modal{position:fixed;inset:0;display:flex}
.modal-content{margin:auto;width:320px;height:220px;background:#223}</style>
<div id="toast" class="toast" role="status" aria-live="polite"></div>
<button id="opener">Opener</button><button id="anchor">Anchor</button>
<div id="win" class="modal hidden"><div class="modal-content"><div class="modal-header"><h4>Window</h4>
<button class="close-btn" aria-label="Close" onclick="this.closest('.modal').classList.add('hidden')">x</button></div></div></div>
<script type="module">
  import ui from '/static/js/ui.js';
  import spinner from '/static/js/spinner.js';
  import { openContextActionMenu } from '/static/js/custom-context-menu.js';
  import { _openMenuCount } from '/static/js/escMenuStack.js';
  const frames = async (count = 2) => { for (let i = 0; i < count; i += 1) await new Promise(requestAnimationFrame); };
  const state = value => Promise.race([value.then(result => ({ result })), new Promise(resolve => setTimeout(() => resolve({ pending: true }), 60))]);
  window.t = { ui, spinner, openContextActionMenu, _openMenuCount, frames, state };
  window.__ready = true;
</script>`;

const source = file => fs.readFileSync(new URL(`../static/js/${file}`, import.meta.url), 'utf8');
function broken(file, find, replacement = '') {
  const text = source(file);
  assert.ok(text.includes(find), `${file} no longer contains the text this break replaces: ${find}`);
  return { [`/static/js/${file}`]: text.replace(find, replacement) };
}

const KEYS = { Escape: 27, Tab: 9, Enter: 13, ArrowDown: 40, ArrowUp: 38, Home: 36, End: 35 };
async function open(overrides, run, options = {}) {
  await withCopalBrowser({ page: PAGE, overrides, ...options }, async (browser) => {
    await browser.until('window.__ready === true');
    const key = async (name, modifiers = 0) => {
      const code = KEYS[name] || name.toUpperCase().charCodeAt(0);
      const event = { key: name, code: KEYS[name] ? name : `Key${name.toUpperCase()}`, windowsVirtualKeyCode: code, modifiers };
      await browser.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...event });
      await browser.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
    };
    const pointer = (x, y) => browser.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await run({ ...browser, key, pointer });
  });
}
const focused = 'document.activeElement?.id || document.activeElement?.className || document.activeElement?.tagName';
const shown = id => `!!document.getElementById(${JSON.stringify(id)}) && !document.getElementById(${JSON.stringify(id)}).classList.contains('hidden')`;

async function checkDialogs({ evaluate, key, pointer }) {
  // Roles, focus on open, focus trap, Escape, focus return.
  await evaluate("document.getElementById('opener').focus(); window.answer = t.ui.styledConfirm('Delete it?', { danger: true }); t.frames(1)");
  assert.equal(await evaluate("document.querySelector('.styled-confirm-box').getAttribute('role') + ' ' + document.querySelector('.styled-confirm-box').getAttribute('aria-modal')"), 'dialog true');
  assert.equal(await evaluate(focused), 'styled-confirm-ok', 'focus moves into the dialog');
  await key('Tab');
  assert.equal(await evaluate(focused), 'styled-confirm-cancel', 'Tab wraps inside the dialog');
  await key('Tab', 8);
  assert.equal(await evaluate(focused), 'styled-confirm-ok', 'Shift+Tab wraps inside the dialog');
  await key('Escape');
  assert.deepEqual(await evaluate('t.state(window.answer)'), { result: false }, 'Escape answers the confirm with false');
  assert.equal(await evaluate(focused), 'opener', 'focus returns to the element that had it');
  assert.equal(await evaluate('t._openMenuCount()'), 0, 'the Escape stack is empty after the dialog closed');

  // Escape order with the pointer over the window: menu, then dialog, then window.
  await evaluate("document.getElementById('win').classList.remove('hidden'); t.frames(2)");
  const box = await evaluate("(() => { const r = document.querySelector('#win .modal-content').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 12 }; })()");
  await pointer(box.x, box.y);
  await evaluate("window.answer = t.ui.styledConfirm('Really?'); t.frames(1)");
  assert.equal(await evaluate("t.openContextActionMenu({ anchor: document.getElementById('anchor'), label: 'Actions', items: [{ id: 'a', label: 'Alpha', run() {} }, { id: 'b', label: 'Beta', run() {} }] })"), true);
  await key('Escape');
  assert.equal(await evaluate("!!document.querySelector('.openclank-context-menu')"), false, 'first Escape closes the menu');
  assert.equal(await evaluate(shown('styled-confirm-overlay')), true, 'first Escape leaves the dialog open');
  assert.deepEqual(await evaluate('t.state(window.answer)'), { pending: true });
  await evaluate("document.getElementById('styled-confirm-ok').focus()");
  await key('Escape');
  assert.deepEqual(await evaluate('t.state(window.answer)'), { result: false }, 'second Escape answers the dialog');
  assert.equal(await evaluate(shown('styled-confirm-overlay')), false);
  assert.equal(await evaluate(shown('win')), true, 'second Escape leaves the window under the dialog open');
  await key('Escape');
  assert.equal(await evaluate(shown('win')), false, 'third Escape closes the window');

  // A second confirm cancels an unanswered first one; its answer cannot leak.
  await evaluate("window.first = t.ui.styledConfirm('First'); window.second = t.ui.styledConfirm('Second'); t.frames(1)");
  assert.deepEqual(await evaluate('t.state(window.first)'), { result: false });
  await evaluate("document.getElementById('styled-confirm-ok').click()");
  assert.deepEqual(await evaluate('t.state(window.second)'), { result: true });

  // Prompt: Enter answers with the trimmed text and focus returns.
  await evaluate("document.getElementById('opener').focus(); window.answer = t.ui.styledPrompt('Name', { defaultValue: '  Ada  ' }); t.frames(2)");
  assert.equal(await evaluate(focused), 'styled-prompt-input');
  await key('Enter');
  assert.deepEqual(await evaluate('t.state(window.answer)'), { result: 'Ada' });
  assert.equal(await evaluate(focused), 'opener');
}

test('dialogs: focus trap, focus return and Escape order (menu, dialog, window)', () => open({}, checkDialogs));
test('broken on purpose: a dialog outside the Escape stack is caught', async () => {
  await assert.rejects(open(broken('dialogPrimitives.js', 'unregister = registerMenuDismiss(cancel);'), checkDialogs));
});
test('broken on purpose: a dialog that does not restore focus is caught', async () => {
  await assert.rejects(open(broken('dialogPrimitives.js', 'try { previousFocus?.focus?.({ preventScroll: true }); } catch (_) {'
    , 'try { } catch (_) {'), checkDialogs), /focus returns/);
});

const MENU = "t.openContextActionMenu({ anchor: document.getElementById('anchor'), label: 'Actions', items: ["
  + "{ id: 'a', label: 'Alpha', run() { window.ran = 'a'; } }, { id: 'b', label: 'Beta', run() {} }, { id: 'g', label: 'Gamma', run() {} },"
  + "{ id: 'gr', label: 'Grape', run() { window.ran = 'gr'; } }, { id: 'd', label: 'Delta', run() {} }] })";
const row = "document.activeElement?.querySelector?.('.openclank-context-label')?.textContent";
async function checkMenu({ evaluate, key }) {
  await evaluate("document.getElementById('anchor').focus()");
  assert.equal(await evaluate(MENU), true);
  assert.equal(await evaluate("document.getElementById('openclank-context-menu').getAttribute('role') + ' ' + document.getElementById('openclank-context-menu').getAttribute('aria-label')"), 'menu Actions');
  assert.equal(await evaluate("[...document.querySelectorAll('#openclank-context-menu button')].every(item => item.getAttribute('role') === 'menuitem')"), true);
  assert.equal(await evaluate("document.getElementById('anchor').getAttribute('aria-expanded')"), 'true');
  assert.equal(await evaluate(row), 'Alpha', 'focus starts on the first row');
  await key('ArrowDown');
  assert.equal(await evaluate(row), 'Beta');
  await key('End');
  assert.equal(await evaluate(row), 'Delta');
  await key('ArrowDown');
  assert.equal(await evaluate(row), 'Alpha', 'arrows wrap');
  await key('Home'); await key('ArrowUp');
  assert.equal(await evaluate(row), 'Delta');
  // Type-ahead: one letter; a letter after the grace window starts a new
  // search; letters typed together extend the search.
  await key('g');
  assert.equal(await evaluate(row), 'Gamma', 'a letter moves to the next row that starts with it');
  await new Promise(resolve => setTimeout(resolve, 750));
  await key('r');
  assert.equal(await evaluate(row), 'Gamma', 'after the grace window a letter starts a new search (no row starts with r)');
  await new Promise(resolve => setTimeout(resolve, 750));
  await key('g');
  assert.equal(await evaluate(row), 'Grape');
  await key('a');
  assert.equal(await evaluate(row), 'Gamma', 'letters typed together extend the search');
  await key('Escape');
  assert.equal(await evaluate("!!document.querySelector('.openclank-context-menu')"), false);
  assert.equal(await evaluate(focused), 'anchor', 'Escape returns focus to the anchor');
  assert.equal(await evaluate("document.getElementById('anchor').getAttribute('aria-expanded')"), 'false');
  assert.equal(await evaluate('t._openMenuCount()'), 0);
  // Activating the focused row runs it and closes the menu.
  await evaluate(MENU);
  await key('g'); await key('r');
  await evaluate('document.activeElement.click()');
  assert.equal(await evaluate('window.ran'), 'gr');
  assert.equal(await evaluate("!!document.querySelector('.openclank-context-menu')"), false);
}

test('menu: roles, arrow keys, type-ahead, Escape returns focus', () => open({}, checkMenu));
test('broken on purpose: a menu without type-ahead is caught', async () => {
  await assert.rejects(open(broken('custom-context-menu.js', 'next = panel.typeahead(rows, current, event.key);', 'next = null;'), checkMenu), /starts with it/);
});
test('broken on purpose: a type-ahead that never starts a new search is caught', async () => {
  await assert.rejects(open(broken('custom-context-menu.js', 'typed = withinGrace(last, FEEL.typeaheadMs, now) ? typed + letter : letter;', 'typed += letter;'), checkMenu), /new search/);
});

async function checkToastAndSpinner({ evaluate }) {
  await evaluate("t.ui.showToast('Saved', { duration: 4000, leadingIcon: 'spinner' }); t.frames(3)");
  assert.equal(await evaluate("document.getElementById('toast').getAttribute('role') + ' ' + document.getElementById('toast').getAttribute('aria-live')"), 'status polite');
  assert.equal(await evaluate("document.querySelector('#toast .toast-close-btn').getAttribute('aria-label')"), 'Dismiss');
  await evaluate("window.toastSpinner = document.getElementById('toast')._spinner; t.ui.showError('Failed', { duration: 4000 }); t.frames(2)");
  assert.equal(await evaluate("document.getElementById('toast').getAttribute('role') + ' ' + document.getElementById('toast').getAttribute('aria-live')"), 'alert assertive');
  assert.equal(await evaluate("document.querySelectorAll('#toast .toast-close-btn').length"), 1, 'one toast, one dismiss button');
  assert.equal(await evaluate("document.querySelectorAll('#toast canvas').length"), 0, 'the spinner of the previous toast left with it');
  await evaluate("document.querySelector('#toast .toast-close-btn').click()");
  assert.equal(await evaluate("document.getElementById('toast').classList.contains('show')"), false);

  // Each spinner kind runs while on screen and goes idle when its element leaves, without stop().
  for (const kind of ['wave', 'sinewave', 'whirlpool']) {
    await evaluate(`window.sp = t.spinner.create('Working', 'right', ${JSON.stringify(kind)}); window.node = sp.createElement(); document.body.append(node); sp.start(40); t.frames(4)`);
    assert.equal(await evaluate('sp._task.pending'), true, `${kind}: runs while on screen`);
    if (kind === 'wave') {
      const before = await evaluate('node.textContent');
      await new Promise(resolve => setTimeout(resolve, 120));
      assert.notEqual(await evaluate('node.textContent'), before, 'the text spinner advances with time');
    }
    await evaluate('node.remove(); t.frames(4)');
    assert.equal(await evaluate('sp._task.pending'), false, `${kind}: idle after its element was removed`);
    await evaluate('document.body.append(node); t.frames(4)');
    assert.equal(await evaluate('sp._task.pending'), true, `${kind}: runs again when the element is back`);
    await evaluate('sp.destroy(); t.frames(2)');
    assert.equal(await evaluate('sp._task.pending'), false, `${kind}: idle after destroy`);
  }
}

test('toast roles and one toast element; spinners idle when not on screen', () => open({}, checkToastAndSpinner));
test('broken on purpose: a spinner that ignores the on-screen state is caught', async () => {
  await assert.rejects(open(broken('spinner.js', 'if (!this.isRunning || !this._onScreen) return;', 'if (!this.isRunning) return;'), checkToastAndSpinner), /idle after its element was removed/);
});
test('broken on purpose: a toast that keeps the previous spinner is caught', async () => {
  await assert.rejects(open(broken('ui.js', "toastEl._spinner?.destroy();\n  toastEl._spinner = null;\n  toastEl.textContent = '';", ''), checkToastAndSpinner), /one toast|spinner left/);
});

async function checkPromotion({ evaluate }) {
  // Two windows shown in the same task: the page must stay responsive.
  await evaluate(`(() => { for (const id of ['one', 'two', 'three']) {
    const modal = document.createElement('div'); modal.id = id; modal.className = 'modal';
    modal.innerHTML = '<div class="modal-content"></div>'; document.body.append(modal); } })()`);
  await evaluate('t.frames(3)');
  const z = await evaluate("['one', 'two', 'three'].map(id => Number(getComputedStyle(document.getElementById(id)).zIndex))");
  assert.ok(z[0] < z[1] && z[1] < z[2], `windows stack in the order they were shown: ${z}`);
  assert.deepEqual(await evaluate("t.frames(3).then(() => ['one', 'two', 'three'].map(id => Number(getComputedStyle(document.getElementById(id)).zIndex)))"), z, 'the stacking order is stable');
}

test('windows shown in one task stack in order and the page stays responsive', () => open({}, checkPromotion));
test('broken on purpose: promotion that reacts to its own writes hangs and is caught', async () => {
  await assert.rejects(open(broken('ui.js', "if (m.attributeName === 'style' && _ownZWrites.delete(m.target)) continue;"), checkPromotion, { cdpTimeoutMs: 4000 }));
});
