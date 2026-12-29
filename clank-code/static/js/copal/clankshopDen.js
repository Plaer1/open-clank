import { idleProgress } from './clankshopIdleModel.js';

const t = text => globalThis.openClankI18n?.t?.(text) ?? text;
const flavor = {
  manual:'Checking the manual', radio:'Assembling a radio', dial:'Tuning the radio',
  repair:'Opening the repair kit', clipboard:'Holding the clipboard', hand:'Raising a hand',
  tea:'Making tea', water:'Watering the plant', nap:'Recharging', polish:'Polishing the lens',
  window:'Watching the sky', stars:'Counting stars', plane:'Folding a paper plane',
};

export function quietRoutine(hour, recent, random = Math.random) {
  const day = hour >= 6 && hour < 18;
  const choices = ['tea','water','polish','window','nap', ...(day ? ['water','tea'] : ['stars','stars','dial','dial'])];
  if (recent.length >= 2 && !recent.includes('plane') && random() < .06) return 'plane';
  const eligible = choices.filter(id => !recent.includes(id));
  return eligible[Math.floor(random() * eligible.length)];
}

export function denScene({units = [], preview, live, loaded, failures, pending, question, connected, accountId},
    previous, quiet) {
  if (!preview && !accountId) return {pose:'window', fact:'Activity unavailable'};
  if (!preview && pending > 0) return {pose:question ? 'hand' : 'clipboard',
    fact:'Requests to review', count:pending, action:'Review'};
  if (!preview && (!live || !loaded || failures || connected === false || units.some(u => !u.live || u.state === 'unavailable'))) {
    return {pose:'window', fact:!live ? 'Live paused' : 'Activity unavailable', action:live ? 'Reconnect' : 'Live'};
  }
  const failed = units.filter(u => u.state === 'failed');
  const work = units.filter(u => ['working','starting'].includes(u.state));
  const group = failed.length ? failed : work;
  if (!group.length && units.some(u => ['permission','question'].includes(u.state))) {
    return {pose:'window',fact:'Activity unavailable',action:preview ? 'Wave' : 'Reconnect'};
  }
  if (!group.length) return {pose:quiet, quiet:true, fact:'Quiet in followed chats', action:'Wave'};
  const latest = group.reduce((a,b) => {
    const delta = (b.currentArrival ?? 0) - (a.currentArrival ?? 0);
    return delta > 0 || (!delta && b.id === previous) ? b : a;
  });
  const pose = failed.length ? 'repair'
    : /^Tool: (read|grep|glob|webfetch)$/.test(latest.currentAction) ? 'manual'
    : /^Tool: (edit|write)$/.test(latest.currentAction) ? 'radio' : 'dial';
  return {pose, fact:failed.length ? 'Failed workers' : 'Active workers', count:group.length,
    actor:latest.id, ids:group.map(u => u.id), action:preview ? 'Wave' : 'Inspect'};
}

const mug = '<path d="M225 151h15v12h-15zM240 153q11 4 0 7" fill="#62c7e8"/>';
const radio = '<rect x="218" y="149" width="36" height="24" rx="4" fill="#ff776e"/><circle cx="229" cy="161" r="6" fill="#333541"/><path d="M242 157h6m-6 6h6"/>';
const props = {
  tea:mug+'<path class="cs-den-steam" d="M233 145q6-5 0-10" fill="none" stroke="#ffedcb" stroke-width="2"/>',
  manual:'<path d="M205 149l14 4 15-5v18l-15 5-14-6z" fill="#fff4d6"/><path d="M219 153v18m-9-15 4 1m10 3 6-2"/>',
  radio, dial:radio+'<path d="M250 149l12-21m-2 19 5-4m-3 10 7-1" stroke="#faf0c9" stroke-width="2"/>',
  repair:'<path d="M218 155v-18h33v18" fill="#b94b52"/><path d="M218 155h35v16h-35z" fill="#ff776e"/><path d="M231 163h9m-4-5v10" stroke="#fff4d6"/>',
  clipboard:'<path d="M223 147h20v23h-20z" fill="#fff4d6"/><path d="M228 154h9m-9 6h6m-5-13h9" />',
  water:'<path d="M221 142h22v16h-22zM243 151l16-18-15 8" fill="#62c7e8"/><path d="M263 135l3 5m-7 0 2 5" stroke="#62c7e8"/>',
  polish:'<path d="M210 132l12-8 11 19-15 5z" fill="#b7a7e8"/>',
  plane:'<path d="M213 149l48-16-28 31-6-10zM227 154l34-21" fill="#fff4d6"/>',
};

// Only static illustration fragments enter the SVG. Live data stays in text nodes.
function loft(landmark) {
  return `<svg viewBox="0 0 400 226" aria-hidden="true">
<defs>
<linearGradient id="cs-den-sky" x2="0" y2="1"><stop stop-color="var(--cs-sky,#253454)"/><stop offset=".7" stop-color="var(--cs-haze,#956a99)"/><stop offset="1" stop-color="#ff976b"/></linearGradient>
<pattern id="cs-den-planks" width="52" height="16" patternUnits="userSpaceOnUse"><path fill="var(--cs-factory,#383139)" stroke="#241f29" d="M0 0h52v16H0z"/><path stroke="#594445" d="M2 2h48"/></pattern>
<radialGradient id="cs-den-light"><stop stop-color="#ffc66b" stop-opacity=".25"/><stop offset="1" stop-color="#ffbf68" stop-opacity="0"/></radialGradient>
</defs>
<g stroke="#11131c" stroke-width="3">
<rect width="400" height="226" fill="var(--cs-office,#302e39)"/><path d="M0 174h400v52H0z" fill="url(#cs-den-planks)"/>
<path d="M0 12h400M14 12v150h372V12" stroke="#1c1d25" stroke-width="11" fill="none"/>
<rect x="121" y="23" width="158" height="116" rx="19" fill="#595469"/>
<rect x="128" y="30" width="144" height="102" rx="13" fill="url(#cs-den-sky)"/>
<g transform="translate(143 48)" stroke="none">${landmark()}</g>
<path d="M142 54l15-17m-11 24 20-23" stroke="var(--cs-reflection,#fff4d6)" opacity=".4"/>
<path class="cs-den-shade" fill="#51608b" d="M125 30h150v18H125zM140 30v18m26-18v18m26-18v18m26-18v18m26-18v18"/>
<path d="M171 31v99m58-99v99M129 80h141" stroke-width="5"/>
<path d="M33 81h73v7H33z" fill="#b5744d"/><path d="M44 56v22m9-19v19m6-25 8 24" stroke-width="7" stroke="#ed6ab0"/>
<g transform="translate(10 50)"><path d="M76 65h21l-4 14H80z" fill="#ff776e"/><path d="M86 64Q66 46 81 46l6 14q7-29 16-14l-13 18" fill="#a4d958"/>
</g><circle cx="77" cy="133" r="69" fill="url(#cs-den-light)" stroke="none"/>
<path d="M41 178v-39h78v39" fill="#704847"/><rect x="31" y="133" width="97" height="10" rx="3" fill="#c78650"/>
<path d="M50 152h60M50 166h60" stroke="#392633"/><path d="M73 151h12m-12 14h12" stroke="#fac25c"/>
<path d="M45 131l16-30 15 5" fill="none" stroke="#e4a34b" stroke-width="5"/><path d="M67 114q6-25 22-8l3 7z" fill="#f6be48"/>

<path d="M107 131q-3-18 8-19 9-1 9 7l6-4-6 14z" fill="#f4ead2"/>
<path class="cs-den-coil" d="M49 124l11 3m-8-9 10 3m-7-10 10 3" stroke="#ed9661"/>
<path d="M290 91h81v7h-81z" fill="#b5744d"/>
<g class="cs-den-fan"><path d="M355 90h16m-8 0V69"/><circle cx="363" cy="69" r="16" fill="#62c7e8"/>
<path d="M363 69q-13-15 0-11zm0 0q17-5 11 5zm0 0q-3 15-10 7z" fill="#555"/></g>
<rect x="294" y="44" width="65" height="45" rx="3" fill="#a77950"/><rect x="299" y="49" width="55" height="35" fill="#263454"/>
<path d="M301 80l19-19 9 9 9-8 14 18" fill="#62c7e8" stroke="none"/><circle cx="342" cy="57" r="5" fill="#f6be48" stroke="none"/>
<rect x="284" y="123" width="88" height="55" rx="16" fill="#834958"/>
<path d="M290 147q28-9 76 0v20h-76z" fill="#ff776e"/><path d="M306 123q-9 11 3 22l26-3-5-17z" fill="#b7a7e8"/>
<path d="M281 168v-21q3-10 13-5l4 26h57l3-24q10-7 16 3v26h-93z" fill="#b45759"/>
<ellipse cx="201" cy="193" rx="98" ry="19" fill="#366278"/><ellipse cx="201" cy="193" rx="86" ry="14" fill="none" stroke="#62c7e8" stroke-width="2"/>
<g class="cs-den-mug" transform="translate(-100 -31)">${mug}</g>
<g class="cs-den-resident">
<g class="cs-den-body"><ellipse cx="199" cy="190" rx="31" ry="5" fill="#151924" stroke="none"/>
<path class="cs-den-feet" d="M187 167l-3 18h-7v5h17l3-18m15-5 3 18h7v5h-17l-3-18" fill="#8d909e"/>
<g class="cs-den-arms"><path d="M182 145l-11 20 6 6 12-19m27-7 10 17 7-1" stroke-width="8" fill="none"/>
<path d="M182 145l-11 20 6 6 12-19m27-7 10 17 7-1" stroke="#9496a3" stroke-width="4" fill="none"/>
</g><path d="M183 140h34l3 23-9 12h-22l-8-12z" fill="#f6be48"/><path d="M195 157l5 5 7-8" fill="none"/>
<g class="cs-den-head"><path d="M199 102V89h10" fill="none"/><circle cx="211" cy="89" r="4" fill="#62c7e8"/>
<path d="M170 113l12-14h34l14 14v22l-14 11h-33l-13-11z" fill="#f6be48"/>
<path d="M176 117h48v15l-8 7h-33l-7-7z" fill="#171921"/>
<circle class="cs-den-pupil" cx="200" cy="127" r="7" fill="#62c7e8" stroke="none"/>
<path d="M182 110h28" stroke="#fff0b1"/></g>
<g class="cs-den-prop"></g>
<path class="cs-den-greeting" d="M216 150l20-5 1-21m-7 5 7 5 8-7" fill="none" stroke="#e5b74b" stroke-width="7"/>
</g></g>
<path d="M134 177h119v8H134zm7 8v19h8v-19m88 0v19h8v-19" fill="#b97a55"/>
</g></svg>`;
}

export function createDen({el, review, inspect, reconnect, landmark, random = Math.random}) {
  const room = el('div',{class:'cs-den-room'});
  room.innerHTML = loft(landmark);
  const tap = el('button',{type:'button',class:'cs-den-tap'});
  room.append(tap);
  const title = el('strong'), status = el('div',{role:'status'});
  const action = el('button',{type:'button',class:'copal-btn'});
  const node = el('section',{class:'cs-den','data-clankshop-game':''},room,
    el('footer',{},el('div',{},title,status),action));
  const prop = room.querySelector('.cs-den-prop');
  let visible = false, pressed, snapshot, scene, timer, due = 0, routine, recent = [], credits = 0;
  let lastCompletion, nodUntil = 0, waveUntil = 0, cup = false, lastReport;

  function reset() {
    clearTimeout(timer);
    if (pressed) pressed = true;
    snapshot = scene = routine = lastReport = lastCompletion = null;
    recent = [];
    credits = due = nodUntil = waveUntil = 0;
    cup = false;
    title.textContent = status.textContent = action.textContent = prop.textContent = '';
    tap.disabled = action.disabled = true;
    room.hidden = true;
    node.className = 'cs-den';
    delete node.dataset.pose;
  }
  function paint() {
    clearTimeout(timer);
    if (!snapshot || !visible) return;
    const now = performance.now(), {reduced, paused, preview, report} = snapshot;
    const completionKey = typeof snapshot.completionKey === 'string' && snapshot.completionKey;
    const moving = !reduced && !paused;
    const next = denScene(snapshot,scene?.actor,routine);
    if (report && report !== lastReport && !preview && snapshot.accountId) {
      credits = Math.max(credits,idleProgress(report).credits ?? 0);
      lastReport = report;
    }
    if (moving && (scene?.quiet || scene?.actor) && next.quiet && !preview && completionKey && completionKey !== lastCompletion) {
      nodUntil = now + 1400;
      if (scene.actor && scene.pose !== 'repair') routine = scene.pose;
      due = nodUntil;
    }
    if (completionKey) lastCompletion = completionKey;
    if (!next.quiet || !moving) nodUntil = 0;
    if (next.quiet) {
      if (!routine || (moving && now >= due)) {
        routine = quietRoutine(new Date().getHours(), recent, random);
        recent = [routine, ...recent.slice(0,1)];
        due = now + 20000 + random() * 30000;
        cup = routine === 'tea';
      }
      next.pose = routine;
    }
    if (next.action === 'Review' || !next.action || paused) waveUntil = 0;
    const wave = waveUntil > now, nod = nodUntil > now;
    node.classList.toggle('cs-den-still',!moving);
    node.classList.toggle('cs-den-wave',wave);
    node.classList.toggle('cs-den-nod',nod);
    node.classList.toggle('cs-den-cup',cup && next.pose !== 'tea');
    node.classList.toggle('cs-den-copper',credits >= 1);
    node.classList.toggle('cs-den-wheel',credits >= 10);
    node.classList.toggle('cs-den-solar',credits >= 10000);
    if (scene?.pose !== next.pose) {
      node.classList.toggle('cs-den-step',!!scene && !['hand','clipboard'].includes(next.pose)
        && [scene.pose,next.pose].some(id => ['water','tea','nap'].includes(id)));
      node.dataset.pose = next.pose;
      prop.innerHTML = props[next.pose] || '';
    }
    room.hidden = false;
    const fact = (preview ? t('Preview') + ' · ' : '') + t(next.fact) + (next.count ? ' · '+next.count : '');
    if (status.textContent !== fact) status.textContent = fact;
    const description = t(wave ? 'Waving back' : nod ? 'A satisfied nod' : flavor[next.pose]);
    if (title.textContent !== description) title.textContent = description;
    action.hidden = !next.action;
    action.disabled = tap.disabled = !next.action || !!paused;
    const label = next.action ? t(next.action) : '';
    if (action.textContent !== label) action.textContent = label;
    tap.setAttribute('aria-label', t(next.action === 'Review' ? 'Review' : 'Wave at the clanker'));
    scene = next;
    const wake = Math.min(next.quiet && moving ? due : Infinity, wave ? waveUntil : Infinity);
    if (Number.isFinite(wake)) timer = setTimeout(paint, Math.max(1,wake-now));
  }
  // A press can straddle a permission refresh or account change.
  function target() {
    return JSON.stringify([snapshot?.accountId, snapshot?.pendingKey, scene?.action, scene?.ids]);
  }
  function remember() { pressed = target(); }
  function activate(event) {
    const stale = event.detail && pressed && pressed !== target();
    pressed = null;
    if (stale) return paint();
    if (!visible || !scene || snapshot.paused) return;
    if (scene.action === 'Review') return review(snapshot.pendingKey,snapshot.accountId);
    if (event.currentTarget === action) {
      if (scene.action === 'Inspect') return inspect(scene.ids,snapshot.accountId);
      if (scene.action !== 'Wave') return reconnect();
    }
    if (scene.pose === 'nap') {
      routine = 'polish';
      due = performance.now() + 20000;
    }
    waveUntil = performance.now()+1200;
    paint();
  }
  node.addEventListener('pointerdown',remember);
  tap.addEventListener('click',activate);
  action.addEventListener('click',activate);
  reset();
  return {
    node, reset,
    update(input) {
      if (input.accountId !== snapshot?.accountId || !!input.preview !== !!snapshot?.preview) reset();
      snapshot = input;
      paint();
    },
    setVisible(value) {
      if (visible === value) return;
      visible = value;
      if (!visible) {
        clearTimeout(timer);
        waveUntil = nodUntil = due = 0;
        node.classList.add('cs-den-still');
      } else {
        scene = null;
        paint();
      }
    },
    dispose() {
      reset();
      node.removeEventListener('pointerdown',remember);
      tap.removeEventListener('click',activate);
      action.removeEventListener('click',activate);
      node.remove();
    },
  };
}
