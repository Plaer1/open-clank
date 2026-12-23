const format = value => Number.isFinite(value) ? value.toLocaleString() : 'Unavailable';
const tokens = metric => {
  const amount = metric?.exact ?? metric?.value;
  if (amount == null) return 'Unavailable';
  return metric.state === 'reported' ? amount.toLocaleString() : `${amount.toLocaleString()} (${metric.state})`;
};

export function createShopRollup({ el, openChat }) {
  let report = null;
  const summary = el('p', { class:'clankshop-line', text:'Account totals unavailable' });
  const progression = el('p', { class:'clankshop-line' });
  const roster = el('ul', { class:'cs-history-roster' });
  const status = el('p', { class:'clankshop-line', role:'status' });
  const search = el('input', { type:'search', placeholder:'Search saved chats and actors', 'aria-label':'Search saved chats and actors' });
  const node = el('details', { class:'cs-history' }, el('summary', { text:'All time' }), summary,
    progression, search, status, roster);

  function parts(target, values) {
    target.replaceChildren();
    for (const value of values.filter(Boolean)) {
      if (target.childNodes.length) target.append(' · ');
      target.append(el('span', {text:value}));
    }
  }

  function drawRoster() {
    roster.replaceChildren();
    const query = search.value.trim().toLocaleLowerCase();
    const sessions = new Map(report?.sessions.map(row => [row.key, row]));
    const entries = [
      ...(report?.actors || []).map(actor => {
        const label = actor.main ? 'Main actor' : `Actor ${actor.key.slice(-5)}`;
        return { label:`${label} · ${actor.scope}`, actorLabel:label, scope:actor.scope,
          detail:[`${format(actor.tools)} tool calls`, `${format(actor.completed_tools)} completed`,
            `${tokens(actor.attributed_tokens.input_tokens)} attributed input tokens`,
            `${tokens(actor.attributed_tokens.output_tokens)} attributed output tokens`, 'Session-scoped actor'],
          session:sessions.get(actor.session) };
      }),
      ...(report?.sessions || []).map(session => ({ label:session.label, session,
        detail:['Session total', `${format(session.tools)} tool calls`,
          `${tokens(session.tokens.input_tokens)} input tokens`, `${tokens(session.tokens.output_tokens)} output tokens`] })),
    ].filter(entry => entry.label.toLocaleLowerCase().includes(query));
    const displayed = entries.slice(0, 50);
    for (const row of displayed) {
      const name = row.actorLabel ? el('strong', {}, el('span', {text:row.actorLabel}), ' · ',
        el('bdi', {'data-user-content':'', text:row.scope})) : el('strong', {'data-user-content':'', text:row.label});
      const detail = el('p', {});
      parts(detail, row.detail);
      const item = el('li', {}, name, detail);
      if (row.session?.openable) {
        const button = el('button', { type:'button', class:'copal-btn', text:'Open chat', 'aria-label':`Open chat · ${row.label}` });
        button.addEventListener('click', () => openChat(row.session.key));
        item.append(button);
      }
      roster.append(item);
    }
    parts(status, [
      !report ? '' : !entries.length ? 'No matching saved chats or actors.'
        : displayed.length < entries.length ? `Showing ${displayed.length} of ${entries.length}. Search to narrow the list.` : '',
      report?.partial_roster ? 'The saved roster reached its coverage limit.' : '',
    ]);
  }

  search.addEventListener('input', drawRoster);
  return {
    node,
    update(value, state = '') {
      report = value;
      if (!report) {
        summary.textContent = state || 'Account totals unavailable';
        progression.textContent = '';
        drawRoster();
        return;
      }
      const { usage, tools, progression: upgrades } = report;
      const pending = upgrades.upgrades[upgrades.tier];
      const unlocked = upgrades.upgrades.slice(0, upgrades.tier).map(upgrade => upgrade.label);
      const measuredTools = tools.state === 'unavailable' ? ['Tool counts unavailable']
        : [`${format(tools.calls)} tool calls`, `${format(tools.completed_calls)} completed`,
          `${format(report.unattributed_tools)} unattributed`];
      parts(summary, [
        `${format(usage.operation_counts.logical_operations)} operations`, ...measuredTools,
        `${tokens(usage.totals.input_tokens)} input tokens`, `${tokens(usage.totals.output_tokens)} output tokens`,
        `Token coverage: ${usage.coverage.state}`, `Tool coverage: ${tools.coverage.state}`, state,
      ]);
      parts(progression, [
        unlocked.length ? `Unlocked: ${unlocked.join(', ')}` : '',
        pending ? `Next: ${pending.label}` : 'All station upgrades unlocked',
        pending && (tools.state === 'unavailable' ? 'Progress unavailable'
          : `${format(tools.completed_calls)} / ${format(pending.threshold)} completed tools`),
      ]);
      drawRoster();
    },
  };
}
