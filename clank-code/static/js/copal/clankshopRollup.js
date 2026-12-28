import { createShopHistory } from './clankshopHistory.js';

// The shared DOM translator localizes the outer template, preserving its slots.
// Translate only known account status and upgrade labels inside those slots.
const local = text => globalThis.openClankI18n?.t?.(text) ?? text;
const format = value => Number.isFinite(value) ? value.toLocaleString() : local('Unavailable');
const hasTools = tools => !!tools && tools.state !== 'unavailable' && tools.coverage?.state !== 'unavailable';
const tokens = metric => {
  const amount = metric?.exact ?? metric?.value;
  if (amount == null) return local('Unavailable');
  return metric.state === 'reported' ? amount.toLocaleString() : `${amount.toLocaleString()} (${local(metric.state ?? 'unavailable')})`;
};

function createTrackingControls(el) {
  let account, human, pending;
  const label = el('strong', {text:'Tracking unavailable'});
  const status = el('p', {role:'status'});
  const button = (name, text) => el('button', {type:'button', class:`cs-tracking-${name}`, text});
  const toggle = button('toggle', 'Enable tracking');
  const clear = button('clear', 'Clear human counts');
  const confirm = button('confirm', 'Confirm clear');
  const cancel = button('cancel', 'Cancel');
  const prompt = el('div', {hidden:true, class:'cs-tracking-prompt'},
    el('p', {text:'Clear saved human counts? Tool history and earned upgrades stay.'}), confirm, cancel);
  const node = el('section', {class:'cs-tracking'},
    el('p', {text:'Counts typing, clicks, navigation and new notes. Only aggregate counts are saved. Private sessions, sensitive fields and game controls are excluded.'}),
    el('p', {text:'These approximate counts affect gameplay only. Tool upgrades work with tracking off.'}),
    toggle, clear, prompt, status);

  function render() {
    const ready = account && typeof human?.enabled === 'boolean' && Number.isSafeInteger(human.generation);
    label.textContent = !ready ? 'Tracking unavailable' : human.enabled ? 'Tracking is on' : 'Tracking is off';
    toggle.textContent = human?.enabled ? 'Pause tracking' : 'Enable tracking';
    toggle.disabled = !ready || !!pending || !prompt.hidden;
    clear.disabled = !ready || !!pending;
    clear.hidden = !prompt.hidden;
    confirm.disabled = cancel.disabled = !!pending;
  }

  function update(nextAccount, next) {
    if (account !== nextAccount || !nextAccount) {
      pending = null;
      status.textContent = '';
      prompt.hidden = true;
    } else if (human?.generation !== next?.generation) {
      prompt.hidden = true;
    }
    account = nextAccount;
    human = next;
    render();
  }

  async function mutate(action) {
    if (pending || !account || !Number.isSafeInteger(human?.generation)) return;
    const request = {expected_account_id:account, generation:human.generation, action};
    const post = body => fetch('/api/stats/v1/clankshop/human', {
      method:'POST', credentials:'same-origin', cache:'no-store',
      headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    });
    pending = request;
    status.textContent = 'Saving…';
    render();
    try {
      let response = await post(request);
      const stale = response.status === 409;
      if (stale && pending === request) response = await post({expected_account_id:account, action:'status'});
      if (!response.ok) throw new Error();
      const detail = await response.json();
      if (pending !== request) return;
      if (detail.account_id !== account || !Number.isSafeInteger(detail.human?.generation) ||
          typeof detail.human.enabled !== 'boolean') throw new Error();
      if (detail.human.generation >= human.generation) {
        human = detail.human;
        document.dispatchEvent(new CustomEvent('openclank:human-tracking', {detail}));
      }
      status.textContent = stale ? 'Settings changed elsewhere. Review and try again.'
        : action === 'clear' ? 'Human counts cleared.' : '';
    } catch {
      if (pending === request) status.textContent = 'Could not save. Refresh and try again.';
    } finally {
      if (pending === request) {
        pending = null;
        prompt.hidden = true;
        render();
        if (node.ownerDocument?.activeElement === node.ownerDocument?.body)
          (action === 'clear' ? clear : toggle).focus?.({preventScroll:true});
      }
    }
  }
  toggle.addEventListener('click', () => mutate(human.enabled ? 'pause' : 'enable'));
  clear.addEventListener('click', () => {
    prompt.hidden = false;
    status.textContent = '';
    render();
    cancel.focus?.();
  });
  cancel.addEventListener('click', () => {
    prompt.hidden = true;
    render();
    clear.focus?.();
  });
  confirm.addEventListener('click', () => mutate('clear'));
  render();
  return {node, label, update};
}

export function createShopRollup({ el, openChat, now = Date.now }) {
  let report = null;
  const tracking = createTrackingControls(el);
  const chart = createShopHistory(el, now);
  const completed = el('strong', {class:'cs-lifetime-tools', text:'Unavailable'});
  const actions = el('strong', {class:'cs-lifetime-human', text:'Unavailable'});
  const partial = el('span', {class:'cs-history-coverage'});
  const heading = el('summary', {}, el('strong', {text:'All time'}),
    el('span', {class:'cs-lifetime'},
      el('span', {}, completed, ' ', el('span', {text:'Completed calls'}), partial),
      el('span', {}, actions, ' ', el('span', {text:'Human actions'}), tracking.label)));
  const breakdown = el('p', {class:'cs-human-counts'});
  const days = el('ol', {class:'cs-human-days', tabIndex:0, 'aria-label':'Daily human activity (UTC)'});
  const history = el('details', {class:'cs-human-history', hidden:true},
    el('summary', {text:'Daily human activity (UTC)'}), days);
  const summary = el('p', { class:'clankshop-line', text:'Account totals unavailable' });
  const progression = el('p', { class:'clankshop-line' });
  const roster = el('ul', { class:'cs-history-roster' });
  const chatKeys = new WeakMap();
  const status = el('p', { class:'clankshop-line', role:'status' });
  const search = el('input', { type:'search', placeholder:'Search saved chats and actors', 'aria-label':'Search saved chats and actors' });
  const node = el('details', { class:'cs-history' }, heading, tracking.node, breakdown, history, chart.node, summary,
    progression, search, status, roster);

  function parts(target, values) {
    target.replaceChildren();
    for (const value of values.filter(Boolean)) {
      if (target.childNodes.length) target.append(' · ');
      target.append(el('span', {text:value}));
    }
  }

  function counts(data) {
    return [`${format(data.typing)} typing`,
      data.clicks === 1 ? '1 click' : `${format(data.clicks)} clicks`,
      data.navigation === 1 ? '1 navigation' : `${format(data.navigation)} navigations`,
      data.notes === 1 ? '1 note created' : `${format(data.notes)} notes created`];
  }

  function updateHuman(human) {
    tracking.update(report?.account_id, human);
    chart.update(report, human);
    actions.textContent = format(human?.total);
    parts(breakdown, human ? counts(human) : []);
    days.replaceChildren();
    history.hidden = !human?.history?.length;
    for (const day of human?.history || []) {
      const detail = el('p', {});
      parts(detail, counts(day));
      days.append(el('li', {}, el('time', {datetime:day.date, text:day.date}),
        el('strong', {text:day.total === 1 ? '1 action' : `${format(day.total)} actions`}), detail));
    }
  }

  function drawRoster() {
    const focused = chatKeys.get(roster.ownerDocument?.activeElement);
    let restore = search;
    roster.replaceChildren();
    const query = search.value.trim().toLocaleLowerCase();
    const sessions = new Map(report?.sessions?.map(row => [row.key, row]));
    const known = hasTools(report?.tools);
    const callCount = count => known ? `${format(count)} tool calls` : 'Tool counts unavailable';
    const entries = [
      ...(report?.actors || []).map(actor => {
        const label = actor.main ? 'Main actor' : `Actor ${actor.key.slice(-5)}`;
        return { label:`${label} · ${actor.scope}`, actorLabel:label, scope:actor.scope,
          calls:actor.tools, key:`actor:${actor.key}`,
          detail:[callCount(actor.tools), known && `${format(actor.completed_tools)} completed`,
            known && `${format(actor.failed_tools)} failed`,
            `${tokens(actor.attributed_tokens?.input_tokens)} attributed input tokens`,
            `${tokens(actor.attributed_tokens?.output_tokens)} attributed output tokens`, 'Session-scoped actor'],
          session:sessions.get(actor.session) };
      }),
      ...(report?.sessions || []).map(session => ({ label:session.label, session, key:`session:${session.key}`,
        detail:['Session total', callCount(session.tools),
          `${tokens(session.tokens?.input_tokens)} input tokens`, `${tokens(session.tokens?.output_tokens)} output tokens`] })),
    ].filter(entry => entry.label.toLocaleLowerCase().includes(query));
    const displayed = entries.slice(0, 50);
    for (const row of displayed) {
      const name = row.actorLabel ? el('strong', {}, el('span', {text:row.actorLabel}), ' · ',
        el('bdi', {'data-user-content':'', text:row.scope})) : el('strong', {'data-user-content':'', text:row.label});
      const detail = el('p', {});
      parts(detail, row.detail);
      const item = el('li', {}, name);
      // The full recorded cohort includes unattributed work and actors outside this page.
      const total = report.tools?.calls;
      if (known && Number.isFinite(row.calls) && total > 0) {
        const share = (row.calls / total).toLocaleString(undefined, {style:'percent', maximumSignificantDigits:3});
        item.append(el('div', {class:'cs-actor-share'},
          el('meter', {min:0, max:total, value:row.calls, 'aria-hidden':'true'}),
          el('span', {text:`${share} of recorded calls`})));
      }
      item.append(detail);
      if (row.session?.openable) {
        const button = el('button', { type:'button', class:'copal-btn', text:'Open chat', 'aria-label':`Open chat · ${row.label}` });
        button.addEventListener('click', () => openChat(row.session.key));
        chatKeys.set(button, row.key);
        if (row.key === focused) restore = button;
        item.append(button);
      }
      roster.append(item);
    }
    parts(status, [
      !report ? '' : !entries.length ? 'No matching saved chats or actors.'
        : displayed.length < entries.length ? `Showing ${displayed.length} of ${entries.length}. Search to narrow the list.` : '',
      report?.partial_roster ? 'The saved roster reached its coverage limit.' : '',
    ]);
    if (focused && node.open) restore.focus({preventScroll:true});
  }

  search.addEventListener('input', drawRoster);
  return {
    node,
    updateHuman,
    update(value, state = '') {
      if (report?.account_id !== value?.account_id) {
        search.value = '';
        history.open = node.open = false;
      }
      report = value;
      updateHuman(report?.human);
      completed.textContent = format(hasTools(report?.tools) ? report.tools.completed_calls : null);
      partial.textContent = report?.tools?.coverage?.state === 'partial' ? ' (partial)' : '';
      if (!report) {
        search.value = '';
        history.open = node.open = false;
        summary.textContent = state || 'Account totals unavailable';
        progression.textContent = '';
        drawRoster();
        return;
      }
      const { usage, tools, progression: upgrades } = report;
      const pending = upgrades?.upgrades?.[upgrades.tier];
      const unlocked = upgrades?.upgrades?.slice(0, upgrades.tier).map(upgrade => local(upgrade.label)) || [];
      const measuredTools = !hasTools(tools) ? ['Tool counts unavailable']
        : [`${format(tools.calls)} tool calls`, `${format(tools.completed_calls)} completed`,
          `${format(report.unattributed_tools)} unattributed`];
      parts(summary, [
        `${format(usage?.operation_counts?.logical_operations)} operations`, ...measuredTools,
        `${tokens(usage?.totals?.input_tokens)} input tokens`, `${tokens(usage?.totals?.output_tokens)} output tokens`,
        `Token coverage: ${local(usage?.coverage?.state ?? 'unavailable')}`,
        `Tool coverage: ${local(tools?.coverage?.state ?? 'unavailable')}`, state,
      ]);
      parts(progression, [
        unlocked.length ? `Unlocked: ${globalThis.openClankI18n?.formatList?.(unlocked) ?? unlocked.join(', ')}` : '',
        pending ? `Next: ${local(pending.label)}` : upgrades?.upgrades?.length ? 'All station upgrades unlocked' : 'Progress unavailable',
        pending && (!hasTools(tools) ? 'Progress unavailable'
          : `${format(tools.completed_calls)} / ${format(pending.threshold)} completed tools`),
      ]);
      drawRoster();
    },
  };
}
