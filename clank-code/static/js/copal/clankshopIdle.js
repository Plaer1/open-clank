import { idleProgress } from './clankshopIdleModel.js';

const format = number => number.toLocaleString();
function node(tag, name, ...children) {
  const element = document.createElement(tag);
  if (name) element.className = name;
  element.append(...children);
  return element;
}

// The account report is the only source of unlocks. Both play clocks live
// inside this feature instance and disappear when the window is destroyed.
export function createIdleGallery({ onBoost } = {}) {
  let ui, report, preview = false, lastPaint = 0;
  const live = { seconds:0, taps:0 };
  const demo = { seconds:0, taps:0, preview:true };
  const game = () => preview ? demo : live;

  function paintScore(progress) {
    const text = format(progress.points);
    if (ui.score.textContent !== text) ui.score.textContent = text;
    lastPaint = game().seconds;
  }

  function render() {
    const progress = idleProgress(report, game());
    const { upgrades, level, next, credits, partial, rate } = progress;
    paintScore(progress);
    ui.machine.dataset.idleLevel = String(level);
    ui.machine.style.setProperty('--cs-idle-level', level);
    ui.rate.textContent = '+' + format(rate);
    ui.bonus.textContent = '+' + format(5 * rate);
    ui.count.textContent = `${level} / ${upgrades.length}`;
    ui.credit.textContent = credits == null ? '—' : format(credits);
    ui.notice.textContent = preview ? 'Preview only' : credits == null
      ? 'Progress unavailable' : partial ? 'Partial coverage' : '';
    ui.track.replaceChildren(...upgrades.map(item =>
      node('i', item.unlocked ? 'installed' : item === next ? 'next' : '')));
    ui.goal.replaceChildren();
    if (next && credits != null) {
      const meter = node('progress');
      meter.max = next.threshold;
      meter.value = credits;
      meter.setAttribute('aria-label', next.label);
      ui.goal.append(node('span', '', 'Next upgrade'), node('strong', '', next.label),
        meter, node('span', '', format(credits) + ' / ' + format(next.threshold)));
    }
    ui.list.replaceChildren(...upgrades.map((item, index) => {
      const row = node('li', item.unlocked ? 'installed' : item === next ? 'next' : '',
        node('b', '', String(index + 1).padStart(2, '0')),
        node('strong', '', item.label), node('strong', '', '×' + format(item.multiplier)),
        node('span', '', item.unlocked ? 'Installed' : 'Locked'),
        node('span', '', format(item.threshold)));
      return row;
    }));
  }

  function mount(status, machine) {
    const score = node('strong', 'cs-idle-score');
    const rate = node('b'), bonus = node('b'), credit = node('b'), count = node('b');
    const notice = node('p'), goal = node('div', 'cs-idle-goal');
    const list = node('ol'), track = node('span', 'cs-idle-strip');
    track.setAttribute('aria-hidden', 'true');
    const boost = node('button', 'copal-btn', node('span', '', 'Boost'), ' ', bonus);
    boost.type = 'button';
    boost.dataset.clankshopGame = '';
    boost.addEventListener('click', () => {
      if (ui?.machine !== machine || !machine.isConnected ||
          machine.closest('[data-preview-paused]')) return;
      game().taps++;
      paintScore(idleProgress(report, game()));
      if (!machine.closest('.cs-reduced')) machine.dataset.idleBoost = '';
      ui.boostUntil = game().seconds + .25;
      onBoost?.();
    });
    const gallery = node('section', 'cs-idle-gallery',
      node('div', 'cs-idle-counter',
        node('div', '', node('span', '', 'Game points'), score,
          rate, ' ', node('span', '', 'per second')), boost),
      node('div', 'cs-idle-credits', node('span', '', 'Work credits'), credit),
      notice, goal, track,
      node('details', '', node('summary', '', node('span', '', 'Upgrades'), ' ', count),
        node('p', '', 'Each completed tool or 20 human actions earns one credit. Upgrades install automatically. Points never buy upgrades.'), list));
    ui = { machine, score, rate, bonus, credit, count, notice, goal, track, list, gallery, boost };
    status.querySelector('h3')?.after(gallery);
    render();
  }

  function update(totals, simulated = false, paused = false) {
    if (ui && ui.boost.disabled !== paused) ui.boost.disabled = paused;
    if (report === totals && preview === simulated) return;
    if (report?.account_id !== totals?.account_id) live.seconds = live.taps = 0;
    if (preview !== simulated) demo.seconds = demo.taps = 0;
    preview = simulated;
    report = totals;
    if (ui) {
      delete ui.machine.dataset.idleBoost;
      render();
    }
  }

  function advance(dt, simulated = false) {
    if (!ui || simulated !== preview || !Number.isFinite(dt) || dt <= 0) return;
    const state = game();
    state.seconds += dt;
    if (state.seconds >= ui.boostUntil) {
      delete ui.machine.dataset.idleBoost;
      ui.boostUntil = undefined;
    }
    if (state.seconds - lastPaint >= .2) paintScore(idleProgress(report, state));
  }

  function reset() {
    live.seconds = live.taps = demo.seconds = demo.taps = lastPaint = 0;
    report = null;
    preview = false;
    if (ui) {
      delete ui.machine.dataset.idleBoost;
      render();
      if (!ui.gallery.isConnected) ui = null;
    }
  }

  return { mount, update, advance, reset, unmount() { ui = null; } };
}
