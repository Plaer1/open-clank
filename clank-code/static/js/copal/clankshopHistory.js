const DAY = 86400000;
const utcDate = ms => new Date(ms).toISOString().slice(0, 10);
const byDate = rows => new Map(rows?.map(day => [day.date, day]));

// The human archive retains active dates. It is never evidence of zero on a missing day.
export function createShopHistory(el, now) {
  let report, human, actors;
  const range = el('select', {class:'cs-history-range'},
    ...[7, 30, 90].map(n => el('option', {value:String(n), text:`${n} days`})));
  const worker = el('select', {class:'cs-history-worker'});
  const coverage = el('p', {class:'cs-history-coverage-note'});
  const body = el('tbody', {});
  const heading = text => el('th', {scope:'col', text});
  const table = el('table', {class:'cs-history-table'},
    el('caption', {text:'Daily activity (UTC)'}),
    el('thead', {}, el('tr', {}, heading('Date'), heading('Human actions'), heading('Completed'), heading('Failed'))),
    body);
  const node = el('details', {class:'cs-history-chart', hidden:true},
    el('summary', {text:'Daily activity (UTC)'}),
    el('label', {}, el('span', {text:'Calendar days'}), range),
    el('label', {}, el('span', {text:'Worker'}), worker),
    el('p', {text:'Human actions cover the account. Completed and failed calls follow the selected worker.'}),
    el('p', {text:'Missing dates are unknown. Today is incomplete.'}), coverage,
    el('div', {class:'cs-history-scroll', tabIndex:0, role:'region', 'aria-label':'Daily activity (UTC)'}, table));

  function draw() {
    if (!report) return;
    const source = actors.get(worker.value) || report.tools;
    const available = report.tools?.state !== 'unavailable' && report.tools?.coverage?.state !== 'unavailable';
    const tools = byDate(available ? source?.history : []);
    const actions = byDate(human?.history);
    const today = now();
    const rows = Array.from({length:Number(range.value)}, (_, index) => {
      const date = utcDate(today - index * DAY);
      const row = tools.get(date);
      return {date, human:actions.get(date)?.total, completed:row?.completed_calls, failed:row?.failures};
    });
    coverage.textContent = !available || !source?.history ? 'Tool counts unavailable'
      : source.history_partial || report.tools?.coverage?.state === 'partial' ? 'Partial tool coverage' : '';
    const peak = key => Math.max(1, ...rows.map(row => row[key] ?? 0));
    const activityMax = peak('human');
    const toolMax = Math.max(peak('completed'), peak('failed'));
    body.replaceChildren(...rows.map(row => {
      const cell = (key, max) => {
        const value = row[key];
        const td = el('td', {class:`cs-day-${key}`});
        if (Number.isFinite(value)) {
          td.append(el('span', {text:value.toLocaleString()}),
            el('meter', {min:0, max, value, 'aria-hidden':'true'}));
        } else {
          td.append(el('span', {text:'—', 'aria-label':'Unavailable'}));
        }
        return td;
      };
      return el('tr', {}, el('th', {scope:'row'}, el('time', {datetime:row.date, text:row.date})),
        cell('human', activityMax), cell('completed', toolMax), cell('failed', toolMax));
    }));
  }

  function update(next, counts) {
    const reset = !next || report?.account_id !== next.account_id;
    if (reset) {
      range.value = '7';
      worker.value = '';
      node.open = false;
    }
    if (next !== report || reset) {
      const selected = worker.value;
      actors = new Map((next?.actors ?? []).map(row => [row.key, row]));
      worker.replaceChildren(el('option', {value:'', text:'All workers'}),
        ...Array.from(actors.values(), actor => el('option', {value:actor.key, 'data-user-content':'',
          text:`${actor.scope} · ${actor.key.slice(-5)}`})));
      worker.value = actors.has(selected) ? selected : '';
    }
    report = next;
    human = counts;
    node.hidden = !report;
    if (!report) {
      coverage.textContent = '';
      body.replaceChildren();
      return;
    }
    draw();
  }
  range.value = '7';
  range.addEventListener('change', draw);
  worker.addEventListener('change', draw);
  return {node, update};
}
