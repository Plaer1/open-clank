export function mountWorkflowLimits(container, translate = text => text) {
  if (!container || container.querySelector('[data-workflow-limits]')) return;
  const form = document.createElement('form');
  form.dataset.workflowLimits = '';
  const title = document.createElement('h3');
  title.textContent = translate('Planned delegation limits');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const save = document.createElement('button');
  save.type = 'submit';
  save.textContent = translate('Save limits');
  const fields = [
    ['maxDescendants', 'Maximum descendants', 1, 63],
    ['maxElapsedSeconds', 'Maximum elapsed time in seconds', 15, 86400],
  ].map(([key, text, min, max]) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'number';
    input.min = min;
    input.max = max;
    input.placeholder = translate('Off');
    label.append(translate(text), ' ', input);
    return {key, label, input};
  });
  form.append(title, ...fields.map(field => field.label), save, status);
  container.append(form);
  const endpoint = '/api/orchestration/workflow-limits';
  let ready = false;
  async function load() {
    save.disabled = true;
    try {
      const response = await fetch(endpoint, {credentials:'same-origin', cache:'no-store'});
      if (!response.ok) throw new Error();
      const settings = await response.json();
      for (const {key, input} of fields) input.value = settings[key] ?? '';
      ready = true;
    } catch {
      status.textContent = translate('Planned delegation limits unavailable.');
    } finally {
      save.disabled = !ready;
    }
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!ready) return;
    save.disabled = true;
    const patch = Object.fromEntries(fields.map(({key, input}) => [key, input.value === '' ? null : input.valueAsNumber]));
    try {
      const response = await fetch(endpoint, {method:'PATCH', credentials:'same-origin',
        headers:{'Content-Type':'application/json'}, body:JSON.stringify(patch)});
      if (!response.ok) throw new Error();
      status.textContent = translate('Saved for future planned runs.');
    } catch {
      status.textContent = translate('Unable to save planned delegation limits.');
    } finally {
      save.disabled = false;
    }
  });
  void load();
}
