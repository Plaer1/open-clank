import { TOOL_WINDOW_SELECTOR } from '../toolWindowZOrder.js';

const editorSelector = '.copal-notes-window[data-editor-active-tab="files"]';
const embeddedSelector = '.files-window[data-files-embedded]';
const paneSelector = '.files-shell[data-files-browser-id]';

export function visibleAppletRegion(element) {
  if (!element?.isConnected || element.closest('.hidden,[hidden],.modal-minimized,[aria-hidden="true"]') ||
      !element.getClientRects().length) return false;
  const style = getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

export function foregroundToolWindow() {
  let top = null;
  let topZ = -Infinity;
  for (const candidate of document.querySelectorAll(TOOL_WINDOW_SELECTOR)) {
    if (!visibleAppletRegion(candidate)) continue;
    const z = Number.parseInt(getComputedStyle(candidate).zIndex, 10) || 0;
    if (z >= topZ) { top = candidate; topZ = z; }
  }
  return top;
}

export function filesPaneForTarget(target) {
  const editor = target?.closest?.('[data-editor-sidebar="files"]')?.closest(editorSelector);
  if (editor) return activeEditorFilesPane(editor);
  const tagged = target?.closest?.('[data-files-browser-id]');
  const browserId = tagged?.dataset.filesBrowserId;
  if (!browserId) return null;
  if (tagged.matches(paneSelector)) return visibleAppletRegion(tagged) ? tagged : null;
  const host = tagged.closest('.files-window') || tagged.closest('[data-editor-sidebar="files"]')?.closest(editorSelector);
  return [...(host?.querySelectorAll(paneSelector) || [])]
    .find(pane => pane.dataset.filesBrowserId === browserId && visibleAppletRegion(pane)) || null;
}

export function activeEditorFilesPane(editor, target = editor) {
  if (!editor?.matches?.(editorSelector) || !visibleAppletRegion(editor)) return null;
  const panes = [...editor.querySelectorAll(embeddedSelector + ' ' + paneSelector)].filter(visibleAppletRegion);
  const exact = target?.closest?.(paneSelector);
  if (panes.includes(exact)) return exact;
  const targetHost = target?.closest?.(embeddedSelector);
  const paneId = target?.closest?.('[data-files-browser-id]')?.dataset.filesBrowserId;
  const selected = panes.find(pane => pane.dataset.filesBrowserId === editor.dataset.editorActiveFilesBrowser);
  const host = editor.contains(targetHost) ? targetHost : selected?.closest(embeddedSelector);
  const scopedPanes = host ? panes.filter(pane => host.contains(pane)) : panes;
  if (paneId && !target?.closest?.('[data-editor-sidebar="files"]')) return scopedPanes.find(pane => pane.dataset.filesBrowserId === paneId) || null;
  return scopedPanes.find(pane => pane.classList.contains('files-pane-active'))
    || (scopedPanes.includes(selected) ? selected : null)
    || (scopedPanes.length === 1 ? scopedPanes[0] : null);
}
