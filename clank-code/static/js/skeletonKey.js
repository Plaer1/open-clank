import {harnessNames, matchingRoutes, readHarnessModel} from './harnessModelSettings.js';
const rootUrl = '/api/v1/providers/skeleton-key';

function message(key, fallback, values) {
  const translated = window.openClankI18n?.key(key, values);
  return translated && translated !== key ? translated
    : fallback.replace(/\{(\d+)\}/g, (_, index) => values[index]);
}

export function parsePortableExport(text, provider) {
  const data = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!data || Array.isArray(data) || Object.keys(data).sort().join(',') !== 'api_key,provider'
      || data.provider !== provider || typeof data.api_key !== 'string'
      || !data.api_key.trim() || /[\u0000-\u001f\u007f]/.test(data.api_key) || data.api_key.length > 16384) {
    throw new Error('Invalid portable export');
  }
  return data.api_key;
}

export function mountSkeletonKey(root) {
  if (!root || root.dataset.ready) return;
  root.dataset.ready = '1';
  const get = name => root.querySelector('[data-' + name + ']');
  const start = get('start'), review = get('review'), file = get('file');
  const select = get('destination'), submit = get('import'), status = get('status');
  let context, attempt;
  const harness = get('harness'), config = get('config'), route = get('route');
  const apply = get('apply'), preview = get('preview');
  get('provider-setup').onclick = () => {
    // Reuse Settings navigation, which clears all selections before changing panels.
    root.closest('#settings-modal')?.querySelector('[data-settings-tab="services"]')?.click();
  };
  for (const name of harnessNames) harness.add(new Option(name, name));
  let generation = 0, matches = [];
  const resetMatches = () => {
    generation++;
    matches = [];
    route.replaceChildren();
    apply.hidden = get('matches').hidden = true;
  };
  harness.onchange = () => {
    config.value = '';
    resetMatches();
    get('openclaw-export').hidden = harness.value !== 'OpenClaw';
  };
  config.onchange = resetMatches;
  preview.onclick = async () => {
    resetMatches();
    const version = generation;
    const chosen = config.files[0];
    if (!chosen || chosen.size > 262144) {
      status.textContent = 'Choose a settings file of 256 KiB or less.';
      return;
    }
    try {
      const preference = readHarnessModel(harness.value, new TextDecoder('utf-8', {fatal:true}).decode(await chosen.arrayBuffer()));
      if (version !== generation) return;
      if (!preference) throw new Error();
      const response = await fetch('/api/models', {cache: 'no-store', redirect: 'error'});
      if (!response.ok) throw new Error();
      const catalog = await response.json();
      if (version !== generation) return;
      matches = matchingRoutes(preference, catalog.items);
      for (const match of matches) route.add(new Option(match.label + ' · ' + preference.model));
      apply.hidden = get('matches').hidden = !matches.length;
      status.textContent = matches.length ? 'Review the destination before applying.'
        : 'No connected chat model matches this setting. Connect the provider or select the model in AI Defaults.';
    } catch {
      if (version === generation) status.textContent = 'Could not match a model from these settings.';
    }
  };
  apply.onclick = async () => {
    const match = matches[route.selectedIndex];
    if (!match || !window.confirm(message('auth.confirm_model', 'Set {0} as the default chat model for {1}?',
      [route.selectedOptions[0].text, context.owner]))) return;
    const version = generation;
    apply.disabled = true;
    try {
      const response = await fetch('/api/auth/settings', {method: 'POST', redirect: 'error',
        headers: {'Content-Type': 'application/json', 'X-OpenClank-Account': context.account},
        body: JSON.stringify({default_endpoint_id: match.endpoint, default_model: match.model})});
      if (!response.ok) throw new Error();
      if (version !== generation) return;
      window.dispatchEvent(new CustomEvent('openclank:default-chat-changed',
        {detail: {endpointId: match.endpoint, modelId: match.model}}));
      clear();
      status.textContent = 'Default chat model saved.';
    } catch { if (version === generation) status.textContent = 'Could not save the default chat model.'; }
    finally { apply.disabled = false; }
  };
  const clear = () => {
    resetMatches();
    config.value = '';
    review.hidden = true;
    file.value = '';
    select.replaceChildren();
    context = attempt = undefined;
  };
  const reset = () => { clear(); status.textContent = ''; };
  root.addEventListener('skeleton-reset', reset);
  get('cancel').onclick = reset;
  file.onchange = select.onchange = () => { attempt = undefined; };
  start.onclick = async () => {
    clear();
    status.textContent = '';
    if (!window.isSecureContext) {
      status.textContent = 'Open Settings over HTTPS or on localhost to import a key.';
      return;
    }
    if (!window.confirm('open clank will pull provider info from other apps on your pc; is this okay?')) return;
    const version = generation;
    start.disabled = true;
    try {
      const response = await fetch(rootUrl + '/destinations', {cache: 'no-store', redirect: 'error'});
      if (!response.ok) throw new Error();
      const next = await response.json();
      if (version !== generation) return;
      context = next;
      for (const row of context.connections) select.add(new Option(row.label + ' (' + row.provider + ')', row.id));
      get('key-fields').hidden = !select.length;
      get('no-connection').hidden = !!select.length;
      review.hidden = false;
    } catch {
      if (version === generation) status.textContent = 'Could not load provider connections for this administrator.';
    } finally { start.disabled = false; }
  };
  submit.onclick = async () => {
    const chosen = file.files[0];
    const row = context?.connections.find(item => item.id === select.value);
    if (!row || !chosen || !chosen.size || chosen.size > 65536) {
      status.textContent = 'Select one JSON export under 64 KiB.';
      return;
    }
    if (!window.confirm(message('auth.confirm_import',
      'Read the selected file and validate its API key with {0}? Open Clank will save it to {1} for {2}.',
      [row.provider, row.label, context.owner]))) return;
    const owner = context.account;
    const version = generation;
    for (const control of [start, submit, select, file, get('cancel')]) control.disabled = true;
    try {
      const key = parsePortableExport(new TextDecoder('utf-8', {fatal:true}).decode(await chosen.arrayBuffer()), row.provider);
      if (version !== generation) return;
      attempt ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
      const response = await fetch(rootUrl + '/' + encodeURIComponent(row.id), {
        method: 'POST', redirect: 'error', cache: 'no-store',
        headers: {'Content-Type': 'application/json', 'Idempotency-Key': attempt,
          'X-OpenClank-Account': owner, 'X-OpenClank-Provider': row.provider},
        body: JSON.stringify({label: 'Imported API key', api_key: key}),
      });
      if (version !== generation) return;
      if (!response.ok) {
        status.textContent = 'Provider import failed (HTTP ' + response.status + ').';
        return;
      }
      clear();
      status.textContent = 'API key imported.';
    } catch (error) {
      if (version !== generation) return;
      status.textContent = error instanceof SyntaxError || error.message === 'Invalid portable export'
        ? 'Expected a JSON export with only provider and api_key matching the selected connection.'
        : 'Could not complete import. Retry with the same selection.';
    } finally {
      for (const control of [start, submit, select, file, get('cancel')]) control.disabled = false;
    }
  };
}
