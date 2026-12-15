// Shared components: each one opened and closed 50 times (growth of live
// counts), and the cost of window resize events with three windows open,
// tab visible and tab hidden. Only calls that exist in the preimage are used,
// so the same file gives the before and the after figures.
import { growth } from '../harness.mjs';

const HTML = `<meta name="theme-color" content="#000"><link rel="stylesheet" href="/static/style.css">
<main id="chat-container"><div id="chat-history"></div></main>
<div id="toast" class="toast" role="status"></div>
<button id="anchor" type="button">Anchor</button>
<script type="module">
  import ui from '/static/js/ui.js';
  import spinner from '/static/js/spinner.js';
  import { makeWindowDraggable } from '/static/js/windowDrag.js';
  import { openContextActionMenu } from '/static/js/custom-context-menu.js';
  import '/static/js/tileManager.js';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const frames = async (count = 2) => { for (let i = 0; i < count; i += 1) await new Promise(requestAnimationFrame); };
  const makeWindow = (id) => {
    const modal = document.createElement('div');
    modal.id = id; modal.className = 'modal';
    modal.innerHTML = '<div class="modal-content" style="width:420px;height:300px"><div class="modal-header"><h4>Window</h4>'
      + '<button class="close-btn" type="button">x</button></div><div class="modal-body">Body</div></div>';
    document.body.append(modal);
    makeWindowDraggable(modal, { content: modal.firstElementChild, header: modal.querySelector('.modal-header') });
    return modal;
  };
  const items = () => [
    { id: 'alpha', label: 'Alpha', run() {} }, { id: 'beta', label: 'Beta', run() {} },
    { id: 'gamma', label: 'Gamma', menu: 'More', run() {} }, { id: 'delta', label: 'Delta', menu: 'More', run() {} },
    { id: 'epsilon', label: 'Epsilon', menu: 'Other', run() {} },
  ];
  let shared = null;
  const cycles = {
    async toast(i) {
      if (i % 2) ui.showError('Problem ' + i, { duration: 20, action: 'Retry', onAction() {} });
      else ui.showToast('Saved ' + i, { duration: 20, action: 'Undo', onAction() {}, leadingIcon: i % 4 ? 'check' : 'spinner' });
      await sleep(45);
    },
    async confirm(i) {
      const answer = ui.styledConfirm('Delete item ' + i + '?', { danger: true });
      await frames(1);
      document.getElementById(i % 2 ? 'styled-confirm-cancel' : 'styled-confirm-ok').click();
      await answer;
    },
    async prompt(i) {
      const answer = ui.styledPrompt('Name ' + i, { defaultValue: 'x' });
      await frames(2);
      document.getElementById('styled-prompt-input').dispatchEvent(new KeyboardEvent('keydown', { key: i % 2 ? 'Escape' : 'Enter', bubbles: true, cancelable: true }));
      await answer;
    },
    async menu() {
      const anchor = document.getElementById('anchor');
      if (!openContextActionMenu({ anchor, items: items(), label: 'Actions' })) throw new Error('menu did not open');
      await frames(1);
      document.querySelector('.openclank-context-menu [aria-haspopup="menu"]')?.click();
      await frames(1);
      window.openClankContextMenu.close();
      if (document.querySelector('.openclank-context-menu')) throw new Error('menu did not close');
    },
    async spinner(i) {
      const row = spinner.createLoadingRow('Loading');
      const text = spinner.create('Thinking', 'right', i % 2 ? 'wave' : 'sinewave');
      const node = text.createElement();
      document.body.append(row, node); text.start(40);
      await sleep(50);
      text.destroy(); row.remove();
      await frames(2);
    },
    // A caller that replaces the element and never calls stop().
    async spinnerAbandoned(i) {
      const text = spinner.create('Thinking', 'right', i % 2 ? 'wave' : 'sinewave');
      const node = text.createElement();
      document.body.append(node); text.start(40);
      await sleep(50);
      node.remove();
      await frames(2);
    },
    async windowToggle() {
      shared ||= makeWindow('perf-window');
      shared.classList.add('hidden'); await frames(2);
      shared.classList.remove('hidden'); await frames(2);
    },
    async windowWire(i) {
      const modal = makeWindow('perf-window-' + i);
      await frames(2);
      modal.remove();
      await frames(2);
    },
  };
  window.__cycle = async (kind, count, offset = 0) => { for (let i = 0; i < count; i += 1) await cycles[kind](offset + i); return true; };
  window.__resizeStorm = (on) => {
    clearInterval(window.__storm);
    if (on) window.__storm = setInterval(() => window.dispatchEvent(new Event('resize')), 16);
  };
  // One window per task: the preimage stops responding when two windows are
  // shown in the same task (its promotion observer answers its own writes).
  window.__openWindows = async (count) => { for (let i = 0; i < count; i += 1) { makeWindow('perf-open-' + i); await frames(3); } return true; };
  window.__ready = true;
</script>`;
const READY = "window.__ready === true && document.body.classList.contains('theme-clanker-dark')";
const VIEWPORT = { width: 1280, height: 800 };
const KINDS = ['toast', 'confirm', 'prompt', 'menu', 'spinner', 'spinnerAbandoned', 'windowToggle', 'windowWire'];

export default [{
  name: 'shared-components',
  about: 'toast, confirm, prompt, menu, spinner and window: 50 open/close cycles each at 1280x800; growth of live counts',
  html: HTML,
  ready: READY,
  cells: () => KINDS.map(kind => ({ id: kind, kind, viewport: VIEWPORT })),
  async run(context, { kind }) {
    // Two warm-up cycles create what is made once (overlays, document listeners).
    await context.evaluate(`window.__cycle(${JSON.stringify(kind)}, 2)`);
    await context.delay(700);
    const before = await context.measure(300);
    await context.evaluate(`window.__cycle(${JSON.stringify(kind)}, 50, 2)`);
    await context.delay(700);
    const after = await context.measure(300);
    return { before: before.live, after: after.live, growth: growth(before, after) };
  },
}, {
  name: 'shared-resize',
  about: 'three windows open at 1280x800, a resize event every 16 ms: 2 s tab visible, 2 s tab hidden',
  html: HTML,
  ready: READY,
  cells: () => [{ id: 'resize-storm', viewport: VIEWPORT }],
  async run(context) {
    await context.evaluate('window.__openWindows(3)');
    await context.delay(700);
    const idle = await context.measure(2000);
    await context.evaluate('window.__resizeStorm(true)');
    const visible = await context.measure(2000);
    await context.setHidden(true);
    await context.delay(200);
    const hidden = await context.measure(2000);
    await context.evaluate('window.__resizeStorm(false)');
    await context.setHidden(false);
    return { idle, visible, hidden };
  },
}];
