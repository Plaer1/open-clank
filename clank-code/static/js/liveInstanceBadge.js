// Optional same-origin status banner for an operator-configured companion.
const badge = document.createElement('div');
badge.id = 'live-instance-badge';
badge.setAttribute('role', 'status');
document.body.append(badge);

let timer;
let pending;
let enabled = true;

function scheduleCheck() {
  clearTimeout(timer);
  pending?.abort();
  if (!document.hidden && enabled) checkPresence();
}

async function checkPresence() {
  const request = new AbortController();
  pending = request;
  const timeout = setTimeout(() => request.abort(), 5000);
  try {
    const response = await fetch('/api/health', {
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: request.signal,
    });
    if (!response.ok) throw new Error('Health unavailable');
    const health = await response.json();
    if (pending !== request) return;
    enabled = typeof health.companion_banner === 'string';
    const label = enabled ? health.companion_banner : '';
    if (badge.textContent !== label) badge.textContent = label;
  } catch {
    if (pending === request) badge.textContent = '';
  } finally {
    clearTimeout(timeout);
    if (pending === request) {
      pending = null;
      if (!document.hidden && enabled) timer = setTimeout(checkPresence, 10000);
    }
  }
}

document.addEventListener('visibilitychange', scheduleCheck);
scheduleCheck();
