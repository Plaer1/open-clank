const format = value => Number.isFinite(value) ? value.toLocaleString() : 'Unavailable';
const hasTools = tools => !!tools && tools.state !== 'unavailable' && tools.coverage?.state !== 'unavailable';
const tokens = metric => {
  const amount = metric?.exact ?? metric?.value;
  if (amount == null) return 'Unavailable';
  return metric.state === 'reported' ? amount.toLocaleString() : `${amount.toLocaleString()} (${metric.state})`;
};

export function createShopRollup({ el, openChat }) {
  let report = null;
  const completed = el('strong', {class:'cs-lifetime-tools', text:'Unavailable'});
  const actions = el('strong', {class:'cs-lifetime-human', text:'Unavailable'});
  const partial = el('span', {class:'cs-history-coverage'});
  const heading = el('summary', {}, el('strong', {text:'All time'}),
    el('span', {class:'cs-lifetime'},
      el('span', {}, completed, ' ', el('span', {text:'Completed calls'}), partial),
      el('span', {}, actions, ' ', el('span', {text:'Human actions'}))));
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
  const node = el('details', { class:'cs-history' }, heading, breakdown, history, summary,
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
      const unlocked = upgrades?.upgrades?.slice(0, upgrades.tier).map(upgrade => upgrade.label) || [];
      const measuredTools = !hasTools(tools) ? ['Tool counts unavailable']
        : [`${format(tools.calls)} tool calls`, `${format(tools.completed_calls)} completed`,
          `${format(report.unattributed_tools)} unattributed`];
      parts(summary, [
        `${format(usage?.operation_counts?.logical_operations)} operations`, ...measuredTools,
        `${tokens(usage?.totals?.input_tokens)} input tokens`, `${tokens(usage?.totals?.output_tokens)} output tokens`,
        `Token coverage: ${usage?.coverage?.state ?? 'unavailable'}`, `Tool coverage: ${tools?.coverage?.state ?? 'unavailable'}`, state,
      ]);
      parts(progression, [
        unlocked.length ? `Unlocked: ${unlocked.join(', ')}` : '',
        pending ? `Next: ${pending.label}` : upgrades?.upgrades?.length ? 'All station upgrades unlocked' : 'Progress unavailable',
        pending && (!hasTools(tools) ? 'Progress unavailable'
          : `${format(tools.completed_calls)} / ${format(pending.threshold)} completed tools`),
      ]);
      drawRoster();
    },
  };
}
