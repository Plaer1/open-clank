import Storage from './storage.js';
import { uiMessage } from './util/uiMessage.js';
import { filesFacadeClient } from './filesFacadeClient.js';
import { statsRead } from './usageData.js';
import { topPortalZ } from './toolWindowZOrder.js';

const keyPrefix = 'openclank-desktop-widgets:scope:';
const refreshInterval = 30_000;
const openFiles = () => document.querySelector('#tool-files-btn')?.click();
const openCalendar = () => document.querySelector('#tool-calendar-btn')?.click();
const openNotes = () => import('./notes.js').then(module => module.openNotes());
const openTasks = () => import('./tasks.js').then(module => module.openTasks());
const openUsage = () => import('./statsUsage.js').then(module => module.openStatsUsage({ view: 'usage', range: 'today' }));

const ownerOf = context => String(context?.accountId || context?.account_id || context?.username || '').trim();
const asList = value => Array.isArray(value) ? value : [];
const titles = (rows, field) => asList(rows).map(row => row?.[field]).filter(value => typeof value === 'string' && value.trim());
const dayString = date => [
  date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'),
].join('-');

async function read(url, signal) {
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal });
  if (!response.ok) throw new Error('Widget source unavailable');
  return response.json();
}

const templates = {
  clock: {
    label: 'Clock', preview: 'Local time and date',
    lines: () => {
      const now = new Date();
      return [
        new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(now),
        new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(now),
      ];
    },
  },
  calendar: {
    label: 'Calendar', preview: 'Today’s events', open: openCalendar,
    async load(signal) {
      const now = new Date();
      const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      const data = await read('/api/calendar/events?' + new URLSearchParams({
        start: dayString(now), end: dayString(tomorrow),
      }), signal);
      return titles(data.events, 'summary');
    },
  },
  files: {
    label: 'Recent files', preview: 'Files from your recent activity', open: openFiles,
    async load(signal) {
      return titles((await filesFacadeClient.recents({ signal })).entries, 'name');
    },
  },
  notes: {
    label: 'Pinned notes', preview: 'Notes pinned in your library', open: openNotes,
    async load(signal) {
      const data = await read('/api/notes', signal);
      return titles(asList(data.notes ?? data).filter(note => note?.pinned === true), 'title');
    },
  },
  tasks: {
    label: 'Tasks', preview: 'Tasks in your account', open: openTasks,
    async load(signal) {
      return titles((await read('/api/tasks', signal)).tasks, 'name');
    },
  },
  workers: {
    label: 'Worker activity', preview: 'Active workers in this chat',
    async load(signal) {
      const session = window.sessionModule?.getCurrentSessionId?.();
      if (!session) return [uiMessage('Choose a chat')];
      const data = await read('/api/chat/activity/' + encodeURIComponent(session), signal);
      if (!Number.isSafeInteger(data.active_workers) || data.active_workers < 0) return [];
      return [uiMessage('{0} active workers', new Intl.NumberFormat().format(data.active_workers))];
    },
  },
  usage: {
    label: 'Usage', preview: 'Today’s input and output tokens', open: openUsage,
    async load(signal) {
      const scope = { range: 'today', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
      const { totals } = await statsRead('summary', scope, signal);
      return [['Input tokens', totals?.input_tokens], ['Output tokens', totals?.output_tokens]]
        .filter(([, metric]) => typeof metric?.value === 'number' && Number.isFinite(metric.value))
        .map(([label, metric]) => uiMessage(label) + ' — ' + new Intl.NumberFormat().format(metric.value));
    },
  },
  shortcuts: { label: 'Shortcuts', preview: 'Open Files, Calendar, Notes, Tasks, or Usage' },
};

function node(tag, className = '', label) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (label !== undefined) element.textContent = label;
  return element;
}

function button(label, action, control) {
  const element = node('button', '', uiMessage(label));
  element.type = 'button';
  if (control) element.dataset.control = control;
  element.addEventListener('click', action);
  return element;
}

const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

function sanitizePlacements(value) {
  const seen = new Set();
  const placements = [];
  for (const entry of asList(value)) {
    if (!Object.hasOwn(templates, entry?.id) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    const placement = { id: entry.id, large: entry.large === true };
    if (Number.isFinite(entry.x) && Number.isFinite(entry.y)) {
      placement.x = clamp(entry.x, 0, 1);
      placement.y = clamp(entry.y, 0, 1);
    }
    placements.push(placement);
  }
  return placements;
}

let openManager;
export function openDesktopWidgetManager(opener) {
  openManager?.(opener);
}

export function mountDesktopWidgets() {
  if (document.getElementById('desktop-widgets')) return;

  const stylesheet = node('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = new URL('../css/desktopWidgets.css?v=buddy2', import.meta.url);
  document.head.append(stylesheet);

  const display = node('section', 'desktop-widgets');
  display.id = 'desktop-widgets';
  display.setAttribute('aria-label', uiMessage('Desktop widgets'));
  const manager = node('dialog', 'desktop-widgets-manager');
  manager.id = 'desktop-widgets-manager';
  manager.setAttribute('aria-labelledby', 'desktop-widgets-title');
  document.body.append(display, manager);

  let owner = '';
  let placements = [];
  let cards = new Map();
  let controller;
  let timer;
  let receivedAuthEvent = false;
  let saveFailed = false;
  let resetPending = false;
  let managerOpener;
  let raised;

  function updateLayers() {
    if (!cards.size) return;
    display.style.setProperty('--desktop-widgets-floating-z', topPortalZ());
  }

  function bounds() {
    const viewport = window.visualViewport;
    const x = viewport?.offsetLeft ?? 0;
    const y = viewport?.offsetTop ?? 0;
    const width = viewport?.width ?? document.documentElement.clientWidth;
    const height = viewport?.height ?? document.documentElement.clientHeight;
    const style = getComputedStyle(display);
    const inset = side => Math.max(8, parseFloat(style.getPropertyValue('--widget-safe-' + side)) || 0);
    return {
      left: x + inset('left'), top: y + inset('top'),
      right: x + width - inset('right'), bottom: y + height - inset('bottom'),
    };
  }

  function limitPosition(widget, area, x, y) {
    const rect = widget.getBoundingClientRect();
    return {
      x: clamp(x, area.left, area.right - rect.width),
      y: clamp(y, area.top, area.bottom - rect.height),
      spanX: Math.max(0, area.right - area.left - rect.width),
      spanY: Math.max(0, area.bottom - area.top - rect.height),
    };
  }

  function place(widget, area, x, y) {
    const position = limitPosition(widget, area, x, y);
    const zoom = widget.currentCSSZoom || 1;
    widget.style.left = position.x / zoom + 'px';
    widget.style.top = position.y / zoom + 'px';
    return position;
  }

  function layout() {
    const area = bounds();
    display.hidden = area.right - area.left < 120 || area.bottom - area.top < 70;
    if (display.hidden) {
      stop();
      return;
    }
    const zoom = display.currentCSSZoom || 1;
    display.style.setProperty('--desktop-widgets-width', (area.right - area.left) / zoom + 'px');
    display.style.setProperty('--desktop-widgets-height', (area.bottom - area.top) / zoom + 'px');
    let right = area.right;
    let y = area.top;
    let column = 0;
    let columnWidth = 0;
    for (const { entry, widget, dragging } of cards.values()) {
      if (dragging()) continue;
      const rect = widget.getBoundingClientRect();
      if (entry.x !== undefined) {
        const available = limitPosition(widget, area, 0, 0);
        place(widget, area, area.left + entry.x * available.spanX, area.top + entry.y * available.spanY);
        continue;
      }
      if (y > area.top && y + rect.height > area.bottom) {
        right -= columnWidth + 8;
        y = area.top;
        columnWidth = 0;
        column++;
      }
      const offset = 10 * Math.max(0, column - Math.floor((area.right - area.left) / (rect.width + 8)));
      place(widget, area, Math.max(right - rect.width, area.left + offset), y + offset);
      y += rect.height + 8;
      columnWidth = Math.max(columnWidth, rect.width);
    }
    updateLayers();
  }

  function stop() {
    controller?.abort();
    controller = undefined;
    clearTimeout(timer);
  }

  function showLines(body, lines, limit) {
    body.replaceChildren();
    if (!lines.length) {
      body.append(node('p', '', uiMessage('Nothing to show')));
      return;
    }
    const list = node('ul');
    for (const line of lines.slice(0, limit)) {
      const item = node('li', '', line);
      item.title = line;
      list.append(item);
    }
    body.append(list);
  }

  async function refresh(clear = false) {
    stop();
    if (!owner || display.hidden || document.hidden || manager.open) return;
    const { signal } = controller = new AbortController();
    const current = owner;
    const remote = [];
    for (const { entry, content } of cards.values()) {
      const template = templates[entry.id];
      const limit = entry.large ? 5 : 2;
      if (template.lines) showLines(content, template.lines(), limit);
      if (template.load) {
        if (clear || !content.hasChildNodes()) content.replaceChildren(node('p', '', uiMessage('Loading…')));
        remote.push({ template, content, limit });
      }
    }
    if (remote.length) {
      try {
        const admitted = ownerOf(await read('/api/auth/status', signal));
        if (signal.aborted) return;
        if (admitted !== current) {
          adopt(null);
          return;
        }
        const results = await Promise.allSettled(remote.map(({ template }) => template.load(signal)));
        if (signal.aborted) return;
        const confirmed = ownerOf(await read('/api/auth/status', signal));
        if (signal.aborted) return;
        if (confirmed !== current) {
          adopt(null);
          return;
        }
        for (const [index, result] of results.entries()) {
          const { content, limit } = remote[index];
          if (result.status === 'fulfilled') showLines(content, result.value, limit);
          else content.replaceChildren(node('p', '', uiMessage('Source unavailable')));
        }
      } catch {
        if (signal.aborted) return;
        for (const { content } of remote) content.replaceChildren(node('p', '', uiMessage('Source unavailable')));
      }
    }
    if (cards.size && !signal.aborted) timer = setTimeout(refresh, refreshInterval);
  }

  function save() {
    saveFailed = !Storage.setJSON(keyPrefix + encodeURIComponent(owner), placements);
    if (saveFailed && !manager.open) window.uiModule?.showToast?.(uiMessage('Widget changes could not be saved.'));
  }

  function makeMovable(widget, grip, entry) {
    let drag;
    const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const raise = () => {
      if (raised) raised.removeAttribute('data-raised');
      raised = widget;
      widget.dataset.raised = '';
      updateLayers();
    };
    const remember = ({ x, y, spanX, spanY }, area) => {
      entry.x = spanX ? (x - area.left) / spanX : (entry.x ?? 0);
      entry.y = spanY ? (y - area.top) / spanY : (entry.y ?? 0);
      save();
    };
    widget.addEventListener('pointerdown', raise);
    widget.addEventListener('focusin', raise);
    grip.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary) return;
      const rect = widget.getBoundingClientRect();
      drag = { id: event.pointerId, dx: event.clientX - rect.left, dy: event.clientY - rect.top, moved: false };
      grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      place(widget, bounds(), event.clientX - drag.dx, event.clientY - drag.dy);
      drag.moved = true;
    });
    grip.addEventListener('pointerup', event => {
      if (drag?.id !== event.pointerId) return;
      if (drag.moved) {
        const area = bounds();
        remember(place(widget, area, event.clientX - drag.dx, event.clientY - drag.dy), area);
      }
      drag = undefined;
    });
    const cancel = event => {
      if (drag?.id !== event.pointerId) return;
      drag = undefined;
      layout();
    };
    grip.addEventListener('pointercancel', cancel);
    grip.addEventListener('lostpointercapture', cancel);
    grip.addEventListener('keydown', event => {
      const direction = directions[event.key];
      if (!direction) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = widget.getBoundingClientRect();
      const area = bounds();
      const step = event.shiftKey ? 4 : 20;
      remember(place(widget, area, rect.left + direction[0] * step, rect.top + direction[1] * step), area);
    });
    return () => Boolean(drag);
  }

  function card(entry) {
    const template = templates[entry.id];
    const widget = node('article', 'desktop-widget');
    widget.dataset.widget = entry.id;
    widget.dataset.large = String(entry.large);
    const label = uiMessage(template.label);
    widget.setAttribute('aria-label', label);
    const header = node('div', 'desktop-widget-header');
    const grip = node('button', 'desktop-widget-grip', label);
    grip.type = 'button';
    grip.title = uiMessage('Drag or use arrow keys to move this widget');
    grip.setAttribute('aria-label', uiMessage('Move {0}', label));
    grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight');
    const content = node('div', 'desktop-widget-content');
    header.append(grip);
    if (template.open) {
      const launch = button('Open', template.open);
      launch.setAttribute('aria-label', uiMessage('Open {0}', label));
      header.append(launch);
    }
    if (entry.id === 'shortcuts') {
      for (const [name, open] of [['Files', openFiles], ['Calendar', openCalendar], ['Notes', openNotes], ['Tasks', openTasks], ['Usage', openUsage]]) {
        content.append(button(name, open));
      }
    }
    widget.append(header, content);
    const dragging = makeMovable(widget, grip, entry);
    return { entry, widget, content, dragging };
  }

  function renderCards() {
    stop();
    raised = undefined;
    cards = new Map(placements.map(entry => [entry.id, card(entry)]));
    display.replaceChildren(...Array.from(cards.values(), ({ widget }) => widget));
    layout();
    void refresh();
  }

  function renderManager(focus) {
    const header = node('header', 'desktop-widgets-manager-header');
    const heading = node('h2', '', uiMessage('Manage widgets'));
    heading.id = 'desktop-widgets-title';
    header.append(heading, button('Close', () => manager.close(), 'close'));
    const gallery = node('div', 'desktop-widgets-gallery');
    manager.replaceChildren(header, gallery);

    function change(action, nextFocus) {
      action();
      save();
      renderCards();
      renderManager(nextFocus);
    }

    for (const [id, template] of Object.entries(templates)) {
      const item = node('article', 'desktop-widgets-preview');
      const label = uiMessage(template.label);
      const description = node('p', '', uiMessage(template.preview));
      const controls = node('div', 'desktop-widget-tools');
      item.append(node('h3', '', label), description, controls);
      gallery.append(item);
      const index = placements.findIndex(entry => entry.id === id);
      if (index === -1) {
        const pin = button('Pin', () => change(() => placements.push({ id, large: false }), id + '-remove'), id + '-pin');
        pin.setAttribute('aria-label', uiMessage('Pin {0}', label));
        controls.append(pin);
        continue;
      }
      const entry = placements[index];
      const resize = button(entry.large ? 'Smaller' : 'Larger', () => change(() => { entry.large = !entry.large; }, id + '-resize'), id + '-resize');
      const reset = button('Reset position', () => change(() => {
        delete entry.x;
        delete entry.y;
      }, id + '-resize'), id + '-reset');
      reset.disabled = entry.x === undefined;
      const remove = button('Remove', () => change(() => placements.splice(index, 1), id + '-pin'), id + '-remove');
      remove.setAttribute('aria-label', uiMessage('Remove {0}', label));
      controls.append(resize, reset, remove);
    }

    if (placements.length) {
      const footer = node('footer', 'desktop-widget-tools');
      if (resetPending) {
        footer.append(
          node('span', '', uiMessage('Remove all pinned widgets?')),
          button('Cancel', () => { resetPending = false; renderManager('reset'); }, 'cancel'),
          button('Remove all', () => {
            resetPending = false;
            change(() => { placements = []; }, 'close');
          }),
        );
      } else {
        footer.append(button('Reset', () => { resetPending = true; renderManager('cancel'); }, 'reset'));
      }
      manager.append(footer);
    }
    if (saveFailed) {
      const status = node('p', '', uiMessage('Widget changes could not be saved.'));
      status.setAttribute('role', 'status');
      manager.append(status);
    }
    if (focus) manager.querySelector('[data-control="' + focus + '"]')?.focus();
  }

  openManager = opener => {
    if (!owner || manager.open) return;
    managerOpener = opener;
    resetPending = false;
    stop();
    renderManager();
    manager.showModal();
  };
  manager.addEventListener('close', () => {
    const opener = managerOpener;
    managerOpener = undefined;
    if (opener?.isConnected) opener.focus();
    void refresh(true);
  });

  function adopt(context, force = false) {
    const next = ownerOf(context);
    if (next === owner && !force) return;
    if (next !== owner && manager.open) {
      managerOpener = undefined;
      manager.close();
      manager.replaceChildren();
    }
    owner = next;
    saveFailed = false;
    placements = next ? sanitizePlacements(Storage.getJSON(keyPrefix + encodeURIComponent(next), [])) : [];
    renderCards();
    if (manager.open) renderManager('close');
  }

  const onAuthChange = event => {
    receivedAuthEvent = true;
    adopt(event.detail);
  };
  document.addEventListener('openclank:auth-context-changed', onAuthChange);
  window.addEventListener('openclank:auth-context-changed', onAuthChange);
  document.addEventListener('click', event => {
    if (event.target.closest?.('#settings-logout-btn')) {
      receivedAuthEvent = true;
      adopt(null);
    }
  }, { capture: true });
  window.addEventListener('storage', event => {
    if (event.key === 'openclank-auth-owner' || event.key === null) {
      if (event.newValue !== owner) adopt(null);
    } else if (owner && event.key === keyPrefix + encodeURIComponent(owner)) {
      adopt({ accountId: owner }, true);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else void refresh(true);
  });
  document.addEventListener('odysseus:session-selected', () => {
    if (cards.has('workers')) void refresh(true);
  });
  for (const event of ['openclank:file-policy-changed', 'openclank:account-privileges-changed']) {
    document.addEventListener(event, () => { if (cards.size) void refresh(true); });
  }
  window.addEventListener('focus', () => { if (cards.size) void refresh(true); });
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', event => { if (event.persisted) void refresh(true); });
  const resize = () => {
    const wasHidden = display.hidden;
    layout();
    if (wasHidden && !display.hidden) void refresh();
  };
  window.addEventListener('resize', resize);
  for (const event of ['opened', 'closed', 'minimized', 'restored', 'focused']) {
    window.addEventListener('odysseus:modal-' + event, updateLayers);
  }
  window.visualViewport?.addEventListener('resize', resize);
  window.visualViewport?.addEventListener('scroll', resize);
  new ResizeObserver(resize).observe(document.documentElement);
  stylesheet.addEventListener('load', resize, { once: true });
  window.__odysseusAuthContextPromise?.then(context => { if (!receivedAuthEvent) adopt(context); });
}
