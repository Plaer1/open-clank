import { uiMessage as t } from './util/uiMessage.js';
import './deviceControllers.js';

export const trusted = window.top === window && location.protocol === 'https:' &&
  location.hostname.length <= 253 &&
  /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*openclank\.dev$/.test(location.origin);
export const localDesktop = window.top === window && ['http:', 'https:'].includes(location.protocol) &&
  ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const devices = '/api/devices/';
const target = '/api/browser-control/connection/device';
const byId = id => document.getElementById(id);
let panel, picker, pairing, readback, selected;
let session = '';
let generation = 0;
const client = trusted || localDesktop ? crypto.randomUUID().replaceAll('-', '') : '';
const currentSession = () => window.sessionModule?.getCurrentSessionId() || '';
export { node, button, request, details, value, modal };

function node(tag, text = '', className = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = className;
  return el;
}

function value(text) {
  const el = node('bdi', text);
  el.dataset.userContent = '';
  return el;
}

function button(label, action) {
  const el = node('button', label, 'admin-btn-sm');
  el.type = 'button';
  el.addEventListener('click', action);
  return el;
}

function details(entries) {
  const list = node('dl');
  for (const [label, data] of entries) {
    const item = node('dd');
    item.append(value(data));
    list.append(node('dt', label), item);
  }
  return list;
}

function modal(title, cancel) {
  const box = node('dialog', '', 'device-dialog');
  const heading = node('h2', title);
  const content = node('div');
  const status = node('p');
  status.setAttribute('role', 'status');
  const actions = node('div', '', 'device-actions');
  const lifetime = new AbortController();
  const close = () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    box.close();
    box.remove();
  };
  const dismiss = () => { close(); cancel?.(); };
  const exit = button(cancel ? t('Cancel') : t('Close'), dismiss);
  box.setAttribute('aria-label', title);
  box.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
  box.addEventListener('close', () => { if (!lifetime.signal.aborted) dismiss(); });
  actions.append(exit);
  box.append(heading, content, status, actions);
  document.body.append(box);
  box.showModal();
  return { box, content, status, actions, exit, close, dismiss, signal: lifetime.signal };
}

async function request(path, payload, signal) {
  const timeout = AbortSignal.timeout(30000);
  let response;
  try {
    response = await fetch(path, {
      method: payload ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
      redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      headers: payload ? {'Content-Type':'application/json'} : undefined,
      body: payload ? JSON.stringify(payload) : undefined,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(timeout.aborted ? t('The device request timed out. Refresh to check its status.') :
      t('Could not reach Open Clank. Check your connection.'));
  }
  const data = await response.json().catch(() => null);
  signal?.throwIfAborted();
  if (!response.ok) {
    throw new Error(data?.detail?.message || (typeof data?.detail === 'string' && data.detail) ||
      t('Device request failed ({0}).', response.status));
  }
  if (!data || typeof data !== 'object') throw new Error(t('Open Clank returned an invalid device response.'));
  return data;
}

const identity = device => [device.name, device.platform, device.binding.slice(-8)].filter(Boolean).join(' · ');
const availability = device => device.online ? t('Online') : device.asleep ? t('Asleep') : t('Offline');
function grant(device, alarms) {
  if (alarms && !['android','android-companion'].includes(device.platform)) return t('Unsupported');
  if (!(alarms ? device.alarms : device.browser)) return t('Disabled');
  if (!device.lastSeen) return t('Unknown');
  return supports(device, alarms) ? t('Allowed') : t('Unsupported');
}

function supports(device, alarms) {
  return device.capabilities.some(method => alarms ? method.startsWith('alarms.') :
    /^(tabs|page|downloads)\./.test(method));
}

export function hasPhoneFiles(device) {
  return (device.platform === 'android-companion' || (device.platform === 'android' && device.browser))
    && device.capabilities.includes('files.list');
}

async function showPairingQR(canvas, code) {
  if (!trusted || !/^[A-HJ-NP-Z2-9]{10}$/.test(code)) return;
  try {
    await import('../lib/qrcode.min.js');
    if (!canvas.isConnected) return;
    await globalThis.QRCode.toCanvas(canvas, ['openclank-pair-v1', location.origin, code].join('\n'),
      { margin: 4, width: 260, errorCorrectionLevel: 'M' });
    canvas.hidden = false;
  } catch {
    canvas.replaceWith(node('p', t('QR unavailable. Enter the site and code manually.')));
  }
}

function viewScreen(device) {
  const dialog = modal(t('Phone screen'));
  const { signal, status, content } = dialog;
  const image = node('img');
  image.alt = t('Live phone screen');
  image.style.cssText = 'display:block;max-width:100%;max-height:65vh;margin:auto';
  content.append(image);
  let url, timer;
  function clear() {
    image.removeAttribute('src');
    if (url) URL.revokeObjectURL(url);
    url = null;
  }
  panel.signal.addEventListener('abort', dialog.close, {signal});
  signal.addEventListener('abort', () => { clearTimeout(timer); clear(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); }, {signal});
  async function next() {
    if (signal.aborted) return;
    if (document.hidden) { timer = setTimeout(next, 1000); return; }
    try {
      const response = await fetch(devices + encodeURIComponent(device.binding) + '/screen', {
        credentials:'same-origin', cache:'no-store', redirect:'error',
        signal:AbortSignal.any([signal, AbortSignal.timeout(5000)])
      });
      if (response.status === 204) {
        clear();
        status.textContent = t('Tap Share screen in Companion on the phone to start.');
      } else {
        if (!response.ok || response.headers.get('Content-Type') !== 'image/jpeg') throw Error();
        const blob = await response.blob();
        if (signal.aborted) return;
        if (!document.hidden) {
          const previous = url;
          image.src = url = URL.createObjectURL(blob);
          if (previous) URL.revokeObjectURL(previous);
          status.textContent = t('Live · View only · Stop sharing on the phone');
        }
      }
      timer = setTimeout(next, url ? 950 : 2000);
    } catch {
      clear();
      if (!signal.aborted) status.textContent = t('Screen unavailable. Check the connection and reopen the viewer.');
    }
  }
  void next();
}

export async function phoneExplanation(ticket, send, question = false) {
  if (!trusted) return;
  const dialog = modal(question ? t('Ask Clank') : t('Explain this'));
  const {signal, status, content, actions} = dialog;
  document.addEventListener('openclank:auth-context-changed', dialog.close, {signal});
  status.textContent = t('Reading text on your Open Clank host…');
  try {
    const {text} = await request(devices + 'explain', {ticket}, signal);
    const field = node('textarea');
    field.rows = 9;
    field.style.width = '100%';
    field.maxLength = 2000;
    field.value = text.slice(0,2000);
    field.setAttribute('aria-label', question ? t('Question') : t('Recognized text'));
    content.append(field);
    status.textContent = question ? t('Review your question. You can edit it again before sending.') : text.length > 2000 ? t('First 2,000 characters shown. Review before sending.') :
      t('Only this text will be sent to a new Buddy chat.');
    const submit = button(question ? t('Open chat draft') : t('Explain in new chat'), async () => {
      const selection = field.value.trim();
      if (!selection || submit.disabled) return;
      submit.disabled = true;
      try {
        if (!await send(selection, dialog.close) && !signal.aborted) {
          status.textContent = question ? t('Could not open the draft. Finish your current chat first.') : t('Send was not confirmed. Check the chat and selected model before retrying.');
        }
      } catch {
        status.textContent = t('Could not start Buddy chat. Check the selected model and try again.');
      } finally {
        submit.disabled = false;
      }
    });
    actions.prepend(submit);
  } catch (error) {
    if (!signal.aborted) status.textContent = error.message;
  }
}

const companionActions = {
  'phone.status':'Battery', 'settings.open':'Settings', 'timer.open':'Timers',
  'terminal.open':'Termux', 'linux.open':'Linux Terminal', 'phone.diagnostics':'Diagnostics',
};

function companionPermissions(device, includeFiles = false) {
  const labels = includeFiles ? {...companionActions, 'files.list':'Read folder', 'files.write':'Add files'} : companionActions;
  const enabled = Object.entries(labels).filter(([method]) => device.capabilities.includes(method)).map(([,label]) => t(label));
  if (!includeFiles && device.alarms && supports(device, true)) enabled.push(t('Companion alarms'));
  return enabled.join(', ');
}

// Read existing host timestamps only. The phone already sends signed event waits.
// Keep controls, open details, focus and pending operations intact during refresh.
function watchPresence(container, signal, updates) {
  if (!updates.size) return;
  let timer, loading = false;
  async function refresh() {
    if (signal.aborted || loading) return;
    clearTimeout(timer);
    if (!document.hidden && container.getClientRects().length) {
      loading = true;
      try {
        const inventory = await request(devices + 'list', {}, signal);
        const rows = new Map(inventory.devices.map(device => [device.binding, device]));
        for (const [id, update] of updates) update(rows.get(id));
      } catch {
        if (!signal.aborted) for (const update of updates.values()) update(null);
      } finally {
        loading = false;
      }
    }
    if (!signal.aborted && !document.hidden) timer = setTimeout(refresh, 30000);
  }
  timer = setTimeout(refresh, 15000);
  document.addEventListener('visibilitychange', refresh, {signal});
  signal.addEventListener('abort', () => clearTimeout(timer), {once:true});
}

function card(device, updates) {
  const article = node('article');
  if (device.platform !== 'android-companion') article.dataset.deviceBinding = device.binding;
  const header = node('header');
  const title = node('h3');
  title.append(value(identity(device)));
  const state = node('span', availability(device), device.online ? 'device-online' : '');
  header.append(title, state);
  const seen = device.lastSeen ? new Date(device.lastSeen).toLocaleString(window.openClankI18n?.locale) : t('Never');
  article.append(header, details([
    [t('Account'), device.account], [t('Controller'), device.controller],
    [t('Last contact'), seen],
    ...(device.platform === 'android-companion' ? [
      [t('Phone permissions'), companionPermissions(device, true) || t('None')],
      [t('Companion alarms'), grant(device,true)]
    ] : [[t('Browser access'), grant(device,false)], [t('Android alarms'), grant(device,true)]]),
  ]));
  if (device.platform === 'android-companion') {
    article.append(node('p', t('Enable actions in Companion → Phone permissions. In a saved chat, open + → Choose a device → Use device.')));
    article.append(button(t('View screen'), () => viewScreen(device)));
  }
  const contact = article.querySelectorAll('dd bdi')[2];
  updates.set(device.binding, current => {
    state.textContent = current === null ? t('Unknown') : current ? availability(current) : t('Offline');
    state.classList.toggle('device-online', !!current?.online);
    if (current?.lastSeen) contact.textContent = new Date(current.lastSeen).toLocaleString(window.openClankI18n?.locale);
  });
  const more = node('details');
  more.append(node('summary', t('Supported actions')), value(device.capabilities.join(', ') || t('Unknown')),
    details([[t('Key fingerprint'), device.fingerprint]]));
  article.append(more, button(t('Revoke access'), async event => {
    const revoke = event.currentTarget;
    if (!window.confirm(t('Revoke access for {0}?', identity(device)))) return;
    const signal = panel.signal;
    revoke.disabled = true;
    try {
      await request(devices + 'revoke', { binding:device.binding }, signal);
      if (selected?.binding === device.binding) applyTarget({ ...selected, stale:true });
      picker?.close();
      showDevices();
    } catch (error) {
      if (signal.aborted) return;
      revoke.disabled = false;
      byId('device-status').textContent = error.message;
    }
  }));
  if (hasPhoneFiles(device)) {
    article.append(button(t('Phone files'), async () => (await import('./phoneFiles.js')).phoneFiles(device)));
  }
  return article;
}

export function hideDevices() {
  if (!panel) return;
  panel?.abort();
  panel = null;
  pairing?.dismiss();
  byId('device-list')?.replaceChildren();
}

export async function showDevices(message = '') {
  hideDevices();
  const status = byId('device-status');
  const pair = byId('device-pair');
  const refresh = byId('device-refresh');
  pair.disabled = refresh.disabled = !trusted;
  if (!trusted) {
    status.textContent = t('Pairing requires openclank.dev or one of its subdomains over HTTPS.');
    return;
  }
  panel = new AbortController();
  const { signal } = panel;
  pair.onclick = startPairing;
  refresh.onclick = () => showDevices();
  status.textContent = t('Checking devices…');
  try {
    const { devices:rows } = await request(devices + 'list', {}, signal);
    const list = byId('device-list');
    const updates = new Map();
    list.replaceChildren(...rows.map(device => card(device, updates)));
    watchPresence(list, signal, updates);
    status.textContent = [message, rows.length ? t('Change permissions on the paired device.') : t('No paired devices.')].join(' ').trim();
    status.append(' · ', value(location.origin));
    document.dispatchEvent(new CustomEvent('openclank:devices-rendered', { detail:{ list } }));
  } catch (error) {
    if (!signal.aborted) status.textContent = error.message;
  }
}

function startPairing() {
  if (!trusted || !panel || pairing) return;
  let id, timer, expiry, state;
  const owner = panel;
  const dialog = modal(t('Pair a device'), () => {
    if (id) void request(devices + 'pair/cancel', {id}).catch(error => {
      if (panel === owner) byId('device-status').textContent = error.message;
    });
  });
  pairing = dialog;
  const { content, status, signal, actions } = dialog;
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    clearTimeout(expiry);
    content.replaceChildren();
    pairing = null;
  });
  status.textContent = t('Connecting…');
  async function step(action, payload) {
    clearTimeout(timer);
    try {
      const result = await request(devices + 'pair/' + action, payload, signal);
      if (result.controller !== location.origin) throw new Error(t('Open Clank returned an invalid device response.'));
      if (result.state === 'paired') {
        dialog.close();
        void showDevices(t('Device paired.'));
        return;
      }
      if (!['waiting','claimed','approved'].includes(result.state) || result.expires <= Date.now()) {
        throw new Error(t('Pairing expired. Start again.'));
      }
      if (!id) {
        id = result.id;
        expiry = setTimeout(() => {
          dialog.close();
          byId('device-status').textContent = t('Pairing expired. Start again.');
        }, result.expires - Date.now());
      }
      if (state !== result.state) {
        state = result.state;
        content.replaceChildren(details([
          [t('Account'), result.account], [t('Controller'), result.controller],
          [t('Expires'), new Date(result.expires).toLocaleTimeString(window.openClankI18n?.locale)],
        ]), node('p', t('Open Clank Companion starts with phone actions off. Pairing Gribble allows browser access, including signed-in pages. Approve alarms separately on the phone.')));
        if (state === 'waiting') {
          const qr = node('canvas');
          qr.hidden = true;
          qr.style.cssText = 'max-width:100%;height:auto;align-self:center';
          qr.setAttribute('role', 'img');
          qr.setAttribute('aria-label', t('Scan with Open Clank Companion'));
          content.append(node('p', t('Scan with Open Clank Companion, or enter the site and code manually in Companion or Gribble.')), qr, node('code', result.code));
          void showPairingQR(qr, result.code);
        } else if (state === 'claimed') {
          content.append(details([[t('Device label'), [result.name, result.platform].join(' · ')],
            [t('Key fingerprint'), result.fingerprint]]), node('code', result.challenge));
          status.textContent = t('Confirm only if the code matches on both screens.');
          const confirm = button(t('Confirm pairing'), () => {
            confirm.disabled = true;
            void step('confirm', {id, challenge:result.challenge});
          });
          actions.prepend(confirm);
          confirm.focus();
          return;
        } else {
          actions.replaceChildren(dialog.exit);
          status.textContent = t('Waiting for confirmation on the device…');
        }
        if (state === 'waiting') status.textContent = '';
      }
      timer = setTimeout(() => step('status', {id}), 1800);
    } catch (error) {
      if (!signal.aborted) {
        status.textContent = error.message;
        if (action === 'confirm') actions.querySelector('button:disabled')?.removeAttribute('disabled');
      }
    }
  }
  void step('start', {});
}

function tabLabel(tab) {
  if (tab.stale) return t('Device access changed. Choose a device again.');
  if (tab.platform === 'android-companion') return t('Phone selected for this chat');
  if (!tab.tab) return t('No tab selected');
  let host = '';
  try { host = new URL(tab.url).host; } catch { /* Some tabs have no URL. */ }
  return [host, tab.title !== host ? tab.title : '', tab.tab.slice(-6)].filter(Boolean).join(' · ');
}

function applyTarget(device) {
  selected = device;
  const indicator = byId('device-target-current');
  indicator.hidden = !device;
  indicator.replaceChildren();
  if (device) indicator.append(value(identity(device)), ' · ', value(tabLabel(device)));
  document.dispatchEvent(new CustomEvent('openclank:device-target', { detail:{ session, active:!!device } }));
}

async function syncTarget(force = false) {
  const next = currentSession();
  if (!force && session === next) return;
  const changed = session !== next;
  session = next;
  readback?.abort();
  if (changed) {
    picker?.close();
    applyTarget(null);
  }
  if (!session || window.sessionModule?.isCurrentSessionIncognito?.()) return;
  readback = new AbortController();
  const {signal} = readback;
  try {
    const data = await request(target + '?session_id=' + encodeURIComponent(session), null, signal);
    applyTarget(data.device);
  } catch {
    if (signal.aborted || !selected) return;
    byId('device-target-current').textContent = t('Could not verify the selected device. Refresh before continuing.');
  }
}

function chooseDevice() {
  if ((!trusted && !localDesktop) || picker) return;
  const dialog = modal(t('Choose a device'));
  picker = dialog;
  const { signal, status, content, actions, box } = dialog;
  signal.addEventListener('abort', () => { picker = null; });
  box.addEventListener('close', () => {
    if (session && currentSession() === session) void syncTarget(true);
  });
  if (trusted) actions.prepend(button(t('Manage devices'), async () => {
    dialog.close();
    const settings = await import('./settings.js');
    settings.open('devices');
  }));
  const sid = currentSession();
  if (!sid || window.sessionModule?.isCurrentSessionIncognito?.()) {
    status.textContent = t('Open a saved chat to choose a device.');
    return;
  }
  const bindingInfo = binding => ({
    session_id:sid, client_id:client, client_generation:++generation, binding,
  });
  const live = () => !signal.aborted && currentSession() === sid;
  const clear = button(t('Stop using this device'), () => select(null));
  clear.hidden = true;
  content.before(clear);

  async function run(operation) {
    if (!live()) return;
    const controls = [...box.querySelectorAll('button:enabled')].filter(el => el !== dialog.exit);
    controls.forEach(el => { el.disabled = true; });
    status.textContent = t('Connecting…');
    try {
      await operation();
    } catch (error) {
      if (live()) status.textContent = error.message;
    } finally {
      controls.forEach(el => { el.disabled = false; });
    }
  }

  function select(binding, tab) {
    return run(async () => {
      const data = await request(target, { ...bindingInfo(binding), tab }, signal);
      if (!live()) return;
      readback?.abort();
      applyTarget(data.device);
      dialog.close();
    });
  }

  const updates = new Map();
  function deviceRow(device) {
    const row = node('article');
    const label = node('h3');
    label.append(value(identity(device)));
    const choices = node('div', '', 'device-actions');
    const use = button(t('Use device'), () => select(device.binding));
    const tabs = node('div', '', 'device-tabs');
    const companion = device.platform === 'android-companion';
    const enabled = companion ? companionPermissions(device) : '';
    use.disabled = companion ? !enabled :
      !(device.browser && supports(device, false)) && !(device.platform === 'android' && device.alarms && supports(device, true));
    choices.append(use);
    if (device.browser && device.capabilities.includes('tabs.list')) {
      choices.append(button(t('Choose a tab'), () => run(async () => {
        tabs.replaceChildren();
        const result = await request(target + '/tabs', bindingInfo(device.binding), signal);
        if (!live()) return;
        status.textContent = result.tabs.length ? '' : t('No available tabs.');
        for (const tab of result.tabs) {
          const choice = button('', () => select(device.binding, tab.tab));
          choice.append(value(tabLabel(tab)));
          choice.setAttribute('aria-pressed', String(selected?.binding === device.binding && selected.tab === tab.tab));
          tabs.append(choice);
        }
        tabs.firstElementChild?.focus();
      })));
    }
    const presence = node('p', availability(device));
    row.append(label, presence);
    if (companion) {
      const hint = node('p', t('Open Companion on the phone to reconnect.'));
      hint.hidden = !!device.online;
      row.append(hint);
      updates.set(device.binding, current => {
        presence.textContent = current === null ? t('Unknown') : current ? availability(current) : t('Offline');
        hint.hidden = !current || !!current.online;
        if (current === undefined) use.disabled = true;
      });
      row.append(node('p', enabled ? t('Enabled for chat: {0}', enabled) :
        t('Enable actions in Companion → Phone permissions, then reopen this picker.')));
      if (!device.alarms) row.append(node('p', t('For alarms, enable Manage Companion alarms on the phone.')));
    }
    row.append(choices, tabs);
    return row;
  }
  void run(async () => {
    const encoded = encodeURIComponent(sid);
    const data = await request(target + '?session_id=' + encoded, null, signal);
    if (!live()) return;
    readback?.abort();
    applyTarget(data.device);
    clear.hidden = !selected;
    if (selected) {
      content.append(value(identity(selected)), ' · ', value(tabLabel(selected)));
    }
    if (byId('browser-local-connected')?.dataset.session === sid) {
      status.textContent = t('Disconnect the local browser first.');
      return;
    }
    if (localDesktop) {
      status.textContent = t('For phones, open the HTTPS site used for pairing and sign in with the paired account. For local browser control, approve Gribble on this computer.');
      content.append(button('Gribble · MCP', () => select('gribble_local')));
      return;
    }
    const inventory = await request(devices + 'list', {}, signal);
    if (!live()) return;
    status.textContent = inventory.devices.length ? '' :
      t('No confirmed devices here. In Manage devices, pair again if needed and confirm matching numbers on both screens.');
    content.append(...inventory.devices.filter(d => ['android', 'android-companion'].includes(d.platform)).map(deviceRow));
    watchPresence(content, signal, updates);
  });
}

if (trusted || localDesktop) {
  const launcher = byId('overflow-device-btn');
  if (launcher) {
    launcher.hidden = false;
    launcher.addEventListener('click', chooseDevice);
    byId('device-target-current').addEventListener('click', chooseDevice);
    document.addEventListener('openclank:choose-device', chooseDevice);
    document.addEventListener('odysseus:session-selected', () => syncTarget());
    document.addEventListener('openclank:chat-status-scope', () => syncTarget());
    document.addEventListener('openclank:auth-context-changed', event => {
      readback?.abort();
      picker?.close();
      // Never submit a previous account's cancellation under new credentials.
      pairing?.close();
      hideDevices();
      session = '';
      applyTarget(null);
      if (event.detail?.accountId && byId('device-list')?.getClientRects().length) void showDevices();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void syncTarget(true);
    });
    window.addEventListener('pageshow', () => syncTarget(true));
  }
}
