export async function stopChatWork(base, chat, headers) {
  const response = await fetch(base + '/api/chat/stop/' + encodeURIComponent(chat), {
    method:'POST', credentials:'same-origin', headers, signal:AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    const {detail} = await response.json().catch(() => ({}));
    throw new Error(detail?.message || (typeof detail === 'string' && detail) || 'The server could not confirm Stop.');
  }
}

// Worker lifetime is independent of the parent's SSE reader and of the status tray.
export function mountChatStopControl(button, {base, capture, current, showError, stop = (chat, headers) => stopChatWork(base(), chat, headers)}) {
  if (!button || button.dataset.bound) return;
  button.dataset.bound = 'true';
  let generation = 0, timer, observation, reading = false, stopping = false, refreshPending = false;

  function schedule(delay) {
    clearTimeout(timer);
    if (reading || stopping) {
      refreshPending = true;
      return;
    }
    refreshPending = false;
    if (!document.hidden) timer = setTimeout(refresh, delay);
  }

  async function refresh() {
    const scope = capture();
    if (!scope || document.hidden || reading || stopping) return;
    const epoch = generation;
    reading = true;
    try {
      const url = base() + '/api/chat/activity/' + encodeURIComponent(scope.chat);
      const response = await fetch(url, {cache:'no-store', credentials:'same-origin', signal:AbortSignal.timeout(6000)});
      if (!response.ok) {
        if (epoch === generation && current(scope) && [401,403,404].includes(response.status)) {
          observation = null;
          button.hidden = true;
        }
        return;
      }
      const work = await response.json();
      if (generation !== epoch || !current(scope) || typeof work.main_active !== 'boolean' ||
          !Number.isSafeInteger(work.active_workers) || work.active_workers < 0) return;
      observation = work.main_active || work.active_workers ? {scope, work} : null;
      button.dataset.mainActive = String(work.main_active);
      button.hidden = !observation;
    } catch { /* Keep a previously visible Stop available during a transient read failure. */ }
    finally {
      if (epoch === generation) {
        reading = false;
        schedule(refreshPending ? 0 : observation ? 2500 : 5000);
      }
    }
  }

  function reset() {
    generation++;
    reading = stopping = false;
    observation = null;
    button.disabled = false;
    button.hidden = true;
    schedule(0);
  }

  button.addEventListener('click', async () => {
    if (stopping || !observation || !current(observation.scope)) return;
    const {scope, work} = observation, epoch = generation;
    const headers = {};
    if (!work.main_active) headers['X-Chat-Stop-Scope'] = 'workers';
    else if (work.run_id) headers['X-Agent-Run-ID'] = work.run_id;
    stopping = button.disabled = true;
    try {
      await stop(scope.chat, headers);
    } catch (error) {
      if (epoch === generation && current(scope)) showError(error.message || 'Stop could not be confirmed.');
    } finally {
      if (epoch === generation) {
        button.disabled = stopping = false;
        schedule(0);
      }
    }
  });
  for (const event of ['odysseus:session-selected','openclank:auth-context-changed','openclank:chat-status-scope','visibilitychange']) {
    document.addEventListener(event, reset);
  }
  document.addEventListener('odysseus:permission-pending', () => schedule(0));
  document.getElementById('incognito-toggle')?.addEventListener('change', reset);
  window.addEventListener('workspace-change', reset);
  window.addEventListener('pageshow', reset);
  window.addEventListener('online', () => schedule(0));
  window.addEventListener('odysseus:chat-busy-change', () => schedule(0));
  reset();
}
