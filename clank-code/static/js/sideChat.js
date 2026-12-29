import { createRequestID } from './chatInputDelivery.js';
import { sideAnchor, sideRequest } from './workerChat.js';

export function mountSideChat(sessions, workspace = () => '') {
  const history = document.getElementById('chat-history');
  if (!history || history.dataset.sideChatMounted) return;
  history.dataset.sideChatMounted = 'true';
  const session = () => sessions.getCurrentSessionId();
  const available = () => session() && document.body.dataset.accountId &&
    !sessions.isCurrentSessionIncognito?.() && !document.getElementById('incognito-toggle')?.checked;
  const button = (name, click) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = name;
    node.addEventListener('click', click);
    return node;
  };
  const storageKey = () => 'openclank-side-' + JSON.stringify([document.body.dataset.accountId, session(), workspace()]);
  let panel, controller, timer, selection, panelKey;
  const launcher = button('Ask about selection', () => open(selection));
  launcher.style.cssText = 'position:fixed;z-index:1000;max-width:90vw';
  launcher.addEventListener('pointerdown', event => event.preventDefault());
  document.body.appendChild(launcher);
  launcher.hidden = true;

  function close() {
    clearTimeout(timer);
    controller?.abort();
    panel?.remove();
    panel = selection = panelKey = null;
    launcher.hidden = true;
  }

  function open(anchor, resume = null) {
    if (!available()) return;
    close();
    controller = new AbortController();
    const sid = session(), account = document.body.dataset.accountId;
    const request = sideRequest(sid, account, controller.signal);
    const root = panel = document.createElement('aside');
    const navigation = sessions.getSessionNavigationToken?.();
    const current = () => panel === root && available() && sid === session() &&
      sessions.getSessionNavigationToken?.() === navigation && document.body.dataset.accountId === account;
    const key = panelKey = storageKey();
    let run = resume || 'side:' + createRequestID(), previous, pending, correction;
    root.setAttribute('aria-label', 'Side conversation');
    root.style.cssText = 'position:fixed;z-index:995;right:0;bottom:0;width:min(26rem,100vw);max-height:82dvh;display:grid;grid-template-rows:auto auto minmax(0,1fr) auto auto;gap:.6rem;padding:1rem;box-sizing:border-box;background:var(--bg);color:var(--fg);border:1px solid var(--accent);box-shadow:0 4px 20px #0003';
    const header = document.createElement('div');
    const layout = button('Float', () => position(layout.textContent === 'Float'));
    function position(floating) {
      root.style.bottom = floating ? '10dvh' : '0';
      root.style.right = floating ? 'min(5vw, max(0px, 100vw - 26rem))' : '0';
      root.style.borderRadius = floating ? '14px' : '0';
      layout.textContent = floating ? 'Dock' : 'Float';
      try { sessionStorage.setItem(key, JSON.stringify({run, floating})); } catch {}
    }
    const chooser = document.createElement('select');
    chooser.setAttribute('aria-label', 'Previous side conversations');
    chooser.style.maxWidth = '100%';
    chooser.onchange = () => { if (chooser.value) open(null, chooser.value); };
    header.append('Side chat · No tools ', layout, button('Close', () => {
      try { sessionStorage.removeItem(key); } catch {}
      close();
    }), chooser);
    const quote = document.createElement('blockquote');
    quote.style.cssText = 'margin:0;max-height:12dvh;overflow:auto;white-space:pre-wrap';
    quote.textContent = anchor?.excerpt || '';
    const log = document.createElement('div');
    log.style.cssText = 'overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;max-height:38dvh';
    const status = document.createElement('div');
    status.setAttribute('role','status');
    const disclosure = document.createElement('small');
    disclosure.textContent = 'Saved with this chat. The next main turn can use these messages.';
    const form = document.createElement('form');
    const input = document.createElement('textarea');
    input.placeholder = 'Ask about this passage';
    input.setAttribute('aria-label', 'Side question');
    input.maxLength = 4000;
    input.style.width = '100%';
    const send = document.createElement('button');
    send.textContent = 'Send';
    const stop = button('Stop', async () => {
      if (!pending || !current()) return;
      try {
        const result = await request('stop', {run_id: run, request_id: pending});
        if (current() && !result.stopped) status.textContent = 'Stop not confirmed. Check the reply.';
      } catch (error) { if (current()) status.textContent = error.message; }
    });
    stop.hidden = true;
    form.append(disclosure, input, send, stop);
    root.append(header, quote, log, status, form);
    document.body.appendChild(root);
    let floating = false;
    try { floating = !!JSON.parse(sessionStorage.getItem(key))?.floating; } catch {}
    position(floating);
    let generation = 0;
    async function reload() {
      const seq = ++generation;
      try {
        const {steps} = await request('read');
        if (!current() || seq !== generation) return;
        chooser.replaceChildren(new Option('Previous side chats', ''));
        const names = new Map(steps.map(step => [step.run_id, step.anchor.excerpt]));
        for (const [id, name] of names) chooser.add(new Option(name.slice(0, 50), id));
        chooser.hidden = !names.size;
        const thread = steps.filter(step => step.run_id === run);
        const last = thread.at(-1);
        if (!last && !anchor) {
          pending = null;
          stop.hidden = true;
          quote.textContent = '';
          log.replaceChildren();
          status.textContent = 'This passage is unavailable. Choose another side chat or select a saved passage.';
          send.disabled = true;
          return;
        }
        if (last) {
          quote.textContent = last.anchor.excerpt;
          anchor = null;
          previous = last.delivery_id;
        }
        log.replaceChildren();
        for (const step of thread) {
          const line = document.createElement('p');
          line.textContent = 'You · ' + step.text + ' ';
          line.append(button('Correct', () => {
            correction = step.delivery_id + ':user';
            input.value = step.text;
            input.focus({preventScroll:true});
            status.textContent = 'Send your correction as a new message.';
          }));
          log.append(line);
          if (step.result) log.append('Helper · ' + step.result);
        }
        log.scrollTop = log.scrollHeight;
        pending = last?.status === 'running' ? last.request_id : null;
        stop.hidden = !pending;
        send.disabled = !!pending;
        status.textContent = pending ? 'Waiting for a reply…' : '';
        if (pending) timer = setTimeout(reload, 1000);
        else if (last && last.status !== 'waiting') {
          status.textContent = 'Reply stopped or no public explanation was returned. Select the passage again or check the helper model.';
          send.disabled = true;
        }
      } catch (error) { if (current()) status.textContent = error.message; }
    }
    form.onsubmit = async event => {
      event.preventDefault();
      if (!current() || pending || !input.value.trim() || send.disabled) return;
      generation++;
      const text = input.value;
      pending = createRequestID();
      stop.hidden = false;
      send.disabled = true;
      status.textContent = 'Waiting for a reply…';
      try {
        await request('ask', {run_id:run, request_id:pending, previous_delivery_id:previous,
          ...anchor, text, correction});
        if (!current()) return;
        if (input.value === text) input.value = '';
        correction = null;
        await reload();
      } catch (error) {
        if (current()) {
          pending = null;
          stop.hidden = true;
          send.disabled = false;
          status.textContent = error.message;
        }
      }
    };
    send.disabled = !anchor;
    void reload();
    if (anchor) input.focus({preventScroll:true});
  }

  document.addEventListener('selectionchange', () => {
    const sel = document.getSelection();
    selection = available() && sideAnchor(sel, history);
    launcher.hidden = !selection;
    if (!selection) return;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    launcher.style.left = Math.max(4, Math.min(innerWidth - launcher.offsetWidth - 4, rect.left)) + 'px';
    launcher.style.top = Math.max(4, rect.top - launcher.offsetHeight - 4) + 'px';
  });
  history.addEventListener('click', event => {
    const target = event.target.closest('[data-side-question], [data-side-block]');
    if (!target) return;
    if (!available()) { target.title = 'Side chat requires a saved conversation.'; return; }
    if (target.dataset.sideQuestion) open({question_id:target.dataset.sideQuestion, excerpt:target.dataset.excerpt});
    else {
      const message = target.closest('[data-db-id]');
      const excerpt = message?.querySelector('.body p')?.textContent?.trim();
      open(excerpt ? {message_id:message.dataset.dbId, excerpt} : null);
    }
  });
  function restore() {
    close();
    if (!available()) return;
    try {
      const key = storageKey();
      const saved = JSON.parse(sessionStorage.getItem(key));
      if (saved?.run) open(null, saved.run);
    } catch {}
  }
  document.addEventListener('odysseus:session-selected', restore);
  document.addEventListener('openclank:auth-context-changed', restore);
  document.getElementById('incognito-toggle')?.addEventListener('change', close);
  // Selecting a chat clears the prior workspace, then resolves the saved one.
  // A repeated notification for the same scope must not discard a live draft.
  window.addEventListener('workspace-change', () => {
    if (!panel || panelKey !== storageKey()) restore();
  });
  document.addEventListener('openclank:chat-status-scope', () => {
    if (panel && panelKey !== storageKey()) close();
  });
  restore();
}
