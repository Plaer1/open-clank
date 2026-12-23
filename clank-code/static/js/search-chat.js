// Compatibility entry point for the shell, keybindings and workbench chat search.
import ui from './ui.js';

let base = '';
let opening = 0;
let launcher = null;

function el(id) { return document.getElementById(id); }

function hideMobileSidebarForSearch() {
  if (window.innerWidth >= 768) return;
  const sidebar = el('sidebar');
  const rail = el('icon-rail');
  const backdrop = el('sidebar-backdrop');
  let changed = false;
  if (sidebar && !sidebar.classList.contains('hidden')) {
    sidebar.classList.add('hidden');
    changed = true;
  }
  if (rail && rail.classList.contains('mobile-mini')) {
    rail.classList.remove('mobile-mini');
    rail.style.cssText = '';
    changed = true;
  }
  if (backdrop) backdrop.classList.remove('visible');
  if (changed && typeof window.syncRailSide === 'function') {
    try { window.syncRailSide(); } catch (_) {}
  }
}

export function init(apiBase) {
  base = apiBase || '';
  document.addEventListener('openclank:auth-context-changed', () => {
    closeSearch();
    launcher?.clearHistory();
  });
}

export function isOpen() {
  return Boolean(el('search-overlay')?.open);
}

export function closeSearch() {
  opening++;
  launcher?.close();
}

export async function openSearch(query = '') {
  if (isOpen()) return el('search-input')?.focus();
  if (document.querySelector('dialog:modal, #styled-confirm-overlay:not(.hidden)')) return;
  const ticket = ++opening;
  const origin = document.activeElement;
  hideMobileSidebarForSearch();
  try {
    launcher = await import('./magicBox.js');
    if (ticket === opening && !document.querySelector('dialog:modal')) launcher.open(base, query, origin);
  } catch (error) {
    if (ticket === opening) ui.showError(error.message);
  }
}

export default { init, openSearch, closeSearch, isOpen };
