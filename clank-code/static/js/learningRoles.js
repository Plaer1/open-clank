// Build from text nodes only. Prompt overrides and provider labels are account data.
const element = (tag, text = '', className = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
};

export function mountLearningRoles(anchor, owner, signal) {
  const card = element('details', '', 'settings-card');
  card.id = 'learning-role-preferences';
  const content = element('div'), status = element('p');
  status.setAttribute('role', 'status');
  card.append(element('summary', 'Learning roles and model choices', 'settings-label'), status, content);
  anchor.after(card);
  signal.addEventListener('abort', () => card.remove(), { once:true });
  let data, selected = 'teacher', busy = false;
  const current = () => !signal.aborted && document.body.dataset.accountId === owner && card.isConnected;
  const button = (text, onclick) => Object.assign(element('button', text, 'settings-btn'), { type:'button', onclick });
  function checkbox(label, value, change) {
    const wrap = element('label'), input = element('input');
    input.type = 'checkbox';
    input.checked = value;
    input.onchange = () => change(input.checked);
    wrap.append(input, document.createTextNode(' ' + label + ' '));
    return wrap;
  }
  function dropdown(label, choices, value, change) {
    const wrap = element('label', label + ' ', 'settings-row'), select = element('select', '', 'settings-input');
    if (!choices.some(([key]) => key === value)) choices.push([value, 'Unavailable · ' + value]);
    for (const [key, name] of choices) select.add(new Option(name, key, false, key === value));
    select.onchange = () => change(select.value);
    wrap.append(select);
    return wrap;
  }
  async function load(method) {
    if (!current() || busy) return;
    busy = true;
    content.inert = true;
    status.textContent = 'Checking settings…';
    try {
      const response = await fetch('/api/learning/roles', { method, signal, cache:'no-store',
        headers:{ 'Content-Type':'application/json' },
        body:method === 'GET' ? undefined : JSON.stringify({ account_id:owner, revision:data.revision, settings:data.settings }) });
      const result = await response.json();
      if (!current()) return;
      if (!response.ok || result.account_id !== owner) {
        status.textContent = response.status === 409 ? 'Account or settings changed. Reload before editing.' : 'Could not apply learning settings.';
        return;
      }
      data = result;
      draw();
      status.textContent = method === 'PUT' ? 'Learning settings saved.' : method === 'POST' ? 'Preview only. Save to apply.' : '';
    } catch {
      if (current()) status.textContent = 'Learning settings unavailable. Reopen to retry.';
    } finally {
      busy = false;
      content.inert = false;
    }
  }
  function draw() {
    const settings = data.settings;
    settings.sections ??= {};
    settings.slots ??= {};
    settings.roles ??= {};
    settings.cli ??= {};
    const role = settings.roles[selected] ??= {};
    const slot = role.slot || data.defaults[selected];
    const projection = data.roles[selected];
    const pairs = keys => keys.map(k => [k, k]);
    const update = (obj, key, value) => {
      if (value) obj[key] = value;
      else delete obj[key];
      status.textContent = 'Unsaved changes. Refresh preview to check the effective instructions.';
    };
    content.replaceChildren(element('p', 'Use Guided Review for teaching and practice. Ordinary chat and Vibe Check keep their own settings.'),
      dropdown('Role', pairs(Object.keys(data.roles)), selected, value => { selected = value; draw(); }),
      dropdown('Model slot', pairs(data.slots), slot, value => { update(role, 'slot', value); draw(); }));
    function routeFields(label, target, inherit) {
      const box = element('fieldset');
      const inherited = inherit ? [['', 'Use slot']] : [];
      const models = data.models.filter(m => slot !== 'vision' || m.vision);
      const id = target.model || (inherit && settings.slots[slot]?.model);
      const model = models.find(m => m.model === id);
      const efforts = new Set((model ? [model] : models).flatMap(m => m.reasoning || []));
      box.append(element('legend', label),
        dropdown('Model', [['', inherit ? 'Use slot' : 'Use configured provider default'],
          ...models.map(m => [m.model, m.label + ' · ' + m.lane])], target.model || '', value => { update(target, 'model', value); draw(); }),
        dropdown('Reasoning', [...inherited, ['default','Provider default'], ...pairs([...efforts])],
          target.reasoning || (inherit ? '' : 'default'), value => update(target, 'reasoning', value)),
        dropdown('Cache', [...inherited, ['default','Provider default'], ['short','5 minutes'], ['long','1 hour'], ['off','No explicit markers']],
          target.cache || (inherit ? '' : 'default'), value => update(target, 'cache', value)));
      content.append(box);
    }
    routeFields('Shared slot · ' + slot, settings.slots[slot] ??= {}, false);
    routeFields('Override · ' + selected, role, true);
    content.append(element('p', 'Explicit cache settings require Anthropic or compatible OpenRouter models. A session choice takes precedence. Unavailable choices stop that request.'));
    if (data.teaching.includes(selected)) {
      content.append(dropdown('Tutor', [['session','Managed model'], ['claude','Claude Code'], ['agy','Antigravity']],
        role.transport || 'session', value => update(role, 'transport', value)),
        element('p', 'CLI tutoring sends the current question and up to four prior exchanges to the selected CLI account. Its billing and retention rules apply. Tools are disabled. Use provider defaults for all model settings.'));
      for (const [key, name] of [['claude','Claude Code'], ['agy','Antigravity']]) {
        content.append(checkbox('Allow ' + name + ' tutoring' + (data.cli[key] ? '' : ' (unavailable on this host)'),
          settings.cli[key] === true, value => { settings.cli[key] = value; }));
      }
    }
    const route = projection.route;
    if (route) {
      const model = data.models.find(m => m.model === route.model);
      content.append(element('p', ['Effective choice', route.transport,
        route.model ? model?.label || 'Unavailable model' : 'default model', route.reasoning, route.cache].join(' · ')));
    } else content.append(element('p', projection.error));
    for (const section of projection.sections) {
      const { key, allowed } = section;
      const edit = settings.sections[key] ??= {};
      const box = element('details'), text = element('textarea', '', 'settings-input');
      text.value = edit.text ?? section.default ?? '';
      text.rows = 5;
      text.style.width = '100%';
      text.maxLength = 4096;
      text.setAttribute('aria-label', key + ' prompt');
      text.oninput = () => { edit.text = text.value; status.textContent = 'Unsaved prompt changes.'; };
      box.append(element('summary', key + ' · ' + section.source + (section.tool ? ' · requires ' + section.tool : '')),
        text, checkbox('Disabled', !!edit.disabled, value => { edit.disabled = value; }),
        button('Reset ' + key, () => { delete settings.sections[key]; void load('POST'); }));
      if (allowed.length > 1) {
        box.append(element('p', 'Use this section for'));
        for (const name of allowed) box.append(checkbox(name, (edit.roles || allowed).includes(name), checked => {
          const chosen = new Set(edit.roles || allowed);
          if (checked) chosen.add(name); else chosen.delete(name);
          edit.roles = [...chosen];
        }));
      }
      content.append(box);
    }
    const preview = element('pre', projection.prompt);
    preview.style.whiteSpace = 'pre-wrap';
    preview.style.overflowWrap = 'anywhere';
    content.append(element('h4', 'Effective prompt'), preview,
      button('Refresh preview', () => load('POST')), button('Save learning settings', () => load('PUT')),
      button('Discard edits and reload', () => load('GET')));
  }
  card.ontoggle = () => { if (card.open && !data) void load('GET'); };
}
