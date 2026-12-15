// The current request's token count and policy come from the same completed root turn.
export async function compactSessionContext(chat, compactor, isCurrent) {
  const base = '/api/session/' + encodeURIComponent(chat);
  if (!compactor) {
    const snapshot = await fetch(base + '/context', {credentials:'same-origin', cache:'no-store'});
    if (!snapshot.ok) throw new Error('Context usage unavailable');
    const data = await snapshot.json();
    if (data.session_id !== chat) throw new Error('Context usage unavailable');
    compactor = data.compactor;
  }
  if (isCurrent && !isCurrent()) return {data:null, changed:false};
  if (!['engine','host'].includes(compactor)) throw new Error('Context usage unavailable');
  const native = compactor === 'engine';
  const reply = await fetch(base + (native ? '/mimo-operation' : '/compact'), {
    method:'POST', credentials:'same-origin',
    ...(native ? {headers:{'Content-Type':'application/json'}, body:JSON.stringify({operation:'compact'})} : {}),
  });
  const data = await reply.json().catch(() => null);
  if (!reply.ok) {
    const detail = typeof data?.detail === 'string' ? data.detail : data?.detail?.message || data?.detail?.code;
    throw new Error(detail || ('HTTP ' + reply.status));
  }
  let changed;
  if (native && data?.operation === 'compact') {
    changed = typeof data.result === 'boolean' ? data.result : data.result?.changed;
  } else if (!native && data?.status === 'ok') {
    if (data.ok === true && data.projection === 'host_finite') changed = true;
    else if (data.message === 'Not enough messages to compact') changed = false;
  }
  if (typeof changed !== 'boolean') throw new Error('Compaction outcome unavailable');
  return {data, changed};
}

export function mainContextReading(data) {
  const native = data.compactor === 'engine';
  const used = native ? data.main_context?.used : data.used_tokens;
  const hard = native ? data.main_context?.hard : data.context_length;
  const percent = Number.isFinite(used) && hard > 0 ? 100 * used / hard : null;
  return {used, hard, percent};
}

export function renderMainAgentStats(stats, data) {
  function row(label, value, protect = false) {
    const item = document.createElement('div');
    item.className = 'chat-workspace-row';
    const key = document.createElement('span'), val = document.createElement('bdi');
    key.textContent = label;
    val.textContent = value;
    if (protect) val.dataset.userContent = '';
    item.append(key, val);
    return item;
  }
  const number = value => Number.isFinite(value) ? value.toLocaleString(document.documentElement.lang || undefined) : '—';

  const measurement = data.main_context;
  const {used, hard, percent} = mainContextReading(data);
  const threshold = data.threshold_tokens;
  const rows = [];
  if (measurement) rows.push(row('Last response model', measurement.model, true));
  else if (data.model) rows.push(row('Model', data.model, true));
  rows.push(row('Message count', number(data.messages)));
  const amount = percent == null ? number(data.used_tokens)
    : (percent / 100).toLocaleString(document.documentElement.lang || undefined,
      {style:'percent', maximumFractionDigits:1}) + ' · ' + number(used) + ' / ' + number(hard);
  rows.push(row(measurement ? 'Context used at last response' : 'Estimated transcript tokens', amount));
  if (hard > 0 && Number.isFinite(used)) {
    const meter = document.createElement('progress');
    meter.value = Math.min(hard, used); meter.max = hard;
    meter.setAttribute('aria-label', measurement ? 'Context used at last response' : 'Estimated transcript tokens');
    meter.style.width = '100%';
    rows.push(meter);
  }
  if (measurement?.automatic === false) {
    const off = document.createElement('small');
    off.textContent = 'Automatic compaction off';
    rows.push(off);
  } else if (threshold > 0 && Number.isFinite(used)) {
    rows.push(row('Auto-compaction threshold', number(threshold)),
      row('Tokens until auto-compaction', number(Math.max(0, threshold - used))));
  } else {
    const pending = document.createElement('small');
    pending.textContent = 'Waiting for context usage';
    rows.push(pending);
  }
  stats.replaceChildren(...rows);
}

export function mountMainAgentStats(section, scope, {signal,current}) {
  if (!scope.chat) { section.root.hidden = true; return; }
  const compact = document.createElement('button');
  compact.type = 'button';
  compact.textContent = 'Compact now';
  compact.disabled = true;
  section.tools.append(compact);
  const stats = document.createElement('div');
  const notice = document.createElement('small');
  notice.setAttribute('role', 'status');
  section.body.append(stats, notice);

  let data, sequence = 0, submitting = false;
  function syncButton() {
    compact.disabled = submitting || window.__odysseusChatBusy === true || data?.can_compact !== true;
  }
  async function refresh() {
    const request = ++sequence;
    try {
      const response = await fetch('/api/session/' + encodeURIComponent(scope.chat) + '/context',
        {signal, credentials:'same-origin', cache:'no-store'});
      if (!response.ok) throw new Error();
      const next = await response.json();
      if (!current() || request !== sequence || next.session_id !== scope.chat) return;
      data = next;
      const native = data.compactor === 'engine';
      compact.title = native ? 'Trim older context' : 'Compact now';
      renderMainAgentStats(stats, data);
    } catch {
      if (!current() || request !== sequence) return;
      data = null;
      stats.textContent = 'Context usage unavailable';
    }
    syncButton();
  }
  compact.addEventListener('click', async () => {
    if (!current() || compact.disabled || !data) return;
    submitting = true;
    syncButton();
    notice.textContent = 'Compacting…';
    try {
      const result = await compactSessionContext(scope.chat, data.compactor, current);
      if (!current()) return;
      notice.textContent = result.changed ? 'Compaction complete' : 'Context unchanged';
      document.dispatchEvent(new Event('odysseus:mimo-state-changed'));
      // Native trimming changes only the next model request; the transcript stays intact.
      if (result.changed && data.compactor === 'host' && window.sessionModule?.getCurrentSessionId() === scope.chat)
        await window.sessionModule.selectSession(scope.chat, {keepSidebar:true, showLoading:false});
    } catch (error) {
      if (current()) notice.replaceChildren(document.createTextNode('Compaction failed'), ' · ', error.message);
    } finally {
      submitting = false;
      if (current()) await refresh();
    }
  }, {signal});
  window.addEventListener('odysseus:chat-busy-change', event => {
    syncButton();
    if (!event.detail?.active && current()) void refresh();
  }, {signal});
  void refresh();
}
