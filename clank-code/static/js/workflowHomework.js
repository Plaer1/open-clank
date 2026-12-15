// Unsent edits survive Status closing and are isolated by account and chat.
const drafts = new Map();
const flags = ['yes', 'no', 'maybe'];
const fields = ['id', 'title', ...flags, 'text', 'revision'];
const endpoint = chat => '/api/session/' + encodeURIComponent(chat) + '/homework';

function element(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
}

function button(text, onClick) {
  const el = element('button', text);
  el.type = 'button';
  el.addEventListener('click', onClick);
  return el;
}

async function request(url, method = 'GET', body) {
  const response = await fetch(url, {method, credentials:'same-origin', cache:'no-store',
    ...(body && {headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)})});
  if (!response.ok) throw Object.assign(new Error('Homework request failed'), {status:response.status});
  return response.json();
}

export async function homeworkExport(questions, format) {
  if (format === 'json') return JSON.stringify({questions}, null, 2) + '\n';
  if (format === 'md') {
    // Indented blocks preserve arbitrary prompt/answer text as literal Markdown.
    const literal = value => String(value).split(/\r\n?|\n/).map(line => '    ' + line).join('\n');
    return ['# Homework', ...questions.map((q,i) => [
      '## Question ' + (i + 1), literal(q.title),
      flags.map(key => '- [' + (q[key] ? 'x' : ' ') + '] ' + key).join('\n'),
      literal(q.text)
    ].join('\n\n'))].join('\n\n') + '\n';
  }
  const {encodeToonSubset} = await import('./vendor/homework-toon.js');
  if (!questions.length) return encodeToonSubset('{"questions":[]}').text;
  // Encode cells separately so long questionnaires stay within the engine's per-input limit.
  const rows = questions.map(q => fields.map(key => {
    const encoded = encodeToonSubset(JSON.stringify([q[key]]))?.text;
    if (!encoded?.startsWith('[1]: ')) throw new Error('Unsupported TOON value');
    return encoded.slice(5);
  }).join(','));
  return 'questions[' + rows.length + ']{' + fields.join(',') + '}:\n  ' + rows.join('\n  ');
}

export function mountWorkflowHomework(section, scope, {signal, current, scopeCurrent}) {
  const key = JSON.stringify([scope.account,scope.chat]);
  const url = endpoint(scope.chat);
  const {body, tools} = section;
  const toggle = button('Open homework', open);
  toggle.setAttribute('aria-expanded','false');
  tools.append(toggle);
  let loaded = false;
  let loading = false;
  let questions = [];
  const cards = new Map();
  const timers = new Map();
  const pending = () => drafts.get(key);
  const message = element('p');
  message.setAttribute('role','status');
  const list = element('div');
  const exports = element('div');
  exports.className = 'chat-workspace-tools';
  let composing = false;

  function forget(id, draft) {
    if (pending()?.get(id) !== draft) return;
    pending().delete(id);
    if (!pending().size) drafts.delete(key);
  }

  function paint(id) {
    const card = cards.get(id);
    if (!card || !current()) return;
    const draft = pending()?.get(id);
    card.status.textContent = draft?.conflict ? 'Changed elsewhere. Review the saved answer below.' :
      draft?.error ? 'Save failed. Your edit is kept in this chat tab.' :
      draft?.flight ? 'Saving…' : draft ? 'Unsaved changes' : 'Saved';
    card.retry.hidden = !draft?.error;
    card.resolve.hidden = !draft?.conflict;
    if (draft?.conflict) {
      const remote = draft.conflict;
      const chosen = flags.filter(flag => remote[flag]);
      const answer = element('bdi', remote.text || '(empty)');
      if (remote.text) answer.dataset.userContent = '';
      card.remote.replaceChildren(element('span','Saved choices'), ': ');
      chosen.forEach((flag,index) => {
        if (index) card.remote.append(' · ');
        card.remote.append(element('span',flag[0].toUpperCase() + flag.slice(1)));
      });
      if (!chosen.length) card.remote.append(element('span','None'));
      card.remote.append(element('br'), element('span','Saved text'), ': ', answer);
    }
    for (const control of exports.children) control.disabled = !!pending()?.size;
  }

  async function save(id) {
    const draft = pending()?.get(id);
    if (!draft || draft.flight || draft.conflict || !scopeCurrent()) return;
    clearTimeout(timers.get(id));
    const patch = {...draft.changes};
    draft.error = false;
    draft.flight = (async () => {
      try {
        const {question} = await request(url + '/' + encodeURIComponent(id), 'PATCH', {revision:draft.revision, ...patch});
        draft.revision = question.revision;
        for (const field of Object.keys(patch)) {
          if (draft.changes[field] === patch[field]) delete draft.changes[field];
        }
        const saved = questions.find(q => q.id === id);
        if (saved) Object.assign(saved, question);
        if (!Object.keys(draft.changes).length) forget(id, draft);
      } catch (err) {
        draft.error = true;
        if (err.status === 409 && scopeCurrent()) {
          try {
            const {questions:fresh} = await request(url);
            draft.conflict = fresh.find(q => q.id === id);
            draft.error = !draft.conflict;
          } catch {}
        }
      }
    })();
    paint(id);
    await draft.flight;
    draft.flight = null;
    paint(id);
    if (pending()?.get(id) === draft && !draft.conflict && !draft.error) void save(id);
  }

  function change(q, field, value) {
    if (!current()) return;
    if (!pending()) drafts.set(key, new Map());
    if (!pending().has(q.id)) pending().set(q.id, {revision:q.revision, changes:{}});
    const draft = pending().get(q.id);
    draft.changes[field] = value;
    clearTimeout(timers.get(q.id));
    timers.set(q.id, setTimeout(() => { if (current()) void save(q.id); }, 350));
    paint(q.id);
  }

  function renderCard(q) {
    const view = {...q,...pending()?.get(q.id)?.changes};
    const root = element('fieldset');
    root.className = 'workflow-homework-card';
    const title = element('legend',q.title);
    title.setAttribute('data-user-content','');
    root.append(title);
    for (const field of flags) {
      const label = element('label');
      const control = element('input');
      control.type = 'checkbox';
      control.checked = view[field];
      control.onchange = () => change(q,field,control.checked);
      label.append(control, field[0].toUpperCase() + field.slice(1));
      root.append(label);
    }
    const label = element('label','Answer');
    const input = element('textarea');
    input.maxLength = 8192;
    input.value = view.text;
    input.oninput = () => change(q,'text',input.value);
    label.append(input);
    root.append(label);
    const status = element('span');
    status.setAttribute('role','status');
    const retry = button('Retry save', () => void save(q.id));
    const resolve = element('div');
    const remote = element('p');
    function resolveConflict(keepLocal) {
      const draft = pending()?.get(q.id);
      if (!draft?.conflict || !current()) return;
      Object.assign(q,draft.conflict);
      draft.revision = q.revision;
      draft.conflict = null;
      if (!keepLocal) forget(q.id,draft);
      root.replaceWith(renderCard(q));
      if (keepLocal) void save(q.id);
    }
    resolve.append(remote, button('Use saved answer', () => resolveConflict(false)),
      button('Apply my edits', () => resolveConflict(true)));
    root.append(status,retry,resolve);
    cards.set(q.id,{root,status,retry,resolve,remote});
    paint(q.id);
    return root;
  }

  async function open() {
    if (loading || !current()) return;
    loading = true;
    toggle.disabled = true;
    section.root.classList.add('workflow-homework-open');
    body.replaceChildren(message);
    message.textContent = 'Loading homework…';
    try {
      await Promise.all(Array.from(pending()?.values() || [], draft => draft.flight));
      if (!current()) return;
      const data = await request(url);
      if (!current()) return;
      questions = data.questions;
      for (const q of questions) {
        const draft = pending()?.get(q.id);
        if (draft && draft.revision !== q.revision) draft.conflict = q;
      }
      list.replaceChildren(...questions.map(renderCard));
      const form = element('form');
      const label = element('label','New question');
      const input = element('textarea');
      input.maxLength = 512;
      input.required = true;
      label.append(input);
      const add = element('button','Add question');
      add.type = 'submit';
      form.append(label,add);
      let attempt;
      form.onsubmit = async event => {
        event.preventDefault();
        const title = input.value.trim();
        if (!title || composing || !current()) return;
        if (attempt?.title !== title) attempt = {id:crypto.randomUUID(),title};
        composing = true;
        input.disabled = add.disabled = true;
        try {
          const {question} = await request(url,'POST',attempt);
          if (!current()) return;
          questions.push(question);
          list.append(renderCard(question));
          input.value = '';
          attempt = null;
          message.textContent = 'Question added.';
        } catch { if (current()) message.textContent = 'Could not add question. Try again.'; }
        finally { composing = false; input.disabled = add.disabled = false; }
      };
      for (const [name,ext,mime] of [['TOON','toon','text/plain'],['Markdown','md','text/markdown'],['JSON','json','application/json']]) {
        const control = button('Export ' + name, async () => {
          if (!current() || pending()?.size) return;
          try {
            const data = await request(url);
            const text = await homeworkExport(data.questions,ext);
            if (!current() || pending()?.size) return;
            const anchor = element('a');
            anchor.href = URL.createObjectURL(new Blob([text],{type:mime + ';charset=utf-8'}));
            anchor.download = 'homework.' + ext;
            anchor.click();
            setTimeout(() => URL.revokeObjectURL(anchor.href),1000);
            message.textContent = name + ' export ready.';
          } catch { if (current()) message.textContent = name + ' export failed. Try again.'; }
        });
        control.disabled = !!pending()?.size;
        exports.append(control);
      }
      message.textContent = questions.length ? '' : 'No homework questions yet.';
      body.replaceChildren(list,form,exports,message);
      toggle.setAttribute('aria-expanded','true');
      toggle.hidden = true;
      loaded = true;
      for (const [id,draft] of pending() || []) if (!draft.conflict && !draft.error) void save(id);
    } catch { if (current()) message.textContent = 'Homework unavailable. Open again to retry.'; }
    finally { loading = false; toggle.disabled = false; }
  }
  signal.addEventListener('abort', () => {
    for (const timer of timers.values()) clearTimeout(timer);
    if (loaded && scopeCurrent()) for (const id of pending()?.keys() || []) void save(id);
  }, {once:true});
}
