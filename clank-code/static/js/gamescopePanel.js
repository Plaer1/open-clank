import { watchControlStop } from './chatRenderer.js';

export function mountGamescopePanel(parent, fetchHost) {
  const panel = document.createElement('section');
  const controls = document.createElement('div');
  controls.className = 'settings-row';
  const heading = document.createElement('h3');
  heading.textContent = 'Isolated app for the current chat';
  const help = document.createElement('p');
  help.className = 'admin-toggle-sub';
  help.textContent = 'Review and send each preview action yourself. Capture and input stay in the Gamescope session. The app runs with your host account permissions.';
  const apps = document.createElement('select');
  apps.className = 'settings-select';
  apps.setAttribute('aria-label', 'Isolated app');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const image = document.createElement('img');
  image.alt = 'Isolated app preview';
  image.style.maxWidth = '100%';
  image.hidden = true;
  const text = document.createElement('input');
  text.type = 'text';
  text.maxLength = 128;
  text.pattern = '[a-z0-9 ]{1,128}';
  text.setAttribute('aria-label', 'Lowercase letters, digits, and spaces to type');
  const confirmation = document.createElement('div');
  confirmation.hidden = true;
  const detail = document.createElement('p');
  const chat = () => window.sessionModule?.getCurrentSessionId?.() || '';
  let scope, frame, pending, busy = false, sequence = 0;

  function button(label, run) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'admin-btn-sm';
    element.textContent = label;
    element.addEventListener('click', run);
    return element;
  }

  function sameScope(pinned) {
    return scope === pinned && pinned.chat === chat()
      && pinned.account === document.body.dataset.accountId && window._isAdmin;
  }

  function resetPreview() {
    frame = pending = null;
    image.removeAttribute('src');
    image.hidden = true;
    confirmation.hidden = true;
    text.value = '';
  }

  function showActive(value) {
    apps.hidden = launch.hidden = value || !apps.options.length;
    capture.hidden = stop.hidden = text.hidden = review.hidden = !value;
    if (!value) resetPreview();
  }

  async function run(operation, apply) {
    const pinned = scope;
    if ((busy && operation?.op !== 'close') || !pinned || !sameScope(pinned)) return;
    const request = ++sequence;
    busy = true;
    try {
      const endpoint = '/api/desktop-control/gamescope';
      const response = await fetchHost(operation ? endpoint : `${endpoint}?session_id=${encodeURIComponent(pinned.chat)}`,
        operation ? { method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_id: pinned.chat, ...operation }),
        } : { credentials: 'same-origin', cache: 'no-store' });
      const result = await response.json();
      if (request !== sequence || !sameScope(pinned)) return;
      if (!response.ok) throw new Error(typeof result?.detail === 'string' ? result.detail : 'The isolated app request failed.');
      apply(result);
    } catch (error) {
      if (request === sequence && sameScope(pinned)) status.textContent = error.message;
    } finally {
      if (request === sequence) busy = false;
    }
  }

  function loadApps() {
    if (busy) return;
    resetPreview();
    apps.replaceChildren();
    showActive(false);
    scope = { chat: chat(), account: document.body.dataset.accountId };
    if (!scope.chat) {
      status.textContent = 'Select a chat to use an isolated app.';
      return;
    }
    status.textContent = 'Checking available apps…';
    void run(null, value => {
      for (const app of value.apps) apps.add(new Option(app.name, app.id));
      showActive(value.active);
      status.textContent = value.active ? 'Isolated app open.' : apps.options.length
        ? 'Choose an app to open in a disposable session.' : 'No isolated apps available.';
    });
  }

  function refresh() {
    void run({ op: 'capture' }, value => {
      resetPreview();
      frame = value;
      image.width = value.width;
      image.height = value.height;
      image.style.height = 'auto';
      image.src = `data:image/png;base64,${value.image}`;
      image.hidden = false;
      status.textContent = 'Preview captured. Select a point to review a click, or enter text below.';
    });
  }

  function prepare(action) {
    if (!frame) {
      status.textContent = 'Capture the isolated app before requesting input.';
      return;
    }
    void run({ op: 'prepare', frame: frame.frame, action }, value => {
      pending = value.approval;
      detail.textContent = action.kind === 'click'
        ? `Click at (${action.x}, ${action.y}) in the isolated app?`
        : `Type “${action.text}” in the isolated app?`;
      confirmation.hidden = false;
    });
  }

  const discover = button('Find apps', loadApps);
  const launch = button('Launch', () => {
    stop.hidden = false;
    watchControlStop();
    void run({ op: 'launch', app: apps.value }, value => {
      showActive(value.active);
      status.textContent = 'Isolated app open.';
    });
  });
  const capture = button('Capture preview', refresh);
  const stop = button('Stop isolated app', () => {
    void run({ op: 'close' }, () => {
      showActive(false);
      status.textContent = 'Isolated app stopped.';
    });
  });
  const review = button('Review typing', () => {
    if (!text.value || !text.checkValidity()) {
      status.textContent = 'Enter lowercase letters, digits, or spaces.';
      return;
    }
    prepare({ kind: 'type', text: text.value });
  });
  const confirm = button('Allow once', () => {
    if (!pending) return;
    void run({ op: 'approve', approval: pending }, value => {
      resetPreview();
      status.textContent = value.outcome === 'sent' ? 'Input sent. Capture again to check the app.' : 'Input outcome unavailable.';
    });
  });
  const cancel = button('Reject', () => {
    if (!pending) return;
    void run({ op: 'reject', approval: pending }, () => {
      pending = null;
      confirmation.hidden = true;
      status.textContent = 'Input rejected.';
    });
  });
  confirmation.append(detail, confirm, cancel);
  image.addEventListener('click', event => {
    if (!frame) return;
    const rect = image.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    prepare({
      kind: 'click',
      x: Math.floor((event.clientX - rect.x) * frame.width / rect.width),
      y: Math.floor((event.clientY - rect.y) * frame.height / rect.height),
    });
  });
  controls.append(discover, apps, launch, capture, stop);
  panel.append(heading, help, controls, status, image, text, review, confirmation);
  parent.append(panel);
  showActive(false);
  function clear() {
    sequence++;
    busy = false;
    scope = null;
    apps.replaceChildren();
    showActive(false);
    status.textContent = '';
  }
  document.addEventListener('openclank:auth-context-changed', clear);
  document.addEventListener('odysseus:session-selected', clear);
  document.addEventListener('openclank:desktop-control-stopped', clear);
  for (const id of ['set-desktopCaptureToggle', 'set-desktopControlToggle']) {
    document.getElementById(id)?.addEventListener('change', clear);
  }
}
