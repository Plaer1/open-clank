import { uiMessage } from './util/uiMessage.js';

const API = '/api/installer-updates';
const RELEASES = 'https://github.com/Plaer1/open-clank/releases';

function officialRelease(value) {
  return typeof value === 'string' &&
    /^https:\/\/github\.com\/Plaer1\/open-clank\/releases(?:\/tag\/v\d+\.\d+\.\d+-beta\.\d+(?:\.\d+){0,2})?$/.test(value)
    ? value : RELEASES;
}

export function mountInstallerUpdate(container) {
  let requestController;
  let disposed = false;

  function node(tag, copy) {
    const el = document.createElement(tag);
    if (copy) el.textContent = copy;
    return el;
  }

  const content = node('section');
  content.className = 'admin-card';
  const title = node('h3', uiMessage('Installer updates'));
  const status = node('p', uiMessage('Reading installed package…'));
  status.setAttribute('role', 'status');
  const details = node('div');
  const link = node('a', uiMessage('Official GitHub releases'));
  link.href = RELEASES;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';

  const check = node('button', uiMessage('Check for updates'));
  check.type = 'button';
  check.className = 'memory-toolbar-btn';
  check.disabled = true;
  const cancel = node('button', uiMessage('Cancel check'));
  cancel.type = 'button';
  cancel.className = 'memory-toolbar-btn';
  cancel.hidden = true;

  const editionLabel = node('label', uiMessage('Installed installer edition'));
  editionLabel.hidden = true;
  const edition = node('select');
  for (const [value, copy] of [
    ['', uiMessage('Choose the edition used to install Open Clank')],
    ['no-emoji', uiMessage('Without offline emoji artwork')],
    ['with-emoji', uiMessage('With offline emoji artwork')],
  ]) {
    const option = node('option', copy);
    option.value = value;
    edition.append(option);
  }
  editionLabel.append(edition);
  content.append(title, status, editionLabel, check, cancel, details, link);
  container.append(content);
  const current = () => !disposed && content.isConnected;

  async function request(path, controller, payload) {
    const reply = await fetch(API + path, {
      credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      ...(payload && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
    });
    if (!reply.ok) throw Error(uiMessage('Installer update information is unavailable.'));
    return reply.json();
  }

  let installation;
  requestController = new AbortController();
  void request('', requestController).then(data => {
    if (!current()) return;
    if (data.status !== 'ready') {
      status.textContent = uiMessage('In-app discovery is available for installed Windows 11 x64 Beta packages.');
      return;
    }
    installation = data;
    status.textContent = `${uiMessage('Installed version')} ${data.version} · Beta ${data.beta}`;
    editionLabel.hidden = Boolean(data.edition);
    check.disabled = !data.edition;
  }).catch(error => {
    if (current() && error.name !== 'AbortError') status.textContent = error.message;
  });

  edition.addEventListener('change', () => {
    details.replaceChildren();
    link.href = RELEASES;
    check.disabled = !edition.value;
  });
  cancel.addEventListener('click', () => requestController.abort());

  check.addEventListener('click', async () => {
    if (!installation || check.disabled) return;
    const controller = new AbortController();
    requestController = controller;
    check.disabled = true;
    edition.disabled = true;
    cancel.hidden = false;
    status.textContent = uiMessage('Checking official GitHub releases…');
    details.replaceChildren();
    link.href = RELEASES;
    try {
      const result = await request('/check', controller, { edition: installation.edition || edition.value });
      if (!current() || controller.signal.aborted) return;
      link.href = officialRelease(result.release_url);
      if (result.status === 'release_page_only' && result.candidate) {
        const release = result.candidate;
        const size = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(release.size_bytes / 1048576);
        status.textContent = uiMessage('A newer Windows installer is listed on GitHub.');
        details.append(
          node('p', `${release.version} · Beta ${release.beta} · ${size} MiB · ${release.source}`),
          node('p', release.name),
          node('p', uiMessage('This Open Clank build has no trusted release signing identity. Use the official release page to review the installer.')),
          node('p', uiMessage('Before running an installer, finish active work and exit Open Clank.')),
        );
      } else if (result.status === 'no_matching_update') {
        status.textContent = uiMessage('No newer matching Windows installer was found.');
      } else {
        status.textContent = uiMessage('Installer update information is unavailable.');
      }
    } catch (error) {
      if (current()) status.textContent = error.name === 'AbortError' ? uiMessage('Update check canceled.') : error.message;
    } finally {
      if (current()) {
        cancel.hidden = true;
        edition.disabled = false;
        check.disabled = !(installation.edition || edition.value);
      }
    }
  });

  return { dispose() { disposed = true; requestController.abort(); content.remove(); } };
}
