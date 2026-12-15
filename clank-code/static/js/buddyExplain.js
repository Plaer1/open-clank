import { startTextSelection } from './buddyTextSelection.js';

// Element picks send registered names. Text picks send the confirmed excerpt.
const controls = [
  ['.bound-buddy-play', 'Buddy'],
  ['#sidebar-new-chat-btn', 'New Chat'],
  ['#chat-workspace-button', 'Chat Workspace'],
  ['.chat-meta-overlay', 'Chat title bar'],
  ['#permission-mode-btn[data-permission-mode="yolo"]', 'YOLO permission mode', 'Yolo'],
  ['#permission-mode-btn[data-permission-mode="auto"]', 'Auto permission mode', 'Auto'],
  ['#permission-mode-btn[data-permission-mode="manual"]', 'Manual permission mode', 'Manual'],
  ['#permission-mode-btn', 'Permission mode'],
  ['#message', 'Message input'],
  ['#model-picker-btn, #model-picker-list', 'Switch model'],
  ['#model-picker-search', 'Search models'],
  ['#model-picker-refresh-btn', 'Refresh model picker'],
  ['#model-picker-add-models-btn', 'Add model endpoints'],
  ['#overflow-plus-btn', 'More tools'],
  ['#overflow-attach-btn', 'Attach files'],
  ['#overflow-doc-btn', 'Files'],
  ['#overflow-rag-btn, #rag-indicator-btn', 'RAG'],
  ['#overflow-workspace-btn', 'Chat Workspace'],
  ['#workspace-indicator-btn', 'Clear workspace'],
  ['#overflow-preset-btn', 'Prompt'],
  ['#chat-mode-picker-btn, #chat-mode-picker-menu [data-interaction-mode]', 'Interaction mode'],
  ['#web-toggle-btn', 'Web search'],
  ['#bash-toggle-btn', 'Shell access'],
  ['#research-toggle-btn', 'Deep Research'],
  ['#group-toggle-btn', 'Group Chat'],
  ['#character-indicator-btn', 'Persona'],
  ['#compare-indicator-btn', 'Compare'],
  ['.chat-input-bar .send-btn[data-mode="newchat"]', 'New Chat'],
  ['.chat-input-bar .send-btn[data-mode="mic"]', 'Record voice'],
  ['.chat-input-bar .send-btn[data-mode="recording"]', 'Stop recording'],
  ['.chat-input-bar .send-btn[data-mode="streaming"][data-phase="queue"]', 'Send follow-up'],
  ['.chat-input-bar .send-btn[data-mode="streaming"]', 'Stop generation'],
  ['.chat-input-bar .send-btn', 'Send message'],
  ['.chat-input-bar', 'Chat composer'],
  ['[data-editor-journal-button]', 'Journal explorer'],
  ['[data-editor-files-button], [data-editor-files-tab]', 'Files'],
  ['[data-editor-mode-button="notes"]', 'Text editor'],
  ['[data-journal-explorer="true"] [data-note-panel="files"], [data-journal-explorer="true"] .copal-editor-files-explorer, [data-journal-explorer="true"]', 'Journal explorer'],
  ['[data-editor-help-mode="journal"]', 'Journal page'],
  ['[data-copal-journal-manager], .copal-journal-manager, #set-copal-manage-journals', 'Manage journals'],
  ['[data-settings-panel="buddy"], [data-settings-tab="buddy"]', 'Buddy'],
  ['[data-settings-panel="memery"], [data-settings-tab="memery"]', 'Memery'],
  ['[data-editor-create="file"][aria-label="New journal page"]', 'New journal page'],
  ['[data-editor-mode] [title="Save file (Ctrl/Cmd+S)"]', 'Save file'],
  ['[data-editor-mode] [aria-label="Search documents"]', 'Document search'],
  ['[data-note-panel="instruction-manual"]', 'Instruction Manual'],
  ['.copal-notes-explorer', 'Explorer'],
  ['.copal-note-tabs', 'Document tabs'],
  ['.copal-editor-activity-rail', 'Editor activity rail'],
  ['.copal-graph-inspector', 'Graph inspector'],
  ['.copal-editor-graph-sidebar', 'Graph sidebar'],
  ...[['properties','Document details'], ['links','Document links'], ['outline','Document outline'],
      ['recent','Recent documents'], ['search','Document search']].map(([key,label]) =>
    [`[data-note-panel="${key}"], [data-panel-id="${key}"]`, label]),
  ['.copal-editor-files-explorer', 'Explorer'],
  ['[data-graph-mode]', 'Graph view selector'],
  ['[aria-label="Reset graph filters"]', 'Reset graph filters'],
  ['[aria-label="Drift route"]', 'Drift route selector'],
  ['[data-contextual-help-button], #tool-help-btn', 'Help'],
];
const sidebar = [
  ['#chats-section-title', 'Chats'], ['#buddy-section', 'Buddy'],
  ['#copal-section-toggle', 'Copal'], ['#email-section', 'Email'],
  ['#tools-section > .section-header-flex', 'Tools'],
  ['#tool-calendar-btn', 'Calendar'], ['#tool-compare-btn', 'Compare'],
  ['#tool-memory-btn', 'Memery'], ['#tool-theme-btn', 'Theme'],
  ['#tool-tasks-btn', 'Clanker Tasks'], ['#tool-research-btn', 'Deep Research'],
  ['#tool-usage-btn', 'Usage'], ['#tool-cookbook-btn', 'Cookbook'],
  ['#user-bar-settings', 'Settings'],
  ['[data-copal-launcher="journal"]', 'Journal'],
];
const applets = [
  ['notes', 'Editor'], ['wiki', 'Wiki'], ['timeline', 'Timeline'],
  ['graph', 'Graph'], ['treehouse', 'TreeHouse'], ['clankshop', 'Clankshop'],
  ['achievements', 'Achievements'], ['todo', 'Meatbag Tasks'],
].flatMap(([id, label]) => [
  [`[data-copal-view="${id}"]`, label],
  [`#copal-${id}-modal .oc-applet-frame`, label],
]);
const editorModes = [
  ['text', 'Text editor', 'notes'],
  ['image', 'Image editor', 'image'],
  ['graph', 'Graph viewer', 'graph'],
  ['wiki', 'Wiki reader and editor', 'wiki'],
].map(([mode, label, button]) => [
  `[data-editor-help-mode="${mode}"], [data-editor-mode-button="${button}"]`, label,
]);
const catalogue = [
  ...controls, ...editorModes, ...sidebar, ...applets,
  ['#tool-files-btn, .files-window .oc-applet-frame, .files-window[data-files-embedded] .files-shell, [data-editor-sidebar="files"] .files-sidebar', 'Files'],
  ['#settings-modal .oc-applet-frame, #settings-modal .modal-content', 'Settings'],
  ['#chat-container', 'Chat'],
];

const targetSelectors = catalogue.map(([selector]) => selector).join(',');

function match(target) {
  if (!(target instanceof Element)) return null;
  const element = target.closest(targetSelectors);
  if (!element) return null;
  const [, label, permissionMode] = catalogue.find(([selector]) => element.matches(selector));
  const i18n = window.openClankI18n;
  const displayLabel = permissionMode
    ? (i18n?.t(`Permission mode: ${permissionMode}`) || `Permission mode: ${permissionMode}`)
    : (i18n?.t(label) || label);
  return {element, label, displayLabel};
}

let activePicker = null;

export function startBuddyExplanation(root, opener, signal, openChat) {
  return startProductPicker({
    root, opener, signal, matchTarget:match, targetTooltip:true, confirmSelection:true,
    initial:'Target an element, or select some text.',
    onSelect:item=>openChat(item.label,item.text),
  });
}

export function startProductPicker({root, opener, signal, matchTarget, onSelect, targetTooltip = false,
  confirmSelection = false, initial = 'Point to a pane or control, then select it. Escape cancels.'}) {
  if (signal.aborted) return () => {};
  activePicker?.();
  const picker = new AbortController();
  const active = {capture:true,signal:picker.signal};
  const hint = document.createElement('div');
  hint.className = 'bound-buddy-picker-hint';
  if (confirmSelection) hint.dataset.confirmSelection = '';
  const status = document.createElement('span');
  status.setAttribute('role','status');
  status.textContent = initial;
  const cancel = document.createElement('button');
  cancel.type = 'button'; cancel.textContent = 'Cancel';
  hint.append(status);
  let textPicker, pending = null, previewedText = '', handledPointer = false;
  const confirm = document.createElement('button');
  confirm.type = 'button'; confirm.textContent = 'Confirm selection'; confirm.disabled = true;
  if (confirmSelection) {
    confirm.addEventListener('click',() => {
      if (previewedText) {
        const text = textPicker.read();
        if (text && text === previewedText) complete({label:'Selected text',text});
        else {
          textPicker.reset();
          status.textContent = 'Selection changed. Select text again.';
        }
      } else if (pending?.element.isConnected && matchTarget(pending.element)?.label === pending.label) {
        complete(pending);
      }
    },active);
    hint.append(confirm);
  }
  hint.append(cancel);
  root.append(hint);
  root.classList.add('bound-buddy-picking');
  const tooltip = targetTooltip ? document.createElement('span') : null;
  if (tooltip) {
    tooltip.className = 'bound-buddy-target-tooltip';
    tooltip.setAttribute('aria-hidden','true'); // The picker status announces this label.
    tooltip.hidden = true;
    root.append(tooltip);
  }
  let highlight = null;
  function preview(item, pointer) {
    if (item?.element !== highlight) {
      highlight?.classList.remove('bound-buddy-target');
      highlight = item?.element || null;
      highlight?.classList.add('bound-buddy-target');
    }
    const text = item?.displayLabel || item?.label || initial;
    if (status.textContent !== text) status.textContent = text;
    if (tooltip) {
      tooltip.hidden = !item || !pointer;
      if (!tooltip.hidden) {
        if (tooltip.textContent !== text) tooltip.textContent = text;
        tooltip.style.left = Math.max(4, Math.min(pointer.clientX + 14, innerWidth - tooltip.offsetWidth - 4)) + 'px';
        tooltip.style.top = Math.max(4, Math.min(pointer.clientY + 16, innerHeight - tooltip.offsetHeight - 4)) + 'px';
      }
    }
  }
  function stop({restore = true} = {}) {
    if (picker.signal.aborted) return;
    picker.abort();
    pending = null;
    previewedText = '';
    if (activePicker === scopeClosed) activePicker = null;
    signal.removeEventListener('abort', scopeClosed);
    preview(null);
    root.classList.remove('bound-buddy-picking');
    hint.remove();
    tooltip?.remove();
    if (restore) opener.focus({preventScroll:true});
  }
  function scopeClosed() { stop({restore:false}); }
  function hasTarget(event) { return opener.contains(event.target) || !root.contains(event.target); }
  function choose(item) {
    if (!item) return;
    if (confirmSelection) {
      textPicker?.reset();
      pending = item;
      preview(item);
      confirm.disabled = false;
      confirm.focus({preventScroll:true});
      return;
    }
    complete(item);
  }
  function complete(item) {
    stop({restore:false});
    onSelect(item);
  }
  activePicker = scopeClosed;
  signal.addEventListener('abort',scopeClosed,{once:true});
  cancel.addEventListener('click',()=>stop(),active);
  if (confirmSelection) {
    document.addEventListener('odysseus:session-selected',scopeClosed,active);
    window.addEventListener('popstate',scopeClosed,active);
  }
  if (confirmSelection) textPicker = startTextSelection({signal:picker.signal,onPreview:text => {
    previewedText = text;
    status.toggleAttribute('data-user-content', Boolean(text));
    preview(null);
    if (text) status.textContent = text;
    confirm.disabled = !text;
  }});
  document.addEventListener('pointermove',event => {
    if (!pending && hasTarget(event)) {
      if (textPicker?.move(event)) {
        if (!previewedText) preview(null);
      } else preview(matchTarget(event.target),event);
    } else textPicker?.clearHover();
  },active);
  document.addEventListener('focusin',event => {
    if (!pending && !previewedText) preview(hasTarget(event) ? matchTarget(event.target) : null);
  },active);
  document.addEventListener('pointerdown',event => {
    if (!hasTarget(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    handledPointer = false;
    if (!textPicker || event.isPrimary === false || event.button !== 0) return;
    pending = null;
    textPicker.start(event);
  },active);
  document.addEventListener('pointerup',event => {
    handledPointer = Boolean(textPicker?.finish(event));
    if (!hasTarget(event) && !handledPointer) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  },active);
  document.addEventListener('pointercancel',event => {
    if (!hasTarget(event)) return;
    textPicker?.reset();
  },active);
  document.addEventListener('click',event => {
    if (!hasTarget(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const textHandled = handledPointer && event.detail > 0;
    handledPointer = false;
    if (!textHandled) choose(matchTarget(event.target));
  },active);
  document.addEventListener('keydown',event => {
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopImmediatePropagation(); stop(); return;
    }
    if (textPicker?.keyboard(event)) {
      event.preventDefault(); event.stopImmediatePropagation(); return;
    }
    if (!hasTarget(event) || !['Enter',' '].includes(event.key)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    choose(matchTarget(event.target));
  },active);
  cancel.focus({preventScroll:true});
  return scopeClosed;
}
