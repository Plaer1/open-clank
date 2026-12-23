// Open Clank permission-mode control.
// This module deliberately owns its own lifecycle so an unrelated app
// initializer failure cannot leave a visible, dead button.

const MODES = Object.freeze(['manual', 'yolo', 'auto']);
const LABELS = Object.freeze({ manual: 'Manual', yolo: 'Yolo', auto: 'Auto' });

function normalize(value) {
  const mode = String(value || '').trim().toLowerCase();
  return MODES.includes(mode) ? mode : 'manual';
}

export function initPermissionModeControl({
  documentRef = document,
  fetchImpl = window.fetch.bind(window),
  showToast = window.uiModule?.showToast,
  openReview,
} = {}) {
  const button = documentRef.getElementById('permission-mode-btn');
  const label = documentRef.getElementById('permission-mode-label');
  if (!button) return { destroy() {} };

  const previous = button.__openClankPermissionControl;
  if (previous && typeof previous.destroy === 'function') previous.destroy();

  let committed = 'manual';
  let reviewProfile = '';
  let generation = 0;
  let controller = null;
  let destroyed = false;

  const render = ({ pending = false, failed = false } = {}) => {
    if (destroyed) return;
    const display = reviewProfile === 'routine' ? 'Routine' : reviewProfile === 'strict' ? 'Strict' : LABELS[committed];
    if (label) label.textContent = pending ? `${display}…` : display;
    button.classList.toggle('active', !reviewProfile && committed !== 'manual');
    button.classList.toggle('permission-mode-failed', failed);
    button.disabled = pending;
    button.setAttribute('aria-busy', String(pending));
    button.setAttribute('aria-label', `Permission mode: ${display}`);
    button.dataset.permissionMode = reviewProfile || committed;
    button.title = reviewProfile ? 'Open agent review settings' : 'Change permission mode';
  };

  const notify = (message, duration = 2400) => {
    try { if (typeof showToast === 'function') showToast(message, duration); } catch (_) {}
  };

  const read = async () => {
    const ticket = ++generation;
    if (controller) controller.abort();
    controller = new AbortController();
    render({ pending: true });
    try {
      const response = await fetchImpl('/api/prefs/permission_mode', {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`permission_mode_get_${response.status}`);
      const data = await response.json();
      if (destroyed || ticket !== generation) return;
      committed = normalize(data && data.value);
      reviewProfile = ['routine', 'strict'].includes(data?.review_profile) ? data.review_profile : '';
      render();
    } catch (error) {
      if (destroyed || ticket !== generation || error?.name === 'AbortError') return;
      committed = 'manual';
      reviewProfile = '';
      render({ failed: true });
    }
  };

  const write = async (next) => {
    if (destroyed || button.disabled) return;
    const prior = committed;
    const ticket = ++generation;
    if (controller) controller.abort();
    controller = new AbortController();
    committed = normalize(next);
    render({ pending: true });
    try {
      const response = await fetchImpl('/api/prefs/permission_mode', {
        method: 'PUT',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: committed }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`permission_mode_put_${response.status}`);
      const data = await response.json();
      if (destroyed || ticket !== generation) return;
      committed = normalize(data && data.value);
      render();
      notify(`Permission mode: ${LABELS[committed]}`, 2000);
    } catch (error) {
      if (destroyed || ticket !== generation || error?.name === 'AbortError') return;
      committed = prior;
      render({ failed: true });
      notify('Permission mode could not be saved; the previous mode remains active.', 3000);
    }
  };

  const onClick = () => {
    if (reviewProfile) {
      openReview?.();
      return;
    }
    const index = MODES.indexOf(committed);
    void write(MODES[(index + 1) % MODES.length]);
  };
  button.addEventListener('click', onClick);
  documentRef.addEventListener?.('openclank:permission-review-changed', read);
  documentRef.addEventListener?.('openclank:auth-context-changed', read);
  button.__openClankPermissionControl = {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      generation += 1;
      if (controller) controller.abort();
      button.removeEventListener('click', onClick);
      documentRef.removeEventListener?.('openclank:permission-review-changed', read);
      documentRef.removeEventListener?.('openclank:auth-context-changed', read);
      delete button.__openClankPermissionControl;
    },
  };
  render();
  void read();
  return button.__openClankPermissionControl;
}

export { LABELS, MODES, normalize };
export default initPermissionModeControl;
