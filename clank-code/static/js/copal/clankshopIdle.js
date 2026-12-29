import { idleProgress } from './clankshopIdleModel.js';

const format = number => number.toLocaleString();
const finishes = [
  [0, 'classic', 'Classic'], [25, 'copper', 'Copper'],
  [100, 'glacier', 'Glacier'], [500, 'aurora', 'Aurora'],
];
const newSession = () => ({ seconds:0, taps:0, bonusSeconds:0, boostUntil:0, skin:null });

function setNumber(element, number) {
  const text = format(number);
  if (element.textContent !== text) element.textContent = text;
}

function node(tag, name, ...children) {
  const element = document.createElement(tag);
  if (name) element.className = name;
  element.append(...children);
  return element;
}

// Restored milestones are a baseline. A reveal needs new observed work, not
// just a higher historical floor, reconnect or switch back from preview.
export function idleGain(before, after) {
  if (!before || !after || before.account_id !== after.account_id) return 0;
  const prior = idleProgress(before), next = idleProgress(after);
  if (prior.partial || next.partial) return 0;
  const observed = Math.max(0, after.tools.completed_calls - before.tools.completed_calls)
    + Math.max(0, Math.floor(after.human.total/20) - Math.floor(before.human.total/20));
  return Math.max(0, Math.min(observed, next.credits - prior.credits));
}

// The account report is the only source of unlocks. Both play clocks live
// inside this feature instance and disappear when the window is destroyed.
export function createIdleGallery({ onBoost } = {}) {
  let ui, report, source, preview = false, lastPaint = 0;
  const live = newSession();
  const demo = { ...newSession(), preview:true };
  const game = () => preview ? demo : live;

  function paintScore(progress) {
    const state = game();
    const boosted = state.boostUntil > state.seconds;
    setNumber(ui.score, progress.sessionPoints);
    ui.totalPoints = progress.points;
    if (ui.details.open) setNumber(ui.points, progress.points);
    const rate = progress.rate * (boosted ? 2 : 1);
    if (ui.displayRate !== rate) {
      ui.displayRate = rate;
      ui.rate.textContent = '+' + format(rate);
    }
    if (ui.boosted !== boosted) {
      ui.boosted = boosted;
      ui.machine.toggleAttribute('data-idle-boost', boosted);
    }
    // At low rates several readouts show the same integer. Skip the model
    // and locale formatting until the next whole point can be visible.
    const elapsed = state.seconds + state.bonusSeconds;
    ui.nextPoint = (Math.floor(elapsed * progress.rate) + 1) / progress.rate;
    lastPaint = state.seconds;
  }

  function paintFinishes(credits) {
    const available = finishes.filter(([threshold]) => threshold <= (credits ?? 0));
    const skin = available.find(([, key]) => key === game().skin) ?? available.at(-1);
    if (ui.available === available.length && ui.skin === skin) return;
    ui.available = available.length;
    ui.skin = skin;
    ui.machine.dataset.idleSkin = skin[1];
    ui.finishes.forEach((button, i) => {
      button.disabled = i >= available.length;
      button.setAttribute('aria-pressed', String(finishes[i] === skin));
    });
    ui.earned.textContent = `${available.length - 1} / ${finishes.length - 1}`;
  }

  function inspect(index) {
    ui.details.open = true;
    ui.list.querySelector('[aria-current]')?.removeAttribute('aria-current');
    const row = ui.list.children[index];
    row.setAttribute('aria-current','true');
    row.focus({preventScroll:true});
    row.scrollIntoView({block:'nearest'});
  }

  function render(gain = 0) {
    const progress = idleProgress(report, game());
    const { upgrades, level, next, credits, partial } = progress;
    paintScore(progress);
    paintFinishes(credits);
    const signature = [preview, credits, partial, level].join(':');
    if (signature === ui.signature) return;
    ui.signature = signature;
    ui.reveal.replaceChildren();
    if (gain) ui.reveal.append(node('span','','Work credits'), ' +', format(gain),
      ' · ', node('span','','Installed'), ' ', format(level), ' / ', upgrades.length);
    if (gain && !ui.machine.closest('.cs-still,.cs-reduced,[data-preview-paused]')) {
      const parts = ui.contacts.slice(Math.max(0,ui.level-1),level);
      parts.forEach((part,index) => {
        part.getAnimations().forEach(effect=>effect.cancel());
        part.animate([{filter:'brightness(1)'},{filter:'brightness(2.2)'},{filter:'brightness(1)'}],
          {duration:520,delay:index*260/parts.length});
      });
    }
    ui.credit.textContent = credits == null ? '—' : format(credits);
    ui.notice.textContent = preview ? 'Preview only' : credits == null
      ? 'Progress unavailable' : partial ? 'Partial coverage' : '';
    ui.goal.replaceChildren();
    if (next && credits != null) {
      const meter = node('progress');
      meter.max = next.threshold;
      meter.value = credits;
      meter.setAttribute('aria-label', next.label);
      ui.goal.append(node('span', '', 'Next upgrade'), node('strong', '', next.label),
        node('span', '', 'Credits remaining'), node('strong', '', format(progress.remaining)),
        meter, node('span', '', format(credits) + ' / ' + format(next.threshold)));
    }
    // A new credit changes the goal. Only a new tier changes the parts.
    if (ui.level === level) return;
    ui.level = level;
    ui.machine.dataset.idleLevel = String(level);
    ui.machine.style.setProperty('--cs-idle-level', level);
    ui.bonus.textContent = '+' + format(progress.bonus);
    ui.duration.textContent = format(progress.boostDuration);
    ui.count.textContent = `${level} / ${upgrades.length}`;
    ui.wheel.hidden = level < 3;
    ui.pistons.hidden = level < 5;
    const current = [...ui.list.children].indexOf(document.activeElement);
    upgrades.forEach((item,index) => {
      const button = ui.track.children[index];
      button.className = item.unlocked ? 'installed' : item === next ? 'next' : '';
      button.setAttribute('aria-label',item.label+' · '+(item.unlocked ? 'Installed' : 'Locked'));
      ui.contacts[index]?.toggleAttribute('data-next',item===next);
    });
    ui.list.replaceChildren(...upgrades.map((item, index) => {
      const row = node('li', item.unlocked ? 'installed' : item === next ? 'next' : '',
        node('b', '', String(index + 1).padStart(2, '0')),
        node('strong', '', item.label), node('strong', '', '×' + format(item.multiplier)),
        node('span', '', item.unlocked ? 'Installed' : 'Locked'),
        node('span', '', format(item.threshold)));
      if (item.boostDuration) row.append(node('span', 'cs-idle-effect',
        node('span', '', 'Boost duration'), ' ', format(item.boostDuration), ' ', node('span', '', 'seconds')));
      if (item.bonus) row.append(node('span', 'cs-idle-effect',
        node('span', '', 'Boost'), ' +', format(item.bonus), ' × ', format(item.multiplier)));
      const finish = finishes.find(([threshold]) => item.threshold === threshold);
      if (finish) row.append(node('span', 'cs-idle-effect',
        node('span', '', 'Finish'), ' · ', node('span', '', finish[2])));
      row.tabIndex = -1;
      if (upgrades[index+1]) row.append(node('span','cs-idle-effect',
        node('span','','Next upgrade'), ' · ', upgrades[index+1].label, ' · ', format(upgrades[index+1].threshold)));
      return row;
    }));
    if (current>=0) inspect(current);
  }

  function mount(status, machine) {
    const score = node('strong', 'cs-idle-score');
    const points = node('strong'), earned = node('b'), duration = node('b');
    const choices = finishes.map(([threshold, key, label]) => {
      const button = node('button', 'copal-btn', node('span', '', label));
      button.type = 'button';
      button.dataset.clankshopGame = '';
      button.dataset.finish = key;
      if (threshold) button.append(node('small', '', format(threshold)));
      button.addEventListener('click', () => {
        if (ui?.machine !== machine || button.disabled) return;
        game().skin = key;
        paintFinishes(idleProgress(report, game()).credits);
      });
      return button;
    });
    const rate = node('b'), bonus = node('b'), credit = node('b'), count = node('b');
    const notice = node('p'), goal = node('div', 'cs-idle-goal');
    const list = node('ol'), track = node('span', 'cs-idle-strip');
    const contacts = [...machine.querySelectorAll('[data-idle-part]')];
    const wheel = node('span','cs-idle-wheel');
    const pistons = node('span','cs-idle-pistons',node('i'),node('i'));
    wheel.setAttribute('aria-hidden','true');
    pistons.setAttribute('aria-hidden','true');
    machine.append(wheel,pistons);
    const reveal = node('output','cs-idle-gain');
    idleProgress(null).upgrades.forEach((item,index)=>{
      const button=node('button','',String(index+1).padStart(2,'0'));
      button.type='button';
      button.dataset.clankshopGame='';
      button.onclick=()=>{
        if (ui?.machine===machine) inspect(index);
      };
      if (contacts[index]) contacts[index].onclick=button.onclick;
      track.append(button);
    });
    const boost = node('button', 'copal-btn', node('span', '', 'Boost'), ' ', bonus);
    boost.type = 'button';
    boost.dataset.clankshopGame = '';
    boost.addEventListener('click', () => {
      if (ui?.machine !== machine || !machine.isConnected ||
          machine.closest('[data-preview-paused]')) return;
      game().taps++;
      const progress = idleProgress(report, game());
      game().boostUntil = game().seconds + progress.boostDuration;
      paintScore(progress);
      onBoost?.();
    });
    const details = node('details', '', node('summary', '', node('span', '', 'Upgrades'), ' ', count),
      node('p', '', 'Each completed tool or 20 human actions earns one credit. Upgrades install automatically. Points never buy upgrades.'),
      node('div', 'cs-idle-credits', node('span', '', 'Game points'), points),
      node('p', '', node('span', '', 'Boost'), ' ×2 · ', duration, ' ', node('span', '', 'seconds')),
      node('div', 'cs-idle-credits', node('span', '', 'Milestones'), earned),
      node('div', 'cs-idle-finishes', ...choices), list);
    details.addEventListener('toggle', () => {
      if (ui?.details !== details) return;
      if (details.open) setNumber(points, ui.totalPoints);
      else points.textContent = '';
    });
    const gallery = node('section', 'cs-idle-gallery',
      node('div', 'cs-idle-counter',
        node('div', '', node('span', '', 'Session score'), score,
          rate, ' ', node('span', '', 'per second')), boost),
      node('div', 'cs-idle-credits',
        node('span', '', node('span', '', 'Lifetime'), ' · ', node('span', '', 'Work credits')), credit),
      notice, reveal, goal, track, details);
    ui = { machine, score, points, details, duration, earned, finishes:choices, rate, bonus, credit, count,
      notice, goal, track, list, gallery, boost, contacts, wheel, pistons, reveal };
    status.querySelector('h3')?.after(gallery);
    render();
  }

  function update(totals, simulated = false, paused = false) {
    if (ui && ui.boost.disabled !== paused) ui.boost.disabled = paused;
    if (source === totals && preview === simulated) return;
    const switched = report?.account_id !== totals?.account_id;
    const gain = ui && !preview && !simulated ? idleGain(report,totals) : 0;
    if (switched) Object.assign(live, newSession());
    if (ui && (switched || preview !== simulated)) {
      ui.signature=null;
      ui.contacts.forEach(part=>part.getAnimations().forEach(effect=>effect.cancel()));
    }
    if (switched || preview !== simulated) Object.assign(demo, newSession());
    preview = simulated;
    source = totals;
    // During gaps retain only the confirmed installed threshold, never add
    // previously counted actions to the new report or transfer between accounts.
    const previous = idleProgress(report);
    const floor = previous.upgrades[previous.level-1]?.threshold;
    const incoming = idleProgress(totals);
    report = !switched && totals && incoming.partial && floor > (incoming.credits ?? 0)
      ? {...totals, human:{...totals.human, retained_credits:floor}}
      : totals;
    if (ui) render(gain);
  }

  function advance(dt, simulated = false) {
    if (!ui || simulated !== preview || !Number.isFinite(dt) || dt <= 0) return;
    const state = game();
    const boostLeft = Math.max(0, state.boostUntil - state.seconds);
    state.bonusSeconds += Math.min(dt, boostLeft);
    state.seconds += dt;
    if ((boostLeft > 0 && dt >= boostLeft) ||
        (state.seconds - lastPaint >= .2 && state.seconds + state.bonusSeconds >= ui.nextPoint))
      paintScore(idleProgress(report, state));
  }

  function reset() {
    Object.assign(live, newSession());
    Object.assign(demo, newSession());
    lastPaint = 0;
    report = source = null;
    preview = false;
    if (ui) {
      delete ui.machine.dataset.idleBoost;
      render();
      if (!ui.gallery.isConnected) ui = null;
    }
  }

  return { mount, update, advance, reset, unmount() { ui = null; } };
}
