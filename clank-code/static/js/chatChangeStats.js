// Only renderer-owned tool results participate. Message HTML cannot register a change.
const recorded = new WeakMap();
const selector = '[data-chat-recorded-change]';

function actionIdentity(receipt) {
  try {
    const encoded = receipt.split(':').at(-1).replaceAll('-', '+').replaceAll('_', '/');
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch { return null; }
}

function readCapturedDiff(node, receipt, chat, counts) {
  const details = document.createElement('details');
  details.className = 'agent-tool-output agent-tool-diff';
  const summary = document.createElement('summary');
  const title = document.createElement('bdi');
  title.textContent = 'Recorded file change';
  summary.append(title);
  for (const [amount, prefix, style] of [[counts?.added, '+', 'add'], [counts?.removed, '−', 'del']]) {
    if (!Number.isSafeInteger(amount) || amount < 0) continue;
    const metric = document.createElement('span');
    metric.className = 'diff-stat-' + style;
    metric.textContent = prefix + amount;
    summary.append(' ', metric);
  }
  const output = document.createElement('pre');
  output.className = 'diff-pre';
  details.append(summary, output);
  let request;
  details.addEventListener('toggle', async () => {
    request?.abort();
    output.replaceChildren();
    delete output.dataset.userContent;
    delete title.dataset.userContent;
    title.textContent = 'Recorded file change';
    if (!details.open) return;
    const scope = window.chatModule?.ratingAccountScope?.();
    const controller = request = new AbortController();
    const current = () => {
      const now = window.chatModule?.ratingAccountScope?.();
      return !controller.signal.aborted && node.isConnected && details.open &&
        !!scope?.owner && now?.owner === scope.owner && document.body.dataset.accountId === scope.owner &&
        now.sid === chat && scope.sid === chat && now.authEpoch === scope.authEpoch;
    };
    output.textContent = 'Captured change unavailable';
    if (!current()) return;
    output.textContent = 'Reading versions…';
    try {
      const response = await fetch('/api/history/captured-change-preview', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        headers: {'Content-Type': 'application/json'}, body: JSON.stringify({locator:receipt}),
      });
      if (!response.ok) throw Error();
      const result = await response.json();
      if (!current() || result.version !== 1) return;
      if (typeof result.name === 'string' && result.name) {
        title.dataset.userContent = '';
        title.textContent = result.name;
      }
      const preview = result.preview;
      if (preview?.state === 'text' && typeof preview.text === 'string') {
        output.dataset.userContent = '';
        const lines = document.createDocumentFragment();
        for (const line of preview.text.replace(/\n$/, '').split('\n')) {
          if (!line && !preview.text) break;
          const span = document.createElement('span');
          span.className = line.startsWith('@@') ? 'diff-hunk' :
            line === '--- before' || line === '+++ after' ? 'diff-meta' :
            line.startsWith('+') ? 'diff-add' : line.startsWith('-') ? 'diff-del' : 'diff-ctx';
          span.textContent = line;
          lines.append(span);
        }
        output.replaceChildren(lines);
        if (!preview.text) output.textContent = 'No text changes.';
      } else {
        output.textContent = preview?.state === 'large' ? 'Too large for inline comparison.' :
          preview?.state === 'binary' ? 'Binary or non-UTF-8 file.' : 'Captured change unavailable';
      }
    } catch {
      if (current()) output.textContent = 'Captured change unavailable';
    }
  });
  return details;
}

export function registerChatChange(node, {ok, diff, captured, receipt, counts}) {
  let inline = diff?.text && node.querySelector('.agent-tool-diff');
  if (!ok || (!inline && !captured)) return;
  const identity = captured && actionIdentity(receipt);
  const origin = identity?.origin;
  if (captured && !origin?.host_chat_id) return;
  if (identity?.version === 1) {
    // A bound action is reviewed from its own revisions, even when an older
    // transcript also contains an unqualified display diff.
    if (inline) inline.remove();
    inline = readCapturedDiff(node, receipt, origin.host_chat_id, counts);
    captured.before(inline);
  }
  const lines = captured ? counts : diff;
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  recorded.set(node, {originChat:origin?.host_chat_id, origin,
    file: !captured && typeof diff?.file === 'string' && diff.file !== 'diff' ? diff.file : null,
    added:count(lines?.added), removed:count(lines?.removed), inline, captured,
    key: receipt || node,
  });
  node.dataset.chatRecordedChange = '';
}

export function loadedTurnChanges(locator) {
  const origin = actionIdentity(locator)?.origin;
  if (!origin?.root_operation_id || !origin.engine_session_id) return [];
  const rows = new Map();
  for (const node of document.querySelectorAll('#chat-history ' + selector)) {
    const change = recorded.get(node);
    if (change?.origin?.root_operation_id === origin.root_operation_id &&
        change.origin.engine_session_id === origin.engine_session_id && change.originChat === origin.host_chat_id) {
      rows.set(change.key, [node, change]);
    }
  }
  return [...rows.values()];
}

export function mountChatChangeStats(section, scope, {signal,current,dismissOverlay}) {
  const history = document.getElementById('chat-history');
  if (!history) return;
  let visible = 8;
  const names = new Map(), visibleNames = new Map();
  // Resolve display names against current Human Files permissions, only for visible edits.
  async function resolveNames(locators) {
    if (!locators.length) return;
    locators.forEach(locator => names.set(locator, null));
    try {
      const response = await fetch('/api/history/captured-change-metadata', {method:'POST',
        headers:{'Content-Type':'application/json'}, credentials:'same-origin', cache:'no-store', signal,
        body:JSON.stringify({version:1,locators})});
      if (!response.ok || !current()) return;
      const result = await response.json();
      if (!current() || result?.version !== 1 || result.items?.length !== locators.length) return;
      result.items.forEach((item,i) => {
        if (item?.state !== 'available') return;
        const label = item.current_name || item.members?.filter(m => m.state === 'available').map(m => m.current_name).filter(Boolean).join(', ');
        if (typeof label !== 'string' || !label) return;
        const key = locators[i];
        names.set(key,label);
        const name = visibleNames.get(key);
        if (name) {
          name.dataset.userContent = '';
          name.textContent = label;
        }
      });
    } catch { /* The original button still reports availability on demand. */ }
  }
  function paint() {
    if (!current()) return;
    const seen = new Set(), entries = [];
    for (const node of history.querySelectorAll(selector)) {
      const change = recorded.get(node);
      if (!change || (change.captured && change.originChat !== scope.chat) || seen.has(change.key)) continue;
      seen.add(change.key);
      entries.push([node,change]);
    }
    const caption = document.createElement('small');
    caption.textContent = entries.length ? 'Recorded edits in loaded messages' : 'No recorded edits in loaded messages.';
    const pending = [];
    visibleNames.clear();
    const rows = entries.reverse().slice(0,visible).map(([node, change]) => {
      if (!change.file && change.captured && !names.has(change.key)) pending.push(change.key);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chat-workspace-row chat-workspace-link';
      const name = document.createElement('bdi');
      const label = change.file || names.get(change.key);
      name.textContent = label || 'Recorded file change';
      if (label) name.dataset.userContent = '';
      if (change.captured && !change.file) visibleNames.set(change.key,name);
      button.append(name);
      for (const [value,prefix,label,style] of [[change.added,'+','Lines added','add'],[change.removed,'−','Lines removed','del']]) {
        if (value === null) continue;
        const metric = document.createElement('span');
        metric.className = 'diff-stat-' + style;
        metric.dir = 'ltr';
        metric.textContent = prefix + value.toLocaleString();
        metric.title = label;
        button.append(metric);
      }
      button.addEventListener('click', () => {
        if (!current() || !history.contains(node)) return;
        const captured = change.captured?.isConnected ? change.captured : null;
        const target = change.inline?.isConnected ? change.inline : captured;
        if (!target?.isConnected) return;
        dismissOverlay?.();
        node.classList.add('open');
        if (change.inline?.isConnected) change.inline.open = true;
        target.scrollIntoView({block:'center'});
        if (target === captured) {
          captured.focus({preventScroll:true});
          captured.click();
        }
      });
      return button;
    });
    const totals = document.createElement('span');
    if (entries.length) {
      if (entries.every(([,c]) => c.added !== null && c.removed !== null)) {
        const sum = key => entries.reduce((total,[,c]) => total + c[key],0).toLocaleString();
        totals.dir = 'ltr';
        totals.textContent = '+' + sum('added') + ' / −' + sum('removed');
      } else {
        totals.textContent = 'Some changes are unavailable or not recorded.';
      }
    }
    if (entries.length > visible) {
      const more = document.createElement('button');
      more.type = 'button';
      more.textContent = 'Show more';
      more.addEventListener('click', () => { visible += 8; paint(); });
      rows.push(more);
    }
    section.tools.replaceChildren(totals);
    section.body.replaceChildren(caption,...rows);
    // The names endpoint takes at most twenty locators per read.
    void (async () => {
      for (let i = 0; i < pending.length && current(); i += 20) {
        await resolveNames(pending.slice(i, i + 20).filter(locator => !names.has(locator)));
      }
    })();
  }
  const relevant = n => n.nodeType === 1 && (n.matches(selector) || n.querySelector(selector));
  const observer = new MutationObserver(records => {
    if (records.some(r => r.type === 'attributes' || [...r.addedNodes,...r.removedNodes].some(relevant))) paint();
  });
  observer.observe(history,{subtree:true,childList:true,attributes:true,attributeFilter:['data-chat-recorded-change']});
  signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  paint();
}
