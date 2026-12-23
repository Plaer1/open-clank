import { uiMessage as t } from './util/uiMessage.js';
import { node, button, request, details, value, trusted } from './devices.js';

function controllerPanel(binding) {
  const panel = node('details');
  const items = node('div');
  const status = node('p');
  status.setAttribute('role', 'status');
  const actions = node('div', '', 'device-actions');
  const endpoint = '/api/devices/controllers/';
  let busy = false;
  let issued;

  function row(app) {
    const box = node('div');
    const controller = app.controller;
    if (app.state === 'waiting' && controller === issued?.controller) {
      box.append(node('p', t('Enter this code in the app within two minutes.')), value(issued.code));
    } else if (app.label) {
      box.append(details([[t('App name'), app.label], [t('Key fingerprint'), app.fingerprint]]));
    }
    if (app.state === 'claimed') {
      box.append(details([[t('Matching code'), app.challenge]]),
        node('p', t('Allow this app to control the browser, including signed-in pages? Check the code and key fingerprint in the app first.')),
        button(t('Approve app'), () => perform('approve', {controller, challenge:app.challenge})));
    } else if (app.state === 'device') {
      box.append(node('p', t('Open Connected apps in Gribble on this device to approve the connection.')));
    } else if (app.state === 'approved') {
      box.append(node('p', t('Waiting for approval in the app.')));
    } else if (app.state === 'waiting' && controller !== issued?.controller) {
      box.append(value(new Date(app.expires).toLocaleTimeString()));
    }
    box.append(button(app.state === 'paired' ? t('Revoke access') : t('Cancel'), () => {
      if (app.state !== 'paired' || window.confirm(t('Revoke access for {0}?', app.label))) {
        perform('revoke', {controller});
      }
    }));
    return box;
  }

  async function perform(action = 'list', fields = {}) {
    if (busy || !panel.isConnected) return;
    busy = true;
    panel.setAttribute('aria-busy', 'true');
    status.textContent = '';
    try {
      if (action !== 'list') {
        const result = await request(endpoint + action, {binding, ...fields});
        if (action === 'start') issued = result;
      }
      if (!panel.isConnected) return;
      const {controllers} = await request(endpoint + 'list', {binding});
      if (!panel.isConnected) return;
      if (!controllers.some(app => app.state === 'waiting' && app.controller === issued?.controller)) issued = null;
      items.replaceChildren(...controllers.map(row));
      if (!controllers.length) status.textContent = t('No connected apps.');
    } catch (error) {
      status.textContent = error.message;
    } finally {
      panel.removeAttribute('aria-busy');
      busy = false;
    }
  }

  actions.append(button(t('Pair an app'), () => perform('start')), button(t('Refresh'), () => perform()));
  panel.append(node('summary', t('Connected apps')), actions, status, items);
  panel.addEventListener('toggle', () => { if (panel.open) perform(); });
  return panel;
}

document.addEventListener('openclank:devices-rendered', event => {
  if (!trusted) return;
  const list = document.getElementById('device-list');
  if (!list || event.detail?.list !== list) return;
  for (const card of list.querySelectorAll('article[data-device-binding]')) {
    card.append(controllerPanel(card.dataset.deviceBinding));
  }
});
