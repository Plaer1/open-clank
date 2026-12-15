// Manual sizing sets a floor. Longer messages can still grow naturally and
// an existing draft can always shrink back to its measured height on reset.
export function mountComposerHeight(textarea, autoResize) {
  const pane = textarea.closest('#chat-container');
  const bar = textarea.closest('.chat-input-bar');
  const handle = bar?.querySelector('.composer-height-handle');
  if (!pane || !handle || handle.dataset.ready) return;
  handle.dataset.ready = 'true';
  let preferred = 0;
  let drag = null;
  function update() {
    const usable = Math.min(pane.clientHeight, window.visualViewport?.height || window.innerHeight);
    pane.style.setProperty('--composer-pane-height', usable + 'px');
    const compact = usable <= 540;
    pane.toggleAttribute('data-compact-welcome', compact);
    // The welcome panel can scroll as the user grows the composer. Its own
    // margins change during layout and cannot set a stable drag ceiling.
    const maximum = Math.max(24, Math.floor(usable * .48));
    const minimum = Math.min(preferred, maximum);
    textarea.style.setProperty('--composer-height-limit', maximum + 'px');
    textarea.style.setProperty('--composer-height-floor', minimum + 'px');
    autoResize(textarea);
    handle.setAttribute('aria-valuemax', String(maximum));
    handle.setAttribute('aria-valuenow', String(Math.round(textarea.getBoundingClientRect().height)));
  }
  handle.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    event.stopPropagation();
    handle.setPointerCapture(event.pointerId);
    drag = {id:event.pointerId, y:event.clientY, height:textarea.getBoundingClientRect().height};
  });
  window.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    preferred = Math.max(24, Math.min(Number(handle.getAttribute('aria-valuemax')), drag.height + drag.y - event.clientY));
    update();
  });
  const endDrag = event => { if (event.pointerId === drag?.id) drag = null; };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  handle.addEventListener('lostpointercapture', endDrag);
  handle.addEventListener('dblclick', event => {
    event.stopPropagation();
    preferred = 0;
    update();
  });
  handle.addEventListener('keydown', event => {
    const delta = {ArrowUp:24, ArrowDown:-24}[event.key];
    if (!delta && event.key !== 'Home') return;
    event.preventDefault();
    event.stopPropagation();
    preferred = delta ? Math.min(Number(handle.getAttribute('aria-valuemax')), Math.max(24, textarea.offsetHeight + delta)) : 0;
    update();
  });
  const observer = new ResizeObserver(update);
  observer.observe(pane);
  window.visualViewport?.addEventListener('resize', update);
  textarea.addEventListener('input', () => requestAnimationFrame(() => handle.setAttribute('aria-valuenow', String(textarea.offsetHeight))));
  update();
}
