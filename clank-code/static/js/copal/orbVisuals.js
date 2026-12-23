export function installOrbVisuals() {
  if (document.querySelector('link[data-orb-visuals]')) return;
  const sheet = document.createElement('link');
  sheet.rel = 'stylesheet';
  sheet.dataset.orbVisuals = '';
  sheet.href = new URL('../../css/orbVisuals.css', import.meta.url).href;
  document.head.append(sheet);
}
