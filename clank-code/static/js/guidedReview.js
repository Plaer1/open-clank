import { captureContinuityScope, continuityScopeCurrent } from './chatContinuityPanel.js';

const t = value => window.openClankI18n?.t?.(value) || value;
let currentReview;

export function reviewRevision(chat) {
  if (currentReview?.scope.chat === chat && continuityScopeCurrent(currentReview.scope) &&
      ['active', 'finishing'].includes(currentReview.state.status)) return currentReview.state.revision;
  return undefined;
}

export function reviewTurnHeaders(chat, replayed) {
  if (replayed) return { 'X-OpenClank-Replayed-Input': 'true' };
  const revision = reviewRevision(chat);
  if (revision !== undefined) return { 'X-OpenClank-Review-Revision': String(revision) };
  return {};
}

export function mountGuidedReview({ apiBase, showError }) {
  const composer = document.getElementById('message');
  const form = document.getElementById('chat-form');
  const top = composer?.closest('.chat-input-top');
  if (!top || !form || document.getElementById('guided-review-controls')) return;
  const root = document.createElement('div');
  root.id = 'guided-review-controls';
  root.hidden = true;
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  root.append(status);
  top.before(root);
  mountLessonButton(top, apiBase, showError);
  let request;

  function button(label, action) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'admin-btn-sm';
    el.textContent = t(label);
    el.addEventListener('click', action);
    root.append(el);
  }

  function send(text) {
    if (composer.value.trim()) {
      showError(t('Send or clear the current draft before using this review action.'));
      return;
    }
    composer.value = text;
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  }

  async function load(action) {
    const scope = captureContinuityScope();
    const previous = currentReview;
    if (action && (!previous || !continuityScopeCurrent(previous.scope))) return;
    request?.abort();
    const pending = new AbortController();
    request = pending;
    if (!scope.chat || !scope.account || !continuityScopeCurrent(scope)) {
      currentReview = null;
      root.hidden = true;
      return;
    }
    if (!previous || !continuityScopeCurrent(previous.scope)) root.hidden = true;
    try {
      const response = await fetch(apiBase + '/api/session/' + encodeURIComponent(scope.chat) + '/guided-review', {
        signal: pending.signal,
        ...(action ? { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, revision: previous.state.revision }) } : {}),
      });
      if (!continuityScopeCurrent(scope) || pending !== request) return;
      const state = await response.json();
      if (!response.ok) throw new Error(typeof state.detail === 'string' ? state.detail : t('Review status unavailable.'));
      if (!continuityScopeCurrent(scope) || pending !== request) return;
      currentReview = { scope, state };
      render();
    } catch (error) {
      if (pending !== request || pending.signal.aborted || !continuityScopeCurrent(scope)) return;
      currentReview = null;
      root.hidden = true;
      if (action) {
        showError(error.message);
        void load();
      }
    }
  }

  function render() {
    root.replaceChildren(status);
    const state = currentReview.state;
    if (state.offer) {
      status.textContent = t('Vibe Check offer') + ' · ' + state.offer.conflict;
      button('Start', () => send('/vibe-check accept-offer ' + state.offer.id));
      button('Dismiss', () => load('dismiss'));
      root.hidden = false;
      return;
    }
    if (!['active', 'finishing', 'paused'].includes(state.status)) {
      root.hidden = true;
      return;
    }
    const kind = state.kind === 'course' ? t('Course') : t('Vibe Check');
    const label = t({ active: 'Active', finishing: 'Finishing', paused: 'Paused' }[state.status]);
    status.textContent = [kind, label, state.kind === 'vibe' ? t({
      light: 'Light', direct: 'Direct', roast: 'Roast', relentless: 'Relentless',
    }[state.intensity]) : ''].filter(Boolean).join(' · ');
    if (state.status === 'paused') button('Resume', () => load('resume'));
    else {
      button('Pause', () => load('pause'));
      if (state.kind === 'vibe') {
        if (state.summary_ready) button('Confirm agreement', () => send('confirm agreement'));
        else button('Finish', () => send('/vibe-check finish'));
      }
    }
    if (state.has_questions && currentReview.scope.workspace) button('Save questions to Homework', () => load('homework'));
    button('Cancel', () => load('cancel'));
    if (state.suspended) button('Return to Vibe Check', () => load('return'));
    root.hidden = false;
  }

  document.addEventListener('openclank:languagechange', () => {
    if (currentReview && continuityScopeCurrent(currentReview.scope)) render();
  });
  for (const event of ['odysseus:session-selected', 'openclank:chat-status-scope',
    'openclank:auth-context-changed', 'openclank:auth-user-ready', 'openclank:vibe-check-preference-saved']) {
    document.addEventListener(event, () => load());
  }
  window.addEventListener('workspace-change', () => load());
  window.addEventListener('odysseus:chat-busy-change', event => {
    if (!event.detail?.active) void load();
  });
  void load();
}

function mountLessonButton(top, apiBase, showError) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'admin-btn-sm';
  button.textContent = t('Learn');
  button.title = t('Lessons, practice, cards and notebook');
  top.append(button);
  let panel;
  const close = () => { panel?.close(); panel = null; };
  async function open(target) {
    const scope = captureContinuityScope();
    if (!scope.chat || !continuityScopeCurrent(scope)) return showError(t('Select a saved chat first.'));
    if (target && (target.session_id !== scope.chat || target.account_id !== scope.account)) return;
    if (panel?.active()) return panel.show(target);
    close();
    const { openLearningDock } = await import('./learningDock.js');
    if (!continuityScopeCurrent(scope)) return;
    if (!panel?.active()) panel = openLearningDock({apiBase, scope, current: () => continuityScopeCurrent(scope)});
    panel.show(target);
  }
  button.onclick = () => open().catch(() => showError(t('Learning tools unavailable.')));
  document.addEventListener('openclank:practice-target', e => open(e.detail).catch(() => showError(t('Practice unavailable.'))));
  const invalidate = () => { if (!panel?.active()) close(); };
  for (const name of ['odysseus:session-selected','openclank:auth-context-changed','openclank:chat-status-scope']) {
    document.addEventListener(name, invalidate);
  }
  window.addEventListener('workspace-change', invalidate);
  window.addEventListener('openclank:auth-context-changed', invalidate);
}
