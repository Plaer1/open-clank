import { createOpenClankWindow } from './copal/windows.js';
import { mountLearningExtensions } from './copal/learningExtensions.js';
import { mountLearningArtifacts } from './learningArtifacts.js';
import { mountAnswerMedia } from './answerMedia.js';

function el(root, tag, text = '') {
  const n = document.createElement(tag);
  n.textContent = text;
  root.append(n);
  return n;
}
function button(root, label, click) {
  const n = el(root, 'button', label);
  n.type = 'button';
  n.className = 'admin-btn-sm';
  n.onclick = click;
  return n;
}
function field(root, label, value = '', rows = 2) {
  const l = el(root, 'label', label);
  l.style.display = 'block';
  const n = el(l, 'textarea');
  n.rows = rows;
  n.setAttribute('aria-label',label);
  n.defaultValue = value;
  n.style.cssText = 'display:block;width:100%;box-sizing:border-box;resize:vertical';
  return n;
}
function select(root, label, values, value) {
  const n = el(el(root, 'label', label + ' '), 'select');
  n.setAttribute('aria-label', label);
  for (const v of values) n.add(new Option(v, v));
  if (value != null) n.value = value;
  return n;
}
function toggle(root, label, checked = false) {
  const n = el(el(root, 'label', label), 'input');
  n.type = 'checkbox';
  n.checked = checked;
  return n;
}
function section(root, label, open = false) {
  const n = el(root, 'details');
  n.open = open;
  el(n, 'summary', label);
  return n;
}
function transcript(e) {
  return [e.kind + (e.node ? ' · ' + e.node : ''), e.text, ...(e.choices || []),
    ...(e.correction ? ['Correction to ' + e.correction] : []),
    ...['reasoning','confidence','signal','help','miss','observations'].filter(k => e[k]).map(k => k + ' · ' + e[k]),
    typeof e.correct === 'boolean' ? (e.correct ? 'Correct' : 'Needs work') : '',
  ].filter(Boolean).join('\n');
}
function download(s) {
  const lines = ['# Lesson', ...(s.plan || []).map(n => '- ' + n.id + ' · ' + n.title + ' ← ' + n.requires.join(', '))];
  for (const e of s.history) {
    lines.push('', '## ' + e.kind + ' · ' + e.id, '', ...transcript(e).split('\n').map(line => '    ' + line));
    if (e.drawing) lines.push('', '![Drawing ' + e.drawing.revision + '](' + e.drawing.data_url + ')');
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([lines.join('\n')], {type:'text/markdown'}));
  link.download = 'lesson.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function openLearningDock({apiBase, scope, current}) {
  const abort = new AbortController();
  const active = () => !abort.signal.aborted && current();
  let media, extensions, artifacts, s, target, busy = false;
  const drafts = new Map();
  function remember() {
    for (const n of content.querySelectorAll('textarea[data-draft]')) drafts.set(n.dataset.draft,n.value);
  }
  const panel = createOpenClankWindow({id:'learning-dock', label:'Learn', subtitle:'Saved chat · practice only',
    accountScope:scope.account, workspaceScope:scope.workspace, navigationChrome:false, chatVisibleMaximize:true,
    onClosed() {
      abort.abort();
      media?.dispose();
      extensions?.();
      artifacts?.();
      panel.destroy();
    }});
  const root = el(panel.body, 'div');
  root.style.cssText = 'overflow:auto;min-width:0;flex:1;padding:12px;overflow-wrap:anywhere;line-height:1.55';
  const status = el(root, 'p');
  status.setAttribute('role','status');
  button(root, 'Refresh', () => load());
  const content = el(root, 'section');
  const cardArea = el(root, 'section');
  const tools = el(root, 'section');
  const url = apiBase + '/api/session/' + encodeURIComponent(scope.chat) + '/lesson';

  async function load(action, data = {}) {
    if (!active() || busy) return;
    remember();
    busy = true;
    content.inert = cardArea.inert = true;
    status.textContent = action ? 'Saving…' : 'Opening…';
    try {
      const res = await fetch(url, {signal:abort.signal, method:action ? 'PATCH' : 'GET',
        headers:{'X-Copal-Account':scope.account, 'Content-Type':'application/json'},
        body:action ? JSON.stringify({...data, action, revision:s.revision}) : undefined});
      const result = await res.json();
      if (!active()) return;
      if (!res.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'Open a saved chat.');
      if (!extensions) {
        extensions = mountLearningExtensions(tools,{chatId:scope.chat, accountId:scope.account,
          workspace:scope.workspace || 'default', isCurrent:active});
        artifacts = mountLearningArtifacts(el(tools, 'section'),{sessionId:scope.chat, accountId:scope.account,
          signal:abort.signal, isCurrent:active, onReference:ref => media?.setReference(ref)});
      }
      if (action === 'note') drafts.delete('note');
      if (action === 'start') { drafts.delete('goal'); drafts.delete('material'); }
      if (action === 'submit' || action === 'conclude') {
        for (const k of drafts.keys()) if (k.startsWith('problem-')) drafts.delete(k);
      }
      s = result;
      status.textContent = 'Practice does not grant course credit.';
      if (action?.startsWith('card')) renderCards(true);
      else if (action !== 'intensity') render(['stuck','pauseProblem','correct'].includes(action));
    } catch (err) {
      if (active()) status.textContent = err.message;
    } finally {
      busy = false;
      content.inert = cardArea.inert = false;
    }
  }

  function render(keepDrawing = false) {
    const source = keepDrawing ? media?.attachment()?.data_url : undefined;
    media?.dispose();
    content.replaceChildren();
    const log = section(content, 'Lesson history · ' + s.history.length);
    const anchors = new Map();
    for (const e of s.history) {
      const p = el(log, 'p', transcript(e));
      p.style.whiteSpace = 'pre-wrap';
      if (e.node && e.lesson === s.lesson) anchors.set(e.node, p);
      if (['answer','attempt','lesson','resolve','repair','verdict'].includes(e.kind)) {
        button(p,'Correct', event => {
          event.currentTarget.remove();
          const edit = field(p,'Correction');
          button(p,'Save correction',() => load('correct',{id:e.id,note:edit.value}));
          edit.focus();
        });
      }
      if (e.drawing) {
        const img = el(log, 'img');
        img.style.maxWidth = '100%';
        img.src = e.drawing.data_url;
        img.alt = 'Drawing revision ' + e.drawing.revision;
        el(log, 'small', img.alt);
      }
    }
    if (s.history.length) button(content, 'Export Markdown', () => download(s));
    const start = section(content, s.phase ? 'New lesson' : 'Teach me', !s.phase && !s.problem && !target);
    el(start,'p','Your goal, supplied material and answers go to the configured learning models. Drawings stay in the chat record.');
    const goal = field(start, 'What would you like to learn?', '', 1);
    const material = field(start, 'Material to share with the tutor (optional)');
    const skip = toggle(start, 'Skip diagnosis');
    button(start, 'Start lesson', () => load('start',{goal:goal.value, material:material.value, skip:skip.checked}));
    const intensity = select(start, 'Teaching style', ['gentle','direct','challenging'], s.intensity || 'direct');
    intensity.onchange = () => load('intensity',{intensity:intensity.value});
    if (s.goal) el(content, 'h3', s.goal);
    if (s.strands?.length) {
      const diagnosis = section(content, 'Diagnostic report');
      for (const r of s.strands) el(diagnosis, 'p', r.strand + ' · Accepted — ' + r.accepted + ' · Gap — ' + r.gap);
    }
    if (s.plan?.length) {
      const map = section(content, 'Prerequisites', ['plan','next'].includes(s.phase) && !s.problem);
      const done = new Set(s.history.filter(e => e.kind === 'passed' && e.lesson === s.lesson).map(e => e.node));
      for (const n of s.plan) {
        const row = el(map, 'p', (done.has(n.id) ? '✓ ' : '') + n.id + ' · ' + n.title +
          (n.requires.length ? ' ← ' + n.requires.join(', ') : ''));
        if (anchors.has(n.id)) button(row, 'History', () => { log.open = true; anchors.get(n.id).scrollIntoView(); });
        if (!s.problem && ['plan','next'].includes(s.phase)) {
          button(row, 'Learn', () => load('begin',{node:n.id})).disabled = !n.requires.every(id => done.has(id));
        }
        if (!s.problem) button(row, 'Practice prerequisite', () => load('practice',{node:n.id}));
      }
      if (!s.problem && s.phase === 'plan') {
        const change = field(map, 'Request a change', '', 1);
        button(map, 'Revise plan', () => load('revise',{revisionText:change.value}));
      }
    }
    const note = field(section(content, 'Reading notes'), 'Note for this chat');
    button(note.parentElement, 'Save note', () => load('note',{note:note.value, drawing:media.attachment()}));
    const fields = [];
    if (!s.problem && ['predict','check','diagnose'].includes(s.phase)) {
      const step = s.history.findLast(e => ['lesson','repair','resolve'].includes(e.kind) && e.lesson === s.lesson);
      if (step) el(content, 'p', step.text).style.whiteSpace = 'pre-wrap';
      const q = s.phase === 'check' ? section(content, 'Reveal a fresh check') : content;
      el(q, 'strong', s.question);
      const choices = s.choices.map(v => toggle(el(q, 'div'), v));
      const response = answerFields(q, fields, !choices.length);
      const submit = abstain => load('answer',{...response(), abstain, drawing:media.attachment(),
        selected:choices.flatMap((c,i) => c.checked ? [i] : [])});
      button(q, 'Submit answer', () => submit(false));
      button(q, 'I don’t know', () => submit(true));
      if (s.phase === 'diagnose') button(q, 'Skip diagnosis', () => load('skip'));
    }
    if (s.phase === 'next') el(content,'p',s.history.findLast(e => e.kind === 'passed').text);
    practice(content, s, fields, target, load, () => media.attachment());
    note.dataset.draft = 'note';
    goal.dataset.draft = 'goal';
    material.dataset.draft = 'material';
    const key = s.problem ? 'problem-' + s.problem.id : 'lesson-' + s.history.findLast(
      e => ['predict','diagnose','check'].includes(e.kind))?.id;
    fields.forEach((n,i) => { n.dataset.draft = key + '-' + i; });
    for (const n of content.querySelectorAll('textarea[data-draft]')) {
      if (drafts.has(n.dataset.draft)) n.value = drafts.get(n.dataset.draft);
    }
    media = mountAnswerMedia({host:el(content,'section'), fields:[...fields,note], source, isCurrent:active});
    renderCards(false);
  }

  function renderCards(showCards) {
    cardArea.replaceChildren();
    const cards = section(cardArea,'Cards · ' + s.cards.filter(c => c.due && !c.archived).length + ' due', showCards);
    decks(cards, s, target, load, active);
  }

  return {active, close:() => panel.requestClose(), show(selection) {
    panel.show();
    if (selection) { remember(); target = selection; }
    if (!s) load();
    else if (selection && !busy) render(true);
  }};
}

function answerFields(root, fields, free) {
  const a = free ? field(root, 'Your answer') : null;
  const r = field(root, 'Your reasoning (optional)');
  const c = select(root, 'Confidence', ['low','unsure','high'], 'unsure');
  if (a) fields.push(a);
  fields.push(r);
  return () => ({answer:a?.value, reasoning:r.value, confidence:c.value});
}

function practice(root, s, fields, target, load, drawing) {
  const p = s.problem;
  const pane = section(root, 'Practice', !!p || !!target || !s.phase);
  if (!p) {
    el(pane,'p','Practice and coding prompts go to the configured learning models. Code attempts stay in this chat.');
    const topic = field(pane, 'Claim or chain to practice', [...(target?.premises || []),target?.text].filter(Boolean).join(' → '));
    for (const [label, action] of [['Practice','practice'],['Coding challenge','coding']]) {
      button(pane,label, () => load(action,{topic:topic.value, target:topic.value === topic.defaultValue ? target?.target : undefined}));
    }
    for (const result of (s.results || []).slice().reverse()) {
      const r = el(pane,'p',[result.question, result.outcome, result.help, result.miss, 'Retest ' + result.retest].filter(Boolean).join(' · '));
      if (result.reference) el(section(r,'Worked solution'),'pre',result.reference).style.whiteSpace = 'pre-wrap';
      if (result.retest === 'scheduled') button(r,'Retest',() => load('retest',{id:result.id}));
    }
    return;
  }
  el(pane,'h3',p.question);
  button(pane,p.paused ? 'Resume' : 'Pause', () => load('pauseProblem'));
  if (p.paused) return;
  for (const e of s.history.filter(e => e.problem === p.id && e.kind !== 'problem')) {
    el(pane,'p',transcript(e)).style.whiteSpace = 'pre-wrap';
  }
  if (p.role === 'coding') {
    el(pane,'p','Manual review only. Run tests in your approved environment and record what happened.');
    el(pane,'pre',p.tests).style.whiteSpace = 'pre-wrap';
    const last = s.history.findLast(e => e.problem === p.id && e.kind === 'attempt');
    const code = field(pane,'Code',last?.text || p.starter,8);
    const reasoning = field(pane,'Your reasoning');
    const observations = field(pane,'Test observations');
    fields.push(code,reasoning,observations);
    const verdict = select(pane,'Manual verdict',['choose','pass','fail']);
    const miss = select(pane,'If failed',['cue','discrimination','execution','careless','structural']);
    const feedback = field(pane,'First failed move or evidence of success');
    button(pane,'Record attempt',() => load('submit',{answer:code.value, reasoning:reasoning.value,
      observations:observations.value, verdict:verdict.value, feedback:feedback.value, miss:miss.value, drawing:drawing()}));
  } else {
    const answer = answerFields(pane, fields, true);
    button(pane,'Submit attempt', () => load('submit',{...answer(),drawing:drawing()}));
  }
  const difficulty = field(pane,'Where are you stuck?', '', 1);
  if (!p.correct) button(pane, 'Get a hint', () => load('stuck',{difficulty:difficulty.value}));
  const end = section(pane,'Conclude practice');
  const outcome = select(end,'Outcome', [...(p.correct ? ['solved'] : []),'moved on','surrendered']);
  const retest = toggle(end,'Schedule a fresh retest',!!p.help || !p.correct);
  button(end,'Conclude',() => load('conclude',{outcome:outcome.value,retest:retest.checked}));
}

function decks(root, s, target, load, active) {
  const add = section(root,'Add or edit a card');
  const name = field(add,'Deck','General',1);
  const front = field(add,'Cue',target?.premises?.join(' → '));
  const back = field(add,'Answer',target?.text);
  const file = el(el(add,'label','Use a text file as the answer '),'input');
  file.type = 'file';
  file.accept = '.txt,.md,text/plain';
  const preview = el(add,'p');
  let editing;
  file.onchange = async () => {
    const f = file.files[0];
    if (!f || f.size > 6000) { preview.textContent = 'Choose a short text file.'; return; }
    const value = await f.text();
    if (active() && file.files[0] === f) {
      back.value = value;
      preview.textContent = 'Review and trim to 1500 characters before adding.';
    }
  };
  button(add,'Preview',() => { preview.textContent = front.value + ' → ' + back.value; });
  const save = button(add,'Add card',() => load(editing ? 'cardEdit' : 'cardAdd',
    {id:editing, deck:name.value, front:front.value, back:back.value}));
  const options = section(root,'FSRS-6 schedule');
  const inputs = {};
  for (const [key,label] of Object.entries({retention:'Retention (0.70–0.99)',learning:'Learning steps (minutes)',
    relearning:'Relearning steps (minutes)',hour:'Local day starts at hour (0–23)',zone:'Time zone'})) {
    inputs[key] = field(options,label,s.options[key],1);
  }
  button(options,'Use device zone',() => { inputs.zone.value = Intl.DateTimeFormat().resolvedOptions().timeZone; });
  button(options,'Save schedule',() => load('cardSettings',{retention:Number(inputs.retention.value),
    hour:Number(inputs.hour.value),zone:inputs.zone.value,learning:inputs.learning.value.split(',').map(Number),
    relearning:inputs.relearning.value.split(',').map(Number)}));
  for (const c of [...s.cards].sort((a,b) => Number(b.due) - Number(a.due))) {
    const row = section(root,(c.archived ? 'Archived' : c.due ? 'Due' : 'Extra') + ' · ' + c.decks.join(', ') + ' · ' + c.front);
    el(row,'p',c.back);
    el(row,'p',c.rated + ' rated · ' + c.again + ' again · ' + c.extra + ' extra · ' + new Date(c.date).toLocaleString());
    if (!c.archived) {
      ['Unrated','Again','Hard','Good','Easy'].forEach((label,rating) => {
        if (!rating || c.due) button(row,label,() => load('cardRate',{id:c.id,rating}));
      });
      button(row,'Edit',() => {
        editing = c.id;
        front.value = c.front;
        back.value = c.back;
        name.value = c.decks[0];
        save.textContent = 'Save edit';
        add.open = true;
        front.focus();
      });
    }
    button(row,c.archived ? 'Restore' : 'Archive', () => load('cardArchive',{id:c.id}));
  }
}
