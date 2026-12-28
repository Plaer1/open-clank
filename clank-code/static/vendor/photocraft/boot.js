// Runs in a trusted same-origin Orb document. Each iframe owns one editor session.
// Load inside the guarded startup so missing bindings also reach recovery.

let unsaved = false, documents = 0;
window.orbImageState = (dirty, count) => {
  const closedLast = documents > 0 && count === 0;
  unsaved = dirty;
  documents = count;
  // Let the engine finish the frame that closed its last document before
  // asking the host to retire the iframe via the normal tab transaction.
  if (closedLast) queueMicrotask(() => {
    if (!documents) window.dispatchEvent(new Event('orb-image-close'));
  });
};
window.orbImageManual = () => window.dispatchEvent(new Event('orb-image-manual'));

// Resolve the Orb's computed theme (including color-mix and custom themes) only
// at startup and on changes. This tiny canvas never receives document pixels.
const host = window.frameElement?.closest('.copal-notes-window') || window.parent.document.body;
const sample = document.createElement('canvas');
sample.width = sample.height = 1;
const palette = sample.getContext('2d', {willReadFrequently:true});
function readPalette() {
  const style = getComputedStyle(host);
  const rgb = (name, fallback) => {
    palette.fillStyle = fallback;
    palette.fillStyle = style.getPropertyValue(name).trim() || fallback;
    // Use the normalized CSS hex value directly when available. Privacy
    // features can perturb canvas readback even for a flat, opaque swatch.
    const hex = palette.fillStyle;
    if (/^#[0-9a-f]{6}$/i.test(hex)) return parseInt(hex.slice(1),16);
    palette.fillRect(0, 0, 1, 1);
    const [r,g,b] = palette.getImageData(0,0,1,1).data;
    return r << 16 | g << 8 | b;
  };
  const ink = rgb('--fg','#fff4d6'), bg = rgb('--bg','#191a1e');
  const accent = rgb('--orb-accent',style.getPropertyValue('--accent').trim() || '#f6be48');
  const bright = color => ((color >> 16) * 299 + (color >> 8 & 255) * 587 + (color & 255) * 114) > 147000;
  const light = bright(bg);
  return new Uint32Array([
    bg, ink, rgb('--panel',light?'#fffdf7':'#25272c'), rgb('--orb-rail',light?'#edf3fa':'#202227'),
    rgb('--border','#555a62'), accent, bright(accent)?0x191a1e:0xffffff,
    light ? accent : rgb('--clanker-sky','#62c7e8'), rgb('--orb-muted',light?'#465463':'#c4bfae'),
    rgb('--orb-selection',light?'#dce8ff':'#423b2b'), rgb('--user-bubble-bg',light?'#e1edfa':'#34373e'),
    rgb('--color-success','#8dd85d'), rgb('--color-error','#ff776e'), rgb('--orb-toolbar',light?'#f5f8fd':'#212327'),
  ]);
}
let colors = readPalette();
const applyChrome = () => {
  document.body.style.backgroundColor = '#' + colors[0].toString(16).padStart(6, '0');
  document.body.style.color = '#' + colors[1].toString(16).padStart(6, '0');
};
applyChrome();
window.orbImageColors = () => colors;
const changes = new MutationObserver(() => {
  const next = readPalette();
  if (next.every((color,i) => colors[i] === color)) return;
  colors = next;
  applyChrome();
  window.dispatchEvent(new Event('orb-palette'));
});
for (const node of new Set([host, host.ownerDocument.body, host.ownerDocument.documentElement])) {
  changes.observe(node,{attributes:true,attributeFilter:['class','style','data-theme']});
}
window.addEventListener('pagehide', () => changes.disconnect(), {once:true});

let picker;
window.orbPhotoBlobs = new Map();
const canvas = document.getElementById('photocraft_canvas');
function command(key, shiftKey = false, shortcut = key !== "Tab", altKey = false) {
  canvas.focus({preventScroll:true});
  const metaKey = shortcut && /Mac|iPhone|iPad/.test(navigator.platform);
  for (const type of ['keydown','keyup']) {
    canvas.dispatchEvent(new KeyboardEvent(type, {
      key, code:shortcut ? 'Key' + key.toUpperCase() : key, ctrlKey:shortcut && !metaKey, metaKey, shiftKey, altKey,
      bubbles:true, cancelable:true,
    }));
  }
}

// Keep common touch actions outside the canvas menus, whose hit targets are
// designed for a mouse. The canvas still owns all image state and shortcuts.
const touchTools = document.createElement('nav');
touchTools.id = 'orb_touch_tools';
touchTools.addEventListener('contextmenu', event => event.preventDefault());
touchTools.setAttribute('aria-label', 'Image tools');
for (const [label, key, shift, shortcut, description, alt] of [
  ['Brush', 'b', false, false, 'Draw with the brush'],
  ['Pan', 'h', false, false, 'Pan the canvas'],
  ['−', '-', false, true, 'Zoom out'],
  ['+', '+', false, true, 'Zoom in'],
  ['Undo', 'z', false, true, 'Undo image edit'],
  ['Redo', 'z', true, true, 'Redo image edit'],
  ['Panels', null, false, false, 'Show or hide tools, layers and panels'],
  ['Export', 'w', true, true, 'Export image', true],
]) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.setAttribute('aria-label', description);
  button.disabled = true;
  button.addEventListener('click', () => {
    if (['b', 'h', 'w'].includes(key) && document.body.classList.contains('orb-panels-open')) {
      window.dispatchEvent(new Event('orb-image-panels'));
    }
    if (key) command(key, shift, shortcut, alt);
    else window.dispatchEvent(new Event('orb-image-panels'));
  });
  touchTools.append(button);
}
document.body.append(touchTools);
// The native dock needs a desktop-width canvas. In panel mode expose its
// complete right edge, and give touch users explicit controls for either edge.
// This changes the editor viewport only; document pixels and zoom stay native.
const panelNavigation = document.createElement('nav');
panelNavigation.id = 'orb_panel_navigation';
panelNavigation.addEventListener('contextmenu', event => event.preventDefault());
panelNavigation.setAttribute('aria-label', 'Image panels');
for (const [label, action] of [
  ['Tools', () => document.body.classList.add('orb-tools-open')],
  ['Layers', () => document.body.classList.remove('orb-tools-open')],
  ['Back to canvas', () => window.dispatchEvent(new Event('orb-image-panels'))],
]) {
  const button = document.createElement('button');
  button.type = 'button';button.textContent = label;
  button.addEventListener('click', action);
  panelNavigation.append(button);
}
document.body.append(panelNavigation);
const loadingChanges = new MutationObserver(() => {
  if (document.getElementById('photocraft_loading')) return;
  touchTools.querySelectorAll('button').forEach(button => {button.disabled = false;});
  loadingChanges.disconnect();
});
loadingChanges.observe(document.body, {childList:true});
canvas.addEventListener('contextmenu', event => event.preventDefault());
window.addEventListener('pagehide', () => loadingChanges.disconnect(), {once:true});

window.orbPhotoPicker = element => {
  if (element instanceof HTMLAnchorElement && element.download && element.href.startsWith('blob:')) {
    // Resolve the local object before the engine revokes its URL.
    const name = element.download;
    const blob = window.orbPhotoBlobs.get(element.href);
    if (blob) return !window.dispatchEvent(new CustomEvent("orb-export", { cancelable:true, detail:{name,blob} }));
  }
  if (!picker || !(element instanceof HTMLInputElement) || element.type !== 'file') return false;
  const request = picker;
  picker = null;
  try {
    const transfer = new DataTransfer();
    transfer.items.add(request.file);
    element.files = transfer.files;
    element.dispatchEvent(new Event('change', { bubbles:true }));
    request.resolve();
  } catch (error) { request.reject(error); }
  return true;
};

window.orbPhoto = {
  command,
  panels(open) {
    document.body.classList.toggle('orb-panels-open', open);
    document.body.classList.remove('orb-tools-open');
  },
  open(file) {
    if (picker) return Promise.reject(new Error('An image is already opening.'));
    return new Promise((resolve,reject) => {
      const request = { file, resolve, reject };
      picker = request;
      // The web release uses an rfd overlay with its own confirmation
      // button. Only satisfy a picker newly opened by this host request.
      const existing = new Set(document.querySelectorAll('input[type=file]'));
      const dialog = new MutationObserver(() => {
        if (picker !== request) {dialog.disconnect();return;}
        const input = Array.from(document.querySelectorAll('input[type=file]')).find(i=>!existing.has(i));
        const ok = input?.parentElement.querySelector('button');
        if (!ok) return;
        dialog.disconnect();
        if (window.orbPhotoPicker(input)) ok.click();
      });
      dialog.observe(document.body,{childList:true,subtree:true});
      requestAnimationFrame(() => requestAnimationFrame(() => { if (picker === request) command('o'); }));
      setTimeout(() => {
        dialog.disconnect();
        if (picker !== request) return;
        picker = null;
        reject(new Error('Could not open the image. Close any open dialog and retry.'));
      }, 10000);
    });
  },
  dirty: () => unsaved,
  dispose: () => changes.disconnect(),
};
try {
  const {default:init} = await import('./image-loader.js');
  await init({ module_or_path: new URL('./image-loader.wasm', import.meta.url) });
} catch (error) {
  const status = document.getElementById('photocraft_loading');
  status.textContent = 'Image editor failed to start. Reopen the image to retry.';
  status.dataset.failed = 'true';
  console.error(error);
}
