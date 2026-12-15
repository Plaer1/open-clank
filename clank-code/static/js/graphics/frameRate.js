import { activeBackground } from './background-canvas.js';

// Sample UI callbacks and completed background draws over the same interval.
export function mountFrameRateMeter(toggle) {
  if (!toggle) return;
  const key = 'openclank.showFps';
  const badge = document.createElement('span');
  badge.className = 'oc-frame-rate';
  badge.setAttribute('aria-live', 'off');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let frame = 0, start = null, count = 0;
  let owner = null, backgroundStart = null, backgroundCount = 0;
  const rate = (frames, interval) => Math.round(frames * 1000 / interval);
  function label(ui, background) {
    const key = 'graphics.frameRate.dual';
    const translation = window.openClankI18n?.key(key, {0: ui, 1: background});
    return translation && translation !== key ? translation : `UI ${ui} FPS · BG ${background} FPS`;
  }
  function resetBackground(now) {
    owner = activeBackground();
    backgroundStart = now;
    backgroundCount = owner?.frames?.count ?? 0;
  }
  function sample(now) {
    if (start === null) {
      start = now;
      resetBackground(now);
    }
    else count++;
    if (owner !== activeBackground()) resetBackground(now);
    if (now - start >= 1000) {
      const elapsed = now - backgroundStart;
      const background = owner?.frames && elapsed >= 1000 && !reduceMotion.matches
        ? rate(owner.frames.count - backgroundCount, elapsed)
        : '—';
      badge.textContent = label(rate(count, now - start), background);
      start = now;
      count = 0;
      if (elapsed >= 1000) resetBackground(now);
    }
    frame = requestAnimationFrame(sample);
  }
  function sync() {
    cancelAnimationFrame(frame);
    start = null;
    count = 0;
    if (toggle.checked && !document.hidden) {
      badge.textContent = label('—', '—');
      document.body.append(badge);
      frame = requestAnimationFrame(sample);
    } else badge.remove();
  }
  try { toggle.checked = localStorage.getItem(key) === '1'; } catch {}
  toggle.addEventListener('change', () => {
    try { localStorage.setItem(key, toggle.checked ? '1' : '0'); } catch {}
    sync();
  });
  document.addEventListener('visibilitychange', sync);
  reduceMotion.addEventListener('change', sync);
  sync();
}
