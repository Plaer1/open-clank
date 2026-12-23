import {harnessNames} from './harnessModelSettings.js';
import {parseHarnessWork} from './harnessWorkFormats.js';
import {prepareHarnessMemory, submitHarnessMemory, openHarnessMemoryReview} from './harnessMemoryImport.js';

const formats = {
  'GitHub Copilot': 'Choose an events.jsonl export.',
  'OpenClaw': 'Choose a session JSONL file or an HTML file from /export.',
  'Codex': 'Choose a rollout JSONL file.',
  'Claude Code': 'Choose a conversation JSONL file.',
  'Hermes': 'Choose a sessions export in JSONL format.',
  'Letta Code': 'Choose an exported message list or stream-json transcript.',
  'Empryo': 'Choose messages.jsonl.',
  'OpenCode': 'Choose a session export in JSON format.',
  'MiMo Code': 'Choose a session export in JSON format.',
  'Pi': 'Choose a session JSONL file.',
};

export function mountWorkImport(root, template) {
  if (!root || root.dataset.mounted) return;
  const memory = root.dataset.workImport === 'memory';
  root.append(template.content.cloneNode(true));
  root.dataset.mounted = '1';
  const get = selector => root.querySelector(selector);
  const harness = get('[name=harness]'), file = get('[type=file]');
  const preview = get('[data-preview]'), apply = get('[data-confirm]'), review = get('[data-review]');
  const status = get('[data-status]'), rows = get('[data-items]'), notice = get('[data-disclosure]');
  const fields = get('fieldset');
  for (const name of harnessNames) {
    const option = new Option(name, name);
    option.dataset.i18nSkip = '';
    harness.add(option);
  }
  let controller, owner, prepared, actionKey, batchId, entries = [];
  function reset(clearFile = true) {
    controller?.abort();
    controller = new AbortController();
    if (clearFile) file.value = '';
    prepared = actionKey = batchId = owner = null;
    entries = [];
    rows.replaceChildren();
    fields.disabled = false;
    apply.hidden = notice.hidden = review.hidden = true;
    status.textContent = '';
    const nativeMemory = {
      'Letta Code': ' Letta memory-block JSON is also supported.',
      'Empryo': ' You can also select an exported memories-table JSON file.',
      'Pi': ' A Pi JSONL session can supply its latest compaction summary.',
    };
    const parts = memory
      ? ['Choose a Markdown or plain-text note.', nativeMemory[harness.value]]
      : [formats[harness.value], 'You can also use a transcript with User: and Assistant: headings.'];
    get('[data-format]').replaceChildren(...parts.filter(Boolean).map((part, i) => {
      const span = document.createElement('span');
      span.textContent = (i ? ' ' : '') + part.trim();
      return span;
    }));
    file.accept = memory ? '.md,.markdown,.txt,.json,.jsonl' : '.json,.jsonl,.ndjson,.md,.markdown,.txt' + (harness.value === 'OpenClaw' ? ',.html,.htm' : '');
  }
  function showText(container, label, text, complete = false) {
    const detail = document.createElement('details'), summary = document.createElement('summary');
    summary.textContent = label;
    if (complete) summary.dataset.userContent = '';
    const sample = document.createElement('p');
    sample.dataset.userContent = '';
    sample.style.whiteSpace = 'pre-wrap';
    sample.style.overflowWrap = 'anywhere';
    sample.style.maxHeight = '18rem';
    sample.style.overflow = 'auto';
    sample.textContent = !complete && text.length > 700 ? text.slice(0, 700) + '…' : text;
    detail.append(summary, sample);
    container.append(detail);
  }
  function syncApply() {
    apply.disabled = memory ? !prepared : !entries.some(entry => entry.check.checked && !entry.done);
  }
  harness.onchange = () => reset();
  file.onchange = () => reset(false);
  get('[data-clear]').onclick = () => reset();
  root.addEventListener('work-import-reset', () => reset());
  preview.onclick = async () => {
    reset(false);
    const {signal} = controller;
    const chosen = file.files[0];
    const mib = memory ? 10 : 8;
    if (!chosen || !chosen.size || chosen.size > mib * 1024 * 1024) {
      status.textContent = 'Select a nonempty export of ' + mib + ' MiB or less.';
      return;
    }
    try {
      const identity = await fetch('/api/auth/status', {cache:'no-store', redirect:'error', signal});
      if (!identity.ok) throw new Error('Sign in to preview an import.');
      const {account_id, username} = await identity.json();
      if (signal.aborted) return;
      if (!account_id) throw new Error('Sign in to preview an import.');
      owner = account_id;
      const text = new TextDecoder('utf-8', {fatal:true}).decode(await chosen.arrayBuffer());
      if (signal.aborted) return;
      if (memory) {
        prepared = prepareHarnessMemory(harness.value, chosen.name, text);
        actionKey = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');
        showText(rows, prepared.name, prepared.text, true);
        notice.textContent = 'Import sends this text to your configured Memery model for extraction. Review its suggestions before saving memories.';
        apply.textContent = 'Send for memory review';
      } else {
        for (const chat of parseHarnessWork(harness.value, chosen.name, text)) {
          const box = document.createElement('div'), label = document.createElement('label');
          const check = document.createElement('input');
          check.type = 'checkbox';
          check.checked = true;
          check.onchange = syncApply;
          const title = document.createElement('bdi'), count = document.createElement('span');
          title.dataset.userContent = '';
          title.textContent = chat.title;
          count.textContent = chat.messages.length + ' messages';
          label.append(check, ' ', title, ' · ', count);
          box.append(label);
          showText(box, 'Sample of first messages', chat.messages.slice(0, 3).map(m => m.role + ': ' + m.content.slice(0,700)).join('\n\n'));
          rows.append(box);
          entries.push({chat, check, done:false});
        }
        notice.textContent = 'All user and assistant messages in the selected conversations will be saved as chat history. Importing does not run any turns.';
        apply.textContent = 'Import selected chats';
      }
      notice.hidden = apply.hidden = false;
      syncApply();
      status.textContent = username ? 'Ready to import into ' + username + '.' : 'Ready to import into your account.';
    } catch (error) {
      if (!signal.aborted) status.textContent = error instanceof TypeError ? 'Could not read the file or account. Choose a UTF-8 export.' : error.message;
    }
  };
  apply.onclick = async () => {
    if (apply.disabled || apply.hidden) return;
    const {signal} = controller;
    fields.disabled = apply.disabled = true;
    for (const entry of entries) entry.check.disabled = true;
    let added = 0, existing = 0;
    try {
      if (prepared) {
        const result = await submitHarnessMemory(prepared, {account:owner,actionKey,signal});
        if (signal.aborted) return;
        batchId = result.batchId;
        review.hidden = false;
        const state = {active:'Active', awaiting_review:'Awaiting review', succeeded:'Completed'}[result.state];
        const pending = document.createElement('span');
        pending.textContent = 'Pending review: ' + result.pending;
        status.replaceChildren(pending);
        if (state) {
          const stateLabel = document.createElement('span');
          stateLabel.textContent = state;
          status.prepend(stateLabel, ' · ');
        }
        for (const problem of result.problems) {
          const detail = document.createElement('span');
          detail.textContent = problem;
          status.append(' · ', detail);
        }
        apply.hidden = true;
        prepared = null;
      } else {
        for (const entry of entries.filter(e => e.check.checked && !e.done)) {
          const response = await fetch('/api/harness-work/chats', {method:'POST', signal, redirect:'error',
            headers:{'Content-Type':'application/json','X-OpenClank-Account':owner},
            body:JSON.stringify({harness:harness.value, title:entry.chat.title, messages:entry.chat.messages})});
          if (!response.ok) throw new Error('Chat import failed (HTTP ' + response.status + ').');
          const result = await response.json();
          if (signal.aborted) return;
          if (!result.id || typeof result.created !== 'boolean') throw new Error('Chat import could not be confirmed.');
          entry.done = true;
          entry.check.disabled = true;
          result.created ? added++ : existing++;
        }
        status.textContent = added + ' imported. ' + existing + ' already present.';
      }
    } catch (error) {
      if (!signal.aborted) {
        status.textContent = error.message;
        if (added + existing) {
          const confirmed = document.createElement('span');
          confirmed.textContent = 'Confirmed: ' + (added + existing);
          status.prepend(confirmed, ' · ');
        }
      }
    } finally {
      if (!signal.aborted) {
        fields.disabled = false;
        for (const entry of entries) entry.check.disabled = entry.done;
        syncApply();
        if (added || existing) void window.sessionModule?.loadSessions?.().catch(() => {});
      }
    }
  };
  review.onclick = async () => {
    const {signal} = controller;
    try { await openHarnessMemoryReview(batchId, owner, signal); }
    catch (error) { if (!signal.aborted) status.textContent = error.message; }
  };
  reset();
}
