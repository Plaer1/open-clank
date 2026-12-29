import { beginNoteCreation, confirmedNote } from '../humanActivity.js';

const controls = new Map();
const drafts = new Map();
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

function add(root, tag, text, props = {}) {
  const node = root.ownerDocument.createElement(tag);
  Object.assign(node, { textContent: text }, props);
  root.append(node);
  return node;
}

export function registerLearningControl(name, mount) {
  if (!/^[a-z][a-z0-9_-]{0,47}$/.test(name) || controls.has(name) || typeof mount !== 'function') {
    throw new Error('Invalid or duplicate learning control');
  }
  controls.set(name, mount);
  return () => { if (controls.get(name) === mount) controls.delete(name); };
}

export function mountLearningControl(root, { field, onChange, isCurrent }) {
  const mount = controls.get(field.control);
  if (!mount) throw new Error('This answer control is unavailable.');
  let active = true;
  const live = () => active && controls.get(field.control) === mount && isCurrent();
  const cleanup = mount(root, { field, isCurrent: live, onChange: value => { if (live()) onChange(value); } });
  return () => { active = false; cleanup?.(); };
}

for (const type of ['text', 'choice']) {
  registerLearningControl(type, (root, { field, onChange }) => {
    const label = add(root, 'label', field.label);
    const input = add(label, type === 'choice' ? 'select' : 'textarea', '', { required: !!field.required });
    if (type === 'choice') {
      add(input, 'option', 'Choose…', { value: '' });
      for (const option of field.options) add(input, 'option', option);
    }
    input.oninput = () => onChange(input.value);
    return () => label.remove();
  });
}

function notebook(root, request, key, live) {
  const area = add(root, 'textarea', '', { rows: 7, maxLength: 262144, disabled: true });
  area.setAttribute('aria-label', 'Session notes in Markdown');
  area.style.width = '100%';
  const status = add(root, 'div', '', { role: 'status' });
  const retry = add(root, 'button', 'Retry', { type: 'button', hidden: true });
  const copy = add(root, 'button', 'Save a copy', { type: 'button', hidden: true });
  copy.dataset.humanNoteCreate = '';
  const reload = add(root, 'button', 'Reload saved note', { type: 'button', hidden: true });
  let base = null, pending, timer, credit, saving = false, paused = false;
  function remember(clear = false) {
    const draft = { base, pending, content: area.value };
    if (clear) drafts.delete(key); else drafts.set(key, draft);
    try {
      if (clear) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(draft));
    } catch { /* Keep the in-memory copy when storage is disabled. */ }
  }
  function show(message, failed = false) {
    status.textContent = message;
    paused = failed;
    retry.hidden = reload.hidden = !failed;
    copy.hidden = !failed || !area.value.trim();
  }
  async function load(discard = false) {
    if (saving || !live()) return;
    clearTimeout(timer);
    area.disabled = saving = true;
    show('Loading…');
    let draft = discard ? null : drafts.get(key);
    try {
      if (!discard) draft ||= JSON.parse(sessionStorage.getItem(key));
    } catch { /* Storage may be unavailable. */ }
    try {
      const { doc } = await request();
      if (!live()) return;
      base = doc?.head || null;
      pending = credit = null;
      area.value = doc?.text || '';
      area.disabled = false;
      if (base) delete area.dataset.humanNoteCreate;
      else area.dataset.humanNoteCreate = '';
      if (draft && draft.content !== area.value) {
        area.value = draft.content;
        pending = draft.pending;
        const stale = base !== draft.base;
        base = draft.base;
        show(stale ? 'Saved note changed. Your draft is preserved.' : 'Unsaved draft restored.', true);
      } else {
        remember(true);
        show(base ? 'Saved' : 'Type to create a Markdown note.');
      }
    } catch {
      if (!live()) return;
      if (draft) {
        area.value = draft.content;
        pending = draft.pending;
        base = draft.base;
        area.disabled = false;
      }
      show('Notebook unavailable. Any draft is preserved.', true);
    } finally { saving = false; }
  }
  async function save(asCopy = false) {
    if (saving || !live()) return;
    clearTimeout(timer);
    if (!base && !area.value.trim() && !pending) {
      remember(true);
      credit = null;
      show('Type to create a Markdown note.');
      return;
    }
    saving = true;
    if (!pending || asCopy !== pending.saveCopy) {
      pending = { actionId: uid(), base, content: area.value, saveCopy: asCopy };
    }
    remember();
    show('Saving…');
    try {
      const result = await request(pending);
      if (!live()) return;
      if (!result.doc?.id || !result.doc.head || !['created', 'committed'].includes(result.outcome)) throw new Error();
      if (confirmedNote(result)) credit?.();
      credit = null;
      const changed = pending.content !== area.value;
      pending = null;
      if (asCopy) {
        remember(!changed);
        show('Copy saved in Notes. Reload to see the original.', true);
        retry.hidden = copy.hidden = !changed;
      } else {
        base = result.doc.head;
        delete area.dataset.humanNoteCreate;
        remember(!changed);
        show(changed ? 'Unsaved changes' : 'Saved');
        if (changed) timer = setTimeout(() => save(), 300);
      }
    } catch (error) {
      if (!live()) return;
      const conflict = [404, 409].includes(error.status);
      show(conflict ? 'Note changed or deleted. Your draft is preserved.' : 'Save failed. Your draft is preserved.', true);
      if (conflict) retry.hidden = true;
    } finally { saving = false; }
  }
  area.oninput = event => {
    if (!live()) return;
    if (!base) credit ||= beginNoteCreation(event);
    remember();
    if (paused) { copy.hidden = !area.value.trim(); return; }
    clearTimeout(timer);
    if (!saving) {
      show('Unsaved changes');
      timer = setTimeout(() => save(), 600);
    }
  };
  retry.onclick = () => area.disabled ? load() : save(!!pending?.saveCopy);
  reload.onclick = () => load(true);
  copy.onclick = event => { credit = beginNoteCreation(event); save(true); };
  area.onkeydown = event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (!paused && drafts.has(key)) save();
    }
  };
  load();
  return () => clearTimeout(timer);
}

function activities(root, request, live) {
  const menu = add(root, 'nav', '');
  menu.setAttribute('aria-label', 'Learning activities');
  const panel = add(root, 'div', '');
  const status = add(root, 'div', 'Loading…', { role: 'status' });
  let disposers = [], generation = 0;
  function clear() {
    generation++;
    disposers.forEach(dispose => dispose());
    disposers = [];
    panel.replaceChildren();
  }
  async function load() {
    clear();
    menu.replaceChildren();
    const snapshot = await request();
    if (!live()) return;
    if (snapshot.schemaVersion !== 1) throw new Error();
    status.textContent = '';
    const shortcuts = new Map();
    for (const extension of snapshot.extensions) {
      if (extension.schemaVersion !== 1) continue;
      for (const action of extension.actions) {
        const button = add(menu, 'button', action.menu + ' · ' + action.treeItem, { type: 'button' });
        button.setAttribute('aria-keyshortcuts', 'Alt+' + action.shortcut);
        shortcuts.set(action.shortcut, button);
        function open(prior) {
          clear();
          const ticket = generation;
          const current = () => live() && generation === ticket;
          const runId = prior?.runId || uid();
          const form = add(panel, 'form', '');
          add(form, 'p', prior?.result || action.prompt);
          const answers = {};
          let claim;
          try {
            for (const field of action.fields) {
              answers[field.key] = '';
              disposers.push(mountLearningControl(form, { field, isCurrent: current,
                onChange(value) { answers[field.key] = value; claim = null; } }));
            }
          } catch {
            clear();
            status.textContent = 'This learning control is unavailable.';
            return;
          }
          let attachments = [];
          if (action.attachments) {
            const label = add(form, 'label', 'Attachment references, one per line');
            const input = add(label, 'textarea', '', { maxLength: 2056 });
            input.oninput = () => {
              attachments = input.value.split('\n').map(ref => ref.trim()).filter(Boolean);
              claim = null;
            };
          }
          const send = add(form, 'button', 'Submit', { type: 'submit' });
          form.onsubmit = async event => {
            event.preventDefault();
            if (!current() || send.disabled) return;
            send.disabled = true;
            const fields = [...form.elements].filter(item => item !== send && !item.disabled);
            fields.forEach(item => { item.disabled = true; });
            status.textContent = 'Checking…';
            claim ||= { schemaVersion: 1, sessionKind: extension.sessionKind, version: extension.version,
              revision: snapshot.revision, action: action.key, answers: { ...answers }, attachments, runId,
              requestId: uid(), previousDeliveryId: prior?.deliveryId || null };
            try {
              const result = await request(claim);
              if (!current()) return;
              if (result.schemaVersion !== 1) throw new Error();
              status.textContent = '';
              if (result.status === 'waiting') open({ ...result, runId });
              else { clear(); status.textContent = result.result; }
            } catch {
              if (!current()) return;
              status.textContent = 'Check your answer or reopen this session.';
              fields.forEach(item => { item.disabled = false; });
              send.disabled = false;
            }
          };
        }
        button.onclick = () => open();
        for (const prior of snapshot.waiting.filter(row => row.sessionKind === extension.sessionKind && row.action === action.key)) {
          add(menu, 'button', 'Resume ' + action.treeItem, { type: 'button', onclick: () => open(prior) });
        }
      }
    }
    root.onkeydown = event => {
      if (!live() || !event.altKey || event.repeat || event.ctrlKey || event.metaKey || event.isComposing) return;
      const button = shortcuts.get(event.key.toLowerCase());
      if (button) { event.preventDefault(); button.click(); }
    };
  }
  load().catch(() => { if (live()) status.textContent = 'Learning activities unavailable.'; });
  return clear;
}

export function mountLearningExtensions(root, { chatId, accountId, workspace = 'default', isCurrent, fetcher = fetch }) {
  if (!chatId || !accountId) return () => {};
  const abort = new AbortController();
  const active = () => !abort.signal.aborted && isCurrent();
  const session = encodeURIComponent(chatId);
  const key = 'session-note:' + JSON.stringify([accountId, workspace, chatId]);
  const disposers = [];
  function section(label, path, method, mount) {
    const details = add(root, 'details', '');
    add(details, 'summary', label);
    const request = async body => {
      if (!active()) throw new Error();
      const response = await fetcher(path, { method: body ? method : 'GET',
        headers: { 'Content-Type': 'application/json', 'X-Copal-Account': accountId },
        body: body ? JSON.stringify(body) : undefined, signal: abort.signal, cache: 'no-store' });
      if (!response.ok || !active()) throw Object.assign(new Error(), { status: response.status });
      return response.json();
    };
    details.ontoggle = () => {
      if (!active() || !details.open) return;
      details.ontoggle = null;
      disposers.push(mount(details, request, active));
    };
    disposers.push(() => details.remove());
  }
  section('Session notebook', '/api/copal/session-notebook/' + session + '?workspace=' + encodeURIComponent(workspace),
    'PUT', (node, request, live) => notebook(node, request, key, live));
  section('Learning activities', '/api/sessions/' + session + '/learning-extensions', 'POST', activities);
  function dispose(event) {
    if (abort.signal.aborted || event?.detail?.accountId === accountId) return;
    abort.abort();
    disposers.reverse().forEach(f => f());
    document.removeEventListener('openclank:auth-context-changed', dispose);
    window.removeEventListener('openclank:auth-context-changed', dispose);
  }
  document.addEventListener('openclank:auth-context-changed', dispose);
  window.addEventListener('openclank:auth-context-changed', dispose);
  return dispose;
}
