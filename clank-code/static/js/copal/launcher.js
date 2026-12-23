import { appletPath, resolveAppletLocation } from '../appletRoutes.js';
import { sameSaveScope } from './documentSave.js';

export function createCopalLauncher({
  labels, saveScope, init, open, openResolvedRoute, openConfiguredJournal, manageJournals,
  refreshJournalPolicy, openEditorManual,
}) {
  const ENTRY_VIS_KEY = 'copal_entry_visibility';
  const COPAL_LAUNCHER_IDS = ['journal', 'notes', 'images', 'files', 'timeline', 'treehouse', 'clankshop', 'achievements', 'todo', 'calendar'];
  let visibility = null;
  let visibilityError = null;
  let visibilityLoad = null;
  let navigationEvents = null;
  function defaultEntryVisibility() {
    const map = {};
    for (const view of COPAL_LAUNCHER_IDS) map[view] = true;
    return map;
  }
  function loadEntryVisibility() {
    if (visibilityLoad) return visibilityLoad;
    const scope = saveScope();
    const pending = readEntryVisibility().then(() => {
      if (sameSaveScope(scope, saveScope())) applyEntryVisibility();
    }).finally(() => {
      if (visibilityLoad === pending) visibilityLoad = null;
    });
    visibilityLoad = pending;
    return pending;
  }

  async function readEntryVisibility() {
    const epoch = saveScope().epoch;
    const stored = await fetch(`/api/prefs/${ENTRY_VIS_KEY}`).then((r) => {
      if (!r.ok) throw new Error(`Appearance preference failed (${r.status})`);
      return r.json();
    }).then((res) => res?.value || {}).catch((error) => { if (epoch === saveScope().epoch) visibilityError = error; return null; });
    if (epoch !== saveScope().epoch) return;
    if (stored === null) { visibility = null; return; }
    visibilityError = null;
    const merged = defaultEntryVisibility();
    for (const view of COPAL_LAUNCHER_IDS) if (typeof stored[view] === 'boolean') merged[view] = stored[view];
    visibility = merged;
    window.dispatchEvent(new CustomEvent('copal-appearance-ready'));
  }
  async function saveEntryVisibility() {
    const value = { ...visibility };
    const response = await fetch(`/api/prefs/${ENTRY_VIS_KEY}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value }) });
    if (!response.ok) throw new Error(`Appearance preference failed (${response.status})`);
  }
  function applyEntryVisibility() {
    const map = visibility || defaultEntryVisibility();
    const journalRow = document.querySelector('[data-copal-journal-row]');
    if (journalRow) journalRow.hidden = map.journal === false;
    document.querySelectorAll('[data-copal-view], [data-copal-launcher]').forEach((link) => {
      const view = link.dataset.copalView || link.dataset.copalLauncher;
      if (view === 'imps') { link.style.display = 'none'; return; }
      if (!COPAL_LAUNCHER_IDS.includes(view)) return;
      link.style.display = link.dataset.copalCompat === 'true' ? 'none' : map[view] === false ? 'none' : '';
    });
  }
  function getAppearanceEntries() { return COPAL_LAUNCHER_IDS.map((id) => ({ id, label: labels[id] || id })); }
  function getEntryVisibility() { return visibility ? { ...visibility } : null; }
  async function updateEntryVisibility(id, visible) {
    if (!COPAL_LAUNCHER_IDS.includes(id) || !visibility) throw new Error('Copal navigation is unavailable. Reopen Appearance to retry.');
    const previous = { ...visibility };
    visibility = { ...previous, [id]: visible === true };
    try { await saveEntryVisibility(); applyEntryVisibility(); return { ...visibility }; }
    catch (error) { visibility = previous; applyEntryVisibility(); throw error; }
  }
  async function replaceEntryVisibility(map) {
    if (!visibility) throw new Error('Copal navigation is unavailable. Reopen Appearance to retry.');
    const previous = { ...visibility };
    visibility = map;
    try { await saveEntryVisibility(); applyEntryVisibility(); return { ...visibility }; }
    catch (error) { visibility = previous; applyEntryVisibility(); throw error; }
  }
  function setAllEntryVisibility(visible) {
    return replaceEntryVisibility(Object.fromEntries(COPAL_LAUNCHER_IDS.map((id) => [id, visible === true])));
  }
  function resetEntryVisibility() { return replaceEntryVisibility(defaultEntryVisibility()); }
  async function whenReady() {
    if (!saveScope().storageNamespace) await init();
    if (!saveScope().storageNamespace) throw new Error('Copal navigation is unavailable. Reopen Appearance to retry.');
    const scope = saveScope();
    if (visibility === null) await loadEntryVisibility();
    if (!sameSaveScope(scope, saveScope())) throw new Error('The active account changed.');
    if (visibilityError) throw visibilityError;
    if (!visibility) throw new Error('Copal navigation is unavailable. Reopen Appearance to retry.');
  }

  function bindSidebar() {
    navigationEvents?.abort();
    navigationEvents = new AbortController();
    const options = { signal:navigationEvents.signal };
    for (const name of ['openclank:file-policy-changed', 'openclank-files-policy-changed', 'openclank-policy-changed']) {
      document.addEventListener(name, refreshJournalPolicy, options);
      window.addEventListener(name, event => { if (event.target === window) refreshJournalPolicy(); }, options);
    }
    window.addEventListener('popstate', () => {
      void openResolvedRoute(resolveAppletLocation(location.pathname, location.search));
    }, options);
    document.querySelectorAll('[data-copal-view]').forEach((link) => link.addEventListener('click', (event) => { event.preventDefault();
      const view = link.dataset.copalView;
      void open(view, true, {textLanding:view === 'notes'}); }, options));
    document.querySelectorAll('[data-copal-launcher="images"]').forEach(link => link.addEventListener('click', event => {
      if (link.tagName === 'A' && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
      event.preventDefault();
      void open('notes', true, {imageLanding:true});
    }, options));
    document.querySelectorAll('[data-copal-launcher="code"], [data-copal-launcher="files"]').forEach((link) => link.addEventListener('click', (event) => {
      if (link.tagName === 'A') return;
      event.preventDefault(); window.location.href = link.dataset.copalLauncher === 'code' ? '/code' : appletPath('files');
    }, options));
    document.querySelector('[data-copal-launcher="journal"]')?.addEventListener('click', async () => {
      if (!saveScope().storageNamespace) await init();
      if (!saveScope().storageNamespace) { window.uiModule?.showError?.('Could not open the Journal. Select Journal to retry.'); return; }
      void openConfiguredJournal().catch(error => window.uiModule?.showError?.(error.message || 'Could not open the Journal.'));
    }, options);
    document.querySelector('[data-copal-journal-manager]')?.addEventListener('click', async () => {
      if (!saveScope().storageNamespace) await init();
      if (!saveScope().storageNamespace) { window.uiModule?.showError?.('Journal settings are unavailable. Select Manage journals to retry.'); return; }
      void manageJournals().catch(error => window.uiModule?.showError?.(error.message || 'Could not open Manage journals.'));
    }, options);
    document.getElementById('tool-instruction-manual-btn')?.addEventListener('click', openEditorManual, options);
  }

  function suspend() {
    navigationEvents?.abort();
    navigationEvents = null;
    visibility = null;
    visibilityError = null;
    visibilityLoad = null;
  }

  return { bindSidebar, suspend, whenReady, getAppearanceEntries, getEntryVisibility, updateEntryVisibility, setAllEntryVisibility, resetEntryVisibility };
}
