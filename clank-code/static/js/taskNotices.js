import { filesFacadeClient } from './filesFacadeClient.js';
import { uiMessage } from './util/uiMessage.js';

const titleFor = row => row.workspace ? `${row.label} · ${row.workspace}` : row.label;
const timestamp = seconds => new Date(seconds * 1000).toLocaleString();
const notifyLabel = kind => ({
  file: uiMessage('File changed'), web: uiMessage('Web page or feed changed'),
  sensor: uiMessage('Device threshold crossed'),
}[kind] || uiMessage('Watch changed'));
const stateLabel = row => ({
  baseline: uiMessage('Waiting for the first observation'), active: uiMessage('Baseline set'),
  unavailable: uiMessage('Unavailable'), revoked: uiMessage('Access unavailable'), paused: uiMessage('Paused'),
}[row.status] || row.status);

export function mountTaskNotices(container, onPending) {
  const controller = new AbortController();
  const { signal } = controller;
  const account = document.body.dataset.accountId || '';
  const current = () => !signal.aborted && container.isConnected && account === document.body.dataset.accountId;
  const node = (tag, message = '') => {
    const el = document.createElement(tag);
    el.textContent = message;
    return el;
  };
  const status = node('p');
  status.setAttribute('role', 'status');
  const inbox = node('section');
  const watchList = node('section');
  const card = node('div');
  card.className = 'admin-card';
  card.style.overflow = 'auto';
  card.append(node('h2', uiMessage('Notices')),
    node('p', uiMessage('Watches create local notices only. They do not run tasks.')), status);
  container.replaceChildren(card);

  async function request(path = '', method = 'GET', payload) {
    if (!current()) throw new DOMException('Account or panel changed', 'AbortError');
    const response = await fetch('/api/tasks/notices' + path, {
      method, credentials: 'same-origin', cache: 'no-store', signal,
      ...(payload && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
    });
    const data = await response.json();
    if (!current()) throw new DOMException('Account or panel changed', 'AbortError');
    if (!response.ok) throw Error(typeof data.detail === 'string' ? data.detail : uiMessage('Notices are unavailable'));
    return data;
  }
  function run(button, action) {
    button.disabled = true;
    status.textContent = '';
    return Promise.resolve().then(action).catch(error => {
      if (current() && error.name !== 'AbortError') status.textContent = error.message;
    }).finally(() => { button.disabled = false; });
  }
  function action(label, handler) {
    const button = node('button', label);
    button.className = 'memory-toolbar-btn';
    button.type = 'button';
    button.addEventListener('click', () => void run(button, handler));
    return button;
  }
  const reload = action(uiMessage('Refresh notices'), refresh);
  card.append(reload);

  const source = node('select');
  source.setAttribute('aria-label', uiMessage('Watch source'));
  for (const [value, label] of [
    ['file', uiMessage('Workspace file')], ['web', uiMessage('Public HTTPS page or feed')], ['sensor', uiMessage('Device sensor')],
  ]) {
    const option = node('option', label);
    option.value = value;
    source.append(option);
  }
  const editor = node('form');
  const controls = node('div');
  editor.append(source, controls);
  card.append(editor, inbox, watchList);

  function field(label, el) {
    const line = node('label');
    line.style.display = 'block';
    line.append(node('span', label), document.createTextNode(' '), el);
    controls.append(line);
    return el;
  }
  function input(label, type, value) {
    const el = field(label, node('input'));
    el.type = type;
    el.value = value;
    el.required = true;
    el.style.maxWidth = '100%';
    return el;
  }
  function buildEditor(existing = null) {
    source.disabled = Boolean(existing);
    controls.replaceChildren();
    editor.onsubmit = event => event.preventDefault();
    if (source.value === 'file') {
      const workspace = field(uiMessage('Workspace'), node('select'));
      const choose = action(uiMessage('Choose file'), async () => {
        const workspaceId = workspace.value;
        const pinned = () => current() && workspace.isConnected && workspace.value === workspaceId;
        const [root, { createResourcePicker }] = await Promise.all([
          filesFacadeClient.workspaceResource(workspaceId, '', { signal }),
          import('./copal/resourcePicker.js'),
        ]);
        if (!pinned()) return;
        if (!root.resource) throw Error(uiMessage('Workspace is unavailable'));
        const picker = createResourcePicker({
          client: filesFacadeClient, purpose: 'snapshot-file', accountScope: account,
          workspaceScope: workspaceId, generation: root.generation, initialDirectory: root.resource,
          signal, isOriginCurrent: pinned, title: uiMessage('Choose a file to watch'), confirmLabel: uiMessage('Watch file'),
          onSelect: async selection => {
            if (!pinned()) return false;
            await request('', 'POST', { kind: 'file', workspace: workspaceId, resource_ref: selection.ref });
            if (pinned()) void refresh();
            return true;
          },
        });
        await picker.open();
      });
      choose.disabled = true;
      controls.append(choose);
      void filesFacadeClient.workspaces({ signal }).then(data => {
        if (!current() || !workspace.isConnected) return;
        for (const entry of data.entries || []) {
          if (entry.availability !== 'available') continue;
          const option = node('option', entry.workspace.name);
          option.value = entry.workspace.id;
          workspace.append(option);
        }
        choose.disabled = !workspace.options.length;
        if (choose.disabled) controls.append(node('p', uiMessage('No accessible saved workspace')));
      }).catch(error => {
        if (current() && workspace.isConnected && error.name !== 'AbortError') status.textContent = error.message;
      });
      return;
    }
    let payload;
    let sourceReady = true;
    let sensorOptions = null;
    if (source.value === 'web') {
      const url = input(uiMessage('Public HTTPS URL'), 'url', '');
      const hours = input(uiMessage('Check every (hours)'), 'number', '24');
      hours.min = '6';
      hours.max = '168';
      payload = () => ({ kind: 'web', url: url.value.trim(), interval: Number(hours.value) * 3600 });
    } else {
      const sensor = field(uiMessage('Sensor'), node('select'));
      const comparison = field(uiMessage('Comparison'), node('select'));
      for (const [value, label] of [['above', uiMessage('At or above')], ['below', uiMessage('At or below')]]) {
        const option = node('option', label);
        option.value = value;
        comparison.append(option);
      }
      if (existing) comparison.value = existing.comparison;
      const threshold = input(uiMessage('Threshold'), 'number', existing?.threshold ?? '');
      threshold.step = 'any';
      const minutes = input(uiMessage('Cooldown (minutes)'), 'number', existing ? existing.cooldown / 60 : '30');
      minutes.min = '5';
      minutes.max = '1440';
      const updateThreshold = () => {
        const option = sensor.selectedOptions[0];
        threshold.min = option?.dataset.minimum || '';
        threshold.max = option?.dataset.maximum || '';
        threshold.setAttribute('aria-label', `${uiMessage('Threshold')} (${option?.dataset.unit || ''})`);
      };
      sensor.addEventListener('change', updateThreshold);
      sourceReady = false;
      sensorOptions = async submit => {
        try {
          const data = await request('/sensors');
          if (!sensor.isConnected) return;
          for (const sensorInfo of data.sensors || []) {
            if (existing && sensorInfo.source !== existing.source) continue;
            const option = node('option', `${sensorInfo.label} (${sensorInfo.unit})${sensorInfo.available ? '' : ` · ${uiMessage('Unavailable')}`}`);
            option.value = sensorInfo.source;
            option.dataset.minimum = sensorInfo.minimum;
            option.dataset.maximum = sensorInfo.maximum;
            option.dataset.unit = sensorInfo.unit;
            sensor.append(option);
          }
          sensor.disabled = Boolean(existing);
          updateThreshold();
          submit.disabled = !sensor.options.length;
        } catch (error) {
          if (current() && sensor.isConnected && error.name !== 'AbortError') status.textContent = error.message;
        }
      };
      payload = () => ({ kind: 'sensor', source: sensor.value, comparison: comparison.value,
                         threshold: Number(threshold.value), cooldown: Number(minutes.value) * 60 });
    }
    const submit = node('button', existing ? uiMessage('Save rule') : uiMessage('Add watch'));
    submit.type = 'submit';
    submit.className = 'memory-toolbar-btn';
    submit.disabled = !sourceReady;
    controls.append(submit);
    if (existing) controls.append(action(uiMessage('Cancel'), () => buildEditor()));
    if (sensorOptions) void sensorOptions(submit);
    editor.onsubmit = event => {
      event.preventDefault();
      if (submit.disabled) return;
      void run(submit, async () => {
        if (existing) {
          await request(`/${existing.id}/sensor`, 'PUT', payload());
          buildEditor();
        } else {
          await request('', 'POST', payload());
        }
        await refresh();
      });
    };
  }
  source.addEventListener('change', () => buildEditor());
  buildEditor();

  let displayed = 0;
  let rendered = null;
  async function refresh() {
    const ordinal = ++displayed;
    const data = await request();
    if (ordinal !== displayed) return;
    const value = JSON.stringify(data);
    if (value === rendered) return;
    rendered = value;
    const rows = new Map(data.watches.map(row => [row.id, row]));
    onPending(data.notices.length > 0);
    inbox.replaceChildren(node('h3', uiMessage('Unread notices')));
    if (!data.notices.length) inbox.append(node('p', uiMessage('No unread notices')));
    for (const event of data.notices) {
      const row = rows.get(event.watch);
      if (!row) continue;
      const item = node('div');
      const path = `/${row.id}/${event.generation}/${event.sequence}`;
      item.append(node('p', `${notifyLabel(row.kind)} · ${titleFor(row)} · ${timestamp(event.observed)}`),
        action(uiMessage('Mark read'), async () => { await request(path, 'DELETE'); await refresh(); }));
      inbox.append(item);
    }

    watchList.replaceChildren(node('h3', uiMessage('Watches')));
    if (!data.watches.length) watchList.append(node('p', uiMessage('No watches yet')));
    for (const row of data.watches) {
      const item = node('div');
      const title = node('h4', titleFor(row));
      title.style.overflowWrap = 'anywhere';
      const cadence = row.interval < 3600 ? `${row.interval / 60} ${uiMessage('min')}` : `${row.interval / 3600} ${uiMessage('hr')}`;
      const detail = [stateLabel(row), `${uiMessage('Check interval')} ${cadence}`];
      if (row.has_baseline && row.status !== 'active') detail.push(uiMessage('Baseline set'));
      if (row.changed) detail.push(`${uiMessage('Last change')} ${timestamp(row.changed)}`);
      if (row.kind === 'sensor') detail.push(`${row.comparison === 'above' ? '≥' : '≤'} ${row.threshold} ${row.unit}`,
        `${uiMessage('Cooldown')} ${row.cooldown / 60} ${uiMessage('min')}`);
      item.append(title, node('p', detail.join(' · ')));
      if (row.can_open && !['unavailable', 'revoked'].includes(row.status)) {
        item.append(action(uiMessage('Open file'), async () => {
          const { ref } = await request(`/${row.id}/open-file`, 'POST');
          const editor = await import('./codeEditor.js');
          if (current()) await editor.openResource(ref);
        }));
      }
      if (row.kind === 'sensor') item.append(action(uiMessage('Edit rule'), () => {
        source.value = 'sensor';
        buildEditor(row);
        source.scrollIntoView({ block: 'nearest' });
        controls.querySelector('input')?.focus();
      }));
      const resume = row.can_resume;
      for (const [operation, label] of [
        [resume ? 'resume' : 'pause', resume ? uiMessage('Resume') : uiMessage('Pause')],
        ['remove', uiMessage('Remove')],
      ]) {
        item.append(action(label, async () => { await request(`/${row.id}/${operation}`, 'PATCH'); await refresh(); }));
      }
      watchList.append(item);
    }
  }
  void run(reload, refresh);
  const timer = setInterval(() => { if (current() && !reload.disabled) void run(reload, refresh); }, 30000);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  const accountChanged = () => { if (!current()) { controller.abort(); container.replaceChildren(); } };
  document.addEventListener('openclank:auth-user-ready', accountChanged, { signal });
  window.addEventListener('openclank:auth-user-ready', accountChanged, { signal });
  return { dispose: () => controller.abort() };
}
