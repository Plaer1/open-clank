import { ChatPrintError } from './chatPrint.js';
import { recordSessionNavigation } from './humanActivity.js';
import { bindCardActionMenu } from './cardActionMenu.js';
import { uiIcon } from './uiIcons.js';
import { catalogHasModelChoice } from './modelCatalog.js';
// Session Management Functions
// This module handles all session-related operations

import Storage from './storage.js';
import uiModule, { autoResize, styledPrompt } from './ui.js';
import chatRenderer from './chatRenderer.js';
import { providerLogo } from './providers.js';
import { initModelPicker, updateModelPicker } from './modelPicker.js?v=20260722ctxheader1';
import themeModule from './theme.js';
import spinnerModule from './spinner.js';
import { normalizeAssistantTranscript } from './chatTranscript.js';

const API_BASE = window.location.origin;

let sessions = [];
let currentSessionId = null;
let _sessionNavToken = 0;
let _historyRenderPending = null;
const _sessionRouteRevisions = new Map();
const _routeFields = ['model', 'endpoint_id', 'endpoint_url', 'provider_model_route_id'];
let _skipAutoSelect = false;
let _suppressNextSessionLoading = false;
let _rootFreshChatApplied = false;
const HISTORY_DISPLAY_CHAR_LIMIT = 160000;
const HISTORY_DISPLAY_TAIL_CHARS = 20000;
const HISTORY_PAGE_LIMIT_MOBILE = 8;
const HISTORY_PAGE_LIMIT_DESKTOP = 24;

const SIDEBAR_MAX_VISIBLE = 10;
const FOLDER_MAX_VISIBLE = 5;
let _showAllSessions = false;
let _expandedFolders = {};  // folderName -> true if "show more" clicked
let _sortMode = Storage.get('openclank-session-sort') || 'active'; // default to last active
const DATE_SECTION_COLLAPSE_KEY = 'ody-session-date-section-collapsed';
let _autoCreateInProgress = false; // guard against recursive auto-create
const _INCOGNITO_SESSIONS_KEY = 'ody-incognito-sessions'; // sessionStorage key for incognito session IDs
const _isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const _mod = _isMac ? '⌘' : 'Ctrl';
let _historyPager = null;

function _shouldPreserveStartupComposer(msgInput) {
  if (!msgInput || !msgInput.value) return false;
  if (window.__odysseusComposerUserEdited) return true;
  return !!document.getElementById('app-loader') && document.activeElement === msgInput;
}

function _clearComposerUnlessStartupTyped(msgInput) {
  if (!msgInput) return;
  if (_shouldPreserveStartupComposer(msgInput)) {
    msgInput.disabled = false;
    autoResize(msgInput);
    return;
  }
  msgInput.value = '';
}

function _paintSessionLoading(chatHistory, label = 'Loading chat') {
  if (!chatHistory) return;
  if (chatRenderer.hideWelcomeScreen) chatRenderer.hideWelcomeScreen();
  chatHistory.style.transition = '';
  chatHistory.style.opacity = '1';
  chatHistory.classList.add('no-animate');
  chatHistory.innerHTML = '';

  const wrap = document.createElement('div');
  wrap.className = 'session-loading-state session-loading-skeleton';
  wrap.setAttribute('role', 'status');
  wrap.setAttribute('aria-live', 'polite');
  wrap.setAttribute('aria-label', label);

  const viewportHeight = chatHistory.clientHeight || window.innerHeight || 720;
  const bubbleCount = Math.max(8, Math.min(16, Math.ceil(viewportHeight / 86)));
  for (let i = 0; i < bubbleCount; i += 1) {
    const bubble = document.createElement('div');
    bubble.className = `session-skeleton-bubble ${i % 2 ? 'is-user' : 'is-ai'}`;
    const lines = i % 4 === 1 ? 2 : (i % 4 === 3 ? 3 : 4);
    for (let j = 0; j < lines; j += 1) {
      const line = document.createElement('div');
      line.className = 'session-skeleton-line';
      line.style.width = `${[72, 92, 58, 82][(i + j) % 4]}%`;
      bubble.appendChild(line);
    }
    wrap.appendChild(bubble);
  }
  chatHistory.appendChild(wrap);
}

function _updateSessionLoading(chatHistory, label) {
  const el = chatHistory?.querySelector('.session-loading-state');
  if (el) el.setAttribute('aria-label', label);
}

function _nextPaint() {
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

function _displayHistoryContent(content) {
  const text = String(content || '');
  if (text.length <= HISTORY_DISPLAY_CHAR_LIMIT) return text;
  const head = text.slice(0, HISTORY_DISPLAY_CHAR_LIMIT - HISTORY_DISPLAY_TAIL_CHARS);
  const tail = text.slice(-HISTORY_DISPLAY_TAIL_CHARS);
  const omitted = text.length - head.length - tail.length;
  return [
    `> Large message display clipped (${omitted.toLocaleString()} characters omitted). Full content remains stored in chat history/export.`,
    '',
    head,
    '',
    '```text',
    `[... ${omitted.toLocaleString()} characters omitted from on-screen history render ...]`,
    '```',
    '',
    tail,
  ].join('\n');
}

function _stripUserVisionBlocks(text) {
  return String(text || '').replace(
    /\n*\[Image: ([^\]]+)\]\n[\s\S]*?(?=\n*\[Image: |\n*\[Image attached: |\n*=== File: |\n*\[PDF content\]:|$)/g,
    ''
  ).trim();
}

export async function eraseChatById(sid) {
  const response = await fetch(`${API_BASE}/api/session/${encodeURIComponent(sid)}`, { method: 'DELETE', credentials: 'same-origin' });
  if (!response.ok) {
    let message = 'Conversation deletion is incomplete; retry this chat.';
    try { const body = await response.json(); message = body.detail?.message || (typeof body.detail === 'string' ? body.detail : message); } catch (_) {}
    throw new Error(message);
  }
  return response;
}

export async function confirmChatDeletion(ids, { extraItems = 0 } = {}) {
  const selected = [...new Set(ids.map(String))];
  try {
    const impacts = await Promise.all(selected.map(async sid => {
      const response = await fetch(`${API_BASE}/api/session/${encodeURIComponent(sid)}/delete-impact`, { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Deletion impact is unavailable');
      return response.json();
    }));
    if (impacts.some(impact => impact.protected)) {
      uiModule.showToast('Unfavorite before deleting');
      return false;
    }
    const sum = key => impacts.reduce((total, impact) => total + Number(impact[key] || 0), 0);
    const retained = impacts.reduce((total, impact) => total + Number(impact.retained?.conversation_parts || 0), 0);
    const logs = impacts.reduce((total, impact) => total + Number(impact.logs?.attempt_details || 0), 0);
    const message = `Erase ${selected.length} conversation(s)? This removes ${sum('live_messages')} live messages, ${retained} retained source parts, ${logs} log details and ${sum('exclusive_attachments')} exclusive attachments. ` +
      `${sum('shared_attachments_preserved')} shared attachments survive. ${sum('attachments_retained_unknown_coverage') + sum('generated_images_retained_unknown_coverage')} attachment(s) remain because independent source references are not fully known. Independent Memery, Skills, Hexes, Lore recovery, saved Documents and content-free usage totals remain; conversation source links are marked removed. ` +
      (extraItems ? `${extraItems} other selected item(s) will also be deleted. ` : '') +
      'This conversation deletion cannot be undone. Archive instead to hide and restore it.';
    return await uiModule.styledConfirm(message, { confirmText: 'Erase', danger: true });
  } catch (error) {
    uiModule.showError(error.message || 'Could not review deletion impact');
    return false;
  }
}

function _historyPageLimit() {
  return window.innerWidth <= 768 ? HISTORY_PAGE_LIMIT_MOBILE : HISTORY_PAGE_LIMIT_DESKTOP;
}

function _historyUrl(id, { limit = null, offset = null } = {}) {
  const url = new URL(`${API_BASE}/api/history/${id}`);
  if (limit != null) url.searchParams.set('limit', String(limit));
  if (offset != null) url.searchParams.set('offset', String(offset));
  return url.toString();
}

function _addHistoryMessageWithFullRenderer(role, content, modelName, meta) {
  const box = document.getElementById('chat-history');
  if (!box) return [];
  const marker = document.createComment('history-message');
  box.appendChild(marker);
  let rendered = null;
  try {
    rendered = chatRenderer.addMessage(role, content, modelName, meta);
  } catch (e) {
    marker.remove();
    throw e;
  }
  const nodes = [];
  let node = marker.nextSibling;
  while (node) {
    const next = node.nextSibling;
    nodes.push(node);
    node = next;
  }
  marker.remove();
  return nodes.length ? nodes : (rendered ? [rendered] : []);
}

function _renderHistoryMessage(msg, modelName, printContainer = null) {
  const displayText = printContainer ? text => text : _displayHistoryContent;
  const meta = msg.metadata ? { ...msg.metadata, _fromHistory: true } : null;
  let displayContent;
  if (typeof msg.content === 'string') {
    if (msg.role === 'assistant' && meta?.tool_events?.length) {
      const normalized = normalizeAssistantTranscript(msg.content, meta);
      meta._history_round_texts = normalized.roundTexts.map(displayText);
      meta._history_transcript_source = normalized.source;
    }
    displayContent = displayText(msg.content);
  } else if (Array.isArray(msg.content)) {
    displayContent = displayText(msg.content.filter(p => p.type === 'text').map(p => p.text).join('\n').trim());
  } else {
    displayContent = '';
  }
  if (msg.role === 'user') {
    displayContent = _stripUserVisionBlocks(displayContent);
    const trimmed = displayContent.trim();
    if (
      trimmed === 'Continue where you left off' ||
      trimmed.startsWith('Your message was cut off.') ||
      trimmed.startsWith('Your previous response was interrupted.') ||
      displayContent.includes('[Instruction: Rewrite') ||
      displayContent.includes('[Instruction: Explain')
    ) {
      return null;
    }
    const docEditMatch = displayContent.match(/^In the document, edit this specific text \((lines? [\d-]+)\):\n```\n([\s\S]*?)\n```\n\nInstruction: ([\s\S]*)$/);
    if (docEditMatch) {
      displayContent = `[Doc edit: ${docEditMatch[1]}] ${docEditMatch[3]}`;
    }
  }
  if (printContainer) return chatRenderer.addMessage(msg.role, displayContent, modelName, meta, printContainer);
  return _addHistoryMessageWithFullRenderer(msg.role, displayContent, modelName, meta);
}

// Build off-screen so pagination and details expansion never move the reader.
export async function prepareHistoryForPrint() {
  const sid = currentSessionId;
  const navigation = _sessionNavToken;
  const owner = document.body.dataset.accountId;
  const current = () => sid === currentSessionId && navigation === _sessionNavToken && owner === document.body.dataset.accountId;
  const assertCurrent = () => {
    if (!current()) throw new ChatPrintError('chat.print.chat_changed');
  };
  const meta = sessions.find(session => session.id === sid);
  const root = document.createElement('section');
  root.className = 'chat-print-transcript';
  const title = document.createElement('h1');
  title.textContent = meta?.name || 'Open Clank Chat';
  if (meta?.name) title.dataset.userContent = '';
  else title.dataset.i18nKey = 'ui.open.clank.chat';
  root.append(title);
  const live = !sid || isCurrentSessionIncognito() || sid === 'openclaw' || meta?.is_openclaw ||
    _streamingSessions.has(sid) || !!document.querySelector('.send-btn[data-mode="streaming"], .send-btn.send-pending');
  if (live && _historyRenderPending === navigation) throw new ChatPrintError('chat.print.opening');
  const tail = live ? document.getElementById('chat-history')?.cloneNode(true) : null;
  // For a streaming chat, the visible tail includes turns still being produced.
  // Snapshot both it and its first stored offset before yielding to the pager.
  let end = live ? (_historyPager?.sessionId === sid ? _historyPager.offset : 0) : null;
  let offset = 0;
  while (end === null || offset < end) {
    const limit = Math.min(100, end === null ? 100 : end - offset);
    let response;
    try {
      response = await fetch(_historyUrl(sid, { offset, limit }), {cache: 'no-store'});
    } catch {
      assertCurrent();
      throw new ChatPrintError('chat.print.network');
    }
    assertCurrent();
    if (!response.ok) throw new ChatPrintError('chat.print.history_http', { status: response.status });
    let page;
    try {
      page = await response.json();
    } catch {
      assertCurrent();
      throw new ChatPrintError('chat.print.history_invalid');
    }
    assertCurrent();
    if (!Array.isArray(page?.history) || page.offset !== offset || page.limit !== limit ||
        !Number.isSafeInteger(page.total) || page.total < 0 || (end !== null && page.total < end)) {
      throw new ChatPrintError('chat.print.history_invalid');
    }
    end ??= page.total;
    if (page.name) {
      title.textContent = page.name;
      delete title.dataset.i18nKey;
      title.dataset.userContent = '';
    }
    for (const msg of page.history) {
      if (msg.role === 'user' || msg.role === 'assistant') _renderHistoryMessage(msg, page.model, root);
    }
    // Offsets count stored rows, including hidden messages.
    offset += limit;
  }
  if (tail) while (tail.firstChild) root.append(tail.firstChild);
  root.querySelectorAll('details').forEach(detail => { detail.open = true; });
  root.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
  // A model or persona named “You” still owns that name in the exported transcript.
  root.querySelectorAll('.msg-ai .role').forEach(role => {
    for (const node of Array.from(role.childNodes)) {
      if (node.nodeType !== Node.TEXT_NODE || !node.textContent.trim()) continue;
      const name = document.createElement('bdi');
      name.dataset.userContent = '';
      node.replaceWith(name);
      name.append(node);
    }
  });
  return {root, assertCurrent};
}

function _clearHistoryPager() {
  const box = document.getElementById('chat-history');
  if (_historyPager?.handler && box) {
    box.removeEventListener('scroll', _historyPager.handler);
  }
  _historyPager = null;
}

function _installHistoryPager(id, pageInfo, modelName) {
  const box = document.getElementById('chat-history');
  _clearHistoryPager();
  if (!box || !pageInfo || !pageInfo.has_more_before) return;

  _historyPager = {
    sessionId: id,
    offset: Number(pageInfo.offset || 0),
    limit: Number(pageInfo.limit || _historyPageLimit()),
    loading: false,
    done: false,
    modelName,
    handler: null,
  };

  const loadOlder = async () => {
    if (!_historyPager || _historyPager.loading || _historyPager.done) return;
    if (_historyPager.sessionId !== currentSessionId) return;
    if (box.scrollTop > 90) return;

    const nextOffset = Math.max(0, _historyPager.offset - _historyPager.limit);
    const nextLimit = _historyPager.offset - nextOffset;
    if (nextLimit <= 0) {
      _historyPager.done = true;
      return;
    }

    _historyPager.loading = true;
    const anchor = box.querySelector('.msg, .agent-thread, .gallery-bubble');
    const beforeHeight = box.scrollHeight;
    try {
      const res = await fetch(_historyUrl(_historyPager.sessionId, { limit: nextLimit, offset: nextOffset }));
      const data = await res.json();
      if (!_historyPager || _historyPager.sessionId !== currentSessionId) return;
      const newEls = [];
      for (const msg of data.history || []) {
        if (msg.role !== 'user' && msg.role !== 'assistant') continue;
        const els = _renderHistoryMessage(msg, _historyPager.modelName);
        if (Array.isArray(els)) newEls.push(...els);
      }
      for (const el of newEls) {
        box.insertBefore(el, anchor || box.firstChild);
      }
      _historyPager.offset = Number(data.offset || nextOffset);
      _historyPager.done = !data.has_more_before;
      if (window.odysseusHighlight) {
        newEls.forEach(el => window.odysseusHighlight.highlightAll(el));
      }
      const heightDelta = box.scrollHeight - beforeHeight;
      box.scrollTop += heightDelta;
    } catch (e) {
      console.warn('Failed to load older chat history:', e);
    } finally {
      if (_historyPager) _historyPager.loading = false;
    }
  };

  _historyPager.handler = () => {
    if (box.scrollTop <= 90) loadOlder();
  };
  box.addEventListener('scroll', _historyPager.handler, { passive: true });
}

function _getIncognitoIds() {
  try { return JSON.parse(sessionStorage.getItem(_INCOGNITO_SESSIONS_KEY) || '[]'); } catch { return []; }
}
function _markIncognito(sid) {
  const ids = _getIncognitoIds();
  if (!ids.includes(sid)) { ids.push(sid); sessionStorage.setItem(_INCOGNITO_SESSIONS_KEY, JSON.stringify(ids)); }
}
function _isIncognitoSession(sid) { return _getIncognitoIds().includes(sid); }
async function _cleanupIncognitoSessions() {
  const ids = _getIncognitoIds();
  if (ids.length === 0) return;
  // Keep the current active incognito session alive, delete the rest
  const toDelete = ids.filter(sid => sid !== currentSessionId);
  if (toDelete.length === 0) return;
  const keep = ids.filter(sid => sid === currentSessionId);
  sessionStorage.setItem(_INCOGNITO_SESSIONS_KEY, JSON.stringify(keep));
  await Promise.all(toDelete.map(sid =>
    fetch(`${API_BASE}/api/session/${sid}`, { method: 'DELETE' }).catch(() => {})
  ));
}

// Research indicator tracking
const _researchingSessions = new Set();
const _streamingSessions = new Set();   // Background chat streams (not polled against research API)
const _completedSessions = new Set();   // Sessions with completed background streams
let _researchPollTimer = null;

// Session list keyboard navigation state
let _sessionListFocused = false;

/** Clear current session from UI (after delete/archive). */
function _deselectCurrentSession(sid) {
  if (currentSessionId !== sid) return;
  currentSessionId = null;
  document.dispatchEvent(new Event('openclank:chat-status-scope'));
  uiModule.el('chat-history').innerHTML = '';
  uiModule.el('current-meta').textContent = 'Open Clank Chat';
  Storage.remove('lastSessionId');
  history.replaceState(null, '', window.location.pathname);
  if (window.chatModule && window.chatModule.showWelcomeScreen) {
    window.chatModule.showWelcomeScreen();
  }
  // Reset send button to idle state
  const submitBtn = document.querySelector('.send-btn');
  if (submitBtn) {
    submitBtn.dataset.mode = '';
    delete submitBtn.dataset.phase;
    submitBtn.classList.remove('recording');
  }
  if (window._updateSendBtnIcon) window._updateSendBtnIcon();
}

function _removeSessionFromLocalState(sid) {
  if (!sid) return;
  const id = String(sid);
  sessions = sessions.filter(s => String(s.id) !== id);
  _selectedIds.delete(id);
  try {
    const savedOrder = Storage.get('session-order');
    if (savedOrder) {
      const orderIds = JSON.parse(savedOrder);
      if (Array.isArray(orderIds) && orderIds.some(x => String(x) === id)) {
        Storage.set('session-order', JSON.stringify(orderIds.filter(x => String(x) !== id)));
      }
    }
  } catch (e) {
    console.warn('Failed to prune deleted session order:', e);
  }
  document.querySelectorAll('.list-item[data-session-id]').forEach(el => {
    if (String(el.dataset.sessionId) === id) el.remove();
  });
  _deselectCurrentSession(id);
}

function _normalizeSessionsList(fetched) {
  if (!Array.isArray(fetched)) return [];
  const seen = new Set();
  const unique = [];
  for (const session of fetched) {
    if (!session || session.id == null) continue;
    const id = String(session.id);
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(session);
  }
  return unique;
}

// Initialize dependencies from app.js (no-op: dependencies now imported directly)
export function initDependencies() {}

// ── Folder state persistence ──
const FOLDER_STATE_KEY = 'openclank-folder-state';
const FOLDER_ORDER_KEY = 'openclank-folder-order';

function loadFolderState() {
  return Storage.getJSON(FOLDER_STATE_KEY, {});
}
function saveFolderState(state) {
  Storage.setJSON(FOLDER_STATE_KEY, state);
}
function loadFolderOrder() {
  return Storage.getJSON(FOLDER_ORDER_KEY, []);
}
function saveFolderOrder(order) {
  Storage.setJSON(FOLDER_ORDER_KEY, order);
}

/** Get all unique folder names from current sessions. */
function getFolderNames() {
  const names = new Set();
  sessions.forEach(s => { if (s.folder) names.add(s.folder); });
  return Array.from(names).sort();
}

/** Move a session to a folder via the API. */
async function moveToFolder(sessionId, folderName) {
  const fd = new FormData();
  fd.append('folder', folderName || '');
  await fetch(`${API_BASE}/api/session/${sessionId}`, { method: 'PATCH', body: fd });
  // Update local data
  const s = sessions.find(x => x.id === sessionId);
  if (s) s.folder = folderName || null;
  renderSessionList();
}

function sessionFolderActions(s, valid) {
  const menu = 'Move to folder';
  return [
    { id: 'folder-none', label: '(No folder)', menu, checked: !s.folder, run: () => moveToFolder(s.id, '') },
    ...getFolderNames().map(folder => ({
      id: 'folder:' + folder, label: folder, menu, checked: folder === s.folder,
      run: async () => {
        await moveToFolder(s.id, folder);
        setSortMode('group');
      },
    })),
    { separator: true, menu },
    { id: 'folder-new', label: 'New folder', menu, dialog: true, run: async () => {
      const name = await styledPrompt('Name this folder:', {
        title: 'New folder',
        placeholder: 'e.g. Work, Research, Drafts',
        confirmText: 'Create',
      });
      if (!name?.trim() || !valid()) return;
      await moveToFolder(s.id, name.trim());
      setSortMode('group');
    } },
  ];
}

/** Create a single session list-item element. */
function createSessionItem(s) {
  const div = document.createElement('div');
  div.className = 'list-item session-item';
  div.setAttribute('role', 'option');
  div.setAttribute('tabindex', '-1');
  div.setAttribute('data-session-id', s.id);
  // Special-session sentinel — true for the legacy OpenClaw row, which
  // skips the normal provider dot / name / action chrome. Was
  // previously detected here but the declaration got removed while
  // leaving the references in place, causing ReferenceError on every
  // session list re-render.
  const isOpenClaw = s.is_openclaw || s.id === 'openclaw';

  // Drag handle
  const handle = document.createElement('span');
  handle.className = 'item-drag-handle';
  handle.textContent = '\u22EE\u22EE';
  handle.title = 'Drag to reorder';
  div.appendChild(handle);

  // Provider dot indicator
  if (!isOpenClaw) {
    const star = document.createElement('span');
    const _logo = providerLogo(s.model);
    if (_logo) {
      star.className = 'session-star provider-logo';
      star.innerHTML = _logo;
      star.style.opacity = '0.4';
    } else {
      star.className = 'session-star';
    }
    div.appendChild(star);
  }

  // Session type icon
  const icon = document.createElement('span');
  const _isFork = s.name && (s.name.startsWith('Fork:') || s.name.startsWith('\u2ADD'));
  const _isGroup = s.name && s.name.startsWith('[GRP]');
  icon.className = 'session-icon' + (s.has_documents ? ' has-docs' : '');
  if (_isGroup) {
    icon.innerHTML = uiIcon("shared", 12);
  } else if (_isFork) {
    icon.textContent = '\u2ADD';
    icon.style.fontSize = '14px';
  } else if (s.has_documents) {
    icon.innerHTML = uiIcon("file", 12);
  } else if (s.has_images) {
    icon.innerHTML = uiIcon("image", 12);
  } else if (s.mode === 'agent') {
    icon.innerHTML = uiIcon("terminal", 12);
  } else if (s.mode === 'research') {
    icon.innerHTML = uiIcon("research", 12);
  } else if (s.mode === 'plan') {
    icon.innerHTML = uiIcon("tasks", 12);
  } else {
    icon.innerHTML = uiIcon("chat", 12);
  }
  // Favorite bookmark replaces session-icon when important
  if (s.is_important && !isOpenClaw) {
    icon.className = 'session-icon session-fav';
    icon.title = 'Unfavorite';
    icon.innerHTML = uiIcon("bookmark-filled", 12);
    icon.addEventListener('click', async (e) => {
      e.stopPropagation();
      const fd = new FormData();
      fd.append('important', false);
      await fetch(`${API_BASE}/api/session/${s.id}/important`, { method: 'POST', body: fd });
      s.is_important = false;
      uiModule.showToast('Unfavorited');
      renderSessionList();
    });
  }
  div.appendChild(icon);

  const span = document.createElement('span');
  span.className = 'grow';
  let chatTitle = s.name || '';
  if (_isFork) chatTitle = chatTitle.replace(/^Fork:\s*/, '').replace(/^\u2ADD\s*/, '');
  if (_isGroup) chatTitle = chatTitle.replace(/^\[GRP\]\s*/, '');
  let label = chatTitle;
  if (s.model) label += ' · ' + s.model.split('/').pop();
  if (s.archived) label += ' [archived]';
  span.textContent = label;
  span.title = (s.model ? s.model.split('/').pop() + ' · ' : '') + chatTitle;
  span.classList.add('text-ellipsis');

  function renameSession() {
    if (!span.isConnected || div.querySelector('.session-rename-input')) return;
    _forceSidebarOpen();
    const input = document.createElement('input');
    input.type = 'text';
    input.value = s.name || '';
    input.className = 'session-rename-input';
    span.replaceWith(input);
    input.focus();
    input.select();
    const stopGuard = _guardSidebarDuringRename();
    const commit = async () => {
      const newName = input.value.trim();
      if (newName && newName !== s.name) {
        const fd = new FormData();
        fd.append('name', newName);
        await fetch(`${API_BASE}/api/session/${s.id}`, { method: 'PATCH', body: fd });
        s.name = newName;
        uiModule.showToast('Renamed');
      }
      _forceSidebarOpen();
      renderSessionList();
      stopGuard();
    };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') input.blur();
      if (e.key === 'Escape') {
        input.removeEventListener('blur', commit);
        _forceSidebarOpen();
        renderSessionList();
        stopGuard();
      }
      if (e.key === 'Enter' || e.key === 'Escape') e.preventDefault();
    });
  }
  if (!isOpenClaw) {
    span.addEventListener('dblclick', e => {
      if (currentSessionId !== s.id) return;
      e.stopPropagation();
      renameSession();
    });
  }

  div.addEventListener('click', e => {
    if (e.target.closest('.item-drag-handle, .session-fav, .hamburger, .session-rename-input, .session-select-cb')) return;
    if (_selectMode) {
      div.querySelector('.session-select-cb')?.click();
      return;
    }
    selectSession(s.id);
  });

  const menuBtn = document.createElement('button');
  menuBtn.type = 'button';
  menuBtn.innerHTML = uiIcon("chevron-down", 18);
  menuBtn.title = 'Session actions';
  menuBtn.className = 'hamburger session-menu-btn';

  async function toggleFavorite() {
    const newVal = !s.is_important;
    const fd = new FormData();
    fd.append('important', newVal);
    await fetch(`${API_BASE}/api/session/${s.id}/important`, { method: 'POST', body: fd });
    s.is_important = newVal;
    renderSessionList();
  }

  async function copyChat(valid) {
    try {
      const res = await fetch(`${API_BASE}/api/history/${s.id}`);
      const data = await res.json();
      if (!valid()) return;
      const msgs = data.history || [];
      if (!msgs.length) { uiModule.showToast('No messages to copy'); return; }
      const text = msgs
        .filter(m => m.role === 'user' || m.role === 'assistant')
        .map(m => {
          const label = m.role === 'user' ? 'You' : 'AI';
          const content = typeof m.content === 'string' ? m.content.trim() : JSON.stringify(m.content);
          return `${label}: ${content}`;
        }).join('\n\n');
      try {
        await navigator.clipboard.writeText(text);
      } catch (_clipErr) {
        if (!valid()) return;
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      uiModule.showToast('Chat copied to clipboard');
    } catch (error) {
      console.error('Copy chat failed:', error);
      uiModule.showError('Failed to copy chat');
    }
  }

  function selectRow() {
    if (!_selectMode) _enterSelectMode();
    const dot = div.querySelector('.session-select-cb');
    if (dot) {
      dot._checked = true;
      dot.innerHTML = '●';
      dot.style.opacity = '1';
      dot.style.color = 'var(--accent, var(--red))';
      _selectedIds.add(s.id);
      _updateBulkCount();
    }
  }

  async function deleteSession(valid) {
    if (s.is_important) return;
    if (!await confirmChatDeletion([s.id])) {
      _forceSidebarOpen();
      return;
    }
    if (!valid() || s.is_important) return;
    const wasCurrentSession = currentSessionId === s.id;
    // If streaming, abort it before deleting
    if (wasCurrentSession && window.chatModule && window.chatModule.abortCurrentRequest) {
      window.chatModule.abortCurrentRequest();
    }
    try { await eraseChatById(s.id); } catch (error) { uiModule.showError(error.message); return; }
    _deselectCurrentSession(s.id);
    _removeSessionFromLocalState(s.id);
    _skipAutoSelect = true;
    // Clean up persistent chat mapping
    try {
      const pm = await import('./presets.js');
      if (pm.removePersistentChat) pm.removePersistentChat(s.id);
    } catch (e) {}
    // On mobile, close sidebar if we deleted the active session so user sees welcome screen
    if (wasCurrentSession && window.innerWidth <= 768) {
      const sidebar = document.getElementById('sidebar');
      if (sidebar) sidebar.classList.add('hidden');
      const backdrop = document.getElementById('sidebar-backdrop');
      if (backdrop) backdrop.classList.remove('visible');
    } else {
      _forceSidebarOpen();
    }
    await loadSessions();
  }

  async function archiveSession() {
    _forceSidebarOpen();
    try {
      const response = await fetch(`${API_BASE}/api/session/${s.id}/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      if (!response.ok) throw new Error('Failed to archive session');
      _forceSidebarOpen();
      await loadSessions();
      uiModule.showToast('Session archived');
    } catch (error) {
      console.error('Error archiving session:', error);
      uiModule.showError('Failed to archive session');
    }
  }


  bindCardActionMenu(div, {
    button: menuBtn,
    exclude: '.item-drag-handle, .session-fav, .session-select-cb',
    current: () => isOpenClaw || sessions.includes(s),
    allowGesture: () => !_selectMode,
    items: valid => {
      const items = [{ id: 'rename', label: 'Rename', icon: 'edit', disabled: !span.isConnected, run: renameSession }];
      if (!isOpenClaw) {
        items.push({ id: 'favorite', label: s.is_important ? 'Unfavorite' : 'Favorite',
          icon: s.is_important ? 'bookmark' : 'bookmark-filled', shortcut: _mod + '+Alt+F', run: toggleFavorite });
        const select = { id: 'select', label: 'Select', icon: 'select', run: selectRow };
        if (window.innerWidth <= 768) items.unshift(select);
        else items.push(select);
      }
      items.push(
        { id: 'copy', label: 'Copy Chat', icon: 'copy', run: () => copyChat(valid) },
        ...sessionFolderActions(s, valid),
        { separator: true },
        { id: 'archive', label: 'Archive', icon: 'archive', run: archiveSession },
        { id: 'delete', label: 'Delete', icon: 'trash', shortcut: _mod + '+Alt+D', dialog: true, destructive: true,
          disabled: !!s.is_important, disabledReason: s.is_important ? 'Unfavorite before deleting' : '', run: () => deleteSession(valid) },
      );
      return items;
    },
  });

  div.appendChild(span);

  // Apply processing/completed state to the star dot
  var _isProcessing = _researchingSessions.has(s.id) || _streamingSessions.has(s.id);
  var _isDone = _completedSessions.has(s.id) && !_isProcessing;
  if (!isOpenClaw) {
    var _starEl = div.querySelector('.session-star');
    if (_starEl) {
      _starEl.dataset.sessionId = s.id;
      if (_isProcessing) {
        _starEl.classList.add('processing');
        _starEl.style.opacity = '1';
      } else if (_isDone) {
        _starEl.classList.add('notify');
        _starEl.style.opacity = '1';
        div.classList.add('stream-complete');
      }
    }
  }

  div.appendChild(menuBtn);
  return div;
}

function _dateBucketLabel(value, locale) {
  if (!value) return 'Older';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return 'Older';
  const dayStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const today = dayStart(new Date());
  const day = dayStart(d);
  const diff = Math.round((today - day) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff > 1 && diff < 7) return d.toLocaleDateString(locale, { weekday: 'long' });
  if (diff >= 365) {
    const years = Math.floor(diff / 365);
    return locale ? new Intl.RelativeTimeFormat(locale).format(-years, 'year') : `${years} ${years === 1 ? 'year' : 'years'} ago`;
  }
  if (diff >= 180) return locale ? new Intl.RelativeTimeFormat(locale).format(-6, 'month') : '6 months ago';
  if (diff >= 30) {
    const days = Math.floor(diff / 30) * 30;
    return locale ? new Intl.RelativeTimeFormat(locale).format(-days, 'day') : `${days} days ago`;
  }
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(locale, sameYear ? { month: 'long', day: 'numeric' } : { month: 'long', day: 'numeric', year: 'numeric' });
}

function _sessionBucketDate(s) {
  return s.last_message_at || s.updated_at || s.created_at || '';
}

function _loadDateSectionCollapseState() {
  const raw = Storage.getJSON(DATE_SECTION_COLLAPSE_KEY, {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw;
}

function _saveDateSectionCollapseState(state) {
  Storage.setJSON(DATE_SECTION_COLLAPSE_KEY, state && typeof state === 'object' ? state : {});
}

function _dateSectionKey(kind, label) {
  return `${kind || 'session'}:${label || 'Older'}`;
}

function _isDateSectionCollapsed(kind, label) {
  return _loadDateSectionCollapseState()[_dateSectionKey(kind, label)] === true;
}

function _toggleDateSection(kind, label) {
  const state = _loadDateSectionCollapseState();
  const key = _dateSectionKey(kind, label);
  state[key] = state[key] !== true;
  _saveDateSectionCollapseState(state);
  renderSessionList();
}

function _createDateSectionHeader(label, kind = 'session', display = label) {
  const el = document.createElement('div');
  el.className = `date-section-header ${kind}-date-section-header`;
  el.textContent = display;
  const collapsed = _isDateSectionCollapsed(kind, label);
  if (collapsed) el.classList.add('collapsed');
  el.dataset.dateSectionKind = kind;
  el.dataset.dateSectionLabel = label;
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  el.title = collapsed ? `Show ${display}` : `Hide ${display}`;
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    _toggleDateSection(kind, label);
  });
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    _toggleDateSection(kind, label);
  });
  return el;
}

function _appendSessionItemsWithDateHeaders(frag, items) {
  let lastLabel = null;
  let collapsed = false;
  for (const s of items) {
    const label = _dateBucketLabel(_sessionBucketDate(s));
    if (label !== lastLabel) {
      const display = _dateBucketLabel(_sessionBucketDate(s), document.documentElement.lang || 'en');
      frag.appendChild(_createDateSectionHeader(label, 'session', display));
      collapsed = _isDateSectionCollapsed('session', label);
      lastLabel = label;
    }
    if (collapsed) continue;
    frag.appendChild(createSessionItem(s));
  }
}

function _appendFavoriteSessionItems(frag, items) {
  if (!items.length) return;
  frag.appendChild(_createDateSectionHeader('Favorites', 'session'));
  if (_isDateSectionCollapsed('session', 'Favorites')) return;
  for (const s of items) {
    frag.appendChild(createSessionItem(s));
  }
}

document.addEventListener('openclank:languagechange', () => {
  renderSessionList();
  if (document.getElementById('archive-modal')) _arcRefreshUI();
});

let _renderRAF = null;
export function renderSessionList() {
  // Debounce rapid re-renders within the same frame
  if (_renderRAF) cancelAnimationFrame(_renderRAF);
  _renderRAF = requestAnimationFrame(_renderSessionListImpl);
}

function _renderSessionListImpl() {
  _renderRAF = null;
  const list = uiModule.el('session-list');
  if (!list) return;

  // Get saved order from localStorage
  const savedOrder = Storage.get('session-order');
  let orderedSessions = sessions.filter(s => !s.archived && s.folder !== 'Assistant' && !_isIncognitoSession(s.id) && (s.name || '').trim() !== 'Nobody' && (s.name || '').trim() !== 'Incognito');

  if (savedOrder) {
    try {
      const orderIds = JSON.parse(savedOrder);
      const sessionMap = new Map(orderedSessions.map(s => [s.id, s]));
      const ordered = [];
      orderIds.forEach(id => {
        if (sessionMap.has(id)) {
          ordered.push(sessionMap.get(id));
          sessionMap.delete(id);
        }
      });
      // Append any new sessions not in saved order
      sessionMap.forEach(s => ordered.push(s));
      orderedSessions = ordered;
    } catch (e) {
      console.warn('Failed to restore session order:', e);
    }
  }

  const _frag = document.createDocumentFragment();

  // ── Flat sort modes: ignore folders, show one ordered list. ──
  // Folders are only shown when _sortMode === 'group' (or null/empty
  // for manual mode). This keeps the picker simple: a folder-grouped
  // view is one of the sort choices, alongside Last Active / Newest.
  if (_sortMode && _sortMode !== 'group') {
    orderedSessions.sort((a, b) => {
      if (_sortMode === 'newest') return (b.created_at || '').localeCompare(a.created_at || '');
      // "Last active" sorts by the last actual MESSAGE, not updated_at —
      // updated_at is bumped by renames / model swaps / folder moves, which
      // made the order feel random. Fall back to updated_at/created_at for
      // older rows that predate the last_message_at backfill.
      if (_sortMode === 'active') {
        const av = a.last_message_at || a.updated_at || a.created_at || '';
        const bv = b.last_message_at || b.updated_at || b.created_at || '';
        return bv.localeCompare(av);
      }
      return 0;
    });
    // Favorites are a global pinned block above date buckets, not just
    // promoted within the day they belong to.
    const allFlat = [
      ...orderedSessions.filter(s => s.is_important),
      ...orderedSessions.filter(s => !s.is_important),
    ];

    const limit = _showAllSessions ? allFlat.length : SIDEBAR_MAX_VISIBLE;
    const visible = allFlat.slice(0, limit);
    const activeIdx = allFlat.findIndex(s => s.id === currentSessionId);
    if (!_showAllSessions && activeIdx >= limit) visible.push(allFlat[activeIdx]);

    const visibleFavorites = visible.filter(s => s.is_important);
    const visibleRegular = visible.filter(s => !s.is_important);
    _appendFavoriteSessionItems(_frag, visibleFavorites);
    _appendSessionItemsWithDateHeaders(_frag, visibleRegular);

    if (allFlat.length > SIDEBAR_MAX_VISIBLE) {
      const remaining = allFlat.length - SIDEBAR_MAX_VISIBLE;
      const toggleBtn = document.createElement('button');
      toggleBtn.className = 'session-show-more-btn';
      toggleBtn.textContent = _showAllSessions ? 'Show less' : `Show ${remaining} more`;
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        _showAllSessions = !_showAllSessions;
        renderSessionList();
      });
      _frag.appendChild(toggleBtn);
    }

    list.innerHTML = '';
    list.appendChild(_frag);
    _postRenderSessionList(list);
    return;
  }

  // ── Group / manual mode: render folders, then unfiled sessions. ──
  const folderState = loadFolderState();
  const folders = {}; // folderName -> [sessions]
  const unfiled = [];

  orderedSessions.forEach(s => {
    if (s.folder) {
      if (!folders[s.folder]) folders[s.folder] = [];
      folders[s.folder].push(s);
    } else {
      unfiled.push(s);
    }
  });

  // Move starred sessions to top of each group, preserving relative order
  const starPartition = (arr) => {
    const starred = arr.filter(s => s.is_important);
    const rest = arr.filter(s => !s.is_important);
    arr.length = 0;
    arr.push(...starred, ...rest);
  };
  starPartition(unfiled);
  Object.values(folders).forEach(arr => starPartition(arr));

  // Render folders first (above unfiled sessions)
  const savedFolderOrder = loadFolderOrder();
  const allFolderNames = Object.keys(folders);
  const orderedFolderNames = [];
  savedFolderOrder.forEach(name => {
    if (allFolderNames.includes(name)) orderedFolderNames.push(name);
  });
  allFolderNames.forEach(name => {
    if (!orderedFolderNames.includes(name)) orderedFolderNames.push(name);
  });

  orderedFolderNames.forEach(folderName => {
    const folderDiv = document.createElement('div');
    folderDiv.className = 'session-folder';
    folderDiv.dataset.folderName = folderName;

    const header = document.createElement('div');
    header.className = 'session-folder-header';
    header.dataset.folderName = folderName;
    const collapsed = folderState[folderName] === false;

    // Drag handle for folder reordering
    const dragHandle = document.createElement('span');
    dragHandle.className = 'folder-drag-handle';
    dragHandle.textContent = '\u2630';
    dragHandle.title = 'Drag to reorder folder';
    header.appendChild(dragHandle);

    const toggle = document.createElement('span');
    toggle.className = 'folder-toggle';
    toggle.textContent = collapsed ? '\u25B6' : '\u25BC';
    header.appendChild(toggle);

    const nameSpan = document.createElement('span');
    nameSpan.className = 'folder-name';
    nameSpan.textContent = folderName;
    header.appendChild(nameSpan);

    const countSpan = document.createElement('span');
    countSpan.className = 'folder-count';
    countSpan.textContent = `(${folders[folderName].length})`;
    header.appendChild(countSpan);

    // Delete folder button
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'folder-delete-btn';
    deleteBtn.textContent = '\u00d7';
    deleteBtn.title = 'Delete folder and all sessions';
    deleteBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const count = folders[folderName].length;
      if (!await confirmChatDeletion(folders[folderName].map(s => s.id))) return;
      for (const s of folders[folderName]) {
        try {
          await eraseChatById(s.id);
          _deselectCurrentSession(s.id);
        } catch (err) {
          console.error('Failed to delete session:', s.id, err);
        }
      }
      await loadSessions();
    });
    header.appendChild(deleteBtn);

    let _folderTouchMoved = false;
    header.addEventListener('touchstart', () => { _folderTouchMoved = false; }, { passive: true });
    header.addEventListener('touchmove', () => { _folderTouchMoved = true; }, { passive: true });
    header.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target.closest('.folder-drag-handle') || e.target.closest('.folder-delete-btn')) return;
      if (_folderTouchMoved) { _folderTouchMoved = false; return; }
      const state = loadFolderState();
      const isCollapsed = state[folderName] === false;
      state[folderName] = isCollapsed ? true : false;
      saveFolderState(state);
      renderSessionList();
    });

    // Allow renaming folder via double-click
    header.addEventListener('dblclick', async (e) => {
      e.stopPropagation();
      if (e.target.closest('.folder-delete-btn')) return;
      const newName = await styledPrompt('Rename folder:', {
        title: 'Rename folder',
        defaultValue: folderName,
        confirmText: 'Rename',
      });
      if (!newName || !newName.trim() || newName.trim() === folderName) return;
      const promises = folders[folderName].map(s => moveToFolder(s.id, newName.trim()));
      Promise.all(promises).then(() => loadSessions());
    });

    folderDiv.appendChild(header);

    if (!collapsed) {
      const content = document.createElement('div');
      content.className = 'session-folder-content';
      const folderSessions = folders[folderName];
      const folderExpanded = _expandedFolders[folderName];
      const folderLimit = folderExpanded ? folderSessions.length : FOLDER_MAX_VISIBLE;
      const visibleFolder = folderSessions.slice(0, folderLimit);

      // Always include active session even if beyond limit
      const activeInFolder = folderSessions.findIndex(s => s.id === currentSessionId);
      if (!folderExpanded && activeInFolder >= folderLimit) {
        visibleFolder.push(folderSessions[activeInFolder]);
      }

      _appendSessionItemsWithDateHeaders(content, visibleFolder);

      if (folderSessions.length > FOLDER_MAX_VISIBLE) {
        const rem = folderSessions.length - FOLDER_MAX_VISIBLE;
        const moreBtn = document.createElement('button');
        moreBtn.className = 'session-show-more-btn';
        moreBtn.textContent = folderExpanded ? 'Show less' : `Show ${rem} more`;
        moreBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          _expandedFolders[folderName] = !folderExpanded;
          renderSessionList();
        });
        content.appendChild(moreBtn);
      }

      folderDiv.appendChild(content);
    }

    _frag.appendChild(folderDiv);
  });

  // Render unfiled sessions below folders (capped unless expanded)
  const hasFolders = orderedFolderNames.length > 0;
  const activeInUnfiled = unfiled.findIndex(s => s.id === currentSessionId);
  const limit = _showAllSessions ? unfiled.length : SIDEBAR_MAX_VISIBLE;
  const visibleUnfiled = unfiled.slice(0, limit);

  // If active session is beyond the limit, include it
  if (!_showAllSessions && activeInUnfiled >= limit) {
    visibleUnfiled.push(unfiled[activeInUnfiled]);
  }

  // Wrap in "Unsorted" folder if real folders exist
  let unfiledTarget = _frag;
  if (hasFolders && unfiled.length > 0) {
    const unsortedDiv = document.createElement('div');
    unsortedDiv.className = 'session-folder unsorted-folder';
    const unsortedHeader = document.createElement('div');
    unsortedHeader.className = 'session-folder-header';
    const unsortedCollapsed = loadFolderState()['__unsorted__'] === false;

    const dragHandle = document.createElement('span');
    dragHandle.className = 'folder-drag-handle';
    dragHandle.textContent = '\u2630';
    dragHandle.title = 'Drag to reorder folder';
    unsortedHeader.appendChild(dragHandle);

    const toggle = document.createElement('span');
    toggle.className = 'folder-toggle';
    toggle.textContent = unsortedCollapsed ? '\u25B6' : '\u25BC';
    unsortedHeader.appendChild(toggle);
    const nameSpan = document.createElement('span');
    nameSpan.className = 'folder-name';
    nameSpan.textContent = 'Unsorted';
    unsortedHeader.appendChild(nameSpan);
    const countSpan = document.createElement('span');
    countSpan.className = 'folder-count';
    countSpan.textContent = `(${unfiled.length})`;
    unsortedHeader.appendChild(countSpan);

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'folder-delete-btn';
    deleteBtn.textContent = '\u00d7';
    deleteBtn.title = 'Delete all unsorted sessions';
    deleteBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!await confirmChatDeletion(unfiled.map(s => s.id))) return;
      for (const s of unfiled) {
        try {
          await eraseChatById(s.id);
          _deselectCurrentSession(s.id);
        } catch (err) {
          console.error('Failed to delete session:', s.id, err);
        }
      }
      await loadSessions();
    });
    unsortedHeader.appendChild(deleteBtn);

    unsortedHeader.addEventListener('click', (e) => {
      e.stopPropagation();
      const state = loadFolderState();
      state['__unsorted__'] = state['__unsorted__'] === false ? true : false;
      saveFolderState(state);
      renderSessionList();
    });
    unsortedDiv.appendChild(unsortedHeader);
    if (!unsortedCollapsed) {
      const content = document.createElement('div');
      content.className = 'session-folder-content';
      unfiledTarget = content;
      unsortedDiv.appendChild(content);
    }
    _frag.appendChild(unsortedDiv);
    if (unsortedCollapsed) {
      unfiledTarget = null;
    }
  }

  if (unfiledTarget) {
    _appendSessionItemsWithDateHeaders(unfiledTarget, visibleUnfiled);
  }

  // "Show more" / "Show less" toggle
  if (unfiledTarget && unfiled.length > SIDEBAR_MAX_VISIBLE) {
    const remaining = unfiled.length - SIDEBAR_MAX_VISIBLE;
    const toggleBtn = document.createElement('button');
    toggleBtn.className = 'session-show-more-btn';
    toggleBtn.textContent = _showAllSessions ? 'Show less' : `Show ${remaining} more`;
    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      _showAllSessions = !_showAllSessions;
      renderSessionList();
    });
    unfiledTarget.appendChild(toggleBtn);
  }

  // Flush all built elements into the list in one operation
  list.innerHTML = '';
  list.appendChild(_frag);

  _postRenderSessionList(list);
}

/** Shared post-render: highlight, keyboard nav, swipe hint, drag sort */
function _postRenderSessionList(list) {
  if (currentSessionId) {
    const activeEl = document.querySelector(`.list-item[data-session-id="${currentSessionId}"]`);
    if (activeEl) {
      activeEl.classList.add('active-session');
      if (_sessionListFocused) activeEl.focus();
    }
  }

  _initKeyboardNav(list);
  _initSwipeToDelete(list);
  initDragSort();
  _showSwipeHint(list);
}

function _initKeyboardNav(list) {
  if (!list._kbInit) {
    list._kbInit = true;
    list.addEventListener('keydown', _onSessionListKeydown);
    list.addEventListener('focusin', () => { _sessionListFocused = true; });
    list.addEventListener('focusout', (e) => {
      if (!list.contains(e.relatedTarget)) _sessionListFocused = false;
    });
  }
}

function _initSwipeToDelete(list) {
  // handled by existing swipe code — placeholder for consistency
}

function _showSwipeHint(list) {
  if ('ontouchstart' in window && !localStorage.getItem('ody-swipe-hint-shown')) {
    const firstItem = list.querySelector('.session-item');
    if (firstItem) {
      localStorage.setItem('ody-swipe-hint-shown', '1');
      const hint = document.createElement('div');
      hint.className = 'swipe-hint';
      hint.innerHTML = '<span class="swipe-hint-arrow">\u2190</span> swipe to delete';
      firstItem.style.position = 'relative';
      firstItem.appendChild(hint);
      setTimeout(() => { hint.style.opacity = '0'; }, 3000);
      setTimeout(() => { hint.remove(); }, 3500);
    }
  }
}

// ── Force sidebar open on mobile (after dropdown actions) ──
function _forceSidebarOpen() {
  if (window.innerWidth > 768) return;
  // Suppress backdrop close
  if (window._suppressSidebarClose !== undefined) {
    window._suppressSidebarClose = true;
    setTimeout(() => { window._suppressSidebarClose = false; }, 2000);
  }
  // Force sidebar visible
  requestAnimationFrame(() => {
    const sb = document.getElementById('sidebar');
    if (sb && sb.classList.contains('hidden')) {
      sb.classList.remove('hidden');
      if (window.syncRailSide) window.syncRailSide();
    }
  });
}

// While an inline rename is in progress on mobile, several paths can hide the
// sidebar (backdrop tap, soft-keyboard viewport resize, dropdown dismiss). Watch
// the sidebar directly and re-open it if anything hides it — bulletproof against
// whichever path fires. Returns a stopper to call once the rename is committed.
function _guardSidebarDuringRename() {
  if (window.innerWidth > 768 || !window.MutationObserver) return () => {};
  const sb = document.getElementById('sidebar');
  if (!sb) return () => {};
  const obs = new MutationObserver(() => {
    if (sb.classList.contains('hidden')) {
      sb.classList.remove('hidden');
      const bd = document.getElementById('sidebar-backdrop');
      if (bd) bd.classList.add('visible');
    }
  });
  obs.observe(sb, { attributes: true, attributeFilter: ['class'] });
  // Keep guarding briefly after the caller stops, to catch the keyboard-dismiss
  // resize that fires just after blur/commit.
  return () => setTimeout(() => obs.disconnect(), 400);
}

// ── Bulk select mode ──
let _selectMode = false;
let _selectedIds = new Set();

function _enterSelectMode() {
  _selectMode = true;
  _selectedIds.clear();
  const bulkBar = document.getElementById('session-bulk-bar');
  if (bulkBar) bulkBar.classList.remove('hidden');
  const selectBtn = document.getElementById('session-select-btn');
  if (selectBtn) selectBtn.style.opacity = '1';
  // Add select dots to all session items
  document.querySelectorAll('.list-item[data-session-id]').forEach(item => {
    if (item.querySelector('.session-select-cb')) return;
    const dot = document.createElement('span');
    dot.className = 'session-select-cb';
    dot.innerHTML = '○';
    dot.style.cssText = 'cursor:pointer;font-size:16px;flex-shrink:0;opacity:0.4;transition:opacity 0.1s;user-select:none;';
    dot._checked = false;
    dot.addEventListener('click', (e) => {
      e.stopPropagation();
      dot._checked = !dot._checked;
      dot.innerHTML = dot._checked ? '●' : '○';
      dot.style.opacity = dot._checked ? '1' : '0.4';
      dot.style.color = dot._checked ? 'var(--accent, var(--red))' : '';
      const sid = item.dataset.sessionId;
      if (dot._checked) _selectedIds.add(sid);
      else _selectedIds.delete(sid);
      _updateBulkCount();
    });
    item.insertBefore(dot, item.firstChild);
  });
  _updateBulkCount();
}

function _exitSelectMode() {
  _selectMode = false;
  _selectedIds.clear();
  const bulkBar = document.getElementById('session-bulk-bar');
  if (bulkBar) bulkBar.classList.add('hidden');
  const selectBtn = document.getElementById('session-select-btn');
  if (selectBtn) selectBtn.style.opacity = '0.5';
  const selectAll = document.getElementById('session-select-all');
  if (selectAll) selectAll.checked = false;
  // Remove checkboxes
  document.querySelectorAll('.session-select-cb').forEach(cb => cb.remove());
}

function _updateBulkCount() {
  const count = _selectedIds.size;
  const archiveBtn = document.getElementById('session-bulk-archive');
  const deleteBtn = document.getElementById('session-bulk-delete');
  if (archiveBtn) { archiveBtn.disabled = count === 0; archiveBtn.style.opacity = count === 0 ? '0.2' : ''; }
  if (deleteBtn) { deleteBtn.disabled = count === 0; deleteBtn.style.opacity = count === 0 ? '0.2' : ''; }
}

function _initBulkSelect() {
  const selectBtn = document.getElementById('session-select-btn');
  if (selectBtn) {
    selectBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (_selectMode) _exitSelectMode();
      else _enterSelectMode();
    });
  }
  const cancelBtn = document.getElementById('session-bulk-cancel');
  if (cancelBtn) cancelBtn.addEventListener('click', () => _exitSelectMode());

  // Select from funnel dropdown
  const selectFromDropdown = document.getElementById('session-select-from-dropdown');
  if (selectFromDropdown) {
    selectFromDropdown.addEventListener('click', () => {
      const dd = document.getElementById('session-sort-dropdown');
      if (dd) dd.style.display = 'none';
      _enterSelectMode();
    });
  }

  // Escape exits select mode
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && _selectMode) {
      _exitSelectMode();
    }
  });

  const selectAll = document.getElementById('session-select-all');
  const selectAllDot = document.getElementById('session-select-all-dot');
  const selectAllLabel = document.getElementById('session-select-all-label');
  if (selectAll && selectAllDot) {
    const _toggleAll = () => {
      selectAll.checked = !selectAll.checked;
      selectAllDot.innerHTML = selectAll.checked ? '●' : '○';
      selectAllDot.style.opacity = selectAll.checked ? '1' : '0.4';
      selectAllDot.style.color = selectAll.checked ? 'var(--accent, var(--red))' : '';
      document.querySelectorAll('.session-select-cb').forEach(dot => {
        dot._checked = selectAll.checked;
        dot.innerHTML = selectAll.checked ? '●' : '○';
        dot.style.opacity = selectAll.checked ? '1' : '0.4';
        dot.style.color = selectAll.checked ? 'var(--accent, var(--red))' : '';
        const sid = dot.closest('[data-session-id]')?.dataset.sessionId;
        if (sid) {
          if (selectAll.checked) _selectedIds.add(sid);
          else _selectedIds.delete(sid);
        }
      });
      _updateBulkCount();
    };
    selectAllDot.addEventListener('click', _toggleAll);
    if (selectAllLabel) selectAllLabel.addEventListener('click', _toggleAll);
  }

  const archiveBtn = document.getElementById('session-bulk-archive');
  if (archiveBtn) {
    archiveBtn.addEventListener('click', async () => {
      if (_selectedIds.size === 0) return;
      const count = _selectedIds.size;
      if (!await uiModule.styledConfirm(`Archive ${count} session(s)?`, { confirmText: 'Archive' })) return;
      for (const sid of _selectedIds) {
        try {
          await fetch(`${API_BASE}/api/session/${sid}/archive`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
        } catch (_) {}
      }
      _exitSelectMode();
      if (window._suppressSidebarClose !== undefined) { window._suppressSidebarClose = true; setTimeout(() => { window._suppressSidebarClose = false; }, 1500); }
      await loadSessions();
      uiModule.showToast(`${count} session(s) archived`);
    });
  }

  const deleteBtn = document.getElementById('session-bulk-delete');
  if (deleteBtn) {
    deleteBtn.addEventListener('click', async () => {
      if (_selectedIds.size === 0) return;
      const count = _selectedIds.size;
      if (!await confirmChatDeletion([..._selectedIds])) return;
      const deletedIds = [];
      for (const sid of _selectedIds) {
        try {
          const res = await eraseChatById(sid);
          if (res.ok) deletedIds.push(sid);
        } catch (_) {}
      }
      await _animateSessionRowsRemoving(deletedIds, '#session-list .list-item[data-session-id]');
      _exitSelectMode();
      if (window._suppressSidebarClose !== undefined) { window._suppressSidebarClose = true; setTimeout(() => { window._suppressSidebarClose = false; }, 1500); }
      await loadSessions();
      uiModule.showToast(`${deletedIds.length} session(s) deleted`);
    });
  }
}

function _animateSessionRowsRemoving(ids, selector) {
  const idSet = new Set((ids || []).map(id => String(id)));
  if (!idSet.size) return Promise.resolve();
  const rows = Array.from(document.querySelectorAll(selector || '.list-item[data-session-id]'))
    .filter(row => idSet.has(String(row.dataset.sessionId || row.dataset.sid)));
  if (!rows.length) return Promise.resolve();
  for (const row of rows) {
    row.style.maxHeight = `${Math.max(row.getBoundingClientRect().height, row.scrollHeight)}px`;
    row.classList.add('memory-tidy-removing');
  }
  return new Promise(resolve => setTimeout(resolve, 520));
}

export async function loadSessions() {
  const routeRevisionsAtStart = new Map(_sessionRouteRevisions);
  try {
    // Delete incognito sessions left over from a previous page load
    await _cleanupIncognitoSessions();

    // Use prefetched data from login page if available (first load only)
    const prefetched = sessionStorage.getItem('ody-prefetch-sessions');
    let fetched;
    if (prefetched) {
      sessionStorage.removeItem('ody-prefetch-sessions');
      fetched = JSON.parse(prefetched);
    } else {
      let url = `${API_BASE}/api/sessions`;
      if (currentSessionId && _isIncognitoSession(currentSessionId)) {
        url += `?active_incognito_id=${encodeURIComponent(currentSessionId)}`;
      }
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Sessions request failed (${res.status})`);
      fetched = await res.json();
    }
    const activeIncognito = _isIncognitoSession(currentSessionId)
      ? sessions.find(s => s.id === currentSessionId)
      : null;
    const acknowledgedDuringFetch = sessions.filter(session =>
      (_sessionRouteRevisions.get(session.id) || 0) !== (routeRevisionsAtStart.get(session.id) || 0));
    sessions = _normalizeSessionsList(fetched);
    for (const acknowledged of acknowledgedDuringFetch) {
      const row = sessions.find(session => session.id === acknowledged.id);
      if (row) for (const field of _routeFields) row[field] = acknowledged[field];
      else sessions.unshift(acknowledged);
    }
    if (activeIncognito && !sessions.some(s => s.id === activeIncognito.id)) {
      sessions.unshift(activeIncognito);
    }
    renderSessionList();

    const sessionsSection = uiModule.el('sessions-section');
    if (sessions.length === 0) {
      sessionsSection.classList.add('hidden');
    } else {
      sessionsSection.classList.remove('hidden');
    }

    const activeSessions = sessions.filter(s => !s.archived);
    // "Transient" sessions = the singleton Assistant chat + any task-output
    // session. Treat them as not-restorable so coming back to the app lands
    // on the user's last actual conversation, not whichever check-in task
    // most recently appended a message.
    const _isTransient = (s) => !!s && (s.folder === 'Assistant' || s.folder === 'Tasks');
    const _realSessions = activeSessions.filter(s => !_isTransient(s));
    let hashId = window.location.hash.replace('#', '');
    if (/^(document|note|image|email|event|task|skill|research)-/.test(hashId) || /^open=notes&note=/.test(hashId)) {
      hashId = '';
    }
    const _isFirstLoad = !sessionStorage.getItem('ody-session-active');
    const _freshRootLoad = !_rootFreshChatApplied && !hashId && !currentSessionId && !_pendingChat;
    if (_freshRootLoad) {
      _rootFreshChatApplied = true;
      Storage.remove('lastSessionId');
    }
    let savedId = _freshRootLoad ? null : Storage.get('lastSessionId');
    // If the persisted lastSessionId points to a transient session (legacy
    // state from before the persistence-guard was added), drop it.
    if (savedId) {
      const _saved = activeSessions.find(s => s.id === savedId);
      if (_saved && _isTransient(_saved)) {
        Storage.remove('lastSessionId');
        savedId = null;
      }
    }
    const hasPendingChat = !!_pendingChat;
    let targetId = null;
    if (hasPendingChat) {
      // A model was picked and the UI is showing a fresh New Chat, but the
      // session is not created until the first message. Background stream
      // completions call loadSessions() later; without this guard that reload
      // sees no current session and auto-selects the previous chat.
      targetId = null;
    } else if (hashId && activeSessions.some(s => s.id === hashId)) {
      targetId = hashId;
    } else if (currentSessionId && activeSessions.some(s => s.id === currentSessionId)) {
      targetId = currentSessionId;
    } else if (currentSessionId) {
      // Session was just created but may not be in the list yet — keep it
      targetId = currentSessionId;
    } else if (!_freshRootLoad && savedId && activeSessions.some(s => s.id === savedId)) {
      targetId = savedId;
    } else if (!_freshRootLoad && !_skipAutoSelect && _realSessions.length > 0) {
      // Most-recent NON-transient session — skip Assistant / Tasks so the
      // auto-firing assistant doesn't become the apparent default chat.
      targetId = _realSessions[0].id;
    } else if (!_freshRootLoad && !_skipAutoSelect && activeSessions.length > 0) {
      // Only transient sessions exist (brand-new account) — fall through to
      // the original behaviour so we don't leave the user with nothing.
      targetId = activeSessions[0].id;
    }
    _skipAutoSelect = false;

    // Fresh login: prefer a default-model session so a brand-new user lands
    // ready to chat. CRITICAL: only do this when there's NO session to return
    // to (no hash / lastSessionId / existing chat resolved into targetId).
    // Otherwise a fresh page load — which a server restart triggers — would
    // spin up a new empty default-model chat and shadow the user's last
    // conversation, making it look like the chat "lost its context" (and the
    // picker would still show the old model's name from cached state). See
    // the targetId resolution above (hash → currentSession → lastSessionId →
    // most-recent).
    const captureDefaultRequest = () => {
      const pending = _pendingChat, nav = getSessionNavigationToken(), sid = currentSessionId;
      const account = window.chatModule?.ratingAccountScope?.(), bodyAccount = document.body?.dataset?.accountId;
      if (sid || !account?.owner || account.sid !== null || account.owner !== bodyAccount
          || pending?.styleCreateUnknown || pending?.modelId || pending?.endpointId || pending?.url || pending?.modelRouteId) return null;
      const style = pending?.responseStyle;
      return {pending, current: () => { const now=window.chatModule?.ratingAccountScope?.(); return _pendingChat===pending
        && currentSessionId===sid && getSessionNavigationToken()===nav && now?.owner===account.owner
        && now.authEpoch===account.authEpoch && now.sid===account.sid && document.body?.dataset?.accountId===bodyAccount
        && !pending?.styleCreateUnknown && !pending?.modelId && !pending?.endpointId && !pending?.url && !pending?.modelRouteId
        && pending?.responseStyle===style; }};
    };
    const applyDefault = (capture, dc) => {
      if (!capture.current()) return false;
      if (capture.pending) {
        Object.assign(capture.pending, {url:dc.endpoint_url, modelId:dc.model, endpointId:dc.endpoint_id || '', source:'default'});
        updateModelPicker();
      } else createDirectChat(dc.endpoint_url, dc.model, dc.endpoint_id, 'default', {preserveComposer:true});
      return true;
    };
    if (_isFirstLoad) {
      sessionStorage.setItem('ody-session-active', '1');
      const capture = !targetId ? captureDefaultRequest() : null;
      if (capture) {
        try {
          const dcRes = await fetch(`${API_BASE}/api/default-chat`);
          const dc = await dcRes.json();
          if (!capture.current()) return false;
          if (dc.endpoint_url && dc.model) {
            // Check if there's already an empty session with this model we can reuse
            const emptyDefault = activeSessions.find(s =>
              s.model === dc.model && s.message_count === 0 &&
              String(s.endpoint_id || '') === String(dc.endpoint_id || '') &&
              String(s.endpoint_url || '') === String(dc.endpoint_url || '')
            );
            if (emptyDefault && !capture.pending) {
              targetId = emptyDefault.id;
            } else {
              if (!applyDefault(capture, dc)) return false;
              // On mobile, hide sidebar so user lands directly in chat
              if (window.innerWidth < 768) {
                const sb = document.getElementById('sidebar');
                if (sb) sb.classList.add('hidden');
              }
              return true; // createDirectChat prepares the usable pending chat
            }
          }
        } catch (_) { /* no default model configured */ }
      }
    }

    const suppressSessionLoading = _suppressNextSessionLoading;
    _suppressNextSessionLoading = false;

    if (targetId && targetId !== currentSessionId) {
      const showLoading = !suppressSessionLoading && !(_isFirstLoad && !hashId);
      const selected = await selectSession(targetId, { keepSidebar: true, showLoading });
      if (selected !== true) return false;
    } else if (targetId && targetId === currentSessionId) {
      // Same session — just refresh the header name in case it was auto-generated
      const s = sessions.find(x => x.id === targetId);
      const metaEl = document.getElementById('current-meta');
      if (metaEl && s) metaEl.textContent = s.name;
      updateModelPicker();
    }

    // No session selected — still enable input so slash commands (e.g. /setup) work
    if (!targetId && !hasPendingChat) {
      const msgInput = document.getElementById('message');
      if (msgInput) {
        msgInput.disabled = false;
        if (window.innerWidth > 768) msgInput.focus();
      }
      if (window.chatModule && window.chatModule.showWelcomeScreen) {
        window.chatModule.showWelcomeScreen();
      }
      updateModelPicker();
      // Only auto-create if there are truly zero sessions (not just unselected)
      const capture = activeSessions.length === 0 && !_autoCreateInProgress ? captureDefaultRequest() : null;
      if (capture) {
        _autoCreateInProgress = true;
        try {
          const dcRes = await fetch(`${API_BASE}/api/default-chat`);
          const dc = await dcRes.json();
          if (!capture.current()) return false;
          if (dc.endpoint_url && dc.model) applyDefault(capture, dc);
        } catch (_) { /* no default model — that's fine, user can /setup */ }
        finally { _autoCreateInProgress = false; }
      }
    }
  } catch (error) {
    console.error('Error in loadSessions:', error);
    uiModule.showError('Failed to load sessions: ' + error.message);
    return false;
  }
  return true;
}

export async function selectSession(id, { keepSidebar = false, showLoading = true, immediateLoading = false, preserveComposer = false, awaitSessionState = false, checkStream = true, recovery = null } = {}) {
  let navToken = null;
  let loadingTimer = null;
  // Exit compare mode cleanly if active
  if (window.compareModule && window.compareModule.isActive()) {
    window.compareModule.deactivate(true);
    return false; // deactivate does a page reload instead of selecting here
  }
  try {
    // Keep the recovery controls and navigation scope intact until history
    // actually loads. A failed read can then be retried without resending.
    let recoveredPage;
    if (recovery) {
      if (!recovery.current()) return false;
      const res = await fetch(_historyUrl(id, { limit: _historyPageLimit() }), {signal: recovery.signal, cache:'no-store'});
      if (!res.ok) return false;
      recoveredPage = await res.json();
      if (!recovery.current() || !Array.isArray(recoveredPage?.history) || !recoveredPage.history.length) return false;
    }
    navToken = ++_sessionNavToken;
    _historyRenderPending = navToken;
    const prevSessionId = currentSessionId;
    // Selecting a real persisted chat cancels any deferred "New Chat" model
    // pick. Otherwise the next send can materialize that pending chat instead
    // of posting into the session the user just opened.
    if (_pendingChat) {
      _pendingChat = null;
      _pendingMaterializePromise = null;
    }
    _clearHistoryPager();
    // Re-archive peeked session when navigating away
    _checkPeekCleanup(id);
    // Clear any leftover document text selection so it doesn't bleed into the new chat
    if (prevSessionId !== id && window.documentModule?.clearSelection) {
      try { window.documentModule.clearSelection(); } catch {}
    }
    currentSessionId = id;
    document.dispatchEvent(new CustomEvent('odysseus:session-selected', { detail: { sessionId: id } }));
    // Identify Assistant / task-output sessions so we don't "trap" the user
    // there on return. Skipped from both `lastSessionId` persistence and the
    // URL hash — the user complained that coming back to Odysseus kept
    // landing them on the auto-firing task-log chat instead of their last
    // real conversation.
    const _meta = sessions.find(s => s.id === id);
    const _isTransientChat = !!_meta && (_meta.folder === 'Assistant' || _meta.folder === 'Tasks');
    if (!_isTransientChat) {
      Storage.set('lastSessionId', id);
    }
    // Restore character preset for persistent chats
    try {
      const presetsModule = window.presetsModule || (await import('./presets.js')).default;
      if (presetsModule && presetsModule.onSessionSwitch) presetsModule.onSessionSwitch(id);
    } catch (e) {}
    const meta = sessions.find(s => s.id === id);

    // Detach any in-flight stream to background instead of aborting
    try {
      if (window.chatModule) {
        if (window.chatModule.detachCurrentStream) {
          window.chatModule.detachCurrentStream(prevSessionId);
        } else if (window.chatModule.abortCurrentRequest) {
          window.chatModule.abortCurrentRequest();
        }
      }
    } catch (e) {
      console.warn('detachCurrentStream error:', e);
      if (window.chatModule && window.chatModule.abortCurrentRequest) {
        window.chatModule.abortCurrentRequest();
      }
    }

    // The active workspace belongs to the selected chat, not to the browser
    // profile globally. Do this only after detaching the prior chat's stream,
    // then resolve the opaque ID through current Agent authority. A stale
    // navigation can never repaint a later-selected chat.
    try {
      const workspaceModule = await import('./workspace.js');
      // Clear both the visible pill and the browser's send pointer before the
      // async resolve. Hiding only the pill leaves a window where a fast send
      // can submit the previous chat's workspace ID into this chat.
      await workspaceModule.setWorkspace('', '', { persist: false });
      if (meta?.workspace_id) {
        const resolved = await workspaceModule.resolveWorkspaceId(
          meta.workspace_id,
          'agent_workspace',
        );
        if (navToken !== _sessionNavToken || currentSessionId !== id) return false;
        await workspaceModule.setWorkspace(
          resolved.path,
          resolved.id,
          { persist: false },
        );
      } else {
        await workspaceModule.setWorkspace('', '', { persist: false });
      }
    } catch (error) {
      if (navToken !== _sessionNavToken || currentSessionId !== id) return false;
      try {
        const workspaceModule = await import('./workspace.js');
        await workspaceModule.setWorkspace('', '', { persist: false });
      } catch (_) {}
      uiModule.showToast('This chat’s Workspace is no longer available', 5000);
    }
    // Reset send button to idle state
    if (window._updateSendBtnIcon) window._updateSendBtnIcon();
    const sendBtn = document.querySelector('.send-btn');
    if (sendBtn && sendBtn.dataset.mode === 'streaming') {
      sendBtn.dataset.mode = '';
      sendBtn.innerHTML = uiIcon("up", 16);
      sendBtn.title = 'Send message';
    }
    // Deactivate compare mode on session switch
    if (window.compareModule) {
      if (window.compareModule.isActive()) window.compareModule.deactivate(true);
      else if (window.compareModule.hasVisibleResults()) window.compareModule.cleanupResults();
    }
    const msgInput = document.getElementById('message');
    if (msgInput) {
      msgInput.disabled = false;
      if (!(preserveComposer && prevSessionId === id)) _clearComposerUnlessStartupTyped(msgInput);
      msgInput.style.height = '';
      msgInput.style.overflow = '';
      autoResize(msgInput);
    }
    const sendBtn2 = document.querySelector('.send-btn');
    if (sendBtn2) {
      sendBtn2.style.color = '';
      if (window._updateSendBtnIcon) window._updateSendBtnIcon();
    }

    // On mobile manual chat switches, move the drawer away before showing the
    // loader so the status sits over the chat pane instead of being hidden by
    // the sidebar. Startup auto-restore passes keepSidebar + showLoading=false.
    if (showLoading && !keepSidebar && window.innerWidth <= 768) {
      const sidebar = document.getElementById('sidebar');
      const backdrop = document.getElementById('sidebar-backdrop');
      if (sidebar) sidebar.classList.add('hidden');
      if (backdrop) backdrop.classList.remove('visible');
    }

    // Highlight active session in sidebar
    document.querySelectorAll('.list-item.active-session').forEach(el => el.classList.remove('active-session'));
    const activeEl = document.querySelector(`.list-item[data-session-id="${id}"]`);
    if (activeEl) activeEl.classList.add('active-session');

    const currentMetaEl = uiModule.el('current-meta');
    if (currentMetaEl) {
      currentMetaEl.textContent = meta ? meta.name : 'Open Clank Chat';
    }
    // Update model picker visibility
    updateModelPicker();
    if (window.refreshChatContextHeader) window.refreshChatContextHeader('select-session');

    // Refresh session cost badge for the newly selected session
    if (chatRenderer.updateSessionCostUI) chatRenderer.updateSessionCostUI();

    const chatHistory = uiModule.el('chat-history');
    // Prefetch history before fading so we can swap instantly. `isOC`
    // is the OpenClaw special-session sentinel — used by the wouldWipe
    // guard below and the welcome-screen branch further down. (Its
    // declaration had been removed while leaving the references in
    // place, producing a ReferenceError every selectSession.)
    const isOC = meta && (meta.is_openclaw || id === 'openclaw');
    let msgHistory = [], modelName = null, pageInfo = null;
    let paintedLoading = false;
    let loadingPaintReady = Promise.resolve();
    if (!isOC) {
      if (showLoading && chatHistory && prevSessionId !== id) {
        const loadingDelayMs = immediateLoading ? 0 : (window.innerWidth <= 768 ? 900 : 500);
        loadingTimer = setTimeout(() => {
          if (navToken !== _sessionNavToken || currentSessionId !== id) return;
          _paintSessionLoading(chatHistory, 'Loading chat');
          paintedLoading = true;
          loadingPaintReady = _nextPaint();
        }, loadingDelayMs);
      }
      let data = recoveredPage;
      if (!data) {
        const res = await fetch(_historyUrl(id, { limit: _historyPageLimit() }));
        if (!res.ok) throw new Error(`History request failed (${res.status})`);
        data = await res.json();
      }
      if (loadingTimer) {
        clearTimeout(loadingTimer);
        loadingTimer = null;
      }
      if (paintedLoading) {
        await loadingPaintReady;
      }
      if (navToken !== _sessionNavToken || currentSessionId !== id) return false;
      msgHistory = data.history || [];
      modelName = data.model || null;
      pageInfo = {
        offset: data.offset,
        limit: data.limit,
        total: data.total,
        has_more_before: !!data.has_more_before,
      };
      // The model returned by /api/history is the authoritative one the
      // backend will use for this session. Write it back into the cached
      // session meta and refresh the picker so the displayed model can
      // never diverge from what's actually sent (the "picker says Minimax
      // but it used the default" bug after a restart / stale cache).
      if (modelName) {
        const sMeta = sessions.find(s => s.id === id);
        if (sMeta && sMeta.model !== modelName) {
          sMeta.model = modelName;
          updateModelPicker();
        }
      }
    }

    // Guard: if the fetched history is empty but the DOM already has message
    // bubbles for the same session (incognito doesn't persist, so /api/history
    // returns []), preserve the DOM instead of wiping it. This fixes the
    // "reply flashes for 0.1s then empty" bug when selectSession is called
    // after a streaming completion in an incognito chat.
    const isSameSession = (prevSessionId === id);
    const hasExistingBubbles = chatHistory && chatHistory.querySelectorAll('.msg').length > 0;
    const wouldWipe = !isOC && !msgHistory.length && isSameSession && hasExistingBubbles;
    if (wouldWipe) {
      _historyRenderPending = null;
      // Skip the fade/reload; we're already showing the right content.
      if (chatHistory) chatHistory.classList.remove('no-animate');
      return true;
    }

    if (paintedLoading && chatHistory) {
      _updateSessionLoading(chatHistory, msgHistory.length ? 'Rendering chat' : 'Opening chat');
      await _nextPaint();
      if (navToken !== _sessionNavToken || currentSessionId !== id) return false;
      chatHistory.innerHTML = '';
    }

    // Fade out old content, swap, fade in. When we already painted a loading
    // state, keep it visible until render starts instead of fading to a blank
    // pane during slow history fetches.
    if (chatHistory && !paintedLoading) {
      chatHistory.style.transition = 'opacity 0.12s ease-out';
      chatHistory.style.opacity = '0';
      await new Promise(r => setTimeout(r, 120));
      if (navToken !== _sessionNavToken || currentSessionId !== id) return false;
      chatHistory.innerHTML = '';
    }

    // Suppress per-message entrance animations during bulk history render
    if (chatHistory) chatHistory.classList.add('no-animate');

    // Populate new content while invisible
    if (isOC) {
      if (window.chatModule && window.chatModule.showWelcomeScreen) window.chatModule.showWelcomeScreen();
      window.chatModule.addMessage('assistant',
        `<p>\uD83E\uDD9E <strong>OpenClaw Agent Connected</strong></p>
         <p>Messages will be routed through your OpenClaw agent. The agent has access to tools, memory, and skills configured in your OpenClaw workspace.</p>`,
        'OpenClaw');
    } else if (msgHistory.length) {
      for (const msg of msgHistory) {
        try {
          _renderHistoryMessage(msg, modelName);
        } catch (e) {
          console.warn('Failed to render history message:', e, msg);
        }
      }
    } else {
      if (window.chatModule && window.chatModule.showWelcomeScreen) window.chatModule.showWelcomeScreen();
      // Don't highlight ordinary empty sessions — feels like nothing is
      // selected. Keep document/email-scoped sessions highlighted though: a
      // new email/reply chat starts empty but immediately owns an email doc.
      const isDocScopedEmptySession = !!(meta && (meta.has_documents || /^Email:|^New Email$/i.test(meta.name || '')));
      if (!isDocScopedEmptySession) {
        document.querySelectorAll('.list-item.active-session').forEach(el => el.classList.remove('active-session'));
      }
    }
    uiModule.scrollHistoryInstant();
    if (!isOC && msgHistory.length) {
      _installHistoryPager(id, pageInfo, modelName);
    }

    _historyRenderPending = null;

    // Fade in and re-enable message animations
    if (chatHistory) {
      chatHistory.style.transition = 'opacity 0.15s ease-in';
      chatHistory.style.opacity = '1';
      chatHistory.classList.remove('no-animate');
    }
    if (window.odysseusHighlight) window.odysseusHighlight.highlightAll(document);
    // Hide research button on session switch — it's only for the session that started it
    var _rBtn = document.getElementById('research-toggle-btn');
    var _rChk = document.getElementById('research-toggle');
    if (_rBtn) _rBtn.style.display = 'none';
    if (_rChk) _rChk.checked = false;

    // Check for pending/completed research that survived a page refresh
    if (window.chatModule && window.chatModule.checkPendingResearch) {
      window.chatModule.checkPendingResearch(id);
    }
    // Restore group chat state if this is a group session
    if (window.groupModule && window.groupModule.restoreState && window.groupModule.restoreState(id)) {
      if (window._syncGroupIndicator) window._syncGroupIndicator(true);
      // Hide model picker for group sessions
      const _mpw = document.getElementById('model-picker-wrap');
      if (_mpw) _mpw.style.display = 'none';
    } else if (window.groupModule && window.groupModule.isActive()) {
      // Switching away from group session — deactivate
      window.groupModule.stopGroup();
      if (window._syncGroupIndicator) window._syncGroupIndicator(false);
    }

    // Stop pulsing notification — user is now viewing this session
    clearStreamComplete(id);

    // Re-attach any background stream
    try {
      if (window.chatModule && window.chatModule.checkBackgroundStream) {
        const last = msgHistory.at(-1);
        window.chatModule.checkBackgroundStream(id, {savedTerminalError:last?.role === 'assistant' && last.metadata?.agent_status === 'error'});
      }
      if (window.chatModule && window.chatModule.restoreSessionState) {
        const restoring = window.chatModule.restoreSessionState(id);
        if (awaitSessionState) {
          await restoring;
          if (navToken !== _sessionNavToken || currentSessionId !== id) return false;
        }
      } else if (awaitSessionState) return false;
    } catch (e) {
      console.warn('checkBackgroundStream error:', e);
      if (awaitSessionState) return false;
    }
    // Check server for active stream (survives page refresh)
    const lastMessage = msgHistory.at(-1);
    if (checkStream) void _checkServerStream(id, lastMessage?.role === 'user' ? lastMessage.metadata?.client_turn_id : '');
    // Document panel: keep open if next session also wants it, otherwise close
    if (window.documentModule) {
      const docBtn = document.getElementById('overflow-doc-btn');
      const meta = sessions.find(s => s.id === id);
      const shouldOpen = localStorage.getItem('openclank-doc-open-' + id) === '1';
      const hasDocs = !!(meta && meta.has_documents);
      if (docBtn) {
        docBtn.classList.remove('active');
        docBtn.classList.toggle('has-docs', hasDocs);
      }
      const docInd = document.getElementById('doc-indicator-btn');
      if (docInd) docInd.classList.toggle('visible', hasDocs);
      if (hasDocs) {
        // Wait for session UI to settle, then slide in documents
        setTimeout(() => window.documentModule.loadSessionDocs(id, { restoreMode: true }), 300);
      } else if (!shouldOpen) {
        window.documentModule.closePanel();
      }
    }

    return true;
  } catch (error) {
    if (recovery && navToken === null) return false;
    console.error('Error in selectSession:', error);
    const chatHistory = uiModule.el('chat-history');
    if (chatHistory?.querySelector('.session-loading-state')) {
      chatHistory.innerHTML = '';
      chatHistory.style.opacity = '1';
      chatHistory.classList.remove('no-animate');
      const msg = document.createElement('div');
      msg.className = 'msg msg-ai';
      msg.innerHTML = `<div class="body">Failed to load this chat. ${uiModule.esc ? uiModule.esc(error.message || '') : ''}</div>`;
      chatHistory.appendChild(msg);
    }
    uiModule.showError('Failed to load session: ' + error.message);
    return false;
  } finally {
    if (loadingTimer) clearTimeout(loadingTimer);
    // Memory warmup must not block chat switching. The memories panel can load
    // on demand; this is only a delayed cache refresh when the foreground chat
    // is idle.
    if (window.memoryModule && window.memoryModule.loadMemories) {
      setTimeout(() => {
        const busy = !!window.__odysseusChatBusy
          || Date.now() < (window.__odysseusChatBusyUntil || 0)
          || !!document.querySelector('.send-btn[data-mode="streaming"], .send-btn.send-pending');
        if (!busy) window.memoryModule.loadMemories().catch(() => {});
      }, 2500);
    }
    // Auto-focus message input (unless session list has keyboard focus).
    // Skip on mobile — focusing the textarea pops up the on-screen keyboard,
    // which is intrusive when the user is just navigating between chats
    // (e.g. picking a chat from the Library). They can tap the input to
    // bring up the keyboard when they actually want to type.
    if (!_sessionListFocused && window.innerWidth > 768) {
      const msgInput = document.getElementById('message');
      if (msgInput) msgInput.focus();
    }
  }
}

// Pending session — stored locally until the first message is sent
let _pendingChat = null; // { url, modelId, endpointId }
let _pendingMaterializePromise = null;

export function createDirectChat(url, modelId, endpointId, source = 'manual', options = {}) {
  _sessionNavToken++;
  // Detach any active stream so it doesn't interfere with the new chat
  if (window.chatModule && window.chatModule.detachCurrentStream) {
    window.chatModule.detachCurrentStream(currentSessionId);
  }
  // Stop an active GROUP chat too — otherwise its in-flight parallel/round-robin
  // streams keep rendering into the brand-new chat (abort the group's fetches).
  if (window.groupModule && window.groupModule.isActive && window.groupModule.isActive()) {
    try { window.groupModule.stopGroup(); } catch {}
    if (window._syncGroupIndicator) window._syncGroupIndicator(false);
  }

  // Don't hit the API — just store the model info and prepare the UI
  _pendingMaterializePromise = null;
  _pendingChat = { url, modelId, endpointId, source };
  _skipAutoSelect = true;
  _suppressNextSessionLoading = true;
  currentSessionId = null;
  document.dispatchEvent(new Event('openclank:chat-status-scope'));
  try { window.__odysseusLastSelectedSessionId = ''; } catch (_) {}
  Storage.remove('lastSessionId');
  history.replaceState(null, '', window.location.pathname);
  document.querySelectorAll('.list-item.active-session, .session-item.active').forEach(el => {
    el.classList.remove('active-session', 'active');
  });

  // Close document panel — new chat has no docs
  if (window.documentModule && window.documentModule.isPanelOpen()) {
    window.documentModule.closePanel();
  }
  const docBtn = document.getElementById('overflow-doc-btn');
  if (docBtn) {
    docBtn.classList.remove('active', 'has-docs');
    docBtn.style.display = ''; // show in overflow menu again
  }
  const docInd = document.getElementById('doc-indicator-btn');
  if (docInd) docInd.classList.remove('visible', 'active');

  // Clear chat area and show welcome
  const box = document.getElementById('chat-history');
  if (box) box.innerHTML = '';
  if (window.chatModule && window.chatModule.showWelcomeScreen) {
    window.chatModule.showWelcomeScreen();
  }

  // Update model picker to show the pending model
  updateModelPicker();
  if (window.refreshChatContextHeader) window.refreshChatContextHeader('new-chat');

  // Update current-meta header
  const metaEl = document.getElementById('current-meta');
  if (metaEl) {
    metaEl.textContent = 'New Chat';
  }

  // Enable input
  const msgInput = document.getElementById('message');
  if (msgInput) {
    msgInput.disabled = false;
    if (!options.preserveComposer) _clearComposerUnlessStartupTyped(msgInput);
    msgInput.focus();
  }
}

/** Actually create the session in the DB. Called on first message send. */
export async function materializePendingSession() {
  if (_pendingMaterializePromise) return _pendingMaterializePromise;
  const pending = _pendingChat;
  if (!pending) return false;
  if (pending.styleCreateUnknown) {
    uiModule.showError('The previous chat creation was not confirmed. Check recent chats before sending again.');
    return false;
  }

  const materializePromise = (async () => {

    const incognitoChk = document.getElementById('incognito-toggle');
    const isIncognito = !!(incognitoChk && incognitoChk.checked);
    const navigationToken = getSessionNavigationToken();
    const styleAccount = window.chatModule?.ratingAccountScope?.();
    if (!styleAccount?.owner || styleAccount.sid !== null || document.body?.dataset?.accountId !== styleAccount.owner) return false;
    const styleMode = pending.responseStyle || 'normal';
    if (!['normal','concise','brief','minimal'].includes(styleMode)) return false;
    const choice = { modelId: pending.modelId || '', url: pending.url || '', endpointId: pending.endpointId || '' };
    const styleCurrent=()=>{const now=window.chatModule?.ratingAccountScope?.();return _pendingChat===pending && pending.modelId===choice.modelId && (pending.url || '')===choice.url && (pending.endpointId || '')===choice.endpointId && (pending.responseStyle || 'normal')===styleMode && getSessionNavigationToken()===navigationToken && now?.owner===styleAccount.owner && now.authEpoch===styleAccount.authEpoch && now.sid===null && document.body?.dataset?.accountId===styleAccount.owner && !!document.getElementById('incognito-toggle')?.checked===isIncognito;};
    if (!choice.modelId || !styleCurrent()) return false;
    let items;
    try {
      const catalog = await fetch(`${API_BASE}/api/models`, { credentials: 'same-origin' });
      if (!catalog.ok) {
        if (styleCurrent()) uiModule.showError(`Could not check model access (HTTP ${catalog.status}). Your message was not sent.`);
        return false;
      }
      items = (await catalog.json()).items;
    } catch (_) {
      if (styleCurrent()) uiModule.showError('Could not load the model list. Check your connection and send again.');
      return false;
    }
    if (!styleCurrent()) return false;
    if (!catalogHasModelChoice(items, choice.modelId, choice.endpointId, choice.url)) {
      uiModule.showError('The selected model is no longer available. Choose another model and send again.');
      return false;
    }
    const base = choice.modelId.split('/').pop();
    const name = isIncognito ? 'Nobody' : `${base} ${new Date().toLocaleTimeString()}`;

    const fd = new FormData();
    fd.append('name', name);
    if (!isIncognito) fd.append('response_style', styleMode);
    if (isIncognito) fd.append('incognito', 'true');
    fd.append('endpoint_url', pending.url || '');
    fd.append('model', pending.modelId || '');
    if (pending.url && pending.modelId) {
      fd.append('skip_validation', 'true');
    }
    if (pending.endpointId) {
      fd.append('endpoint_id', pending.endpointId);
    }
    const pendingWorkspaceId = Storage.get(Storage.KEYS.WORKSPACE_ID, '') || '';
    if (pendingWorkspaceId) {
      fd.append('workspace_id', pendingWorkspaceId);
    }

    if (!styleCurrent()) return false;
    let res;
    try {
      res = await fetch(`${API_BASE}/api/session`, { method: 'POST', body: fd });
    } catch (e) {
      if (_pendingChat===pending) pending.styleCreateUnknown=true;
      if (styleCurrent()) uiModule.showError('Chat creation outcome is unknown; the draft was preserved.');
      return false;
    }

    if (!styleCurrent()) { if (_pendingChat===pending) pending.styleCreateUnknown=true; return false; }
    let payload;
    try {
      payload = await res.json();
    } catch {
      if (_pendingChat===pending && (res.ok || res.status >= 500)) pending.styleCreateUnknown=true;
      if (styleCurrent()) uiModule.showError('Chat creation response unavailable; the draft was preserved.');
      return false;
    }

    if (!styleCurrent()) { if (_pendingChat===pending) pending.styleCreateUnknown=true; return false; }
    if (!res.ok) {
      if (res.status >= 500) pending.styleCreateUnknown=true;
        const detail = typeof payload?.detail === 'string' ? payload.detail : payload?.detail?.message || payload?.message;
      const recovery = res.status >= 500 ? 'Check recent chats before retrying.' : 'Your message was not sent.';
      uiModule.showError([`Could not create chat (HTTP ${res.status}).`, detail, recovery].filter(Boolean).join(' '));
      return false;
    }
    if (!payload.id || (!isIncognito && (payload.response_style !== styleMode || payload.response_style_revision !== 0))) {
      if (styleCurrent()) pending.styleCreateUnknown=true;
      uiModule.showError('Chat creation outcome is unknown; the draft was preserved.');
      return false;
    }

    // The user may have opened an existing chat while this deferred default
    // session was being created. Do not let a stale response steal
    // currentSessionId and make the next send land in a brand-new chat.
    if (!styleCurrent() || !!document.getElementById('incognito-toggle')?.checked !== isIncognito) {
      if (payload.id && styleCurrent()) {
        fetch(`${API_BASE}/api/session/${encodeURIComponent(payload.id)}`, { method: 'DELETE' }).catch(() => {});
      }
      return false;
    }

    if (isIncognito && payload.id) {
      _markIncognito(payload.id);
    }

    // Clear any leftover document text selection from the previous session
    if (window.documentModule?.clearSelection) {
      try { window.documentModule.clearSelection(); } catch {}
    }
    const materialized = {
      ...payload,
      model: payload.model || pending.modelId || '',
      endpoint_url: payload.endpoint_url || pending.url || '',
      endpoint_id: payload.endpoint_id || pending.endpointId || '',
    };
    const existingIndex = sessions.findIndex(item => item.id === materialized.id);
    if (existingIndex >= 0) sessions[existingIndex] = { ...sessions[existingIndex], ...materialized };
    else sessions.unshift(materialized);
    _sessionRouteRevisions.set(materialized.id, (_sessionRouteRevisions.get(materialized.id) || 0) + 1);
    const draftMode = window.__odysseusGetChatMode?.();
    _pendingChat = null;
    currentSessionId = materialized.id;
    if (draftMode) window.__odysseusSetChatMode?.(draftMode);
    document.dispatchEvent(new Event('openclank:chat-status-scope'));
    if (!isIncognito) {
      Storage.set('lastSessionId', materialized.id);
    }
    updateModelPicker();

    // Reload the sidebar in the background. Awaiting this used to block the first
    // prompt in a new/pending chat behind startup fetches and slow /api/sessions
    // calls, so the user's message could sit for 20s+ before streaming began.
    _suppressNextSessionLoading = true;
    if (window.refreshChatContextHeader) window.refreshChatContextHeader('materialize-session');
    loadSessions().catch(() => {});
    return true;
  })();
  _pendingMaterializePromise = materializePromise;

  try {
    return await materializePromise;
  } finally {
    if (_pendingMaterializePromise === materializePromise) {
      _pendingMaterializePromise = null;
    }
  }
}

export function preMaterializePendingSession() {
  if (!_pendingChat || _pendingMaterializePromise) return;
  const incognitoChk = document.getElementById('incognito-toggle');
  if (incognitoChk && incognitoChk.checked) return;
  setTimeout(() => {
    const chk = document.getElementById('incognito-toggle');
    if (chk && chk.checked) return;
    if (_pendingChat && !_pendingMaterializePromise) {
      materializePendingSession().catch(() => {});
    }
  }, 250);
}

export function isPendingChatMaterializing() { return !!_pendingMaterializePromise; }
export function hasPendingChat() { return !!_pendingChat; }
export function getPendingChat() { return _pendingChat; }
export function clearPendingChat() {
  _pendingChat = null;
  updateModelPicker();
}
// Getters for external access
export function getCurrentSessionId() {
  return currentSessionId;
}

export function isCurrentSessionIncognito() {
  return !!(currentSessionId && _isIncognitoSession(currentSessionId));
}

export function getSessions() {
  return sessions;
}

export function setSessionWorkspaceId(sessionId, workspaceId) {
  const session = sessions.find((item) => item.id === sessionId);
  const next = String(workspaceId || '') || null;
  if (!session || session.workspace_id === next) return;
  session.workspace_id = next;
  if (sessionId === getCurrentSessionId()) document.dispatchEvent(new Event('openclank:chat-status-scope'));
}

function acknowledgeSessionRoute(sessionId, route) {
  const session = sessions.find(item => item.id === sessionId);
  if (!session) return;
  for (const field of _routeFields) session[field] = route[field] || '';
  _sessionRouteRevisions.set(sessionId, (_sessionRouteRevisions.get(sessionId) || 0) + 1);
}

/** Execution identity comes only from the acknowledged session, never its label. */
export function getCurrentRoute() {
  const session = sessions.find(item => item.id === currentSessionId);
  return session ? {
    model: session.model || '',
    endpoint_url: session.endpoint_url || '',
    endpoint_id: session.endpoint_id || '',
    model_route_id: session.provider_model_route_id || '',
  } : { model: '', endpoint_url: '', endpoint_id: '', model_route_id: '' };
}

export function getSessionNavigationToken() { return _sessionNavToken; }

export function getCurrentModel() {
  const sess = sessions.find(x => x.id === currentSessionId);
  if (sess && sess.model) return sess.model;
  if (_pendingChat && _pendingChat.modelId) return _pendingChat.modelId;
  return null;
}

/** Endpoint URL serving the current (or pending) session's model. Used to
 *  decide whether a model is local (free) vs a billable cloud provider. */
export function getCurrentEndpointUrl() {
  const sess = sessions.find(x => x.id === currentSessionId);
  if (sess && sess.endpoint_url) return sess.endpoint_url;
  if (_pendingChat && _pendingChat.url) return _pendingChat.url;
  return null;
}

export function setCurrentSessionId(id) {
  _sessionNavToken++;
  currentSessionId = id;
  document.dispatchEvent(new CustomEvent('odysseus:session-selected', { detail: { sessionId: id } }));
  if (!id) {
    _suppressNextSessionLoading = true;
    window.__odysseusLastSelectedSessionId = '';
    Storage.remove('lastSessionId');
    history.replaceState(null, '', window.location.pathname);
    document.querySelectorAll('.list-item.active-session, .session-item.active').forEach(el => {
      el.classList.remove('active-session', 'active');
    });
  }
}

export async function deleteCurrentSessionFromTopMenu() {
  const sid = currentSessionId;
  if (!sid) {
    uiModule.showToast('No chat to delete');
    return false;
  }
  const session = sessions.find(s => String(s.id) === String(sid));
  if (session?.is_important) {
    uiModule.showToast('Unfavorite before deleting');
    return false;
  }
  if (!await confirmChatDeletion([sid])) {
    return false;
  }
  if (window.chatModule && window.chatModule.abortCurrentRequest) {
    window.chatModule.abortCurrentRequest();
  }
  try { await eraseChatById(sid); } catch (error) { uiModule.showError(error.message); return false; }
  _deselectCurrentSession(sid);
  _removeSessionFromLocalState(sid);
  _skipAutoSelect = true;
  try {
    const pm = await import('./presets.js');
    if (pm.removePersistentChat) pm.removePersistentChat(sid);
  } catch (e) {}
  uiModule.showToast('Session deleted');
  await loadSessions();
  return true;
}

// Session list keyboard navigation: arrows to move, Delete to delete
async function _onSessionListKeydown(e) {
  const item = e.target.closest('.list-item[data-session-id]');
  if (!item) return;

  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    // Get all visible session items across all containers
    const allItems = Array.from(document.querySelectorAll('#session-list .list-item[data-session-id]'));
    const idx = allItems.indexOf(item);
    if (idx < 0) return;
    const next = e.key === 'ArrowDown' ? allItems[idx + 1] : allItems[idx - 1];
    if (next) {
      next.focus();
      const sid = next.dataset.sessionId;
      if (sid) {
        if (!_isIncognitoSession(sid)) recordSessionNavigation(e, next);
        selectSession(sid);
      }
    }
    return;
  }

  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (item.querySelector('.session-rename-input')) return;
    e.preventDefault();
    const sid = item.dataset.sessionId;
    const s = sessions.find(x => x.id === sid);
    if (!s) return;
    if (s.is_important) {
      uiModule.showToast('Unfavorite before deleting');
      return;
    }
    const ok = await confirmChatDeletion([sid]);
    if (!ok) return;
    _sessionListFocused = true;
    (async () => {
      await eraseChatById(s.id);
      _deselectCurrentSession(s.id);
      await loadSessions();
    })();
    return;
  }

  if (e.key === 'Enter') {
    e.preventDefault();
    const sid = item.dataset.sessionId;
    if (sid) {
      if (!_isIncognitoSession(sid)) recordSessionNavigation(e, item);
      selectSession(sid);
    }
    return;
  }
}

// Initialize drag sorting for sessions — uses the same dragSortModule as models
export function initDragSort() {
  if (!window.dragSortModule) return;
  const list = uiModule.el('session-list');
  if (!list) return;

  // Unfiled sessions (exclude items nested inside folders)
  window.dragSortModule.enable('session-list', '.list-item', {
    instanceKey: 'session-items',
    handleSelector: '.item-drag-handle',
    excludeSelector: '.session-folder-content .list-item',
    storageKey: 'session-order',
  });

  // Folder reordering
  window.dragSortModule.enable('session-list', '.session-folder', {
    instanceKey: 'session-folders',
    handleSelector: '.folder-drag-handle',
    onReorder: (items) => {
      const order = items.map(f => f.dataset.folderName).filter(Boolean);
      saveFolderOrder(order);
    },
  });

  // Sessions within each folder
  list.querySelectorAll('.session-folder-content').forEach((content, i) => {
    const id = 'session-folder-content-' + i;
    content.id = id;
    window.dragSortModule.enable(id, '.list-item', {
      handleSelector: '.item-drag-handle',
    });
  });
}

// Hash-based routing: navigate between sessions with browser back/forward.
// Skip entity-prefixed hashes (document-, note-, etc.) — those are handled
// by their own click handlers in chatRenderer.js and must not trigger
// session navigation (which would reset the active chat).
window.addEventListener('hashchange', () => {
  const hashId = window.location.hash.replace('#', '');
  if (/^(document|note|image|email|event|task|skill|research)-/.test(hashId) || /^open=notes&note=/.test(hashId)) return;
  if (hashId && hashId !== currentSessionId) {
    const target = sessions.find(s => s.id === hashId && !s.archived);
    if (target) selectSession(hashId);
  }
});

// ── Research indicator management ──
function _updateResearchDots() {
  document.querySelectorAll('.session-star[data-session-id]').forEach(function(star) {
    var sid = star.dataset.sessionId;
    var isRunning = _researchingSessions.has(sid) || _streamingSessions.has(sid);
    var isCompleted = _completedSessions.has(sid) && !isRunning;
    var listItem = star.closest('.list-item');
    star.classList.toggle('processing', isRunning);
    star.classList.toggle('notify', isCompleted);
    if (listItem) listItem.classList.toggle('stream-complete', isCompleted);

    if (isRunning || isCompleted) {
      star.style.opacity = '1';
    } else {
      star.style.opacity = '';
    }
  });
}

function _startResearchPolling() {
  if (_researchPollTimer) return;
  _researchPollTimer = setInterval(async function() {
    if (_researchingSessions.size === 0) {
      clearInterval(_researchPollTimer);
      _researchPollTimer = null;
      return;
    }
    for (var sid of _researchingSessions) {
      try {
        var res = await fetch(`${API_BASE}/api/research/status/${sid}`);
        if (!res.ok) { _researchingSessions.delete(sid); continue; }
        var data = await res.json();
        if (data.status !== 'running') {
          _researchingSessions.delete(sid);
        }
      } catch (e) {
        _researchingSessions.delete(sid);
      }
    }
    _updateResearchDots();
    if (_researchingSessions.size === 0 && _researchPollTimer) {
      clearInterval(_researchPollTimer);
      _researchPollTimer = null;
    }
  }, 5000);
}

export function markResearching(sessionId) {
  _researchingSessions.add(sessionId);
  _updateResearchDots();
  _updateRailNotifs();
  _startResearchPolling();
}

export function clearResearching(sessionId) {
  _researchingSessions.delete(sessionId);
  _updateResearchDots();
  _updateRailNotifs();
}

export function markStreaming(sessionId) {
  _streamingSessions.add(sessionId);
  _updateResearchDots();
  _updateRailNotifs();
}

export function clearStreaming(sessionId) {
  _streamingSessions.delete(sessionId);
  _updateResearchDots();
  _updateRailNotifs();
}

function _clearRunningState(sessionId) {
  if (!sessionId) return;
  var changed = false;
  if (_researchingSessions.delete(sessionId)) changed = true;
  if (_streamingSessions.delete(sessionId)) changed = true;
  if (changed) {
    _updateResearchDots();
    _updateRailNotifs();
  }
}

export function markStreamComplete(sessionId) {
  _researchingSessions.delete(sessionId);
  _streamingSessions.delete(sessionId);
  if (sessionId && !_isIncognitoSession(sessionId))
    window.dispatchEvent(new Event('openclank:stats-dirty'));
  // Don't pulse if user is already viewing this session — they can see the response
  if (currentSessionId === sessionId) {
    _updateResearchDots();
    _updateRailNotifs();
    return;
  }
  _completedSessions.add(sessionId);
  _updateResearchDots();
  _updateRailNotifs();
  // Show notification dot on Chats section if collapsed
  const sessSection = document.getElementById('sessions-section');
  if (sessSection && sessSection.classList.contains('collapsed')) {
    const dot = document.getElementById('chats-notif-dot');
    if (dot) dot.style.display = 'inline-block';
  }
  // Safety net: re-apply after a tick in case a concurrent renderSessionList overwrites the DOM
  setTimeout(function() {
    if (_completedSessions.has(sessionId)) {
      _updateResearchDots();
    }
  }, 300);
}

// ── Rail notification dots ──
// Keep rail buttons lit when background work is happening / finished
function _updateRailNotifs() {
  // Research rail — pulsing while any session is researching
  const railResearch = document.getElementById('rail-research');
  if (railResearch) {
    // OR in the Deep Research panel's job state (set by panel.js)
    // so inline-research and panel-research both keep the rail lit.
    const researching = _researchingSessions.size > 0 || !!window._researchJobsActive;
    railResearch.classList.toggle('rail-notify', researching);
  }
  // Chats rail — show when a background stream completed
  const railChats = document.getElementById('rail-chats');
  if (railChats) {
    const sidebar = document.getElementById('sidebar');
    const sidebarHidden = sidebar && sidebar.classList.contains('hidden');
    const hasCompleted = _completedSessions.size > 0;
    railChats.classList.toggle('rail-notify', hasCompleted && sidebarHidden);
    railChats.classList.toggle('rail-notify-success', hasCompleted && sidebarHidden);
    // Store first completed session for click-to-open
    if (hasCompleted) {
      railChats.dataset.targetSession = [..._completedSessions][0];
    } else {
      delete railChats.dataset.targetSession;
    }
  }
  // Trigger rail sync so buttons become visible
  if (window._syncRailDynamic) window._syncRailDynamic();
}

/**
 * Check server for an active stream (survives page refresh).
 * If the server is still streaming for this session, show a spinner
 * and poll until done, then reload the session.
 */
async function _checkServerStream(sessionId, lastClientTurnId = '') {
  const navigation = getSessionNavigationToken();
  const account = document.body?.dataset?.accountId;
  const current = () => getCurrentSessionId() === sessionId && getSessionNavigationToken() === navigation &&
    document.body?.dataset?.accountId === account;
  const activeReader = () => window.chatModule?.hasActiveStream?.(sessionId);
  const statusUrl = `${API_BASE}/api/chat/stream_status/${encodeURIComponent(sessionId)}`;
  let holder, spinner;
  try {
    if (_researchingSessions.has(sessionId) || activeReader()) return;
    const response = await fetch(statusUrl, {cache:'no-store'});
    if (!current() || (!response.ok && response.status !== 404)) return;
    let info = response.ok ? await response.json() : {};
    if (!current() || activeReader()) return;
    if (info.status !== 'streaming' && !info.status?.startsWith('native_') &&
        typeof lastClientTurnId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(lastClientTurnId)) {
      // The run can settle between the history and status reads.
      const exact = await fetch(statusUrl, {cache:'no-store', headers:{'X-Client-Turn-ID':lastClientTurnId}});
      const turn = exact.ok ? await exact.json() : null;
      if (!current() || activeReader()) return;
      if (turn?.client_turn_id === lastClientTurnId) {
        if (turn.run_id && ['done', 'stopped', 'error'].includes(turn.status)) {
          if (await window.chatModule?.resumeStream?.(sessionId, {expectedRunId:turn.run_id})) return;
          if (!current() || activeReader()) return;
        }
        info = turn;
      }
    }
    if (info.status === 'native_saved' || (info.client_turn_id === lastClientTurnId &&
        ['saved', 'done', 'stopped', 'error'].includes(info.status))) {
      _clearRunningState(sessionId);
      await selectSession(sessionId, {preserveComposer:true, checkStream:false});
      return;
    }
    if (info.status === 'native_pending' || info.status === 'native_unknown') {
      _clearRunningState(sessionId);
      const history = document.getElementById('chat-history');
      if (!history || history.querySelector('[data-native-turn-recovery]')) return;
      const notice = document.createElement('p');
      notice.dataset.nativeTurnRecovery = '';
      notice.setAttribute('role', 'status');
      notice.className = 'stream-error';
      notice.textContent = info.status === 'native_pending'
        ? 'The original native turn is still awaiting its terminal result. '
        : 'The original native turn outcome could not be verified. ';
      const check = document.createElement('button');
      check.type = 'button';
      check.textContent = 'Check again';
      check.addEventListener('click', () => {
        notice.remove();
        if (current()) void _checkServerStream(sessionId, lastClientTurnId);
      }, {once:true});
      notice.append(check);
      history.append(notice);
      return;
    }
    if (info.status !== 'streaming') { _clearRunningState(sessionId); return; }
    if (info.mode === 'research' || info.is_research) return;

    if (window.chatModule?.resumeStream) {
      if (await window.chatModule.resumeStream(sessionId, {expectedRunId:info.run_id || ''})) return;
    }
    if (!current() || activeReader()) return;
    const box = document.getElementById('chat-history');
    if (!box) return;

    const spinnerMod = await import('./spinner.js');
    if (!current() || activeReader()) return;
    holder = document.createElement('div');
    holder.className = 'msg msg-ai';
    const body = document.createElement('div');
    body.className = 'body';
    holder.append(body);
    spinner = spinnerMod.default.create('Generating response...', 'right');
    body.append(spinner.createElement());
    box.append(holder);
    spinner.start();
    uiModule.scrollHistory();

    // Keep at most one status request or reader in flight. Reload history only
    // for a confirmed terminal state, never as a retry for a network failure.
    let retryResume = true;
    while (current() && !activeReader()) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (!current() || activeReader()) return;
      const result = await fetch(statusUrl);
      if (!current() || activeReader()) return;
      if (!result.ok && result.status !== 404) throw new Error('Stream status unavailable');
      const latest = result.status === 404 ? {status:'idle'} : await result.json();
      if (!current() || activeReader()) return;
      if (latest.status !== 'streaming') {
        await selectSession(sessionId, {preserveComposer:true, checkStream:false});
        return;
      }
      if (retryResume && window.chatModule?.resumeStream) {
        retryResume = false;
        if (await window.chatModule.resumeStream(sessionId, {expectedRunId:latest.run_id || '', replaceHolder:holder})) return;
      }
    }
  } catch {
    if (holder?.isConnected && current()) {
      const note = document.createElement('p');
      note.setAttribute('role', 'status');
      note.textContent = 'Connection lost. Reopen this chat to check the saved turn.';
      holder.replaceChildren(note);
      holder = null;
    }
  } finally {
    spinner?.destroy();
    holder?.remove();
  }
}

export function clearStreamComplete(sessionId) {
  _completedSessions.delete(sessionId);
  // Direct DOM cleanup in case _updateResearchDots misses it
  var item = document.querySelector(`.list-item[data-session-id="${sessionId}"]`);
  if (item) item.classList.remove('stream-complete');
  var star = document.querySelector(`.session-star[data-session-id="${sessionId}"]`);
  if (star) { star.classList.remove('notify', 'processing'); star.style.opacity = ''; }
  _updateResearchDots();
  _updateRailNotifs();
}

// Initialize dropdowns once DOM is ready
function _initAllDropdowns() {
  initModelPicker({
    getCurrentSessionId: () => currentSessionId,
    getSessions: () => sessions,
    getPendingChat: () => _pendingChat,
    setPendingChat: (v) => { _pendingChat = v; },
    getSessionNavigationToken,
    acknowledgeSessionRoute,
    createDirectChat,
  });
  _initBulkSelect();
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _initAllDropdowns);
} else {
  _initAllDropdowns();
}

function _bindArchiveActions(card, items, current) {
  bindCardActionMenu(card, {
    button: card.querySelector('.archive-menu-btn'),
    current,
    exclude: '.memory-select-cb',
    items: valid => items(valid).map(({ id, label, icon, action, danger }) => ({
      id: id || label.toLowerCase(), label, icon: icon || label.toLowerCase(),
      run: action, destructive: !!danger, dialog: !!danger,
    })),
  });
}

// ──────────────────────────────────────────────
// Archive Browser
// ──────────────────────────────────────────────

// All mutable archive state lives here; reset on each openArchive().
const _arc = { data: [], total: 0, search: '', offset: 0, sort: 'recent', model: '', debounce: null, selectMode: false, selected: new Set(), allModelCounts: null };

function _arcRelativeTime(iso) {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  const locale = document.documentElement.lang || 'en';
  if (!Number.isFinite(mins)) return '';
  const format = new Intl.RelativeTimeFormat(locale, {style: 'short'});
  if (mins < 60) return format.format(-mins, 'minute');
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return format.format(-hrs, 'hour');
  const days = Math.floor(hrs / 24);
  if (days < 30) return format.format(-days, 'day');
  return new Date(iso).toLocaleDateString(locale);
}

// ── Actions (pure side-effects, no DOM creation) ──

// Peek at an archived session — load its history without unarchiving
let _peekingSessionId = null;

async function _arcPeekOpen(sid) {
  try {
    _peekingSessionId = sid;
    closeArchive();
    // Load history directly without unarchiving
    const res = await fetch(`${API_BASE}/api/history/${sid}`);
    const data = await res.json();
    const history = data.history || [];

    // Set as current session so chat renders
    currentSessionId = sid;
    document.dispatchEvent(new Event('openclank:chat-status-scope'));

    // Find the archived session metadata
    const meta = _arc.data.find(s => s.id === sid);
    const metaEl = document.getElementById('current-meta');
    if (metaEl) metaEl.textContent = (meta?.name || 'Archived') + ' (archived)';

    // Render the chat history
    const chatBox = document.getElementById('chat-history');
    if (chatBox) chatBox.innerHTML = '';
    if (window.chatModule && window.chatModule.hideWelcomeScreen) window.chatModule.hideWelcomeScreen();

    const addMsg = window.chatModule && window.chatModule.addMessage;
    if (addMsg) {
      for (const msg of history) {
        if (msg.role === 'user' || msg.role === 'assistant') {
          const model = String((msg.metadata && msg.metadata.model) || '');
          const content = typeof msg.content === 'string' ? msg.content : (Array.isArray(msg.content) ? msg.content : String(msg.content || ''));
          try { addMsg(msg.role, content, model, msg.metadata || null); } catch (e) { console.warn('Failed to render message:', e); }
        }
      }
    }
    if (window.uiModule) window.uiModule.scrollHistory();
  } catch (e) {
    console.error('Peek open failed:', e);
    uiModule.showError('Failed to open archived session');
  }
}

// When navigating away from a peeked session, just clear the state
function _checkPeekCleanup(newSessionId) {
  if (_peekingSessionId && _peekingSessionId !== newSessionId) {
    _peekingSessionId = null;
  }
}

async function _arcRestore(sid) {
  try {
    const res = await fetch(`${API_BASE}/api/session/${sid}/unarchive`, { method: 'POST' });
    if (!res.ok) throw new Error('Failed');
    _arcRemove(sid);
    _arcRefreshUI();
    uiModule.showToast('Session restored');
    loadSessions();
  } catch { uiModule.showError('Failed to restore session'); }
}

async function _arcDelete(sid, valid = () => true) {
  if (!await confirmChatDeletion([sid]) || !valid()) return;
  try {
    const res = await eraseChatById(sid);
    if (!res.ok) throw new Error('Failed');
    await _animateSessionRowsRemoving([sid], '#archive-grid .archive-row[data-session-id]');
    _arcRemove(sid);
    _arcRefreshUI();
    uiModule.showToast('Session deleted');
  } catch { uiModule.showError('Failed to delete session'); }
}

function _arcRemove(sid) {
  _arc.data = _arc.data.filter(x => x.id !== sid);
  _arc.total--;
  _arc.selected.delete(sid);
}

async function _arcBulkRestore() {
  const ids = [..._arc.selected];
  if (!ids.length) return;
  for (const sid of ids) {
    try {
      await fetch(`${API_BASE}/api/session/${sid}/unarchive`, { method: 'POST' });
      _arcRemove(sid);
    } catch {}
  }
  _arc.selected.clear();
  _arcRefreshUI();
  uiModule.showToast(`${ids.length} session${ids.length > 1 ? 's' : ''} restored`);
  loadSessions();
}

async function _arcBulkDelete() {
  const ids = [..._arc.selected];
  if (!ids.length) return;
  const ok = await confirmChatDeletion(ids);
  if (!ok) return;
  const deletedIds = [];
  for (const sid of ids) {
    try {
      const res = await eraseChatById(sid);
      if (res.ok) {
        deletedIds.push(sid);
        _arcRemove(sid);
      }
    } catch {}
  }
  await _animateSessionRowsRemoving(deletedIds, '#archive-grid .archive-row[data-session-id]');
  _arc.selected.clear();
  _arcRefreshUI();
  uiModule.showToast(`${deletedIds.length} session${deletedIds.length > 1 ? 's' : ''} deleted`);
}

function _arcToggleSelectMode() {
  _arc.selectMode = !_arc.selectMode;
  _arc.selected.clear();
  _arcRefreshUI();
}

function _arcUpdateBulkBar() {
  const bar = document.getElementById('archive-bulk-bar');
  const count = document.getElementById('archive-selected-count');
  const selectBtn = document.getElementById('archive-select-btn');
  if (bar) bar.classList.toggle('hidden', !_arc.selectMode);
  if (count) count.textContent = `${_arc.selected.size} selected`;
  if (selectBtn) {
    selectBtn.textContent = _arc.selectMode ? 'Cancel' : 'Select';
    selectBtn.classList.toggle('active', _arc.selectMode);
  }
}

// ── Data fetching ──

async function _arcFetch(append) {
  if (!append) _arc.offset = 0;
  const params = new URLSearchParams({ offset: String(_arc.offset), limit: '20', sort: _arc.sort });
  if (_arc.search) params.set('search', _arc.search);
  if (_arc.model) params.set('model', _arc.model);
  try {
    const res = await fetch(`${API_BASE}/api/sessions/archived?${params}`);
    if (!res.ok) throw new Error(res.statusText);
    const data = await res.json();
    _arc.data = append ? _arc.data.concat(data.sessions) : data.sessions;
    _arc.total = data.total;
    // Cache model counts from unfiltered first fetch
    if (!_arc.allModelCounts && !_arc.model && !_arc.search) {
      const counts = {};
      _arc.data.forEach(s => {
        const m = (s.model || '').split('/').pop();
        if (m) counts[m] = (counts[m] || 0) + 1;
      });
      _arc.allModelCounts = { counts, total: _arc.total };
    }
    _arcRefreshUI();
  } catch (e) {
    console.error('Archive fetch failed:', e);
  }
}

// ── Rendering (dumb — reads _arc, writes DOM) ──

function _arcRefreshUI() {
  _arcRenderStats();
  _arcRenderChips();
  _arcRenderGrid();
  _arcRenderLoadMore();
  _arcUpdateBulkBar();
}

function _arcRenderStats() {
  const el = document.getElementById('archive-stats');
  if (el) el.textContent = _arc.total ? `${_arc.total}` : '';
}

function _arcRenderChips() {
  const el = document.getElementById('archive-chips');
  if (!el) return;
  // Use cached counts so chips don't disappear when filtering
  const cached = _arc.allModelCounts;
  if (!cached) return;
  const modelCounts = cached.counts;
  const models = Object.keys(modelCounts).sort();
  if (models.length < 2) { el.innerHTML = ''; return; }
  el.innerHTML = '';
  const mkChip = (label, value, count) => {
    const chip = document.createElement('button');
    chip.className = 'doclib-chip' + (_arc.model === value ? ' active' : '');
    chip.textContent = `${label} (${count})`;
    chip.addEventListener('click', () => { _arc.model = (_arc.model === value ? '' : value); _arcFetch(false); });
    el.appendChild(chip);
  };
  mkChip('All', '', cached.total);
  models.forEach(m => mkChip(m, m, modelCounts[m]));
}

function _arcRenderCard(s) {
  const card = document.createElement('div');
  card.className = 'memory-item archive-row' + (_arc.selected.has(s.id) ? ' selected' : '');
  card.dataset.sessionId = s.id;
  const modelShort = uiModule.esc((s.model || '').split('/').pop());
  const msgCount = s.message_count || 0;
  const checkboxHtml = _arc.selectMode
    ? `<input type="checkbox" class="memory-select-cb archive-checkbox" data-sid="${s.id}" ${_arc.selected.has(s.id) ? 'checked' : ''}>`
    : '';

  card.innerHTML = `
    ${checkboxHtml}
    <div style="flex:1;min-width:0;">
      <div class="memory-item-title">${uiModule.esc(s.name || 'Untitled')}</div>
      <div class="memory-item-meta" style="font-size:10px;opacity:0.4;margin-top:2px;">
        <span>${modelShort || 'no model'}</span>
        <span>\u00b7</span>
        <span>${msgCount} msg${msgCount !== 1 ? 's' : ''}</span>
        <span>\u00b7</span>
        <span>${_arcRelativeTime(s.updated_at)}</span>
      </div>
    </div>
    <div class="memory-item-actions">
      <button class="memory-item-btn archive-menu-btn" title="Actions">${uiIcon("more", 14)}</button>
    </div>
  `;

  const checkbox = card.querySelector('.archive-checkbox');
  if (checkbox) {
    checkbox.addEventListener('change', (e) => {
      e.stopPropagation();
      if (e.target.checked) _arc.selected.add(s.id);
      else _arc.selected.delete(s.id);
      card.classList.toggle('selected', e.target.checked);
      _arcUpdateBulkBar();
    });
  }
  _bindArchiveActions(card, valid => [
    { label: 'Open', icon: 'external', action: () => _arcPeekOpen(s.id) },
    { label: 'Restore', icon: 'refresh', action: () => _arcRestore(s.id) },
    { label: 'Delete', icon: 'trash', action: () => _arcDelete(s.id, valid), danger: true },
  ], () => !_arc.selectMode);
  card.addEventListener('click', () => {
    if (_arc.selectMode) {
      if (_arc.selected.has(s.id)) _arc.selected.delete(s.id);
      else _arc.selected.add(s.id);
      const cb = card.querySelector('.archive-checkbox');
      if (cb) cb.checked = _arc.selected.has(s.id);
      card.classList.toggle('selected', _arc.selected.has(s.id));
      _arcUpdateBulkBar();
    } else {
      _arcPeekOpen(s.id);
    }
  });
  return card;
}

function _arcRenderGrid() {
  const grid = document.getElementById('archive-grid');
  if (!grid) return;
  if (_arc.data.length === 0) {
    grid.innerHTML = '<div class="doclib-empty">No archived sessions</div>';
    return;
  }
  grid.innerHTML = '';
  for (const s of _arc.data) grid.appendChild(_arcRenderCard(s));
}

function _arcRenderLoadMore() {
  const btn = document.getElementById('archive-load-more');
  if (!btn) return;
  btn.style.display = _arc.data.length < _arc.total ? '' : 'none';
}


// ── Unified Library Modal (Chats / Documents / Archive) ──

const _lib = { tab: 'chats', search: '', sort: 'recent', debounce: null, selectMode: false, selected: new Set() };

export function openLibrary(defaultTab) {
  // Delegate everything to the document module's library (has tabs for Chats/Documents/Archive)
  if (window.documentModule && window.documentModule.openLibrary) {
    window.documentModule.openLibrary({ tab: defaultTab || 'documents' });
    return;
  }
  if (document.getElementById('library-modal')) return;
  Object.assign(_lib, { tab: defaultTab || 'chats', search: '', sort: 'recent', debounce: null, selectMode: false, selected: new Set() });

  const modal = document.createElement('div');
  modal.className = 'modal';
  modal.id = 'library-modal';
  modal.innerHTML = `
    <div class="modal-content doclib-modal-content">
      <div class="modal-header">
        <h4>${uiIcon("library", 14, {"style":"vertical-align:-2px;margin-right:6px"})}Library <span id="lib-stats" style="font-size:0.8em;opacity:0.5;font-weight:normal;margin-left:4px"></span></h4>
        <button class="close-btn" id="lib-close">✖</button>
      </div>
      <div class="modal-body">
        <div class="lib-tabs" id="lib-tabs">
          <button class="lib-tab${_lib.tab === 'chats' ? ' active' : ''}" data-lib-tab="chats">Chats</button>
          <button class="lib-tab${_lib.tab === 'documents' ? ' active' : ''}" data-lib-tab="documents">Documents</button>
          <button class="lib-tab${_lib.tab === 'archive' ? ' active' : ''}" data-lib-tab="archive">Archive</button>
          <button class="lib-tab${_lib.tab === 'research' ? ' active' : ''}" data-lib-tab="research">Research</button>
        </div>
        <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
          <select class="memory-sort-select" id="lib-sort">
            <option value="recent">Recent</option>
            <option value="oldest">Oldest</option>
            <option value="most-messages">Most messages</option>
            <option value="alpha">A\u2013Z</option>
          </select>
          <input type="text" class="memory-search-input" id="lib-search" placeholder="Filter\u2026" style="flex:1;" />
          <button class="memory-toolbar-btn" id="lib-select-btn" title="Select">Select</button>
        </div>
        <div class="memory-bulk-bar hidden" id="lib-bulk-bar">
          <label class="memory-bulk-check-all"><input type="checkbox" id="lib-select-all"> All</label>
          <span id="lib-selected-count" style="color:color-mix(in srgb, var(--fg) 50%, transparent);font-size:10px;flex:1;">0 selected</span>
          <button class="memory-toolbar-btn" id="lib-bulk-action1"></button>
          <button class="memory-toolbar-btn danger" id="lib-bulk-delete">Delete</button>
        </div>
        <div class="doclib-grid archive-list" id="lib-grid"></div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  // Draggable
  const _clContent = modal.querySelector('.modal-content');
  const _clHeader = modal.querySelector('.modal-header');
  if (themeModule && themeModule.makeDraggable && _clContent && _clHeader) {
    themeModule.makeDraggable(_clContent, _clHeader);
  }

  document.getElementById('lib-close').addEventListener('click', closeLibrary);

  // Tab switching
  modal.querySelectorAll('.lib-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      // Documents tab — open the document module's library (has expand/preview)
      if (tab.dataset.libTab === 'documents' && window.documentModule && window.documentModule.openLibrary) {
        closeLibrary();
        window.documentModule.openLibrary();
        return;
      }
      _lib.tab = tab.dataset.libTab;
      _lib.search = '';
      _lib.selectMode = false;
      _lib.selected.clear();
      modal.querySelectorAll('.lib-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById('lib-search').value = '';
      document.getElementById('lib-bulk-bar').classList.add('hidden');
      // Update bulk action button label based on tab
      const action1 = document.getElementById('lib-bulk-action1');
      if (_lib.tab === 'archive') { action1.textContent = 'Restore'; }
      else if (_lib.tab === 'chats') { action1.textContent = 'Archive'; }
      else if (_lib.tab === 'research') { action1.textContent = 'Open Report'; }
      else { action1.textContent = 'Export'; }
      _renderLibGrid();
    });
  });

  // Set initial bulk action label
  const _initAction = document.getElementById('lib-bulk-action1');
  if (_initAction) _initAction.textContent = _lib.tab === 'archive' ? 'Restore' : _lib.tab === 'documents' ? 'Export' : 'Archive';

  document.getElementById('lib-sort').addEventListener('change', () => { _lib.sort = document.getElementById('lib-sort').value; _renderLibGrid(); });
  document.getElementById('lib-search').addEventListener('input', (e) => {
    clearTimeout(_lib.debounce);
    _lib.debounce = setTimeout(() => { _lib.search = e.target.value.trim().toLowerCase(); _renderLibGrid(); }, 200);
  });

  // Select mode
  document.getElementById('lib-select-btn').addEventListener('click', () => {
    _lib.selectMode = !_lib.selectMode;
    _lib.selected.clear();
    document.getElementById('lib-bulk-bar').classList.toggle('hidden', !_lib.selectMode);
    _renderLibGrid();
  });
  document.getElementById('lib-select-all').addEventListener('change', (e) => {
    const checked = e.target.checked;
    document.querySelectorAll('#lib-grid .memory-select-cb').forEach(cb => { cb.checked = checked; });
    document.querySelectorAll('#lib-grid .doclib-card').forEach(card => {
      const id = card.dataset.sessionId || card.dataset.docId;
      if (id) { if (checked) _lib.selected.add(id); else _lib.selected.delete(id); }
    });
    _updateLibCount();
  });

  // Bulk action 1 (Archive/Restore/Export)
  document.getElementById('lib-bulk-action1').addEventListener('click', async () => {
    if (_lib.tab === 'chats') {
      for (const sid of _lib.selected) await fetch(`${API_BASE}/api/session/${sid}/archive`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
      uiModule.showToast(`Archived ${_lib.selected.size} sessions`);
    } else if (_lib.tab === 'archive') {
      for (const sid of _lib.selected) await fetch(`${API_BASE}/api/session/${sid}/restore`, { method: 'POST' });
      uiModule.showToast(`Restored ${_lib.selected.size} sessions`);
    }
    _lib.selected.clear();
    _lib.selectMode = false;
    document.getElementById('lib-bulk-bar').classList.add('hidden');
    await loadSessions();
    _renderLibGrid();
  });

  // Bulk delete
  document.getElementById('lib-bulk-delete').addEventListener('click', async () => {
    if (_lib.tab === 'chats' || _lib.tab === 'archive') { if (!await confirmChatDeletion([..._lib.selected])) return; }
    else if (!await uiModule.styledConfirm(`Delete ${_lib.selected.size} items?`, { confirmText: 'Delete', danger: true })) return;
    if (_lib.tab === 'chats' || _lib.tab === 'archive') {
      for (const sid of _lib.selected) await eraseChatById(sid);
    } else if (_lib.tab === 'documents') {
      for (const did of _lib.selected) await fetch(`${API_BASE}/api/document/${did}`, { method: 'DELETE' });
    } else if (_lib.tab === 'research') {
      for (const rid of _lib.selected) await fetch(`${API_BASE}/api/research/${rid}`, { method: 'DELETE' });
    }
    _lib.selected.clear();
    _lib.selectMode = false;
    document.getElementById('lib-bulk-bar').classList.add('hidden');
    await loadSessions();
    _renderLibGrid();
  });

  _renderLibGrid();
}

function _updateLibCount() {
  const el = document.getElementById('lib-selected-count');
  if (el) el.textContent = `${_lib.selected.size} selected`;
}

function _renderLibGrid() {
  const grid = document.getElementById('lib-grid');
  if (!grid) return;

  if (_lib.tab === 'chats') _renderLibChats(grid);
  else if (_lib.tab === 'archive') _renderLibArchive(grid);
  else if (_lib.tab === 'documents') _renderLibDocuments(grid);
  else if (_lib.tab === 'research') _renderLibResearch(grid);
}

function _renderLibChats(grid) {
  if (!sessions || !sessions.length) {
    grid.innerHTML = '<div class="doclib-empty">No sessions loaded</div>';
    return;
  }
  let filtered = sessions.filter(s => !s.archived);
  if (_lib.search) {
    const q = _lib.search;
    filtered = filtered.filter(s => (s.name || '').toLowerCase().includes(q) || (s.model || '').toLowerCase().includes(q));
  }
  if (_lib.sort === 'oldest') filtered.sort((a, b) => (a.created_at || '') > (b.created_at || '') ? 1 : -1);
  else if (_lib.sort === 'most-messages') filtered.sort((a, b) => (b.message_count || 0) - (a.message_count || 0));
  else if (_lib.sort === 'alpha') filtered.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  else filtered.sort((a, b) => (b.updated_at || '') > (a.updated_at || '') ? 1 : -1);

  const stats = document.getElementById('lib-stats');
  if (stats) stats.textContent = `(${filtered.length})`;

  if (!filtered.length) { grid.innerHTML = '<div class="doclib-empty">No chats found</div>'; return; }
  grid.innerHTML = '';
  for (const s of filtered) {
    const card = _buildLibCard(s.id, s.name || 'Untitled', s.message_count || 0, (s.model || '').split('/').pop(), s.updated_at, s.id === currentSessionId);
    card.addEventListener('click', (e) => {
      if (e.target.closest('.archive-menu-btn,.memory-select-cb')) return;
      if (_lib.selectMode) { _toggleLibSelect(card, s.id); return; }
      closeLibrary(); selectSession(s.id);
    });
    _bindArchiveActions(card, valid => [
      { label: 'Open', icon: 'external', action: () => { closeLibrary(); selectSession(s.id); } },
      { label: 'Archive', action: async () => { await fetch(`${API_BASE}/api/session/${s.id}/archive`, { method: 'POST', headers: { 'Content-Type': 'application/json' } }); await loadSessions(); _renderLibGrid(); } },
      { label: 'Delete', icon: 'trash', action: async () => { if (!await confirmChatDeletion([s.id]) || !valid()) return; await eraseChatById(s.id); await loadSessions(); _renderLibGrid(); }, danger: true },
    ], () => !_lib.selectMode && _lib.tab === 'chats');
    grid.appendChild(card);
  }
}

async function _renderLibArchive(grid) {
  grid.innerHTML = '';
  grid.appendChild(spinnerModule.createLoadingRow('Loading…'));
  try {
    const params = new URLSearchParams({ limit: '50', sort: _lib.sort === 'most-messages' ? 'messages' : _lib.sort });
    if (_lib.search) params.set('search', _lib.search);
    const res = await fetch(`${API_BASE}/api/sessions/archived?${params}`);
    const data = await res.json();
    const items = data.sessions || [];
    const stats = document.getElementById('lib-stats');
    if (stats) stats.textContent = `(${data.total || items.length})`;
    if (!items.length) { grid.innerHTML = '<div class="doclib-empty">No archived sessions</div>'; return; }
    grid.innerHTML = '';
    for (const s of items) {
      const card = _buildLibCard(s.id, s.name || 'Untitled', s.message_count || 0, (s.model || '').split('/').pop(), s.updated_at);
      card.addEventListener('click', (e) => {
        if (e.target.closest('.archive-menu-btn,.memory-select-cb')) return;
        if (_lib.selectMode) { _toggleLibSelect(card, s.id); return; }
      });
      _bindArchiveActions(card, valid => [
        { label: 'Restore', icon: 'refresh', action: async () => { await fetch(`${API_BASE}/api/session/${s.id}/restore`, { method: 'POST' }); await loadSessions(); _renderLibGrid(); } },
        { label: 'Delete', icon: 'trash', action: async () => { if (!await confirmChatDeletion([s.id]) || !valid()) return; await eraseChatById(s.id); _renderLibGrid(); }, danger: true },
      ], () => !_lib.selectMode && _lib.tab === 'archive');
      grid.appendChild(card);
    }
  } catch (e) { console.error('Library archive error:', e); grid.innerHTML = '<div class="doclib-empty">Failed to load archive</div>'; }
}

async function _renderLibDocuments(grid) {
  grid.innerHTML = '';
  grid.appendChild(spinnerModule.createLoadingRow('Loading…'));
  try {
    const params = new URLSearchParams({ limit: '50', sort: _lib.sort });
    if (_lib.search) params.set('search', _lib.search);
    const res = await fetch(`${API_BASE}/api/documents/library?${params}`);
    const data = await res.json();
    const docs = data.documents || [];
    const stats = document.getElementById('lib-stats');
    if (stats) stats.textContent = `(${data.total || docs.length})`;
    if (!docs.length) { grid.innerHTML = '<div class="doclib-empty">No documents found</div>'; return; }
    grid.innerHTML = '';
    for (const d of docs) {
      const card = _buildLibCard(d.id, d.title || 'Untitled', d.version_count || 1, d.language || 'text', d.updated_at, false, true);
      card.dataset.docId = d.id;
      card.addEventListener('click', (e) => {
        if (e.target.closest('.archive-menu-btn,.memory-select-cb')) return;
        if (_lib.selectMode) { _toggleLibSelect(card, d.id); return; }
        // Open document in its session
        if (d.session_id && window.documentModule) {
          closeLibrary();
          selectSession(d.session_id);
          setTimeout(() => { if (window.documentModule.loadSessionDocs) window.documentModule.loadSessionDocs(d.session_id); }, 300);
        }
      });
      _bindArchiveActions(card, valid => [
        { label: 'Open', icon: 'external', action: () => { if (d.session_id) { closeLibrary(); selectSession(d.session_id); } } },
        { label: 'Delete', icon: 'trash', action: async () => { if (!await uiModule.styledConfirm('Delete?', { confirmText: 'Delete', danger: true }) || !valid()) return; await fetch(`${API_BASE}/api/document/${d.id}`, { method: 'DELETE' }); _renderLibGrid(); }, danger: true },
      ], () => !_lib.selectMode && _lib.tab === 'documents');
      grid.appendChild(card);
    }
  } catch (e) { console.error('Library documents error:', e); grid.innerHTML = '<div class="doclib-empty">Failed to load documents</div>'; }
}

async function _renderLibResearch(grid) {
  grid.innerHTML = '';
  grid.appendChild(spinnerModule.createLoadingRow('Loading research…'));
  try {
    const params = new URLSearchParams({ limit: '50', sort: _lib.sort });
    if (_lib.search) params.set('search', _lib.search);
    const res = await fetch(`${API_BASE}/api/research/library?${params}`);
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    const items = data.research || [];
    const statsEl = document.getElementById('lib-stats');
    if (statsEl) statsEl.textContent = `${data.total || 0} research`;
    grid.innerHTML = '';
    if (!items.length) {
      grid.innerHTML = '<div class="doclib-empty">No research found</div>';
      return;
    }
    for (const item of items) {
      const meta = [
        item.duration || '',
        item.rounds ? item.rounds + ' rounds' : '',
      ].filter(Boolean).join(' \u00b7 ');
      const card = _buildLibCard(
        item.id, item.query || '(untitled)', item.source_count || 0,
        meta, item.completed_at ? new Date(item.completed_at * 1000).toISOString() : '',
        false, false,
      );
      const metaEl = card.querySelector('.memory-item-meta');
      if (metaEl) metaEl.textContent = metaEl.textContent.replace(/\d+ msgs?/, (item.source_count || 0) + ' sources');
      card.addEventListener('click', (e) => {
        if (e.target.closest('.archive-menu-btn') || e.target.closest('.memory-select-cb')) return;
        window.open(`${API_BASE}/api/research/report/${item.id}`, '_blank');
      });
      _bindArchiveActions(card, valid => [
        { id: 'open-report', label: 'Open Report', icon: 'external', action: () => window.open(`${API_BASE}/api/research/report/${item.id}`, '_blank') },
        { id: 'rerun', label: 'Re-run', icon: 'refresh', action: () => {
          const modal = document.getElementById('library-modal');
          if (modal) modal.style.display = 'none';
          const msgInput = document.getElementById('message');
          if (msgInput) { msgInput.value = item.query; msgInput.focus(); }
          uiModule.showToast('Toggle Research and send to re-run');
        }},
        { label: 'Delete', icon: 'trash', danger: true, action: async () => {
          if (!await window.styledConfirm('Delete this research?', { confirmText: 'Delete', danger: true }) || !valid()) return;
          await fetch(`${API_BASE}/api/research/${item.id}`, { method: 'DELETE' });
          _renderLibGrid();
        }},
      ], () => !_lib.selectMode && _lib.tab === 'research');
      grid.appendChild(card);
    }
  } catch (e) { console.error('Library research error:', e); grid.innerHTML = '<div class="doclib-empty">Failed to load research</div>'; }
}

function _buildLibCard(id, title, count, meta, time, isActive, isDoc) {
  const card = document.createElement('div');
  card.className = 'memory-item';
  card.dataset.sessionId = id;
  if (isDoc) card.dataset.docId = id;
  const cbHtml = _lib.selectMode ? `<input type="checkbox" class="memory-select-cb"${_lib.selected.has(id) ? ' checked' : ''}>` : '';
  const metaParts = [];
  if (meta) metaParts.push(uiModule.esc(meta));
  metaParts.push(isDoc ? 'v' + count : count + ' msg' + (count !== 1 ? 's' : ''));
  if (time) metaParts.push(_arcRelativeTime(time));
  card.innerHTML = `
    ${cbHtml}
    <div style="flex:1;min-width:0;">
      <div class="memory-item-title"${isActive ? ' style="color:var(--accent);"' : ''}>${uiModule.esc(title)}</div>
      <div class="memory-item-meta" style="font-size:10px;opacity:0.4;margin-top:2px;">${metaParts.join(' \u00b7 ')}</div>
    </div>
    <div class="memory-item-actions">
      <button class="memory-item-btn archive-menu-btn" title="Actions">${uiIcon("more", 14)}</button>
    </div>
  `;
  const cb = card.querySelector('.memory-select-cb');
  if (cb) {
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => { if (cb.checked) _lib.selected.add(id); else _lib.selected.delete(id); _updateLibCount(); });
  }
  return card;
}

function _toggleLibSelect(card, id) {
  const cb = card.querySelector('.memory-select-cb');
  if (cb) { cb.checked = !cb.checked; if (cb.checked) _lib.selected.add(id); else _lib.selected.delete(id); _updateLibCount(); }
}

export function closeLibrary() {
  const modal = document.getElementById('library-modal');
  if (modal) {
    const content = modal.querySelector('.modal-content');
    if (content) {
      content.classList.add('modal-closing');
      content.addEventListener('animationend', () => modal.remove(), { once: true });
      setTimeout(() => { if (modal.parentElement) modal.remove(); }, 250);
    } else {
      modal.remove();
    }
  }
}

export function openArchive() {
  if (document.getElementById('archive-modal')) return;
  Object.assign(_arc, { data: [], total: 0, search: '', offset: 0, sort: 'recent', model: '', debounce: null, selectMode: false, selected: new Set(), allModelCounts: null });

  const modal = document.createElement('div');
  modal.className = 'modal';
  modal.id = 'archive-modal';
  modal.innerHTML = `
    <div class="modal-content doclib-modal-content">
      <div class="modal-header">
        <h4>${uiIcon("archive", 14, {"style":"vertical-align:-2px;margin-right:6px"})}Archive <span id="archive-stats" style="font-size:0.8em;opacity:0.5;font-weight:normal;margin-left:4px"></span></h4>
        <button class="close-btn" id="archive-close">✖</button>
      </div>
      <div class="modal-body">
        <div class="doclib-chips" id="archive-chips"></div>
        <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
          <select class="memory-sort-select" id="archive-sort">
            <option value="recent">Recent</option>
            <option value="oldest">Oldest</option>
            <option value="most-messages">Most messages</option>
            <option value="alpha">A\u2013Z</option>
          </select>
          <input type="text" class="memory-search-input" id="archive-search" placeholder="Filter\u2026" style="flex:1;" />
          <button class="memory-toolbar-btn" id="archive-select-btn" title="Select sessions">Select</button>
        </div>
        <div class="memory-bulk-bar hidden" id="archive-bulk-bar">
          <label class="memory-bulk-check-all"><input type="checkbox" id="archive-select-all"> All</label>
          <span id="archive-selected-count" style="color:color-mix(in srgb, var(--fg) 50%, transparent);font-size:10px;flex:1;">0 selected</span>
          <button class="memory-toolbar-btn" id="archive-bulk-restore">Restore</button>
          <button class="memory-toolbar-btn danger" id="archive-bulk-delete">Delete</button>
        </div>
        <div class="doclib-grid archive-list" id="archive-grid"></div>
        <button class="doclib-load-more" id="archive-load-more" style="display:none">Load more</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  // Make draggable via header
  const _arcContent = modal.querySelector('.modal-content');
  const _arcHeader = modal.querySelector('.modal-header');
  if (themeModule && themeModule.makeDraggable && _arcContent && _arcHeader) {
    themeModule.makeDraggable(_arcContent, _arcHeader);
  }

  document.getElementById('archive-close').addEventListener('click', closeArchive);
  document.getElementById('archive-sort').addEventListener('change', (e) => { _arc.sort = e.target.value; _arcFetch(false); });
  document.getElementById('archive-search').addEventListener('input', (e) => {
    clearTimeout(_arc.debounce);
    _arc.debounce = setTimeout(() => { _arc.search = e.target.value.trim(); _arcFetch(false); }, 300);
  });
  document.getElementById('archive-load-more').addEventListener('click', () => { _arc.offset = _arc.data.length; _arcFetch(true); });
  document.getElementById('archive-select-btn').addEventListener('click', _arcToggleSelectMode);
  document.getElementById('archive-bulk-restore').addEventListener('click', _arcBulkRestore);
  document.getElementById('archive-bulk-delete').addEventListener('click', _arcBulkDelete);
  document.getElementById('archive-select-all').addEventListener('change', (e) => {
    if (e.target.checked) _arc.data.forEach(s => _arc.selected.add(s.id));
    else _arc.selected.clear();
    _arcRefreshUI();
  });
  modal.addEventListener('click', (e) => { if (uiModule.isTouchInsideModal()) return; if (e.target === modal) closeArchive(); });

  _arcFetch(false);
}

export function closeArchive() {
  const modal = document.getElementById('archive-modal');
  if (modal) {
    const content = modal.querySelector('.modal-content');
    if (content) {
      content.classList.add('modal-closing');
      content.addEventListener('animationend', () => modal.remove(), { once: true });
      setTimeout(() => { if (modal.parentElement) modal.remove(); }, 250);
    } else {
      modal.remove();
    }
  }
}

/** Update has_documents flag for a session and re-render the sidebar icon */
export function getSortMode() { return _sortMode; }
export function setSortMode(mode) {
  _sortMode = mode || null;
  if (mode) Storage.set('openclank-session-sort', mode);
  else Storage.remove('openclank-session-sort');
  renderSessionList();
}

export function setSessionHasDocs(sessionId, hasDocs) {
  const s = sessions.find(s => s.id === sessionId);
  if (s && s.has_documents !== hasDocs) {
    s.has_documents = hasDocs;
    renderSessionList();
  }
}

// Export all functions to window for use in main app
const sessionModule = {
  prepareHistoryForPrint,
  initDependencies,
  renderSessionList,
  loadSessions,
  selectSession,
  createDirectChat,
  materializePendingSession,
  preMaterializePendingSession,
  hasPendingChat,
  isPendingChatMaterializing,
  getPendingChat,
  clearPendingChat,
  getCurrentSessionId,
  isCurrentSessionIncognito,
  getSessions,
  setSessionWorkspaceId,
  getCurrentModel,
  getCurrentRoute,
  getSessionNavigationToken,
  getCurrentEndpointUrl,
  setCurrentSessionId,
  initDragSort,
  updateModelPicker,
  markResearching,
  clearResearching,
  markStreaming,
  clearStreaming,
  markStreamComplete,
  clearStreamComplete,
  openLibrary,
  closeLibrary,
  openArchive,
  closeArchive,
  setSessionHasDocs,
  getSortMode,
  setSortMode,
  deleteCurrentSessionFromTopMenu,
  confirmChatDeletion,
  eraseChatById
};

export { updateModelPicker };

export default sessionModule;
