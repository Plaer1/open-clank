// Applets keep their original DOM, focus handlers and lifecycle. Managers own layout only.
import { frameTask } from './frameTask.js';
import { isBlockingAppletFrame, observeWindowWorkspace, windowViewportBounds } from './windowResize.js';
import { isAppletMaximized, maximizeApplet, restoreAppletPlacement } from './tileManager.js';
import { uiMessage } from './util/uiMessage.js';

const defaults = { desktop: 'clanker-os', mobile: 'clanker-mobile' };
const managers = new Map([
  ['clanker-os', { name: 'ClankerOS', targets: ['desktop'] }],
  ['clanker-mobile', { name: 'ClankerMobile', targets: ['mobile'] }],
  ['fullscreen', { name: 'Fullscreen', targets: ['desktop', 'mobile'], mode: 'fullscreen' }],
]);
const key = target => 'openclank-window-manager-' + target;
const choices = { ...defaults };
let current;

function resolve(target) {
  const id = choices[target];
  return managers.get(id)?.targets.includes(target) ? id : defaults[target];
}

function sync() {
  for (const target of Object.keys(defaults)) {
    const select = document.getElementById('wm-' + target);
    if (select) select.value = resolve(target);
  }
  const target = window.innerWidth <= 768 ? 'mobile' : 'desktop';
  const id = resolve(target);
  if (current?.id === id && current.target === target) return;
  current?.controller.abort();
  const controller = new AbortController();
  current = { id, target, controller };
  document.documentElement.dataset.windowManager = id;
  const manager = managers.get(id);
  if (!manager.mode) return; // Native behavior, no extra observers.
  const fallback = error => {
    console.error('Window manager failed', id, error);
    choices[target] = defaults[target];
    sync();
  };
  try {
    activate(manager, target, controller.signal, fallback);
  } catch (error) {
    fallback(error);
  }
}

function activate(manager, target, signal, fallback) {
  const managed = new Set();
  const parked = new Set();
  const maximized = new Set();
  let previous = [];
  let raised;
  const update = manager.mount?.({ target, signal });
  const task = frameTask(() => {
    if (signal.aborted) return;
    try { render(); } catch (error) { fallback(error); }
  });
  const schedule = () => task.request();
  const observer = new MutationObserver(schedule);
  const workspaceOff = observeWindowWorkspace(schedule);
  function reveal(root) {
    if (parked.delete(root)) {
      root.removeAttribute('data-wm-parked');
      root.inert = false;
    }
  }
  function release(frame) {
    frame.removeAttribute('data-wm-managed');
    managed.delete(frame);
    if (maximized.delete(frame)) restoreAppletPlacement(frame);
  }
  function render() {
    observer.disconnect();
    const applets = [];
    const roots = new Set();
    for (const frame of document.querySelectorAll('.oc-applet-frame')) {
      if (isBlockingAppletFrame(frame)) continue;
      const root = frame.closest('.modal, .research-overlay, .notes-pane');
      const owner = root.closest('.notes-pane-backdrop') || root;
      roots.add(owner);
      roots.add(root);
      roots.add(frame);
      if (frame.closest('.hidden,[hidden],.modal-minimized') || !frame.getClientRects().length ||
          getComputedStyle(frame).visibility === 'hidden') continue;
      applets.push({ frame, root, owner, z: Number.parseInt(getComputedStyle(owner).zIndex, 10) || 0 });
    }
    const frames = new Set(applets.map(a => a.frame));
    const added = applets.filter(a => !previous.includes(a.frame));
    const front = list => list.reduce((a, b) => a && a.z > b.z ? a : b, null);
    const active = applets.find(a => a.root === raised) ||
      (previous.length && front(added)) || front(applets);
    raised = null;
    previous = [...frames];
    for (const frame of managed) if (!frames.has(frame)) release(frame);
    const single = manager.mode === 'fullscreen';
    for (const owner of parked) {
      if (!applets.some(a => a.owner === owner && a !== active)) reveal(owner);
    }
    for (const applet of applets) {
      const { frame, owner } = applet;
      if (!managed.has(frame)) frame.dataset.wmManaged = manager.mode;
      managed.add(frame);
      if (!single) continue;
      if (applet !== active) {
        if (!owner.inert) {
          owner.inert = true;
          owner.dataset.wmParked = '';
          parked.add(owner);
        }
      } else if (!isAppletMaximized(frame)) {
        maximized.add(frame);
        maximizeApplet(frame);
      }
    }
    update?.({ applets, active, bounds: windowViewportBounds({ gutter: 0 }) });
    observer.observe(document.body, { childList: true, attributes: true, attributeFilter: ['class'] });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    for (const node of roots) observer.observe(node, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  }
  for (const name of ['opened', 'restored', 'minimized', 'closed']) {
    window.addEventListener('odysseus:modal-' + name, event => {
      if (name === 'opened' || name === 'restored') raised = event.detail?.modal;
      schedule();
    }, { signal });
  }
  document.addEventListener('openclank:applet-frame', schedule, { signal });
  signal.addEventListener('abort', () => {
    observer.disconnect();
    workspaceOff();
    task.cancel();
    for (const owner of parked) reveal(owner);
    for (const frame of managed) release(frame);
  }, { once: true });
  schedule();
}

function populate() {
  for (const target of Object.keys(defaults)) {
    const select = document.getElementById('wm-' + target);
    if (!select) continue;
    select.replaceChildren();
    for (const [id, manager] of managers) {
      if (manager.targets.includes(target)) select.add(new Option(uiMessage(manager.name), id));
    }
  }
  sync();
}

// Trusted, bundled modules only. Never resolve saved IDs as script paths.
export function registerWindowManager({ id, name, targets = ['desktop', 'mobile'], mode = 'multiple', mount }) {
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id) || managers.has(id) ||
      !name || !Array.isArray(targets) || !targets.length || targets.some(t => !Object.hasOwn(defaults, t)) ||
      !['multiple', 'fullscreen'].includes(mode) || typeof mount !== 'function') {
    throw new TypeError('Invalid or duplicate window manager');
  }
  const entry = { name, targets: [...targets], mode, mount };
  managers.set(id, entry);
  populate();
  return () => {
    if (managers.get(id) !== entry) return;
    managers.delete(id);
    populate();
  };
}

for (const target of Object.keys(defaults)) {
  try { choices[target] = localStorage.getItem(key(target)) || defaults[target]; } catch {}
  document.getElementById('wm-' + target)?.addEventListener('change', event => {
    choices[target] = event.target.value;
    try { localStorage.setItem(key(target), choices[target]); } catch {}
    sync();
  });
}
window.addEventListener('resize', sync);
populate();
