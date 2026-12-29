import { dailyWorkshopScene } from './clankshopScenes.js';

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
  const selectedDate = el('time', {class:'cs-history-date', 'aria-hidden':'true'});
  const scrub = el('input', {class:'cs-history-scrub', type:'range', min:0, step:1});
  const speed = el('select', {class:'cs-history-speed'},
    ...[0.5, 1, 2].map(rate => el('option', {value:String(rate), text:`${rate}×`})));
  const play = el('button', {class:'cs-history-play', type:'button', text:'Play'});
  const live = el('button', {class:'cs-history-live', type:'button', text:'Return to live'});
  const summary = el('div', {class:'cs-history-summary', hidden:true});
  const playback = el('section', {class:'cs-history-playback'},
    el('strong', {text:'Daily summary playback'}),
    el('p', {text:'Daily aggregates only. No individual events are replayed.'}),
    el('label', {}, el('span', {text:'Summary date'}), selectedDate, scrub),
    el('label', {}, el('span', {text:'Playback speed'}), speed), play, live, summary);
  const node = el('details', {class:'cs-history-chart', hidden:true},
    el('summary', {text:'Daily activity (UTC)'}),
    el('label', {}, el('span', {text:'Calendar days'}), range),
    el('label', {}, el('span', {text:'Worker'}), worker),
    el('p', {text:'Human actions cover the account. Completed and failed calls follow the selected worker.'}),
    el('p', {text:'Missing dates are unknown. Today is incomplete.'}), coverage,
    el('div', {class:'cs-history-scroll', tabIndex:0, role:'region', 'aria-label':'Daily activity (UTC)'}, table),
    playback);

  // The cursor owns a snapshot of aggregate chart rows only. No game or audio dispatch.
  let current, snapshot, timer = null;
  function markDate(date) {
    selectedDate.textContent = selectedDate.dateTime = date;
    scrub.setAttribute?.('aria-valuetext', date);
  }
  function pause() {
    clearTimeout(timer);
    timer = null;
    play.textContent = 'Play';
  }
  function returnLive() {
    pause();
    snapshot = null;
    summary.hidden = live.disabled = true;
    summary.replaceChildren();
    scrub.max = String(Number(range.value) - 1);
    scrub.value = scrub.max;
    markDate(current?.rows[0]?.date || '');
  }
  function show(index) {
    snapshot ??= current;
    const row = snapshot.rows[snapshot.rows.length - 1 - index];
    scrub.value = String(index);
    markDate(row.date);
    summary.hidden = live.disabled = false;
    const labels = ['Human actions', 'Completed', 'Failed'];
    const scene = el('div', {class:'cs-history-scene', 'aria-hidden':'true'});
    scene.innerHTML = dailyWorkshopScene(row, snapshot.activityMax, snapshot.toolMax);
    summary.replaceChildren(scene, el('table', {class:'cs-history-table'},
      el('caption', {}, el('time', {datetime:row.date, text:row.date})),
      el('tbody', {}, ...snapshot.cells(row).map((cell, i) =>
        el('tr', {}, el('th', {scope:'row', text:labels[i]}), cell)))));
  }
  function schedule() {
    clearTimeout(timer);
    if (Number(scrub.value) >= Number(scrub.max)) return pause();
    play.textContent = 'Pause';
    timer = setTimeout(() => {
      if (!node.open || node.ownerDocument?.hidden || node.isConnected === false ||
          node.checkVisibility?.() === false) return pause();
      show(Number(scrub.value) + 1);
      schedule();
    }, 1000 / Number(speed.value));
  }
  play.addEventListener('click', () => {
    if (!current || timer !== null) return pause();
    if (!snapshot || scrub.value === scrub.max) show(0);
    schedule();
  });
  scrub.addEventListener('input', () => {
    pause();
    if (current) show(Number(scrub.value));
  });
  speed.addEventListener('change', () => { if (timer !== null) schedule(); });
  live.addEventListener('click', () => { returnLive(); play.focus?.({preventScroll:true}); });
  node.addEventListener('toggle', () => { if (!node.open) returnLive(); });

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
    function cells(row) {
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
      return [cell('human', activityMax), cell('completed', toolMax), cell('failed', toolMax)];
    }
    current = {rows, cells, activityMax, toolMax};
    body.replaceChildren(...rows.map(row => el('tr', {},
      el('th', {scope:'row'}, el('time', {datetime:row.date, text:row.date})), ...cells(row))));
    if (!snapshot) returnLive();
  }

  function update(next, counts) {
    const reset = !next || report?.account_id !== next.account_id;
    if (reset) {
      current = null;
      range.value = '7';
      worker.value = '';
      speed.value = '1';
      node.open = false;
      returnLive();
    }
    if (counts?.generation !== human?.generation) returnLive();
    if (next !== report || reset) {
      const selected = worker.value;
      actors = new Map((next?.actors ?? []).map(row => [row.key, row]));
      worker.replaceChildren(el('option', {value:'', text:'All workers'}),
        ...Array.from(actors.values(), actor => el('option', {value:actor.key, 'data-user-content':'',
          text:`${actor.scope} · ${actor.key.slice(-5)}`})));
      worker.value = actors.has(selected) ? selected : '';
      if (selected !== worker.value) returnLive();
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
  speed.value = '1';
  function changeFilter() { returnLive(); draw(); }
  range.addEventListener('change', changeFilter);
  worker.addEventListener('change', changeFilter);
  return {node, update};
}
