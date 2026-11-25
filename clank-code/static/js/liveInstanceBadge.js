// The live server reports one presence bit. Never contact the testing origin.
const badge = document.createElement('div');
badge.id = 'live-instance-badge';
badge.setAttribute('role', 'status');
document.body.append(badge);

let timer;
let pending;
let testingServer = false;

function scheduleCheck() {
  clearTimeout(timer);
  pending?.abort();
  if (!document.hidden && !testingServer) checkPresence();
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
    testingServer = health.mode === 'testing';
    const show = !testingServer && health.testing_instance_running === true;
    if (show !== badge.hasChildNodes()) {
      badge.textContent = show ? 'Live · Testing is running' : '';
    }
  } catch {
    if (pending === request) badge.textContent = '';
  } finally {
    clearTimeout(timeout);
    if (pending === request) {
      pending = null;
      if (!document.hidden && !testingServer) timer = setTimeout(checkPresence, 10000);
    }
  }
}

document.addEventListener('visibilitychange', scheduleCheck);
scheduleCheck();
