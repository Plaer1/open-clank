import { uiMessage } from './js/util/uiMessage.js';
import { bindChatPrint } from './js/chatPrint.js';
import { uiIcon, mountUiIcons } from './js/uiIcons.js';
// ============================================
// Odysseus UI — Main Application Orchestrator
// ES6 module — entry point, no exports (wires all modules together)
// ============================================
import { mountAdminAgentAccess, setAgentComposerAccess } from './js/adminAgentAccess.js';
import { mountFrameRateMeter } from './js/graphics/frameRate.js';
import { mountComposerHeight } from './js/composerHeight.js';
import Storage from './js/storage.js';
import uiModule from './js/ui.js';
import workspaceModule from './js/workspace.js';
import fileHandlerModule from './js/fileHandler.js';
import modelsModule from './js/models.js';
import ragModule from './js/rag.js';
import presetsModule from './js/presets.js';
import searchModule from './js/search.js';
import chatModule from './js/chat.js?v=20260804doneframe1';
let compareModule;
async function openCompare() {
  try {
    const module = await import('./js/compare/index.js');
    if (!compareModule) {
      compareModule = module.default;
      compareModule.init(API_BASE);
    }
    return compareModule.toggleMode();
  } catch (error) { uiModule.showError(error.message); }
}
import documentModule from './js/document.js?v=20260722emailfastindex1';
import searchChatModule from './js/search-chat.js';
import { makeWindowDraggable } from './js/windowDrag.js';
import markdownModule from './js/markdown.js';
import chatRenderer from './js/chatRenderer.js';
import sessionModule from './js/sessions.js';
import { installHumanActivity } from './js/humanActivity.js';
import memoryModule from './js/memory.js?v=20260722memoryloading1';
import voiceRecorderModule from './js/voiceRecorder.js';
import censorModule from './js/censor.js';
// Gallery applet retired: images open in Files (browse) and Imps (edit).
import tasksModule from './js/tasks.js?v=20260723tasksbulkfeedback1';
import calendarModule from './js/calendar.js';
import notesModule from './js/notes.js';
import adminModule from './js/admin.js';
import settingsModule from './js/settings.js';
import copalModule from './js/copal.js';
// File actions converge here from sidebar, keyboard, restored route and chat.
async function loadFiles() {
  const {default: files} = await import('./js/files.js');
  window.filesModule = files;
  return files;
}
const filesModule = {
  open: async (...args) => (await loadFiles()).open(...args),
  openLibraryCollection: async (...args) => (await loadFiles()).openLibraryCollection(...args),
  revealResource: async (...args) => (await loadFiles()).revealResource(...args),
};
import browserAppletModule from './js/browserApplet.js';
import { appletPath, resolveAppletLocation } from './js/appletRoutes.js';
// Eagerly bind unified minimize/restore behavior across all tool modals.
import modalManagerDock from './js/modalManager.js';
// Desktop window tiling — drag a modal near an edge/corner to snap.
import './js/tileManager.js';
import './js/windowManager.js';
import themeModule from './js/theme.js';
import cookbookModule, {restoreCookbookJobs} from './js/cookbookEntry.js';
import groupModule from './js/group.js';
import * as researchPanelModule from './js/research/panel.js';
import ttsModule from './js/tts-ai.js';
import spinnerModule from './js/spinner.js';
import { initKeyboardShortcuts } from './js/keyboard-shortcuts.js';
import { foregroundToolWindow } from './js/editor/filesPaneContext.js';
import { initSidebarLayout, syncRailSide } from './js/sidebar-layout.js?v=20261004sidebarhamburger1';
import { initSectionCollapse, initSectionDrag } from './js/section-management.js';
import initPermissionModeControl from './js/permission-mode.js';
import initInteractionModeControl from './js/interaction-mode.js';
import { initCustomContextMenu } from './js/custom-context-menu.js';
import { initWorkbenchMenu } from './js/workbenchMenu.js';
import { getPendingAssistantContext, openHelp } from './js/contextualHelp.js';
import { bindBuddyLauncher } from './js/interactiveBuddy.js';
import chatWorkspaceModule from './js/chatWorkspace.js';

const API_BASE = window.location.origin;
window.themeModule = themeModule;
window.sessionModule = sessionModule;
// The collector stays inactive until this account opts in. Its lifetime
// follows the harness so closing Clankshop doesn't interrupt a batch.
installHumanActivity({
  isPrivate(target) {
    if (sessionModule.isCurrentSessionIncognito()) return true;
    // A restored private chat may lack this tab's sessionStorage marker.
    // During navigation the target can also precede the session change.
    const current = sessionModule.getCurrentSessionId();
    const incoming = target?.closest?.('[data-session-id]')?.dataset?.sessionId;
    return sessionModule.getSessions().some(row =>
      ((current && row.id === current) || (incoming && row.id === incoming))
      && (row.incognito || row.is_incognito));
  },
});
window.uiModule = uiModule;
window.adminModule = adminModule;
window.cookbookModule = cookbookModule;
window.copalModule = copalModule;
window.chatWorkspaceModule = chatWorkspaceModule;
window.filesModule = filesModule;
window.browserApplet = browserAppletModule;
settingsModule.setCopalModule(copalModule);
window.settingsModule = settingsModule;

// Usage is owned by static/js/usageEntry.js; targets resolve its global at use time.

function _isMobileChatInput() {
  return window.innerWidth <= 768;
}

function _submitChatFormDirect(form) {
  if (!form) return;
  if (form.requestSubmit) form.requestSubmit();
  else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function _isForegroundChatBusy() {
  const sendBtn = document.querySelector('.send-btn');
  const selected = sessionModule?.getCurrentSessionId?.();
  return !!(selected && chatModule?.hasActiveStream?.(selected))
    || !!window.__odysseusChatBusy
    || Date.now() < (window.__odysseusChatBusyUntil || 0)
    || !!document.querySelector('.send-btn[data-mode="streaming"], .send-btn.send-pending')
    || (sendBtn && (sendBtn.title || '').toLowerCase().includes('stop'));
}

function _submitComposerFollowUp(forceAfterTurn, input) {
  if (!_isForegroundChatBusy() || !(input.value.trim() || fileHandlerModule?.getPendingCount?.())) return false;
  if (chatModule?.queueStreamingComposerRequest?.({forceAfterTurn})) return true;
  if (forceAfterTurn) {
    uiModule.showToast('Wait for the current turn to start, then press Ctrl+Enter again.');
    return true;
  }
  return false;
}

function _shouldQueueFromMobileEnter(e, input) {
  return e.key === 'Enter'
    && !e.shiftKey
    && !e.ctrlKey
    && !e.metaKey
    && !e.altKey
    && !e.isComposing
    && _isMobileChatInput()
    && _isForegroundChatBusy()
    && !!(input && input.value && input.value.trim());
}

function _shouldQueueFromMobileLineBreak(input) {
  return _isMobileChatInput()
    && _isForegroundChatBusy()
    && !!(input && input.value && input.value.trim());
}

function _isLineBreakInputEvent(e) {
  return e
    && (e.inputType === 'insertLineBreak'
      || e.inputType === 'insertParagraph'
      || e.data === '\n');
}

function _submitMobileQueuedInput(input) {
  if (!input || !_shouldQueueFromMobileLineBreak(input)) return false;
  const now = Date.now();
  const last = Number(input.dataset.mobileQueueSubmitAt || 0);
  if (now - last < 300) return true;
  input.dataset.mobileQueueSubmitAt = String(now);
  if (chatModule && chatModule.queueStreamingComposerRequest && chatModule.queueStreamingComposerRequest()) {
    return true;
  }
  const form = document.getElementById('chat-form');
  _submitChatFormDirect(form);
  return true;
}

function _syncMobileEnterKeyHint(input) {
  if (!input) return;
  input.setAttribute('enterkeyhint', (_isMobileChatInput() && _isForegroundChatBusy()) ? 'send' : 'enter');
}

function _countLineBreaks(s) {
  return ((s || '').match(/\n/g) || []).length;
}

function initForegroundActivityHeartbeat() {
  let lastSent = 0;
  const minGapMs = 12000;
  const send = (force = false) => {
    if (document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (!force && now - lastSent < minGapMs) return;
    lastSent = now;
    try {
      if (navigator.sendBeacon) {
        const body = new Blob(['{}'], { type: 'application/json' });
        if (navigator.sendBeacon('/api/activity/heartbeat', body)) return;
      }
    } catch (_) {}
    fetch('/api/activity/heartbeat', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).catch(() => {});
  };
  send(true);
  window.addEventListener('focus', () => send(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') send(true);
  });
  ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach(type => {
    window.addEventListener(type, () => send(false), { passive: true, capture: true });
  });
  setInterval(() => send(false), 15000);
}
initForegroundActivityHeartbeat();

function initRailHoverLabels() {
  const labels = {
    'rail-search-btn': 'Magic Box',
    'rail-new-session': 'New',
    'rail-delete-session': 'Delete',
    'rail-chats': 'Chat',
    'rail-documents': 'Docs',
    'rail-buddy': 'Buddy',
    'rail-calendar': 'Calendar',
    'rail-compare': 'Compare',
    'rail-cookbook': 'Cookbook',
    'rail-research': 'Research',
    'rail-email': 'Email',
    'rail-memory': 'Memery',
    'rail-notes': 'Editor',
    'rail-tasks': 'Tasks',
    'rail-theme': 'Theme',
    'rail-settings': 'Settings',
  };
  document.querySelectorAll('#icon-rail .icon-rail-btn').forEach(btn => {
    if (btn.querySelector('.rail-hover-label')) return;
    const label = labels[btn.id] || btn.getAttribute('aria-label') || btn.getAttribute('title') || '';
    if (!label) return;
    const span = document.createElement('span');
    span.className = 'rail-hover-label';
    span.textContent = String(label).replace(/\s*\([^)]*\)\s*/g, '').trim();
    btn.appendChild(span);
  });
}

// Confirm auth loss before redirecting. Endpoint-local 401s remain visible to
// their caller; only a confirmed invalid browser session redirects the shell.
const _origFetch = window.fetch.bind(window);
let _authStatusCheck = null;
function _confirmBrowserSession() {
  if (_authStatusCheck) return _authStatusCheck;
  _authStatusCheck = _origFetch('/api/auth/status', {
    credentials: 'same-origin',
    cache: 'no-store',
  }).then((status) => status.ok ? status.json() : null)
    .catch(() => null)
    .finally(() => { _authStatusCheck = null; });
  return _authStatusCheck;
}
window.fetch = async function(...args) {
  const res = await _origFetch.apply(this, args);
  // Some account-scoped panels are optional in the auth-disabled local
  // profile.  Their deliberate 401 must stay a panel-level error; redirecting
  // the whole shell to /login makes opening Settings transiently reload the
  // app (notably the model-sharing panel).
  const optionalUnauthenticated = String(args[0]).includes('/api/model-shares');
  if (res.status === 401 && !optionalUnauthenticated && !String(args[0]).includes('/api/auth/')) {
    const auth = await _confirmBrowserSession();
    if (!auth || auth.authenticated !== true) window.location.href = '/login';
  }
  return res;
};

// Search settings


const el = uiModule.el;

// Default chat config — refreshed on every new-chat action so settings
// changes take effect immediately (previously cached once at page load and
// went stale when the user changed their default model).
let _defaultChat = null;
try {
  const cachedDefaultChat = JSON.parse(localStorage.getItem('openclank-default-chat-cache') || 'null');
  if (cachedDefaultChat && cachedDefaultChat.endpoint_url && cachedDefaultChat.model) {
    _defaultChat = cachedDefaultChat;
    window.__odysseusDefaultChat = cachedDefaultChat;
  }
} catch (_) {}
async function _refreshDefaultChat() {
  try {
    const d = await (await fetch('/api/default-chat')).json();
    if (d && d.endpoint_url && d.model) {
      _defaultChat = d;
      try {
        window.__odysseusDefaultChat = d;
        localStorage.setItem('openclank-default-chat-cache', JSON.stringify(d));
      } catch (_) {}
      return d;
    }
  } catch (_) {}
  return null;
}
// Prime the cache once at load for initial paint paths that read _defaultChat
// synchronously; later reads should call _refreshDefaultChat() first.
_refreshDefaultChat();

async function _createDirectChatFromPreferredModel() {
  if (!sessionModule) return false;

  const pending = sessionModule.getPendingChat && sessionModule.getPendingChat();
  if (
    pending && pending.url && pending.modelId && pending.endpointId
    && (!pending.source || pending.source === 'manual')
  ) {
    sessionModule.createDirectChat(pending.url, pending.modelId, pending.endpointId, pending.source || 'manual');
    return true;
  }

  const navigation = sessionModule.getSessionNavigationToken();
  const account = document.body.dataset.accountId;
  const draft = document.getElementById('message')?.value;
  const dc = await _refreshDefaultChat();
  // A picker click, another navigation or a send owns the new draft now.
  // Return handled so the caller cannot reset that chat to the welcome view.
  if (navigation !== sessionModule.getSessionNavigationToken() ||
      account !== document.body.dataset.accountId ||
      pending !== sessionModule.getPendingChat() ||
      draft !== document.getElementById('message')?.value ||
      (!sessionModule.getCurrentSessionId() && window.__odysseusChatBusy)) return true;
  if (dc) {
    sessionModule.createDirectChat(dc.endpoint_url, dc.model, dc.endpoint_id, 'default');
    return true;
  }

  // Preserve an already-resolved automatic choice if the settings request is
  // temporarily unavailable, but never let it outrank a fresh default.
  if (pending && pending.url && pending.modelId && pending.endpointId) {
    sessionModule.createDirectChat(pending.url, pending.modelId, pending.endpointId, pending.source || 'manual');
    return true;
  }

  const sessions = sessionModule.getSessions();
  const currentId = sessionModule.getCurrentSessionId();
  const current = sessions.find(s => s.id === currentId);
  if (current && current.endpoint_url && current.model && current.endpoint_id) {
    sessionModule.createDirectChat(current.endpoint_url, current.model, current.endpoint_id);
    return true;
  }

  const withModel = sessions.filter(s => s.endpoint_url && s.model);
  if (withModel.length > 0) {
    const last = withModel[0]; // sessions are sorted by recent
    sessionModule.createDirectChat(last.endpoint_url, last.model, last.endpoint_id);
    return true;
  }

  return false;
}

// ============================================
// EVENT LISTENERS INITIALIZATION
// ============================================
function initializeEventListeners() {
  mountFrameRateMeter(el('settings-show-fps'));
  // Chat form submission
//  document.getElementById('chat-form').addEventListener('submit', chatModule.handleChatSubmit);

  // File attachments (inside overflow menu)
  const _overflowAttach = el('overflow-attach-btn');
  if (_overflowAttach) _overflowAttach.addEventListener('click', fileHandlerModule.openPicker);
  el('file-input').addEventListener('change', async event => {
    const input = event.target;
    const files = Array.from(input.files || []);
    const addition = fileHandlerModule.takePickerAddition();
    input.value = '';
    if (!addition?.current()) return;
    await fileHandlerModule.addFiles(files, {addition});
    setTimeout(() => { if (addition.current()) el('message')?.focus(); }, 100);
  });

  window.addEventListener('paste', async event => {
    if (!event.clipboardData || fileHandlerModule.isOtherApplet(event.target)) return;
    const files = Array.from(event.clipboardData.items)
      .filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
    if (files.length) await fileHandlerModule.addFiles(files);
  });

  // Message count in the header — recount on any DOM change in
  // #chat-history and write "· N msgs" next to the title. Counts top-
  // level .msg elements (one per user/assistant turn); excludes the
  // welcome screen since it isn't inside chat-history.
  const _metaCountEl = el('current-meta-count');
  const _chatHistEl = el('chat-history');
  if (_metaCountEl && _chatHistEl) {
    let _countScheduled = false;
    const _updateMsgCount = () => {
      _countScheduled = false;
      const n = _chatHistEl.querySelectorAll(':scope > .msg').length;
      _metaCountEl.textContent = n ? `· ${n} msg${n === 1 ? '' : 's'}` : '';
    };
    const _scheduleCount = () => {
      if (_countScheduled) return;
      _countScheduled = true;
      requestAnimationFrame(_updateMsgCount);
    };
    new MutationObserver(_scheduleCount).observe(_chatHistEl, { childList: true });
    _updateMsgCount();
  }

  // Scrolling
  el('chat-history').addEventListener('scroll', uiModule.debounce(() => {
    const box = el('chat-history');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    uiModule.setAutoScroll(atBottom);
  }, 100));
  // Close all footer popups immediately on any scroll
  el('chat-history').addEventListener('scroll', () => {
    document.querySelectorAll('.ctx-popup, .memory-used-detail, .msg-overflow-menu').forEach(p => p.remove());
    document.querySelectorAll('.memory-used-pill').forEach(p => { p._openDetail = null; });
  }, { passive: true });

  el('chat-history').addEventListener('wheel', (e) => {
    // Only disable auto-scroll when user scrolls UP (deltaY < 0)
    if (e.deltaY < 0) uiModule.setAutoScroll(false);
  });
  let _touchThrottled = false;
  el('chat-history').addEventListener('touchmove', () => {
    if (_touchThrottled) return;
    _touchThrottled = true;
    uiModule.setAutoScroll(false);
    requestAnimationFrame(() => { _touchThrottled = false; });
  }, { passive: true });

  // Internal #session-id links from AI search results
  el('chat-history').addEventListener('click', (e) => {
    const link = e.target.closest('a.chat-link');
    if (!link) return;
    const href = link.getAttribute('href');
    if (href && href.startsWith('#') && sessionModule) {
      e.preventDefault();
      sessionModule.selectSession(href.slice(1));
    }
  });

  // Export dropdown button
  const exportDlBtn = el('export-dl-btn');
  // ── Unified popup dismissal ──
  // Lightweight popups (header dropdowns, kebab menus, pickers) should vanish
  // on any "other action" — opening the sidebar, opening a tool window, etc.
  // Each popup used to wire its own outside-click/Escape close but missed
  // non-click actions. closeAllPopups() centralizes it: toggled menus drop
  // their `.open`; ephemeral body-appended menus are removed. Full modals/
  // windows are deliberately NOT touched here — those close via their own
  // controls.
  window.closeAllPopups = function closeAllPopups(except) {
    document.querySelectorAll(
      '.export-dropdown-menu.open, .overflow-menu.open, .model-picker-menu.open, .doc-overflow-menu.open'
    ).forEach(m => { if (m !== except) m.classList.remove('open'); });
    document.querySelectorAll(
      '.skill-kebab-menu, .note-reminder-menu, .task-dropdown, .doclib-card-dropdown, .email-card-dropdown, .msg-overflow-menu'
    ).forEach(m => { if (m !== except) m.remove(); });
  };
  // Window-opening / nav controls (rail buttons, sidebar tool rows + session
  // rows, section headers) count as "other actions" — dismiss popups when one
  // is clicked. Bubble phase so it runs after the control's own handler (the
  // window is already opening; we just clear stray popups). Popup triggers
  // themselves aren't these selectors, so toggles aren't broken.
  document.addEventListener('click', (e) => {
    if (e.target.closest('.icon-rail-btn, #sidebar .list-item, .section-header-flex')) {
      window.closeAllPopups();
    }
  });

  const exportMenu = el('export-dropdown-menu');
  if (exportDlBtn && exportMenu) {
    exportDlBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (exportMenu.classList.contains('open')) {
        exportMenu.classList.remove('open');
      } else {
        // Move menu to body so it's not affected by ancestor transforms
        if (exportMenu.parentElement !== document.body) document.body.appendChild(exportMenu);
        const rect = exportDlBtn.getBoundingClientRect();
        exportMenu.style.top = (rect.bottom + 4) + 'px';
        exportMenu.style.left = 'auto';
        exportMenu.style.right = (window.innerWidth - rect.right) + 'px';
        exportMenu.classList.add('open');
      }
    });
    document.addEventListener('click', () => exportMenu.classList.remove('open'));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && exportMenu.classList.contains('open')) {
        exportMenu.classList.remove('open');
      }
    });
    // Opening the sidebar should dismiss any open popup. Many code paths open
    // the sidebar (toggle button, swipe, keyboard, rail), so watch its class
    // for a hidden→visible transition rather than hooking each one.
    const _sidebarEl = el('sidebar');
    if (_sidebarEl) {
      let _wasHidden = _sidebarEl.classList.contains('hidden');
      new MutationObserver(() => {
        const nowHidden = _sidebarEl.classList.contains('hidden');
        if (_wasHidden && !nowHidden) window.closeAllPopups();
        _wasHidden = nowHidden;
      }).observe(_sidebarEl, { attributes: true, attributeFilter: ['class'] });
    }
    // Clicking session name also opens dropdown
    const currentMeta = el('current-meta');
    if (currentMeta) {
      currentMeta.style.cursor = 'pointer';
      currentMeta.addEventListener('click', (e) => {
        e.stopPropagation();
        exportDlBtn.click();
      });
    }
  }

  // Serialize the current chat history into a plain-text transcript.
  // Includes user messages, assistant rounds, and agent tool calls in DOM order.
  function _serializeChatTranscript() {
    const box = document.getElementById('chat-history');
    if (!box) return '';
    const parts = [];
    for (const child of box.children) {
      if (child.classList?.contains('msg')) {
        const isUser = child.classList.contains('msg-user');
        let label;
        if (isUser) {
          label = 'User';
        } else {
          const roleEl = child.querySelector('.role');
          const ts = roleEl?.querySelector('.role-timestamp');
          let raw = roleEl ? roleEl.textContent : '';
          if (ts) raw = raw.replace(ts.textContent, '');
          label = (raw || '').trim() || 'Assistant';
        }
        const body = child.querySelector('.body');
        // Prefer dataset.raw (original markdown) over innerText (rendered HTML as text)
        // to avoid extra newlines and formatting artifacts. Raw text lives on
        // the outer .msg in the main renderer; keep body.dataset.raw as a legacy
        // fallback for older/reused render paths.
        const text = (child.dataset?.raw || body?.dataset?.raw || body?.innerText || body?.textContent || '').trim();
        if (text) parts.push(`${label}: ${text}`);
      } else if (child.classList?.contains('agent-thread')) {
        const lines = ['[Tool calls]'];
        for (const n of child.querySelectorAll('.agent-thread-node')) {
          const tool = n.querySelector('.agent-thread-tool')?.textContent?.trim() || 'tool';
          const cmd = n.querySelector('.agent-thread-cmd')?.textContent?.trim() || '';
          const output = n.querySelector('.agent-tool-output pre')?.textContent?.trim() || '';
          const status = n.classList.contains('error') ? 'failed' : 'done';
          let line = `- ${tool} [${status}]`;
          if (cmd) line += `\n  cmd: ${cmd}`;
          if (output) {
            const truncated = output.length > 2000 ? output.slice(0, 2000) + '…' : output;
            line += `\n  out: ${truncated}`;
          }
          lines.push(line);
        }
        parts.push(lines.join('\n'));
      }
    }
    return parts.join('\n\n');
  }

  // Export: Copy all messages
  const exportCopyBtn = el('export-copy-btn');
  if (exportCopyBtn) {
    exportCopyBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      exportMenu.classList.remove('open');
      const transcript = _serializeChatTranscript();
      // A new/empty chat has nothing to copy — don't write an empty string and
      // falsely report "Copied".
      if (!transcript.trim()) { uiModule.showToast('Nothing to copy yet'); return; }
      await uiModule.copyToClipboard(transcript);
    });
  }

  // Export menu: Compact current chat context
  const exportCompactBtn = el('export-compact-btn');
  if (exportCompactBtn) {
    exportCompactBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      exportMenu.classList.remove('open');
      if (window.compactCurrentChatContext) {
        await window.compactCurrentChatContext();
      } else {
        uiModule.showError('Compact action is not ready yet');
      }
    });
  }

  bindChatPrint(el('export-pdf-btn'), exportMenu, sessionModule, uiModule);

  // Export: Save to Docs
  const exportDocBtn = el('export-doc-btn');
  if (exportDocBtn) {
    exportDocBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      exportMenu.classList.remove('open');
      try {
        const sessionId = sessionModule.getCurrentSessionId();
        const texts = _serializeChatTranscript();
        const meta = sessionModule.getSessions().find(s => s.id === sessionId);
        const title = meta?.name || 'Untitled';
        const res = await fetch(`${API_BASE}/api/document`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_id: sessionId, title, content: texts }),
        });
        if (!res.ok) throw new Error('Failed');
        const doc = await res.json();
        if (documentModule) documentModule.loadDocument(doc.id);
        uiModule.showToast('Saved to documents');
      } catch (err) {
        console.error('Save to docs failed:', err);
        uiModule.showError('Failed to save to documents');
      }
    });
  }

  // Export menu: Delete current chat
  const exportDeleteBtn = el('export-delete-btn');
  if (exportDeleteBtn) {
    exportDeleteBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      exportMenu.classList.remove('open');
      if (sessionModule?.deleteCurrentSessionFromTopMenu) {
        await sessionModule.deleteCurrentSessionFromTopMenu();
      }
    });
  }

  // Rename session from top bar
  const exportRenameBtn = el('export-rename-btn');
  if (exportRenameBtn) {
    exportRenameBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      exportMenu.classList.remove('open');
      let sid = sessionModule.getCurrentSessionId();
      // A brand-new chat has no session id yet — still allow renaming if there's
      // a pending chat (we materialize it on commit so the name sticks).
      const hasPending = sessionModule.hasPendingChat && sessionModule.hasPendingChat();
      if (!sid && !hasPending) return;
      const meta = sid ? sessionModule.getSessions().find(s => s.id === sid) : null;
      const currentName = meta?.name || '';
      const metaEl = el('current-meta');
      if (!metaEl) return;

      // Replace title with an input
      const input = document.createElement('input');
      input.type = 'text';
      input.value = currentName;
      input.className = 'session-rename-input';
      input.style.cssText = 'font-size:inherit;background:transparent;border:none;border-bottom:1px solid var(--accent, var(--red));color:var(--fg);outline:none;width:100%;padding:0;';
      const origText = metaEl.textContent;
      metaEl.textContent = '';
      metaEl.appendChild(input);
      input.focus();
      input.select();

      const commit = async () => {
        const newName = input.value.trim();
        if (newName && newName !== currentName) {
          // Materialize a pending (new) chat first so it has an id to rename.
          if (!sid && sessionModule.materializePendingSession) {
            try { await sessionModule.materializePendingSession(); sid = sessionModule.getCurrentSessionId(); } catch (_) {}
          }
          if (!sid) { metaEl.textContent = newName; return; }
          const fd = new FormData();
          fd.append('name', newName);
          await fetch(`${API_BASE}/api/session/${sid}`, { method: 'PATCH', body: fd });
          const _m = sessionModule.getSessions().find(s => s.id === sid);
          if (_m) _m.name = newName;
          metaEl.textContent = newName;
          uiModule.showToast('Renamed');
          sessionModule.loadSessions();
        } else {
          metaEl.textContent = origText;
        }
      };
      input.addEventListener('blur', commit);
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); }
        if (ev.key === 'Escape') { input.removeEventListener('blur', commit); metaEl.textContent = origText; }
      });
    });
  }

  // Custom preset modal handlers
  const closeCustomPreset = el('close-custom-preset');
  const cancelCustomPreset = el('cancel-custom-preset');
  const saveCustomPreset = el('save-custom-preset');

  if (closeCustomPreset) {
    closeCustomPreset.addEventListener('click', () => {
      el('custom-preset-modal').classList.add('hidden');
    });
  }

  if (cancelCustomPreset) {
    cancelCustomPreset.addEventListener('click', () => {
      el('custom-preset-modal').classList.add('hidden');
    });
  }

  if (saveCustomPreset) {
    saveCustomPreset.addEventListener('click', async () => {
      // Skip character save when Group tab is active — group.js handles it
      const activeTab = document.querySelector('.preset-tab.active');
      if (activeTab && activeTab.dataset.chartab === 'group') return;
      await presetsModule.saveCustomPreset(uiModule.showToast, uiModule.showError);
    });
  }

  // Settings dropdown removed — items are now inline in sidebar section

  


  // Close popups one by one with Escape key (topmost first)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      // If a confirm dialog is open, let it handle the Escape
      const confirmOverlay = document.getElementById('styled-confirm-overlay');
      if (confirmOverlay && !confirmOverlay.classList.contains('hidden')) return;

      // If editing a memory inline, cancel the edit instead of closing the modal
      const editingMemory = document.querySelector('.memory-item-editing');
      if (editingMemory) {
        if (window.memoryModule) window.memoryModule.renderMemoryList();
        return;
      }

      // Priority order: topmost overlay first. Close exactly one per press
      // so a window stacked on another (e.g. scoreboard over compare) only
      // dismisses the top one, not both.

      // Scoreboard sits on top of the compare window — close it first.
      const scoreboardOverlay = document.getElementById('scoreboard-overlay');
      if (scoreboardOverlay) {
        scoreboardOverlay.remove();
        return;
      }

      if (searchChatModule && searchChatModule.isOpen()) {
        searchChatModule.closeSearch();
        return;
      }

      // Compare model selector
      const cmpOverlay = document.getElementById('compare-model-overlay');
      if (cmpOverlay) {
        cmpOverlay.remove();
        return;
      }

      // Theme popup
      const themeModal = document.getElementById('theme-modal');
      if (themeModal && !themeModal.classList.contains('hidden')) {
        themeModule.closePopup();
        return;
      }

      // Calendar owns a few inner Escape layers (settings panel, event form,
      // then the calendar modal itself). Let calendar.js handle those instead
      // of falling through to unrelated page-level fallbacks like document
      // panel minimize.
      const calendarModal = document.getElementById('calendar-modal');
      if (calendarModal && !calendarModal.classList.contains('hidden') && getComputedStyle(calendarModal).display !== 'none') {
        return;
      }

      // Model picker popup — close before opening any modals
      const modelPickerMenu = document.getElementById('model-picker-menu');
      if (modelPickerMenu && modelPickerMenu.classList.contains('open')) {
        modelPickerMenu.classList.remove('open');
        return;
      }

      // Close one modal at a time (last in DOM = topmost)
      // Map modal id → sidebar list-item id to clear active state
      const modalItemMap = {
        'cookbook-modal': null,
        'rename-session-modal': null,
        'rename-ai-modal': null,
        'custom-preset-modal': null,
        'memory-modal': null,
      };

      // Dynamic modals (removed from DOM on close)
      const dynamicModals = ['library-modal', 'archive-modal', 'doclib-modal', 'tasks-modal', 'email-lib-modal'];
      for (const id of dynamicModals) {
        const m = document.getElementById(id);
        if (m) { dismissModal(m); return; }
      }

      for (const modalId of Object.keys(modalItemMap)) {
        const modal = el(modalId);
        if (modal && !modal.classList.contains('hidden')) {
          dismissModal(modal);
          return;
        }
      }

      // No modals/popups open — minimize the document panel if open.
      // Esc should tab the doc down to a dock chip (same as the chevron),
      // NOT fully close it — closePanel('down') registers the chip +
      // Modals.minimize so the doc is preserved and restorable.
      if (documentModule && documentModule.isPanelOpen()) {
        // If there's a text selection in the document editor, let Escape clear that first
        const docTextarea = document.getElementById('doc-editor-textarea');
        if (docTextarea && docTextarea.selectionStart !== docTextarea.selectionEnd) {
          return;
        }
        documentModule.closePanel('down');
        return;
      }
    }
  });

  // ── Shared modal dismiss helper ──
  const _modalSidebarMap = {
    'memory-modal': null,
    'theme-modal': null,
  };
  const _dynamicModalIds = ['library-modal', 'archive-modal', 'doclib-modal', 'tasks-modal'];
  function dismissModal(modal) {
    if (!modal || modal.classList.contains('hidden')) return;
    const content = modal.querySelector('.modal-content') || modal.querySelector('#theme-popup');
    if (content && !content.classList.contains('modal-closing')) {
      content.classList.remove('sheet-ready');
      content.style.transform = '';
      content.style.transition = '';
      content.classList.add('modal-closing');
      content.addEventListener('animationend', () => {
        if (_dynamicModalIds.includes(modal.id)) {
          modal.remove();
        } else {
          modal.classList.add('hidden');
          content.classList.remove('modal-closing');
        }
      }, { once: true });
      // Fallback in case animationend doesn't fire
      setTimeout(() => {
        if (modal.parentElement && !modal.classList.contains('hidden')) {
          if (_dynamicModalIds.includes(modal.id)) modal.remove();
          else { modal.classList.add('hidden'); content.classList.remove('modal-closing'); }
        }
      }, 250);
    } else {
      if (content) content.classList.remove('sheet-ready');
      if (_dynamicModalIds.includes(modal.id)) modal.remove();
      else modal.classList.add('hidden');
    }
  }

  // Click outside modal content → close modal
  document.addEventListener('click', (e) => {
    if (uiModule.isTouchInsideModal()) return; // suppress synthetic events from touch scrolling
    const modal = e.target.closest('.modal');
    if (!modal || modal.classList.contains('hidden')) return;
    if (e.target.closest('.modal-content')) return;
    dismissModal(modal);
  });

  // Mobile bottom-sheet swipe-to-dismiss is handled by ui.js (header-only)

  // ── Helper: start a fresh chat (deselect current, clear history, show welcome) ──
  function _startFreshChat() {
    try {
      const prevId = sessionModule && sessionModule.getCurrentSessionId ? sessionModule.getCurrentSessionId() : null;
      if (chatModule && chatModule.detachCurrentStream) chatModule.detachCurrentStream(prevId);
      else if (chatModule && chatModule.abortCurrentRequest) chatModule.abortCurrentRequest();
    } catch (e) {
      console.warn('fresh chat stream detach failed:', e);
    }
    if (sessionModule) sessionModule.setCurrentSessionId(null);
    const input = el('message');
    if (input) input.disabled = false;
    const box = el('chat-history');
    if (box) box.innerHTML = '';
    if (chatModule && chatModule.showWelcomeScreen) {
      chatModule.showWelcomeScreen();
    }
    // Close document panel if open
    if (documentModule && documentModule.closePanel) documentModule.closePanel();
    if (researchPanelModule && researchPanelModule.isOpen()) researchPanelModule.closePanel();
    // Reset research overflow dot (but don't touch research state — caller manages that)
    const _overflowRes = el('overflow-research-btn');
    if (_overflowRes) _overflowRes.classList.remove('active');
    if (typeof updatePlusDot === 'function') updatePlusDot();
    // Clear character/persona
    if (presetsModule && presetsModule.deactivateCharacter) presetsModule.deactivateCharacter();
  }

  /** Sync Research indicator button + overflow + tool sidebar active state. */
  function _syncResearchIndicator(active) {
    const btn = el('research-toggle-btn');
    const overflow = el('overflow-research-btn');
    const toolBtn = el('tool-research-btn');
    const chk = el('research-toggle');
    if (btn) {
      btn.style.display = active ? '' : 'none';
      btn.classList.toggle('active', active);
    }
    // Hide from overflow menu when showing in chatbox (avoid duplicate)
    if (overflow) {
      overflow.classList.toggle('active', active);
      overflow.style.display = active ? 'none' : '';
    }
    if (toolBtn) toolBtn.classList.toggle('active', active);
    if (chk) chk.checked = active;
    // Research suspends shell access for this turn. Restore the account's
    // ordinary composer preference when leaving Research.
    const bashChk = el('bash-toggle');
    const bashBtn = el('bash-toggle-btn');
    if (bashChk) {
      bashChk.checked = !active && loadToolPref('bash');
      bashBtn?.classList.toggle('active', bashChk.checked);
      bashBtn?.setAttribute('aria-pressed', String(bashChk.checked));
    }
    const s = loadToggleState(); s.research = active; saveToggleState(s);
    updatePlusDot();
    document.dispatchEvent(new CustomEvent('overflow-state-change'));
  }

  /** Sync Group Chat indicator button + overflow. */
  function _syncGroupIndicator(active) {
    const btn = el('group-toggle-btn');
    const overflow = el('overflow-group-btn');
    const chk = el('group-toggle');
    if (btn) {
      btn.style.display = active ? '' : 'none';
      btn.classList.toggle('active', active);
    }
    if (overflow) {
      overflow.classList.toggle('active', active);
      overflow.style.display = active ? 'none' : '';
    }
    if (chk) chk.checked = active;
    // Hide/show model picker
    const _mpw = el('model-picker-wrap');
    if (_mpw) _mpw.style.display = active ? 'none' : '';
    // Mutual exclusion: group disables research + web search
    if (active) {
      _syncResearchIndicator(false);
      const _webChk = el('web-toggle');
      if (_webChk && _webChk.checked) {
        _webChk.checked = false;
        saveToolPref('web', (loadToggleState().mode || 'chat'), false);
      }
    }
    const s = loadToggleState(); s.group = active; saveToggleState(s);
    updatePlusDot();
    document.dispatchEvent(new CustomEvent('overflow-state-change'));

    // Update welcome screen for research mode
    const ws = el('welcome-screen');
    const welcomeName = document.querySelector('.welcome-name');
    const welcomeSub = el('welcome-sub');
    const tipEl = el('welcome-tip');
    const _resIco = uiIcon("research",16,{"role":"inherit","className":"welcome-boat","style":"position:relative;top:0.5px;"});
    if (active) {
      if (welcomeName) {
        if (!welcomeName.dataset.researchOrigHtml) welcomeName.dataset.researchOrigHtml = welcomeName.innerHTML;
        welcomeName.innerHTML = _resIco + 'Deep Research';
      }
      if (welcomeSub) {
        if (!welcomeSub.dataset.researchOrigText) welcomeSub.dataset.researchOrigText = welcomeSub.textContent;
        welcomeSub.textContent = 'Deep multi-step research with source gathering and synthesis.';
      }
      if (tipEl) {
        if (!tipEl.dataset.researchOrigTip) tipEl.dataset.researchOrigTip = tipEl.textContent;
        tipEl.textContent = '';
        tipEl.style.display = 'none';
      }
      // Hide Nobody toggle during research mode
      const _incBtn = el('incognito-btn');
      if (_incBtn) { _incBtn.dataset.researchOrigDisplay = _incBtn.style.display; _incBtn.style.display = 'none'; }
      // Close document panel if open
      if (window.documentModule && window.documentModule.isPanelOpen()) {
        window.documentModule.closePanel();
      }
    } else {
      if (welcomeName && welcomeName.dataset.researchOrigHtml) {
        welcomeName.innerHTML = welcomeName.dataset.researchOrigHtml;
        delete welcomeName.dataset.researchOrigHtml;
      }
      if (welcomeSub && welcomeSub.dataset.researchOrigText) {
        welcomeSub.textContent = welcomeSub.dataset.researchOrigText;
        delete welcomeSub.dataset.researchOrigText;
      }
      if (tipEl && tipEl.dataset.researchOrigTip) {
        tipEl.textContent = tipEl.dataset.researchOrigTip;
        tipEl.style.opacity = '';
        tipEl.style.display = '';
        delete tipEl.dataset.researchOrigTip;
      }
      // Restore Nobody toggle
      const _incBtn2 = el('incognito-btn');
      if (_incBtn2 && _incBtn2.dataset.researchOrigDisplay !== undefined) {
        _incBtn2.style.display = _incBtn2.dataset.researchOrigDisplay;
        delete _incBtn2.dataset.researchOrigDisplay;
      }
    }
    if (ws) { ws.style.animation = 'none'; ws.offsetHeight; ws.style.animation = 'welcome-enter 0.3s ease-out both'; }
  }

  // ── Close compare if active (used by all tool/sidebar activations) ──
  // Returns true if compare was active (page will reload), caller should return early
  function _closeCompareIfActive() {
    if (compareModule && compareModule.isActive()) {
      compareModule.deactivate(true);
      return true;
    }
    return false;
  }

  // ── Tools section click handlers ──
  const toolCompareBtn = el('tool-compare-btn');
  if (toolCompareBtn) {
    toolCompareBtn.addEventListener('click', () => {
      if (!compareModule?.isActive()) {
        const resChk = el('research-toggle');
        if (resChk?.checked) _syncResearchIndicator(false);
        _startFreshChat();
      }
      void openCompare();
    });
  }

  const toolResearchBtn = el('tool-research-btn');
  if (toolResearchBtn) {
    toolResearchBtn.addEventListener('click', () => {
      researchPanelModule.toggle();
    });
  }

  // ── Cookbook modal toggle ──
  const toolCookbookBtn = el('tool-cookbook-btn');
  if (toolCookbookBtn) {
    toolCookbookBtn.addEventListener('click', async () => {
      if (!cookbookModule) return;
      // Try minimized→restore or open→minimize via the manager first
      const Modals = await import('./js/modalManager.js');
      if (!Modals.toggle('cookbook-modal')) {
        // Not registered yet → fresh open
        cookbookModule.open();
      }
    });
  }

  // Document library tool button
  const toolDoclibBtn = el('tool-doclib-btn');
  if (toolDoclibBtn) {
    toolDoclibBtn.addEventListener('click', () => {
      if (_closeCompareIfActive()) return;
      if (documentModule) {
        if (documentModule.isLibraryOpen()) {
          documentModule.closeLibrary();
        } else {
          documentModule.openLibrary();
        }
      }
    });
  }

  // Tasks tool button
  const toolTasksBtn = el('tool-tasks-btn');
  if (toolTasksBtn) {
  // Agents buttons (sidebar + rail)
  const agentsBtns = [el("rail-agents"), el("tool-agents-btn")].filter(Boolean);
  agentsBtns.forEach(btn => {
    btn.addEventListener("click", () => {
    });
  });
    toolTasksBtn.addEventListener('click', () => {
      if (tasksModule) {
        tasksModule.isTasksOpen() ? tasksModule.closeTasks() : tasksModule.openTasks();
      }
    });
  }

  // Calendar tool button
  const toolCalendarBtn = el('tool-calendar-btn');
  if (toolCalendarBtn) {
    toolCalendarBtn.addEventListener('click', async () => {
      if (!calendarModule) return;
      const Modals = await import('./js/modalManager.js');
      // toggle returns true when a registered modal was minimized/restored;
      // returns false when nothing is registered → open fresh.
      if (!Modals.toggle('calendar-modal')) {
        if (calendarModule.isCalendarOpen()) calendarModule.closeCalendar();
        else calendarModule.openCalendar();
      }
    });
  }

  // Notes tool button
  const toolNotesBtn = el('tool-notes-btn');
  if (toolNotesBtn) {
    toolNotesBtn.addEventListener('click', (event) => {
      event.preventDefault();
      history.pushState({}, '', appletPath('editor'));
      copalModule.open('notes');
    });
  }
  const toolCodeBtn = el('tool-code-btn');
  if (toolCodeBtn) toolCodeBtn.addEventListener('click', (event) => {
    event.preventDefault();
    history.pushState({}, '', appletPath('editor'));
    copalModule.open('notes');
  });
  const toolFilesBtn = el('tool-files-btn');
  if (toolFilesBtn) {
    const syncFilesTool = () => {
      const active = foregroundToolWindow()?.matches('.copal-notes-window[data-editor-active-tab="files"]') === true;
      toolFilesBtn.classList.toggle('active', active);
      if (active) toolFilesBtn.setAttribute('aria-current', 'page');
      else toolFilesBtn.removeAttribute('aria-current');
    };
    for (const event of ['editor-active-tab-changed', 'odysseus:modal-opened', 'odysseus:modal-closed',
      'odysseus:modal-minimized', 'odysseus:modal-restored']) window.addEventListener(event, syncFilesTool);
    const syncAfterActivation = () => queueMicrotask(syncFilesTool);
    document.addEventListener('focusin', syncAfterActivation, true);
    document.addEventListener('pointerdown', syncAfterActivation, true);
    syncFilesTool();
  }
  if (toolFilesBtn) toolFilesBtn.addEventListener('click', (event) => {
    event.preventDefault();
    history.pushState({}, '', appletPath('files'));
    filesModule.open();
  });
  // Refresh notes due-reminder badge on load and every 5 minutes
  if (notesModule && notesModule.refreshDueBadge) {
    notesModule.refreshDueBadge();
    setInterval(() => notesModule.refreshDueBadge(), 5 * 60 * 1000);
  }

  // URL-based panel routing — bookmark /calendar, /notes, /cookbook etc
  // and the matching tool opens automatically on page load. Resolved
  // through the shared applet registry below.
  // Current width of the always-visible icon rail. The rail is resizable
  // and hides on narrow viewports, so read it live each call rather than
  // baking 48px in. Returns 0 when the rail isn't rendered.
  const _iconRailWidth = () => {
    const r = document.getElementById('icon-rail');
    if (!r) return 0;
    const cs = window.getComputedStyle(r);
    if (cs.display === 'none' || cs.visibility === 'hidden') return 0;
    return Math.round(r.getBoundingClientRect().width);
  };
  // Collapse the wide sidebar so the icon rail (48px mini sidebar) shows
  // in its place. The two are mutually exclusive — sidebar-layout.js:57
  // only displays the rail when `.sidebar.hidden` is set. Used by /email
  // and /notes route openers so those fullscreen views keep the rail
  // visible as the user's navigation strip. Records the prior state on
  // body so a paired close-handler can restore it without overriding a
  // manual toggle the user did in between.
  const _collapseSidebarToRail = () => {
    const sb = document.getElementById('sidebar');
    const rail = document.getElementById('icon-rail');
    if (!sb || !rail) return;
    const wasVisible = !sb.classList.contains('hidden');
    if (wasVisible) {
      document.body.dataset.routeCollapsedSidebar = '1';
    }
    sb.classList.add('hidden');
    rail.classList.remove('rail-hidden');
    // syncRailSide() flips iconRail.style.display based on the classes
    // we just set. Exposed by sidebar-layout.js on window.
    try { window.syncRailSide && window.syncRailSide(); } catch (_) {}
  };
  // Paired restore: if the route opener collapsed the sidebar, re-expand
  // it when the fullscreen view closes. Only restores if the user didn't
  // manually toggle in between (we clear the marker on manual hamburger
  // clicks via a MutationObserver on `.sidebar.hidden`).
  const _restoreSidebarIfRouteCollapsed = () => {
    if (document.body.dataset.routeCollapsedSidebar !== '1') return;
    delete document.body.dataset.routeCollapsedSidebar;
    const sb = document.getElementById('sidebar');
    if (!sb) return;
    sb.classList.remove('hidden');
    try { window.syncRailSide && window.syncRailSide(); } catch (_) {}
  };
  // Expose so closeEmailLibrary / notes close can call this without
  // needing to import app.js directly.
  window._restoreSidebarIfRouteCollapsed = _restoreSidebarIfRouteCollapsed;
  // Clear the marker the moment the sidebar becomes visible again (user
  // hamburger click, or our own _restoreSidebarIfRouteCollapsed call —
  // both endpoints are the same observable state change).
  {
    const sb = document.getElementById('sidebar');
    if (sb && typeof MutationObserver !== 'undefined') {
      new MutationObserver(() => {
        if (!sb.classList.contains('hidden')) {
          delete document.body.dataset.routeCollapsedSidebar;
        }
      }).observe(sb, { attributes: true, attributeFilter: ['class'] });
    }
  }
  // One browser-target registry (appletRoutes.js) shared by sidebar links,
  // rich app links, initial loading and Back/Forward. Direct literal paths
  // (Files, Editor, Graph, TreeHouse, timeline/todo, calendar, settings) are
  // canonical; /copal/* and Notes/Code/Bases, Mind/Galaxy stay as aliases.
  const _targetOpen = {
    editor: (resolved) => copalModule.openResolvedRoute(resolved),
    files: () => filesModule.open(),
    browser: () => browserAppletModule.open(),
    calendar: () => calendarModule && calendarModule.openCalendar(),
    settings: (resolved) => {
      settingsModule.open(resolved.panel || undefined);
    },
    email: () => {
      // Collapse the wide sidebar to the icon rail so the user keeps
      // navigation visible alongside the fullscreen email view.
      _collapseSidebarToRail();
      // Spawn a fresh chat first so a reply (or any AI work the user
      // chains off the email) lives in its own session instead of grafting
      // onto whatever was last open. The rail button has the full
      // default-chat / fallback-model resolution logic baked in, so just
      // delegate to it.
      try { document.getElementById('rail-new-session')?.click(); } catch (_) {}
      // Use the same inbox action as the Copal row before snapping the window.
      document.getElementById('email-section-title')?.click();
      // The modal is built synchronously inside openEmailLibrary, so a
      // single frame later it's in the DOM and ready to be flagged.
      // Fullscreen leaves the icon-rail visible on the left so navigation
      // stays one click away (per #93).
      const _goFullscreen = () => {
        const modal = document.getElementById('email-lib-modal');
        if (!modal) return false;
        modal.classList.add('email-lib-fullscreen');
        return true;
      };
      _goFullscreen();
      requestAnimationFrame(_goFullscreen);
      setTimeout(_goFullscreen, 50);
      setTimeout(_goFullscreen, 200);
    },
    memory:   () => document.getElementById('tool-memory-btn')?.click(),
    tasks:    () => document.getElementById('tool-tasks-btn')?.click(),
    library:  () => sessionModule && sessionModule.openLibrary && sessionModule.openLibrary(),
    cookbook: () => document.getElementById('tool-cookbook-btn')?.click(),
    usage:    () => window.__openStatsUsage?.(),
  };
  const _openResolvedTarget = (resolved) => {
    if (!resolved) return false;
    // Normalize legacy /copal/* and alias addresses onto the canonical
    // direct path without adding a history entry.
    const current = window.location.pathname + window.location.search;
    if (resolved.canonicalPath && resolved.canonicalPath !== current) {
      history.replaceState({}, '', resolved.canonicalPath);
    }
    const open = _targetOpen[resolved.target];
    if (open) open(resolved);
    return true;
  };
  const _resolved = resolveAppletLocation(window.location.pathname, window.location.search);
  const _opener = _resolved ? () => _openResolvedTarget(_resolved) : null;
  // Defer the opener — at this point in init, the modules whose handlers
  // we trigger (#rail-new-session click handler, the email-section header
  // click handler in emailInbox, sessionModule's loaded session list) are
  // still being wired up further down in this same function. Stash the
  // opener so it runs from sessionModule.loadSessions().finally() below.
  if (_opener) window._odysseusRouteOpener = _opener;

  // Copal owns Back/Forward within its Editor-family routes and draft state.
  window.addEventListener('popstate', () => {
    const resolved = resolveAppletLocation(window.location.pathname, window.location.search);
    if (resolved && resolved.target !== 'editor') _openResolvedTarget(resolved);
  });

  // Manage Chats — opens Full Library modal (decoupled from Chats accordion toggle)
  const chatsLibraryBtn = el('chats-library-btn');
  if (chatsLibraryBtn) {
    chatsLibraryBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (sessionModule) sessionModule.openLibrary('chats');
    });
  }

  const toolArchiveBtn = el('tool-archive-btn');
  if (toolArchiveBtn) {
    toolArchiveBtn.addEventListener('click', () => {
      if (sessionModule) sessionModule.openLibrary('archive');
    });
  }

  const toolThemeBtn = el('tool-theme-btn');
  if (toolThemeBtn) {
    // Theme lives in Settings -> Appearance (S13 removed the sidebar entry).
    toolThemeBtn.addEventListener('click', () => {
      if (settingsModule && settingsModule.open) settingsModule.open('appearance');
    });
  }

  // Sidebar toggle
  const toggleSidebarOption = el('toggle-sidebar-option');
  if (toggleSidebarOption) {
    toggleSidebarOption.addEventListener('click', () => {
      const sidebar = el('sidebar');
      sidebar.classList.toggle('hidden');
    });
  }

  // Sidebar user bar — settings, admin, profile
  const userBarSettings = el('user-bar-settings');
  const userBarProfile = el('user-bar-profile');
  const userBarAdmin = el('user-bar-admin');

  if (userBarSettings) {
    userBarSettings.addEventListener('click', () => settingsModule.open());
  }
  if (userBarProfile) {
    // Clicking the user (avatar + name) jumps straight to the Account tab
    // instead of landing on whatever was last selected.
    userBarProfile.addEventListener('click', () => settingsModule.open('account'));
  }
  if (userBarAdmin) {
    userBarAdmin.addEventListener('click', () => adminModule.open());
  }

  const privilegeHidden = new WeakMap();
  const agentAccess = mountAdminAgentAccess();
  let privilegeVersion = 0;
  function applyAccountPrivileges(privileges) {
    window._userPrivileges = privileges;
    setAgentComposerAccess(privileges.can_use_agent === true);
    function showIfAllowed(control, allowed) {
      if (!control) return;
      if (!allowed) {
        if (!privilegeHidden.has(control)) privilegeHidden.set(control, control.style.display);
        control.style.display = 'none';
      } else if (privilegeHidden.has(control)) {
        control.style.display = privilegeHidden.get(control);
        privilegeHidden.delete(control);
      }
    }
    for (const [privilege, controls] of [
      ['can_use_bash', [el('bash-toggle')?.closest('.chat-input-toggle'), el('bash-toggle-btn')]],
      ['can_use_documents', [el('overflow-doc-btn'), el('doc-indicator-btn')]],
      ['can_use_research', [el('research-toggle-btn'), el('overflow-research-btn')]],
    ]) {
      for (const control of controls) showIfAllowed(control, privileges[privilege] === true);
    }
  }
  document.addEventListener('openclank:account-privileges-changed', event => {
    const { accountId, privileges } = event.detail || {};
    const current = document.body?.dataset?.accountId || window.currentAccountId;
    if (!accountId || (current && current !== accountId) || !privileges) return;
    privilegeVersion++;
    agentAccess.updatePrivileges(accountId, privileges, event.detail.adminAgentAccess);
    applyAccountPrivileges(privileges);
    window.sessionModule?.updateModelPicker?.();
    document.dispatchEvent(new CustomEvent('open-clank:providers-updated', { detail: { source: 'account-access' } }));
  });

  // Fetch auth status — populate user bar and show admin button if admin
  let authVersion = 0;
  function refreshUserBar() {
    const version = ++authVersion, permissionVersion = privilegeVersion;
    agentAccess.clear();
    fetch(`${API_BASE}/api/auth/status`, { credentials: 'same-origin', cache: 'no-store' })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        const account = document.body.dataset.accountId;
        if (!d || version !== authVersion || (account && d.account_id !== account)) return;
        window._isAdmin = !!d.is_admin;
        if (userBarAdmin) userBarAdmin.style.display = d.is_admin ? '' : 'none';
        const userBarName = el('user-bar-name');
        const userBarAvatar = el('user-bar-avatar');
        if (userBarName && d.username) {
          let displayName = d.username;
          // Mask email addresses
          if (displayName.includes('@')) {
            const [local, domain] = displayName.split('@');
            const ext = domain.includes('.') ? domain.slice(domain.lastIndexOf('.')) : '';
            displayName = local.charAt(0) + '•••@••••' + ext;
          }
          userBarName.textContent = displayName;
          if (userBarAvatar) userBarAvatar.textContent = d.username.charAt(0).toUpperCase();
        }
        if (d.privileges && permissionVersion === privilegeVersion) {
          agentAccess.show(d);
          applyAccountPrivileges(d.privileges);
        }
      })
      .catch(() => {});
  }
  document.addEventListener('openclank:auth-context-changed', refreshUserBar);
  refreshUserBar();

  // Session sort dropdown
  const sortBtn = el('session-sort-btn');
  const sortDropdown = el('session-sort-dropdown');
  if (sortBtn && sortDropdown) {
    sortBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      sortDropdown.style.display = sortDropdown.style.display === 'block' ? 'none' : 'block';
    });
    document.addEventListener('click', () => { sortDropdown.style.display = 'none'; });
    sortDropdown.addEventListener('click', (e) => e.stopPropagation());

    // Sort mode options (newest, oldest, last active) — toggleable
    sortDropdown.querySelectorAll('.sort-option').forEach(opt => {
      opt.addEventListener('click', () => {
        const mode = opt.dataset.sort;
        const current = sessionModule.getSortMode();
        // Toggle: clicking the active sort reverts to manual
        if (current === mode) {
          sessionModule.setSortMode(null);
          sortDropdown.style.display = 'none';
          uiModule.showToast('Manual order');
        } else {
          sessionModule.setSortMode(mode);
          sortDropdown.style.display = 'none';
          uiModule.showToast(`Sorted: ${opt.textContent.trim().toLowerCase()}`);
        }
        _syncSortChecks();
      });
    });

    // Sync checkmarks on sort options
    function _syncSortChecks() {
      const current = sessionModule.getSortMode();
      sortDropdown.querySelectorAll('.sort-option').forEach(o => {
        const check = o.querySelector('.sort-check') || document.createElement('span');
        check.className = 'sort-check';
        check.style.cssText = 'float:right;font-size:20px;line-height:1;position:relative;top:1px;color:var(--accent, var(--red));opacity:' + (o.dataset.sort === current ? '1' : '0');
        check.textContent = '\u2022';
        if (!o.querySelector('.sort-check')) o.appendChild(check);
      });
      // Highlight filter icon when a sort is active
      if (sortBtn) sortBtn.classList.toggle('active', !!current);
    }
    // Sync on dropdown open + initial load
    sortBtn.addEventListener('click', _syncSortChecks);
    _syncSortChecks();

    // AI auto-sort — spinner on the sort button itself. Used by both
    // the main "★ Tidy" button (AI) and the sub-row "Tidy" button
    // (no AI, Phase 1 cleanup only) via the skipLlm flag.
    async function _runTidy(skipLlm) {
      const btnIcon = sortBtn.querySelector('.sort-icon');
      if (btnIcon) btnIcon.style.display = 'none';
      const wp = spinnerModule.create('', 'clean', 'whirlpool');
      const wpEl = wp.createElement();
      wpEl.style.cssText = 'width:13px;height:13px;display:inline-block;vertical-align:middle;margin-top:-5px;';
      sortBtn.appendChild(wpEl);
      wp.start();
      sortDropdown.style.display = 'none';
      try {
        const url = `${API_BASE}/api/sessions/auto-sort${skipLlm ? '?skip_llm=true' : ''}`;
        const res = await fetch(url, { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Auto-sort failed');
        if (data.status === 'ok') {
          sessionModule.setSortMode(null); // clear sort — tidy creates manual folder order
          _syncSortChecks();
          if (skipLlm) {
            // No-AI path: just report what got cleaned. No "unfiled
            // remaining" prompt because we never tried to file anything.
            const cleaned = (data.deleted_empty || 0) + (data.deleted_throwaway || 0);
            uiModule.showToast(cleaned ? `Cleaned ${cleaned} empty/throwaway chat${cleaned === 1 ? '' : 's'}` : 'Already clean');
          } else {
            // Tidy now works in batches (15 most-recent unfiled per click)
            // so the user gets fast feedback and a manageable LLM call
            // even with hundreds of chats. Tell them what's left.
            const remaining = data.unfiled_remaining || 0;
            let msg;
            if (data.updated > 0) {
              msg = `Sorted ${data.updated} into ${data.folders.length} folder${data.folders.length === 1 ? '' : 's'}`;
              if (remaining > 0) msg += ` — ${remaining} unfiled left, hit Group again`;
            } else if (remaining > 0) {
              msg = `${remaining} unfiled chats — hit Group again`;
            } else {
              msg = 'All sorted';
            }
            uiModule.showToast(msg);
          }
          if (sessionModule) await sessionModule.loadSessions();
        } else {
          uiModule.showToast(data.reason || 'Nothing to sort');
        }
      } catch (e) {
        uiModule.showError('Auto-sort: ' + e.message);
      } finally {
        wp.destroy();
        if (wpEl.parentNode) wpEl.parentNode.removeChild(wpEl);
        if (btnIcon) btnIcon.style.display = '';
      }
    }

    const autoSortBtn = el('auto-sort-sessions-btn');
    if (autoSortBtn) autoSortBtn.addEventListener('click', () => _runTidy(false));
  }

  // Model sort dropdown
  const modelSortBtn = el('model-sort-btn');
  const modelSortDropdown = el('model-sort-dropdown');
  if (modelSortBtn && modelSortDropdown) {
    modelSortBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      modelSortDropdown.style.display = modelSortDropdown.style.display === 'block' ? 'none' : 'block';
    });
    document.addEventListener('click', () => { modelSortDropdown.style.display = 'none'; });
    modelSortDropdown.addEventListener('click', (e) => e.stopPropagation());
    modelSortDropdown.querySelectorAll('.sort-option').forEach(opt => {
      opt.addEventListener('click', () => {
        const mode = opt.dataset.sort;
        Storage.set('openclank-model-sort', mode);
        if (modelsModule) modelsModule.refreshModels();
        modelSortDropdown.style.display = 'none';
        uiModule.showToast('Models sorted: ' + opt.textContent.trim().toLowerCase());
      });
    });
  }



  // Feature visibility — hide admin-disabled features
  // Use prefetched data from login page if available
  const _prefetchedFeatures = sessionStorage.getItem('ody-prefetch-features');
  sessionStorage.removeItem('ody-prefetch-features');
  window._initFeaturesReady = (_prefetchedFeatures
    ? Promise.resolve(JSON.parse(_prefetchedFeatures))
    : fetch(`${API_BASE}/api/auth/features`, { credentials: 'same-origin' }).then(r => r.json())
  ).then(features => {
      const map = {
        web_search:      ['web-toggle-btn'],
        deep_research:   ['research-toggle-btn', 'tool-research-btn', 'overflow-research-btn', 'rail-research'],
        document_editor: ['overflow-doc-btn', 'rail-documents'],
      };
      Object.entries(map).forEach(([key, ids]) => {
        if (features[key] === false) {
          ids.forEach(id => { const e = el(id); if (e) e.style.display = 'none'; });
        }
      });
      // Re-apply the user's Appearance UI-vis preferences after the
      // features fetch finishes hiding things — otherwise an admin-
      // disabled feature leaves the sidebar entry hidden even when the
      // user's "Show in sidebar" toggle is on. The user has to toggle
      // off then on to trigger applyUIVis a second time, which is the
      // bug they report as "deep research only shows after I toggle".
      try { if (window.applyUIVis && window.loadUIVis) window.applyUIVis(window.loadUIVis()); } catch (_) {}
    })
    .catch(() => {});

  // Hide Gallery when image generation is disabled in settings
  const _prefetchedSettings = sessionStorage.getItem('ody-prefetch-settings');
  sessionStorage.removeItem('ody-prefetch-settings');
  window._initSettingsReady = (_prefetchedSettings
    ? Promise.resolve(JSON.parse(_prefetchedSettings))
    : fetch(`${API_BASE}/api/auth/settings`, { credentials: 'same-origin' }).then(r => r.json())
  ).then(settings => {
      // NOTE: image_gen_enabled only governs *generating* images in chat — the
      // tool is blocked server-side (chat_routes / agent_loop). The Gallery
      // holds uploads and past images too, so it stays visible regardless;
      // use the `gallery` feature flag to hide the Gallery entirely.
      // Hide TTS overflow button when TTS is disabled or no provider configured
      const ttsOff = settings.tts_enabled === false || !settings.tts_provider || settings.tts_provider === 'disabled';
      const overflowTts = el('overflow-tts-btn');
      if (overflowTts) {
        overflowTts.style.display = ttsOff ? 'none' : '';
      }
    })
    .catch(() => {});

  // (Logout handler moved to sidebar user bar above)

  // Rename AI modal
  const renameAiOption = el('rename-ai-option');
  const renameAiModal = el('rename-ai-modal');
  const closeRenameAi = el('close-rename-ai');
  const cancelRenameAi = el('cancel-rename-ai');
  const saveAiName = el('save-ai-name');
  const aiNameInput = el('ai-name-input');
  
  if (renameAiOption) {
    renameAiOption.addEventListener('click', () => {
      const currentName = aiNameInput.value;
      renameAiModal.classList.remove('hidden');
    });
  }
  
  if (closeRenameAi) {
    closeRenameAi.addEventListener('click', () => {
      renameAiModal.classList.add('hidden');
    });
  }
  
  if (cancelRenameAi) {
    cancelRenameAi.addEventListener('click', () => {
      renameAiModal.classList.add('hidden');
    });
  }
  
  if (saveAiName) {
    saveAiName.addEventListener('click', async () => {
      const newName = aiNameInput.value.trim();
      
      if (!newName) {
        uiModule.showError('Please enter a name for the AI');
        return;
      }
      
      try {
        const response = await fetch(`${API_BASE}/api/ai/name`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({ name: newName })
        });
        
        const result = await response.json();
        if (result.success) {
          uiModule.showToast(`AI renamed to ${newName}`);
          renameAiModal.classList.add('hidden');
          aiNameInput.value = '';
        }
      } catch (e) {
        uiModule.showError('Failed to rename AI: ' + e.message);
      }
    });
  }

  // Memory management
  const memoryModal = el('memory-modal');
  const closeMemoryBtn = el('close-memory-modal');

  // Theme popup close button
  const closeThemeBtn = el('close-theme-popup');
  if (closeThemeBtn && themeModule) {
    closeThemeBtn.addEventListener('click', () => {
      themeModule.closePopup();
    });
  }

  // Rename session modal
  const renameSessionModal = el('rename-session-modal');
  const closeRenameSession = el('close-rename-session');
  const cancelRenameSession = el('cancel-rename-session');
  const saveSessionName = el('save-session-name');
  const sessionNameInput = el('session-name-input');
  
  // Close handlers for rename session modal
  if (closeRenameSession) {
    closeRenameSession.addEventListener('click', () => {
      renameSessionModal.classList.add('hidden');
    });
  }
  
  if (cancelRenameSession) {
    cancelRenameSession.addEventListener('click', () => {
      renameSessionModal.classList.add('hidden');
    });
  }
  
  if (saveSessionName) {
    saveSessionName.addEventListener('click', async () => {
      const newName = sessionNameInput.value.trim();
      
      if (!newName) {
        uiModule.showError('Please enter a name for the session');
        return;
      }
      
      try {
        const response = await fetch(`${API_BASE}/api/session/${sessionModule.getCurrentSessionId()}`, {
          method: 'PATCH',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({ name: newName })
        });
        
        const result = await response.json();
        if (response.ok) {
          uiModule.showToast(`Session renamed to ${newName}`);
          renameSessionModal.classList.add('hidden');
          sessionNameInput.value = '';
          // Update the current session name in the UI
          const meta = sessionModule.getSessions().find(s => s.id === sessionModule.getCurrentSessionId());
          if (meta) {
            meta.name = newName;
            const ver = window._appVersion ? ` v${window._appVersion}` : '';
            el('current-meta').textContent = `Session: ${meta.name}${meta.model ? ' ' + meta.model.split('/').pop() : ''}${meta.rag ? ' [RAG]' : ''}${ver}`;
          }
          // Refresh the sessions list
        await sessionModule.loadSessions();
        } else {
          throw new Error(result.detail || 'Failed to rename session');
        }
      } catch (e) {
        uiModule.showError('Failed to rename session: ' + e.message);
      }
    });
  }
  
  if (closeMemoryBtn) {
    closeMemoryBtn.addEventListener('click', () => {
      dismissModal(memoryModal);
    });
  }

  // Sidebar Memory button
  const toolMemoryBtn = el('tool-memory-btn');
  if (toolMemoryBtn && memoryModal) {
    toolMemoryBtn.addEventListener('click', () => {
      if (toolMemoryBtn.dataset.preferencesOnly === 'true') {
        settingsModule.open('memery');
        return;
      }
      memoryModal.classList.remove('hidden');
      if (memoryModule && memoryModule.loadMemories) memoryModule.loadMemories();
    });
  }

  const addMemBtn = el('add-memory-btn');
  if (addMemBtn) {
    addMemBtn.addEventListener('click', memoryModule.addNewMemory);
  }
  
  const memorySearchInput = el('memory-search');
  if (memorySearchInput) {
    memorySearchInput.addEventListener('input', () => {
      memoryModule.renderMemoryList();
      memoryModule.updateMemoryCount();
    });
  }
  
  const newMemoryInput = el('new-memory-input');
  if (newMemoryInput) {
    newMemoryInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        memoryModule.addNewMemory();
      }
    });
  }

// Voice recording is handled by the dual-purpose send/mic button (see below)

  // ── Toggle persistence — delegates to Storage module ──
  function loadToggleState() {
    return Storage.loadToggleState();
  }
  function saveToggleState(state) {
    Storage.saveToggleState(state);
  }

  // Agent tool toggles retain their historical `_agent` storage keys so
  // existing preferences survive removal of the old Chat-mode UX.
  const MODE_TOOLS = [
    { btnId: 'web-toggle-btn',  checkboxId: 'web-toggle',  stateKey: 'web' },
    { btnId: 'bash-toggle-btn', checkboxId: 'bash-toggle', stateKey: 'bash' },
  ];

  function _modeKey(stateKey, mode) { return `${stateKey}_${mode}`; }

  function loadToolPref(stateKey) {
    const state = loadToggleState();
    const key = _modeKey(stateKey, 'agent');
    if (Object.prototype.hasOwnProperty.call(state, key)) return !!state[key];
    return true;
  }

  function saveToolPref(stateKey, _legacyMode, value) {
    const state = loadToggleState();
    state[_modeKey(stateKey, 'agent')] = value;
    saveToggleState(state);
  }

  const TOOL_TOGGLE_TOAST_LABELS = {
    web: 'Web search',
    bash: 'Shell',
  };

  function showToolToggleToast(stateKey, active) {
    const label = TOOL_TOGGLE_TOAST_LABELS[stateKey];
    if (!label || !uiModule?.showToast) return;
    uiModule.showToast(`${label} ${active ? 'on' : 'off'}`, 1800);
  }

  function syncPlanToggle(active) {
    const btn = el('plan-toggle-btn');
    const chk = el('plan-toggle');
    const status = el('plan-mode-status');
    const statusToggle = el('plan-mode-status-toggle');
    if (chk) chk.checked = !!active;
    document.body.classList.toggle('plan-mode-active', !!active);
    if (status) status.hidden = !active;
    if (statusToggle) {
      statusToggle.setAttribute('aria-pressed', String(!!active));
      statusToggle.setAttribute('aria-label', active ? 'Turn off plan mode' : 'Turn on plan mode');
    }
    if (btn) {
      btn.classList.toggle('active', !!active);
      btn.setAttribute('aria-pressed', String(!!active));
      btn.title = active
        ? 'Plan mode on - next message proposes a plan only'
        : 'Plan mode';
    }
  }

  const CHAT_MODES = ['chat', 'plan', 'agent'];

  // Unsaved drafts and private chats keep their mode in this tab only.
  const transientModes = new Map();
  function modeScope(sid) {
    const owner = document.body.dataset.accountId || window.currentAccountId || '';
    return JSON.stringify([owner, sid || sessionModule.getSessionNavigationToken()]);
  }

  function getChatMode(sid = sessionModule.getCurrentSessionId()) {
    const scope = modeScope(sid);
    const saved = transientModes.get(scope) || (sid && Storage.get('openclank:chat-mode:' + scope));
    if (CHAT_MODES.includes(saved)) return saved;
    const legacy = loadToggleState().chat_mode;
    if (legacy === 'plan' && sid && sid === legacyPlanChat) return 'plan';
    return legacy === 'chat' ? 'chat' : 'agent';
  }

  const legacyPlanChat = Storage.get('lastSessionId');
  function restoreLegacyPlan() {
    const st = loadToggleState();
    if (st.chat_mode !== 'plan' || !legacyPlanChat || !(document.body.dataset.accountId || window.currentAccountId)) return;
    const key = 'openclank:chat-mode:' + modeScope(legacyPlanChat);
    if (!Storage.get(key)) Storage.set(key, 'plan');
    delete st.chat_mode;
    delete st.plan_mode;
    saveToggleState(st);
  }

  function setChatMode(mode, options = {}) {
    const normalized = CHAT_MODES.includes(mode) ? mode : 'agent';
    const sid = sessionModule.getCurrentSessionId();
    const scope = modeScope(sid);
    if (sid && !sessionModule.isCurrentSessionIncognito()) Storage.set('openclank:chat-mode:' + scope, normalized);
    else transientModes.set(scope, normalized);
    renderChatMode(normalized, options);
  }

  function renderChatMode(normalized = getChatMode(), options = {}) {
    if (typeof window.__odysseusInteractionModeSync === 'function') {
      window.__odysseusInteractionModeSync(normalized);
    }
    syncPlanToggle(normalized === 'plan');
    // Shell is structurally absent in the read-only modes; reflect that on
    // the toggle without touching the stored preference.
    const bashBtn = el('bash-toggle-btn');
    if (bashBtn) {
      const readOnly = normalized !== 'agent';
      bashBtn.classList.toggle('mode-disabled', readOnly);
      bashBtn.title = readOnly ? 'Shell is unavailable in Chat/Plan mode' : 'Shell Access';
    }
    if (normalized !== 'agent') {
      const resChk = el('research-toggle');
      if (resChk && resChk.checked) _syncResearchIndicator(false);
    }
    document.dispatchEvent(new CustomEvent('openclank:interaction-mode-changed', {
      detail: { sessionId: sessionModule.getCurrentSessionId(), mode: normalized },
    }));
    if (!options.silent && uiModule?.showToast) {
      const labels = {
        chat: 'Chat mode — read-only tools',
        plan: 'Plan mode on',
        agent: 'Agent mode — full tools',
      };
      uiModule.showToast(labels[normalized], 1600);
    }
  }

  function setPlanMode(active, options = {}) {
    if (active) setChatMode('plan', options);
    else if (getChatMode() === 'plan') setChatMode('agent', options);
  }

  // Plan Execute / external callers flip modes through these globals.
  window.__odysseusGetChatMode = getChatMode;
  window.__odysseusSetPlanMode = (active) => setPlanMode(active, { silent: true });
  window.__odysseusSetChatMode = (mode) => setChatMode(mode, { silent: true });

  function applyModeToToggles(mode) {
    MODE_TOOLS.forEach(({ btnId, checkboxId, stateKey }) => {
      const btn = el(btnId);
      if (!btn) return;
      btn.style.display = '';
      const on = loadToolPref(stateKey);
      btn.classList.toggle('active', on);
      if (checkboxId) { const chk = el(checkboxId); if (chk) chk.checked = on; }
    });
  }

  // Tool toggles keep their historical `_agent` storage keys regardless of
  // the composer chat/plan/agent mode; the mode itself is applied above.
  applyModeToToggles('agent');
  try { workspaceModule.applyMode('agent'); } catch (_) {}

  // ── Tool splash explainer messages (shown first 2 times per tool) ──
  const SPLASH_COUNT_KEY = 'openclank-tool-splash-counts';
  const SPLASH_MAX = 2;
  const _toolSplashes = {
    web: { role: 'Web Search', text: 'Searches the web for relevant information to include in the response. Results are fetched and summarized before the AI answers.' },
    bash: { role: 'Shell Access', text: 'Gives the AI access to a sandboxed shell for running commands, installing packages, and executing scripts. Use with caution.' },
    builder: { role: 'Tool Builder', text: 'Create custom mini-apps and tools the AI can use. Describe what you need and the AI will build a tool you can reuse across conversations.' },
    research: { role: 'Deep Research', text: 'Multi-round web search with source analysis. Takes longer but produces comprehensive, well-sourced answers. Your next message will trigger a deep research cycle.' },
  };
  function _showToolSplash(key) {
    const splash = _toolSplashes[key];
    if (!splash) return;
    // Only show the first SPLASH_MAX times per tool
    const counts = Storage.getJSON(SPLASH_COUNT_KEY, {});
    const seen = counts[key] || 0;
    if (seen >= SPLASH_MAX) return;
    counts[key] = seen + 1;
    Storage.setJSON(SPLASH_COUNT_KEY, counts);
    // Hide welcome screen so splash is visible
    if (chatModule && chatModule.hideWelcomeScreen) {
      chatModule.hideWelcomeScreen();
    }
    const chatBox = document.getElementById('chat-history');
    if (!chatBox) return;
    const div = document.createElement('div');
    div.className = 'msg msg-ai tool-splash';
    div.innerHTML = '<div class="role">' + splash.role + '</div><div class="body" style="opacity:0.7;font-size:0.92em">' + splash.text + '</div>';
    chatBox.appendChild(div);
    if (uiModule) uiModule.scrollHistory();
  }

  // ── Checkbox-backed Agent tool toggles ──
  function setupToggle(btnId, checkboxId, stateKey) {
    const btn = el(btnId);
    if (!btn) return;
    const saved = loadToolPref(stateKey);
    const chk = el(checkboxId);
    if (chk) chk.checked = saved;
    btn.classList.toggle('active', saved);
    btn.setAttribute('aria-pressed', String(saved));
    btn.addEventListener('click', () => {
      const chk = el(checkboxId);
      chk.checked = !chk.checked;
      btn.classList.toggle('active', chk.checked);
      btn.setAttribute('aria-pressed', String(chk.checked));
      saveToolPref(stateKey, 'agent', chk.checked);
      showToolToggleToast(stateKey, chk.checked);
      if (chk.checked) _showToolSplash(stateKey);
      // Web search and Research are mutually exclusive — Research takes priority
      if (stateKey === 'web' && chk.checked) {
        const resChk = el('research-toggle');
        if (resChk && resChk.checked) {
          _syncResearchIndicator(false);
        }
      }
    });
  }
  setupToggle('web-toggle-btn', 'web-toggle', 'web');
  setupToggle('bash-toggle-btn', 'bash-toggle', 'bash');

  // Composer shows Chat or Agent; /plan selects Agent's read-only planning policy.
  initInteractionModeControl({
    getMode: getChatMode,
    setMode: (mode) => setChatMode(mode),
  });
  const refreshMode = () => {
    restoreLegacyPlan();
    renderChatMode(getChatMode(), { silent: true });
  };
  document.addEventListener('odysseus:session-selected', refreshMode);
  document.addEventListener('openclank:chat-status-scope', refreshMode);
  document.addEventListener('openclank:auth-context-changed', refreshMode);
  refreshMode();
  initCustomContextMenu();
  // Shared command launchers and one shortcut router; applets mount local menus.
  initWorkbenchMenu({
    editor:() => copalModule.open('notes'),
    files:() => filesModule.open(),
    settings:() => settingsModule.open(),
    appearance:() => settingsModule.open('appearance'),
    chatSearch:() => searchChatModule.openSearch('@ '),
    help:(captured) => openHelp({ surface:captured.modal?.classList.contains('copal-notes-window') ? 'editor' : captured.modal?.classList.contains('files-window') ? 'files' : 'assistant' }),
    docs:async (captured) => {
      const presentation = captured.modal?.classList.contains('copal-wiki-window') ? 'wiki' : 'copal';
      try {
        const opened = await window.openClankHandbook?.({ presentation });
        if (!opened) throw new Error('The documentation is unavailable. Try again.');
      } catch (error) {
        uiModule.showError(error.message || 'Could not open the handbook.');
      }
    },
  });

  try { workspaceModule.initWorkspace(); } catch (_) {}

  // Document editor toggle (special: uses module panel, not a checkbox)
  function bringOpenDocumentToFrontOnMobile() {
    if (window.innerWidth > 768) return false;
    if (!documentModule || !documentModule.isPanelOpen || !documentModule.isPanelOpen()) return false;
    if (!document.body.classList.contains('email-front')) return false;
    document.body.classList.remove('email-front', 'email-doc-split-active');
    document.documentElement.style.removeProperty('--email-doc-split-left-x');
    document.documentElement.style.removeProperty('--email-doc-split-email-w');
    document.documentElement.style.removeProperty('--email-doc-split-right-x');
    const docPane = document.getElementById('doc-editor-pane');
    if (docPane) docPane.style.setProperty('z-index', '10010', 'important');
    const overflow = el('overflow-doc-btn');
    if (overflow) overflow.classList.add('active');
    const indicator = el('doc-indicator-btn');
    if (indicator) indicator.classList.add('active');
    const st = loadToggleState(); st.doc = true; saveToggleState(st);
    return true;
  }

  const overflowDocBtn = el('overflow-doc-btn');
  if (overflowDocBtn) {
    overflowDocBtn.addEventListener('click', async () => {
      if (!documentModule) return;
      if (bringOpenDocumentToFrontOnMobile()) return;
      if (documentModule.isPanelOpen()) {
        documentModule.closePanel();
        overflowDocBtn.classList.remove('active');
        const st = loadToggleState(); st.doc = false; saveToggleState(st);
      } else {
        let sessionId = sessionModule.getCurrentSessionId();
        // If there's a pending "New Chat", materialize it first
        if (!sessionId && sessionModule.hasPendingChat && sessionModule.hasPendingChat()) {
          await sessionModule.materializePendingSession();
          sessionId = sessionModule.getCurrentSessionId();
        }
        if (sessionId) {
          documentModule.loadSessionDocs(sessionId, { forceOpen: true });
        } else {
          documentModule.ensureDocPanel();
        }
        overflowDocBtn.classList.add('active');
        const st = loadToggleState(); st.doc = true; saveToggleState(st);
      }
    });
  }

  // Document indicator button (shown outside overflow when docs exist)
  const docIndicatorBtn = el('doc-indicator-btn');
  if (docIndicatorBtn) {
    docIndicatorBtn.addEventListener('click', () => {
      const ob = el('overflow-doc-btn');
      if (ob) ob.click();
    });
  }

  // ── RAG toggle (overflow + indicator) ──
  function _syncRagIndicator(active) {
    const indicator = el('rag-indicator-btn');
    const overflow = el('overflow-rag-btn');
    const chk = el('rag-toggle');
    if (chk) chk.checked = active;
    if (indicator) {
      indicator.style.display = active ? '' : 'none';
      indicator.classList.toggle('active', active);
    }
    if (overflow) overflow.classList.toggle('active', active);
    const s = loadToggleState(); s.rag = active; saveToggleState(s);
    updatePlusDot();
  }
  window._syncRagIndicator = _syncRagIndicator;
  window._syncResearchIndicator = _syncResearchIndicator;
  // Must be assigned at module level (not inside the function body) so the very
  // first external caller — group.js / sessions.js fire it before it has ever
  // run locally — finds it instead of silently no-op'ing (the "group indicator
  // sometimes doesn't appear" bug).
  window._syncGroupIndicator = _syncGroupIndicator;
  // Init RAG state on load
  {
    const st = loadToggleState();
    const ragState = st.rag || false;
    _syncRagIndicator(ragState);
  }

  // ── Overflow "..." menu (Research) ──
  function updatePlusDot() {
    const plusBtn = el('overflow-plus-btn');
    if (!plusBtn) return;
    const menu = el('overflow-menu');
    const anyActive = menu ? Array.from(menu.querySelectorAll('.overflow-menu-item.active')).some(item => item.style.display !== 'none') : false;
    plusBtn.classList.toggle('has-active', anyActive);
  }
  // External modules (compare) dispatch this when their overflow state changes
  document.addEventListener('overflow-state-change', () => updatePlusDot());

  // ── Prevent toolbar buttons from stealing focus (avoids mobile keyboard bounce) ──
  const chatInputBar = document.querySelector('.chat-input-bar');
  // ── Keep textarea focused when interacting with chat bar controls (mobile keyboard fix) ──
  const _msgTextarea = el('message');
  if (chatInputBar && _msgTextarea) {
    let _refocusOnBlur = false;
    function _flagRefocus(e) {
      if (e.target.closest('textarea, input')) return;
      // Don't refocus for attach — file picker needs full focus control
      if (e.target.closest('#overflow-attach-btn')) return;
      // Don't refocus for model picker button — focus should go to picker search input
      if (e.target.closest('.model-picker-btn')) return;
      // Don't refocus when tapping the +/chevron tools button — the user
      // is explicitly trying to dismiss the keyboard and open the tools
      // menu. Without this, the textarea blurs (keyboard down), then this
      // handler re-focuses it (keyboard bounces back up).
      if (e.target.closest('#overflow-plus-btn')) return;
      if (document.activeElement === _msgTextarea) _refocusOnBlur = true;
    }
    chatInputBar.addEventListener('touchstart', _flagRefocus, { passive: true });
    // Overflow menu is position:fixed — may not bubble through chatInputBar on mobile
    const _overflowMenu = el('overflow-menu');
    if (_overflowMenu) _overflowMenu.addEventListener('touchstart', _flagRefocus, { passive: true });
    // Model picker menu too
    const _pickerMenu = document.getElementById('model-picker-menu');
    if (_pickerMenu) _pickerMenu.addEventListener('touchstart', _flagRefocus, { passive: true });
    // Attach strip (outside chat-input-bar)
    const _attachStrip = el('attach-strip');
    if (_attachStrip) _attachStrip.addEventListener('touchstart', _flagRefocus, { passive: true });
    _msgTextarea.addEventListener('blur', () => {
      if (_refocusOnBlur) {
        _refocusOnBlur = false;
        setTimeout(() => _msgTextarea.focus(), 0);
      }
    });
    // Clear flag if touch ends without causing blur
    document.addEventListener('touchend', () => { setTimeout(() => { _refocusOnBlur = false; }, 50); }, { passive: true });
  }

  (function initOverflowMenu() {
    const plusBtn = el('overflow-plus-btn');
    const menu = el('overflow-menu');
    if (!plusBtn || !menu) return;

    // `.chat-input-bar` has `container-type: inline-size`, which makes it the
    // containing block for `position: fixed` descendants — so this menu gets
    // trapped in the composer's stacking context and renders BEHIND the
    // attach-strip (worse the more files you add). Portal it to <body> while
    // open so its fixed position + z-index apply against the viewport, then
    // restore it to its wrapper on close.
    const ownerWrap = menu.parentElement;
    const pickerWrap = el('model-picker-wrap');
    let _vvReposition = null;
    // Pin the menu's bottom 8px above the chevron (viewport-relative, since it's
    // portaled to <body>). Only cap height + show a scrollbar when the list is
    // genuinely taller than the room above the button.
    function positionMenu() {
      const r = plusBtn.getBoundingClientRect();
      const rtl = document.documentElement.dir === 'rtl';
      menu.style.left = rtl ? 'auto' : r.left + 'px';
      menu.style.right = rtl ? document.documentElement.clientWidth - r.right + 'px' : 'auto';
      menu.style.bottom = 'auto';
      menu.style.maxHeight = '';      // reset so we can measure the natural height
      menu.style.overflowY = '';
      const avail = r.top - 16;        // room above the chevron
      const natural = menu.scrollHeight;
      const h = Math.min(natural, avail);
      if (natural > avail) {           // only cap + scroll when it doesn't fit
        menu.style.maxHeight = avail + 'px';
        menu.style.overflowY = 'auto';
      }
      menu.style.top = (r.top - 8 - h) + 'px';
    }
    // Tapping the chevron must NOT steal focus from the message box, or the
    // mobile keyboard collapses. preventDefault on pointerdown keeps the
    // textarea focused (keyboard stays up) while click still opens the menu.
    plusBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); });
    plusBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // Closing path needs to play the fold-in animation, not just flip
      // .hidden — route through closeOverflowMenu so the second-click
      // close looks the same as click-outside / Escape / item-pick.
      const isOpen = !menu.classList.contains('hidden') && !menu.classList.contains('closing');
      if (isOpen) {
        closeOverflowMenu();
        return;
      }
      // Re-opening while a fold-in is mid-animation: cancel it cleanly.
      menu.classList.remove('closing');
      menu.classList.remove('hidden');
      plusBtn.classList.add('expanded');
      document.body.appendChild(menu);  // escape the composer's container-type trap
      // Hide pill bar label so it doesn't show through the menu
      if (pickerWrap) pickerWrap.style.visibility = 'hidden';
      // Keep the textarea focused so the keyboard stays up if it was open (the
      // pointerdown handler above prevents the focus-steal). Still watch
      // visualViewport so the menu follows the chevron if the viewport shifts.
      positionMenu();
      if (window.visualViewport && !_vvReposition) {
        _vvReposition = () => positionMenu();
        window.visualViewport.addEventListener('resize', _vvReposition);
        window.visualViewport.addEventListener('scroll', _vvReposition);
      }
    });
    function closeOverflowMenu() {
      if (menu.classList.contains('hidden')) return;
      if (menu.classList.contains('closing')) return;
      if (_vvReposition && window.visualViewport) {
        window.visualViewport.removeEventListener('resize', _vvReposition);
        window.visualViewport.removeEventListener('scroll', _vvReposition);
        _vvReposition = null;
      }
      // Play the fold-in animation (items peel top-down, then container
      // scales back into the chevron) before flipping to display:none.
      menu.classList.add('closing');
      plusBtn.classList.remove('expanded');
      if (pickerWrap) pickerWrap.style.visibility = '';
      // Item delays max at 0.18s + 0.20s anim = 0.38s for items, container
      // delay 0.16s + 0.22s = 0.38s. 400ms covers both with margin.
      setTimeout(() => {
        menu.classList.add('hidden');
        menu.classList.remove('closing');
        if (ownerWrap) ownerWrap.appendChild(menu);  // restore from <body> portal
      }, 400);
    }
    // Close menu when clicking any item inside it. preventDefault on pointerdown
    // so tapping an item (e.g. Attach files) doesn't steal focus from the message
    // box — keeps the mobile keyboard up.
    menu.querySelectorAll('.overflow-menu-item').forEach(item => {
      item.addEventListener('pointerdown', (e) => { e.preventDefault(); });
      item.addEventListener('click', () => closeOverflowMenu());
    });
    document.addEventListener('click', (e) => {
      if (!menu.contains(e.target) && e.target !== plusBtn) closeOverflowMenu();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !menu.classList.contains('hidden')) closeOverflowMenu();
    });

    // Research toggle
    const researchBtn = el('research-toggle-btn');
    if (researchBtn) {
      const st = loadToggleState();
      const resState = st.research || false;
      el('research-toggle').checked = resState;
      researchBtn.classList.toggle('active', resState);
      researchBtn.style.display = resState ? '' : 'none';
      // Sync overflow + tool sidebar on load
      const overflowRes = el('overflow-research-btn');
      if (overflowRes) overflowRes.classList.toggle('active', resState);
      const toolRes = el('tool-research-btn');
      if (toolRes) toolRes.classList.toggle('active', resState);
      // On load: if both research and web are ON, research wins
      if (resState) {
        const webChk = el('web-toggle');
        const webBtn = el('web-toggle-btn');
        if (webChk && webChk.checked) {
          webChk.checked = false;
          if (webBtn) webBtn.classList.remove('active');
          saveToolPref('web', (st.mode || 'chat'), false);
        }
      }

      researchBtn.addEventListener('click', () => {
        const chk = el('research-toggle');
        const turningOn = chk ? !chk.checked : false;
        _syncResearchIndicator(turningOn);
        if (turningOn) {
          _showToolSplash('research');
          // Clear character — mutually exclusive with research
          if (presetsModule && presetsModule.deactivateCharacter) presetsModule.deactivateCharacter();
          // Research and Web search are mutually exclusive
          const webChk = el('web-toggle');
          const webBtn = el('web-toggle-btn');
          if (webChk && webChk.checked) {
            webChk.checked = false;
            if (webBtn) webBtn.classList.remove('active');
            saveToolPref('web', (loadToggleState().mode || 'chat'), false);
          }
        }
      });
    }

    updatePlusDot();
  })();

  // ── Auto-collapse toolbar buttons into overflow when space is tight ──
  (function initToolbarOverflow() {
    const inputLeft = document.querySelector('.chat-input-left');
    const overflowMenu = el('overflow-menu');
    const overflowWrapper = document.querySelector('.overflow-wrapper');
    if (!inputLeft || !overflowMenu || !overflowWrapper) return;

    // Buttons that can be collapsed (in reverse priority — last collapsed first)
    const collapsibleIds = ['bash-toggle-btn', 'web-toggle-btn'];
    const collapsibleBtns = collapsibleIds.map(id => el(id)).filter(Boolean);
    // Map of toolbar btn id → overflow mirror element (created dynamically)
    const overflowMirrors = new Map();

    // Create overflow mirror items for each collapsible button
    collapsibleBtns.forEach(btn => {
      const mirror = document.createElement('button');
      mirror.type = 'button';
      mirror.className = 'overflow-menu-item toolbar-overflow-mirror';
      mirror.dataset.mirrorOf = btn.id;
      const title = btn.title || btn.id.replace(/-/g, ' ');
      mirror.innerHTML = btn.querySelector('svg').outerHTML + '<span>' + title + '</span>' +
        '<span class="overflow-active-dot"></span>';
      mirror.style.display = 'none';
      mirror.addEventListener('click', () => btn.click());
      // Insert at top of overflow menu (before existing items)
      overflowMenu.insertBefore(mirror, overflowMenu.firstChild);
      overflowMirrors.set(btn.id, mirror);
    });

    function syncMirrorStates() {
      overflowMirrors.forEach((mirror, btnId) => {
        const btn = el(btnId);
        if (btn) mirror.classList.toggle('active', btn.classList.contains('active'));
      });
      updatePlusDot();
    }

    function checkToolbarOverflow() {
      const inputBottom = inputLeft.parentElement;
      if (!inputBottom) return;
      const rightEl = document.querySelector('.chat-input-right');
      const available = inputBottom.clientWidth -
        (rightEl ? rightEl.offsetWidth : 0) - 16;

      // Uncollapse all to measure natural widths
      collapsibleBtns.forEach(btn => btn.classList.remove('toolbar-collapsed'));
      overflowMirrors.forEach(m => m.style.display = 'none');

      // Temporarily allow overflow for accurate measurement
      const prevOverflow = inputLeft.style.overflow;
      inputLeft.style.overflow = 'visible';
      inputLeft.style.flexWrap = 'nowrap';

      // Force reflow then measure each child
      void inputLeft.offsetWidth;

      // Measure the overflow wrapper (always visible)
      const wrapperWidth = overflowWrapper.offsetWidth + 4;

      // Measure each collapsible button's natural width
      const btnWidths = collapsibleBtns.map(btn => btn.offsetWidth + 4);

      // Measure non-collapsible, non-wrapper children (tool indicators etc)
      let otherWidth = 0;
      Array.from(inputLeft.children).forEach(c => {
        if (c === overflowWrapper) return;
        if (collapsibleBtns.includes(c)) return;
        if (c.offsetWidth) otherWidth += c.offsetWidth + 4;
      });

      let totalWidth = wrapperWidth + otherWidth + btnWidths.reduce((a, b) => a + b, 0);

      // Force-collapse shell & search when research mode + doc panel are both active
      const _resChk = el('research-toggle');
      const _researchOn = _resChk && _resChk.checked;
      const _docViewOn = document.body.classList.contains('doc-view');
      if (_researchOn && _docViewOn) {
        collapsibleBtns.forEach(btn => {
          btn.classList.add('toolbar-collapsed');
          const mirror = overflowMirrors.get(btn.id);
          if (mirror) mirror.style.display = '';
        });
        inputLeft.style.overflow = prevOverflow;
        inputLeft.style.flexWrap = '';
        syncMirrorStates();
        return;
      }

      // Collapse from lowest priority until it fits
      if (totalWidth > available) {
        for (let i = 0; i < collapsibleBtns.length; i++) {
          collapsibleBtns[i].classList.add('toolbar-collapsed');
          const mirror = overflowMirrors.get(collapsibleBtns[i].id);
          if (mirror) mirror.style.display = '';
          totalWidth -= btnWidths[i];
          if (totalWidth <= available) break;
        }
      }

      // Restore
      inputLeft.style.overflow = prevOverflow;
      inputLeft.style.flexWrap = '';
      syncMirrorStates();
    }

    // Observe active class changes to sync mirror states
    const observer = new MutationObserver(() => syncMirrorStates());
    collapsibleBtns.forEach(btn => {
      observer.observe(btn, { attributes: true, attributeFilter: ['class'] });
    });

    // Run on resize and on load
    window.addEventListener('resize', () => requestAnimationFrame(checkToolbarOverflow));
    // Run immediately (state is already restored by this point)
    checkToolbarOverflow();
    // Re-check when sidebar toggles (changes available width)
    document.addEventListener('overflow-state-change', () =>
      requestAnimationFrame(checkToolbarOverflow));
    // Also re-check when sidebar visibility changes
    const sidebarEl = el('sidebar');
    if (sidebarEl) {
      new MutationObserver(() => requestAnimationFrame(checkToolbarOverflow))
        .observe(sidebarEl, { attributes: true, attributeFilter: ['class'] });
    }
    // Re-check when doc panel opens/closes (body.doc-view toggled)
    new MutationObserver(() => requestAnimationFrame(checkToolbarOverflow))
      .observe(document.body, { attributes: true, attributeFilter: ['class'] });
    // Re-check when input bar itself resizes (e.g. doc panel drag)
    const inputBottom = inputLeft.parentElement;
    if (inputBottom) {
      new ResizeObserver(() => requestAnimationFrame(checkToolbarOverflow)).observe(inputBottom);
    }
  })();

  // Keep the placeholder compact in narrow chat panes.
  (function initComposerPlaceholder() {
    const inputTop = document.querySelector('.chat-input-top');
    const textarea = el('message');
    if (!inputTop || !textarea || 'ontouchstart' in window || navigator.maxTouchPoints > 0) return;
    function checkPlaceholder() {
      textarea.setAttribute('placeholder', inputTop.clientWidth < 400 ? 'Message...' : 'Message Open Clank...');
    }
    const ro = new ResizeObserver(() => requestAnimationFrame(checkPlaceholder));
    ro.observe(inputTop);
    checkPlaceholder();
  })();

  // TTS Mode toggle (separate from overflow IIFE for safety)
  (function initTTSToggle() {
    const ttsBtn = document.getElementById('overflow-tts-btn');
    if (!ttsBtn) return;
    try {
      const st = loadToggleState();
      if (st.ttsMode) {
        ttsBtn.classList.add('active');
        if (window.aiTTSManager) window.aiTTSManager.autoPlay = true;
      }
    } catch(e) {}

    ttsBtn.addEventListener('click', () => {
      const isActive = !ttsBtn.classList.contains('active');
      ttsBtn.classList.toggle('active', isActive);
      if (window.aiTTSManager) window.aiTTSManager.autoPlay = isActive;
      const s = loadToggleState(); s.ttsMode = isActive; saveToggleState(s);
      updatePlusDot();
    });
  })();


  // ── Compare indicator (sidebar only, no overflow) ──
  const compareIndicatorBtn = el('compare-indicator-btn');
  if (compareIndicatorBtn) {
    compareIndicatorBtn.addEventListener('click', () => {
      if (compareModule && compareModule.isActive()) {
        compareModule.closeCompare();
      }
    });
  }

  // ── Overflow RAG toggle ──
  const overflowRagBtn = el('overflow-rag-btn');
  const ragIndicatorBtn = el('rag-indicator-btn');
  if (overflowRagBtn) {
    overflowRagBtn.addEventListener('click', () => {
      const chk = el('rag-toggle');
      const isActive = chk ? !chk.checked : true;
      _syncRagIndicator(isActive);
    });
  }
  if (ragIndicatorBtn) {
    ragIndicatorBtn.addEventListener('click', () => {
      _syncRagIndicator(false);
    });
  }

  // ── Overflow Research toggle ──
  const overflowResearchBtn = el('overflow-research-btn');
  if (overflowResearchBtn) {
    overflowResearchBtn.addEventListener('click', () => {
      const chk = el('research-toggle');
      const turningOn = chk ? !chk.checked : false;
      _syncResearchIndicator(turningOn);
      if (turningOn) {
        _showToolSplash('research');
        // Clear character — mutually exclusive with research
        if (presetsModule && presetsModule.deactivateCharacter) presetsModule.deactivateCharacter();
        // Mutual exclusion with web search
        const webChk = el('web-toggle');
        const webBtn = el('web-toggle-btn');
        if (webChk && webChk.checked) {
          webChk.checked = false;
          if (webBtn) webBtn.classList.remove('active');
          saveToolPref('web', (loadToggleState().mode || 'chat'), false);
        }
      }
    });
  }

  // ── Overflow Group Chat toggle ──
  const overflowGroupBtn = el('overflow-group-btn');
  if (overflowGroupBtn) {
    overflowGroupBtn.addEventListener('click', async () => {
      const chk = el('group-toggle');
      const turningOn = chk ? !chk.checked : false;
      if (turningOn) {
        const picked = await groupModule.showModelPicker();
        if (!picked || picked.length < 2) return;
        groupModule.setActive(true);  // Set early so updateModelPicker sees it
        _syncGroupIndicator(true);
        _startFreshChat();
        // Clear any leftover splash screens
        const _chatBox = document.getElementById('chat-history');
        if (_chatBox) {
          _chatBox.querySelectorAll('.tool-splash').forEach(s => s.remove());
          // Also hide welcome screen
          if (chatModule && chatModule.hideWelcomeScreen) chatModule.hideWelcomeScreen();
        }
        // Start group — create participant sessions immediately
        const sid = sessionModule.getCurrentSessionId() || 'group-' + Date.now();
        await groupModule.startGroup(picked, sid);
        // Re-hide picker after everything settles
        const _mpw = el('model-picker-wrap');
        if (_mpw) _mpw.style.display = 'none';
        uiModule.showToast(`Group chat ready — ${picked.length} models`);
      } else {
        _syncGroupIndicator(false);
        groupModule.stopGroup();
        // Restore model picker
        const _mpWrap2 = el('model-picker-wrap');
        if (_mpWrap2) _mpWrap2.style.display = '';
      }
    });
  }

  // ── Group toggle button (chatbox indicator) — click to deactivate ──
  const groupToggleBtn = el('group-toggle-btn');
  if (groupToggleBtn) {
    groupToggleBtn.addEventListener('click', () => {
      _syncGroupIndicator(false);
      groupModule.stopGroup();
    });
  }

  // ── Incognito mode toggle (on welcome screen) ──
  const incognitoBtn = el('incognito-btn');
  const SESSION_ICON_CHAT = uiIcon("chat",12,{"role":"inherit"});
  const SESSION_ICON_INCOGNITO = uiIcon("eye-off",12,{"role":"inherit"});

  function _syncSessionIncognitoIcon(active) {
    const activeSession = document.querySelector('.list-item.active-session .session-icon');
    if (activeSession) {
      activeSession.innerHTML = active ? SESSION_ICON_INCOGNITO : SESSION_ICON_CHAT;
      activeSession.style.color = active ? 'var(--accent)' : '';
    }
  }

  if (incognitoBtn) {
    incognitoBtn.addEventListener('mousedown', (e) => e.preventDefault());
    incognitoBtn.addEventListener('click', () => {
      // Don't toggle mid-chat — incognito only changeable from welcome screen
      const ws = el('welcome-screen');
      if (ws && ws.classList.contains('hidden')) return;
      const chk = el('incognito-toggle');
      chk.checked = !chk.checked;
      incognitoBtn.classList.toggle('active', chk.checked);
      incognitoBtn.setAttribute('aria-pressed', String(chk.checked));
      incognitoBtn.title = chk.checked ? 'Nobody mode active — click to deactivate' : 'Enable Nobody mode — no memory, no history saved';
      if (ws) { ws.style.animation = 'none'; ws.offsetHeight; ws.style.animation = 'welcome-enter 0.3s ease-out both'; }
      if (chk.checked) {
        const ts = Storage.getJSON(Storage.KEYS.TOGGLES, {});
        ts.research = false;
        Storage.setJSON(Storage.KEYS.TOGGLES, ts);
      } else {
        // Remove stale state left by the retired Nobody/Chat implementation.
        const _ts = Storage.getJSON(Storage.KEYS.TOGGLES, {});
        delete _ts.nobody_prev_mode;
        delete _ts.mode;
        Storage.setJSON(Storage.KEYS.TOGGLES, _ts);
        try { applyModeToToggles('agent'); } catch (_) {}
      }
      // If toggled off mid-chat (welcome screen hidden), hide the button
      if (!chk.checked && ws && ws.classList.contains('hidden')) {
        incognitoBtn.style.display = 'none';
      }
      // Show/hide persistent incognito indicator in top bar
      const _incInd = el('incognito-indicator');
      if (_incInd) _incInd.style.display = chk.checked ? '' : 'none';
      // Update active session icon in sidebar
      _syncSessionIncognitoIcon(chk.checked);
    });
  }

  // Incognito indicator click — deactivate incognito
  const incognitoIndicator = el('incognito-indicator');
  if (incognitoIndicator) {
    incognitoIndicator.addEventListener('click', () => {
      if (incognitoBtn) incognitoBtn.click();
      else {
        const chk = el('incognito-toggle');
        if (chk) { chk.checked = false; }
        incognitoIndicator.style.display = 'none';
      }
    });
  }

  // ── Deactivate incognito mode (called on new session) ──
  function _deactivateIncognito() {
    const chk = el('incognito-toggle');
    if (!chk || !chk.checked) return;
    if (incognitoBtn) incognitoBtn.click();
  }

  // ── UI Visibility (Customize UI modal) ──
  const UI_VIS_KEY = 'openclank-ui-visibility';

  // Selector map: key → CSS selector(s) for targets
  const UI_VIS_MAP = {
    'sidebar-brand':       '.sidebar-brand-title',
    'sidebar-new-chat':    '#sidebar-new-chat-btn',
    'sidebar-search':      '#sidebar-search-btn',
    'sessions-section':    '#sessions-section',
    'email-section':       '#email-section',
    'models-section':      '#models-section',
    'tools-section':       '#tools-section',
    // Per-tool visibility — fine-grained control over which entries show
    // inside the Tools section in the sidebar.
    'tool-compare':        '#tool-compare-btn',
    'tool-cookbook':       '#tool-cookbook-btn',
    'tool-research':       '#tool-research-btn',
    'tool-memory':         '#tool-memory-btn, #rail-memory',
    'tool-tasks':          '#tool-tasks-btn',
    'tool-usage':          '#tool-usage-btn',
    'tool-theme':          '#tool-theme-btn',
    'user-bar':            '#user-bar-profile',
    'sidebar-settings-btn':'#user-bar-settings',
    'chat-meta':           '.chat-meta-overlay',
    'welcome-text':        '.welcome-name, .welcome-sub, #welcome-tip',
    'incognito-btn':       '.incognito-btn',
    'web-toggle-btn':      '#web-toggle-btn',
    'doc-toggle-btn':      '#overflow-doc-btn',
    'rag-toggle-btn':      '#overflow-rag-btn',
    'bash-toggle-btn':     '#bash-toggle-btn',
    'overflow-plus-btn':   '.overflow-wrapper',
    'preset-mini-btn':     '#overflow-preset-btn',
    'attach-btn':          '#overflow-attach-btn',
    'research-btn':        '#overflow-research-btn',
    'rail-new-chat':       '#rail-new-session',
    'rail-usage':          '#rail-usage',
  };

  // Keys hidden by default on first run (no localStorage yet)
  const UI_VIS_DEFAULT_OFF = new Set(['models-section', 'rag-toggle-btn', 'text-emojis', 'chat-fullwidth', 'wrap-diffs']);

  // Keys that need admin to toggle off (reserved for future use)
  const UI_VIS_ADMIN_ONLY = new Set([]);

  function loadUIVis() {
    return Storage.getJSON(UI_VIS_KEY, {});
  }

  function saveUIVis(state) {
    Storage.setJSON(UI_VIS_KEY, state);
  }

  function applyUIVis(state) {
    Object.entries(UI_VIS_MAP).forEach(([key, selector]) => {
      // section-drag-reorder uses a body class instead of inline styles
      if (key === 'section-drag-reorder') return;
      const visible = key in state ? state[key] !== false : !UI_VIS_DEFAULT_OFF.has(key);
      document.querySelectorAll(selector).forEach(el => {
        el.style.display = visible ? '' : 'none';
      });
    });
    // Drag reorder: use body class so dynamically created handles are covered
    const dragEnabled = state['section-drag-reorder'] === true;
    document.body.classList.toggle('rearrange-mode', dragEnabled);
    document.querySelectorAll('.section[draggable]').forEach(el => {
      el.setAttribute('draggable', dragEnabled ? 'true' : 'false');
    });
    // Text-only emojis toggle. Default is OFF so model-emitted shortcodes
    // like `:blush:` render through the normal monochrome emoji path.
    applyTextEmojis(state['text-emojis'] === true);
    // Hide thinking sections toggle (show-thinking: checked=show, unchecked=hide)
    document.body.classList.toggle('hide-thinking', state['show-thinking'] === false);
    document.body.classList.toggle('hide-timestamps', state['show-timestamps'] === false);
    document.body.classList.toggle('hide-tool-details', state['show-tool-details'] === false);
    document.body.classList.toggle('hide-tool-output', state['show-tool-output'] === false);
    document.body.classList.toggle('wrap-diffs', state['wrap-diffs'] === true);
    document.body.classList.toggle('nowrap-diffs', state['wrap-diffs'] !== true);
    // Fullwidth chat toggle (chat-fullwidth: checked=fullwidth, unchecked=big-padding
    document.body.classList.toggle('fullwidth-chat', state['chat-fullwidth'] === true);
  }

  // Rearrange toggles in session/model sort dropdowns
  function syncRearrangeChecks() {
    const on = loadUIVis()['section-drag-reorder'] === true;
    document.querySelectorAll('.rearrange-toggle .rearrange-check').forEach(ch => {
      ch.style.opacity = on ? '1' : '0';
    });
  }
  document.querySelectorAll('.rearrange-toggle').forEach(toggle => {
    toggle.addEventListener('click', () => {
      const state = loadUIVis();
      const wasOn = state['section-drag-reorder'] === true;
      state['section-drag-reorder'] = !wasOn;
      saveUIVis(state);
      applyUIVis(state);
      syncRearrangeChecks();
      uiModule.showToast(!wasOn ? 'Rearrange enabled' : 'Rearrange disabled');
      // Close the dropdown the toggle lives in — the sort dropdown's own
      // click-stopPropagation means it won't close on its own.
      const dd = toggle.closest('[id$="-sort-dropdown"]');
      if (dd) dd.style.display = 'none';
    });
  });

  // Esc exits rearrange mode (no matter where focus/mouse is) — matches the
  // global Esc-cancels-select pattern. Capture phase so a sort dropdown that
  // happens to be open doesn't swallow it first.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!document.body.classList.contains('rearrange-mode')) return;
    e.preventDefault();
    e.stopPropagation();
    const state = loadUIVis();
    state['section-drag-reorder'] = false;
    saveUIVis(state);
    applyUIVis(state);
    syncRearrangeChecks();
    uiModule.showToast('Rearrange disabled');
  }, true);
  // Sync checkmarks when dropdowns open
  const _sessionSortBtn = el('session-sort-btn');
  const _modelSortBtn = el('model-sort-btn');
  if (_sessionSortBtn) _sessionSortBtn.addEventListener('click', syncRearrangeChecks);
  if (_modelSortBtn) _modelSortBtn.addEventListener('click', syncRearrangeChecks);
  syncRearrangeChecks();

  // ── Text-only emoji conversion ──
  // Regex matching most emoji codepoints (Emoji_Presentation + common sequences)
  const EMOJI_RE = /(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})(?:\uFE0F|\u200D(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}))*/gu;

  // Common emoji → text description map
  const EMOJI_MAP = {
    '😀':'grinning','😃':'smiley','😄':'smile','😁':'grin','😆':'laughing','😅':'sweat smile',
    '🤣':'rofl','😂':'joy','🙂':'slightly smiling','🙃':'upside down','😉':'wink',
    '😊':'blush','😇':'innocent','🥰':'smiling hearts','😍':'heart eyes','🤩':'star struck',
    '😘':'kissing heart','😗':'kissing','😚':'kissing closed eyes','😙':'kissing smiling eyes',
    '🥲':'smiling tear','😋':'yum','😛':'tongue','😜':'winking tongue','🤪':'zany',
    '😝':'squinting tongue','🤑':'money mouth','🤗':'hugging','🤭':'hand over mouth',
    '🤫':'shushing','🤔':'thinking','🫡':'saluting','🤐':'zipper mouth','🤨':'raised eyebrow',
    '😐':'neutral','😑':'expressionless','😶':'no mouth','🫥':'dotted line face',
    '😏':'smirk','😒':'unamused','🙄':'eye roll','😬':'grimacing','🤥':'lying',
    '😌':'relieved','😔':'pensive','😪':'sleepy','🤤':'drooling','😴':'sleeping',
    '😷':'mask','🤒':'thermometer','🤕':'head bandage','🤢':'nauseated','🤮':'vomiting',
    '🥵':'hot','🥶':'cold','🥴':'woozy','😵':'dizzy','🤯':'exploding head',
    '🤠':'cowboy','🥳':'party','🥸':'disguised','😎':'sunglasses','🤓':'nerd',
    '🧐':'monocle','😕':'confused','🫤':'diagonal mouth','😟':'worried','🙁':'slightly frowning',
    '😮':'open mouth','😯':'hushed','😲':'astonished','😳':'flushed','🥺':'pleading',
    '🥹':'holding back tears','😦':'frowning open mouth','😧':'anguished','😨':'fearful',
    '😰':'anxious sweat','😥':'sad relieved','😢':'crying','😭':'sobbing','😱':'screaming',
    '😖':'confounded','😣':'persevering','😞':'disappointed','😓':'downcast sweat',
    '😩':'weary','😫':'tired','🥱':'yawning','😤':'triumph','😡':'pouting',
    '😠':'angry','🤬':'swearing','😈':'smiling devil','👿':'angry devil',
    '💀':'skull','☠️':'skull crossbones','💩':'poop','🤡':'clown','👹':'ogre','👺':'goblin',
    '👻':'ghost','👽':'alien','👾':'space invader','🤖':'robot',
    '😺':'smiling cat','😸':'grinning cat','😹':'tears of joy cat','😻':'heart eyes cat',
    '😼':'wry cat','😽':'kissing cat','🙀':'weary cat','😿':'crying cat','😾':'pouting cat',
    '🙈':'see no evil','🙉':'hear no evil','🙊':'speak no evil',
    '👋':'wave','🤚':'raised back of hand','🖐️':'hand with fingers splayed','✋':'raised hand',
    '🖖':'vulcan salute','🫱':'rightward hand','🫲':'leftward hand',
    '👌':'ok hand','🤌':'pinched fingers','🤏':'pinching hand','✌️':'victory',
    '🤞':'crossed fingers','🫰':'hand with index finger and thumb crossed',
    '🤟':'love you','🤘':'rock on','🤙':'call me','👈':'point left','👉':'point right',
    '👆':'point up','🖕':'middle finger','👇':'point down','☝️':'index up',
    '🫵':'point at viewer','👍':'thumbs up','👎':'thumbs down','✊':'raised fist',
    '👊':'fist bump','🤛':'left fist','🤜':'right fist','👏':'clap','🙌':'raising hands',
    '🫶':'heart hands','👐':'open hands','🤲':'palms up','🤝':'handshake','🙏':'pray',
    '✍️':'writing','💅':'nail polish','🤳':'selfie','💪':'flexed biceps',
    '❤️':'red heart','🧡':'orange heart','💛':'yellow heart','💚':'green heart',
    '💙':'blue heart','💜':'purple heart','🖤':'black heart','🤍':'white heart',
    '🩷':'pink heart','🩵':'light blue heart','🩶':'grey heart','🤎':'brown heart',
    '💔':'broken heart','❤️‍🔥':'heart on fire','❤️‍🩹':'mending heart',
    '💕':'two hearts','💞':'revolving hearts','💓':'heartbeat','💗':'growing heart',
    '💖':'sparkling heart','💘':'heart with arrow','💝':'heart with ribbon',
    '💟':'heart decoration','🔥':'fire','💯':'100','✨':'sparkles','⭐':'star',
    '🌟':'glowing star','💫':'dizzy star','🎉':'party popper','🎊':'confetti ball',
    '🎈':'balloon','🎁':'gift','🏆':'trophy','🥇':'1st place','🥈':'2nd place','🥉':'3rd place',
    '⚡':'zap','💡':'light bulb','🔑':'key','🔒':'locked','🔓':'unlocked',
    '🔔':'bell','🔕':'bell off','📢':'loudspeaker','📣':'megaphone',
    '💬':'speech bubble','💭':'thought bubble','🗯️':'anger bubble',
    '✅':'check mark','❌':'cross mark','❓':'question','❗':'exclamation',
    '⚠️':'warning','🚫':'prohibited','⛔':'no entry','🔴':'red circle','🟢':'green circle',
    '🔵':'blue circle','🟡':'yellow circle','⚪':'white circle','⚫':'black circle',
    '🟠':'orange circle','🟣':'purple circle','🟤':'brown circle',
    '📁':'folder','📂':'open folder','📄':'document','📝':'memo','📎':'paperclip',
    '📌':'pin','📍':'round pin','🔗':'link','📊':'bar chart','📈':'chart up','📉':'chart down',
    '🔍':'magnifying glass left','🔎':'magnifying glass right',
    '🌐':'globe','🌍':'globe europe','🌎':'globe americas','🌏':'globe asia',
    '🕐':'clock 1','🕑':'clock 2','🕒':'clock 3','🕓':'clock 4',
    '⏰':'alarm clock','⏳':'hourglass flowing','⌛':'hourglass done',
    '🚀':'rocket','✈️':'airplane','🚗':'car','🚂':'train','🚢':'ship',
    '🏠':'house','🏢':'building','🏗️':'construction','🏭':'factory',
    '🎵':'musical note','🎶':'musical notes','🎤':'microphone','🎧':'headphones',
    '📷':'camera','📸':'camera flash','🎬':'clapperboard','📺':'television',
    '💻':'laptop','🖥️':'desktop','📱':'mobile phone','☎️':'telephone',
    '🔧':'wrench','🔨':'hammer','⚙️':'gear','🧲':'magnet','🧪':'test tube','🔬':'microscope',
    '📚':'books','📖':'open book','✏️':'pencil','🖊️':'pen','🖋️':'fountain pen',
    '🎯':'bullseye','♟️':'chess pawn','🎲':'game die','🧩':'puzzle piece',
    '🍕':'pizza','🍔':'burger','🍟':'fries','🌮':'taco','🍣':'sushi','🍩':'donut',
    '☕':'coffee','🍺':'beer','🍷':'wine','🥤':'cup with straw',
    '🐶':'dog','🐱':'cat','🐭':'mouse','🐹':'hamster','🐰':'rabbit','🦊':'fox',
    '🐻':'bear','🐼':'panda','🐨':'koala','🐯':'tiger','🦁':'lion','🐮':'cow',
    '🐷':'pig','🐸':'frog','🐵':'monkey','🐔':'chicken','🐧':'penguin','🐦':'bird',
    '🦅':'eagle','🦆':'duck','🦉':'owl','🐺':'wolf','🐗':'boar','🐴':'horse',
    '🦄':'unicorn','🐝':'bee','🐛':'bug','🦋':'butterfly','🐌':'snail','🐞':'ladybug',
    '🐍':'snake','🐢':'turtle','🐙':'octopus','🦀':'crab','🐠':'tropical fish',
    '🐳':'whale','🐋':'whale','🦈':'shark','🐊':'crocodile','🦕':'sauropod','🦖':'t-rex',
    '🌸':'cherry blossom','🌹':'rose','🌻':'sunflower','🌺':'hibiscus','🌷':'tulip',
    '🌱':'seedling','🌲':'evergreen tree','🌳':'deciduous tree','🍀':'four leaf clover',
    '🍎':'red apple','🍐':'pear','🍊':'tangerine','🍋':'lemon','🍌':'banana',
    '🍉':'watermelon','🍇':'grapes','🍓':'strawberry','🫐':'blueberries','🍑':'peach',
    '🌈':'rainbow','☀️':'sun','🌤️':'sun behind cloud','⛅':'sun behind cloud','☁️':'cloud',
    '🌧️':'rain','⛈️':'thunder','❄️':'snowflake','🌊':'wave',
    '👀':'eyes','👁️':'eye','👂':'ear','👃':'nose','👄':'mouth','👅':'tongue',
    '🧠':'brain','🦴':'bone','🦷':'tooth','👶':'baby','🧒':'child','👦':'boy','👧':'girl',
    '🧑':'person','👨':'man','👩':'woman','🧓':'older person',
    '👮':'police officer','🧑‍💻':'technologist','👨‍💻':'man technologist',
    '👩‍💻':'woman technologist',
    '🎓':'graduation cap','🧢':'billed cap','👑':'crown','💎':'gem','👓':'glasses','🕶️':'sunglasses',
    '🩸':'drop of blood','💊':'pill','🩹':'bandage','🧬':'dna','🦠':'microbe',
    '☢️':'radioactive','☣️':'biohazard','♻️':'recycling',
    '🏳️':'white flag','🏴':'black flag','🚩':'red flag','🏁':'checkered flag',
    '➡️':'right arrow','⬅️':'left arrow','⬆️':'up arrow','⬇️':'down arrow',
    '↗️':'upper right arrow','↘️':'lower right arrow','↙️':'lower left arrow','↖️':'upper left arrow',
    '↩️':'left curve','↪️':'right curve','🔄':'counterclockwise','🔃':'clockwise',
    '➕':'plus','➖':'minus','➗':'division','✖️':'multiply','♾️':'infinity',
    '‼️':'double exclamation','⁉️':'exclamation question',
    '©️':'copyright','®️':'registered','™️':'trademark',
  };

  function emojiToText(str) {
    return str.replace(EMOJI_RE, (match) => {
      const desc = EMOJI_MAP[match];
      if (desc) return ':' + desc + ':';
      // Fallback: use the emoji's Unicode name if available, or skip
      return ':emoji:';
    });
  }

  const _DEOJ_SKIP = '.sources-section, .thinking-toggle, .memory-used-pill';

  /** Walk all text nodes inside an element and replace emojis with text descriptions */
  function deEmojify(root) {
    if (!root || !root.querySelectorAll) return;
    // Monochrome SVG spans from svgifyEmoji — Unicode lives in aria-label only
    root.querySelectorAll('.emoji[aria-label]').forEach((span) => {
      if (span.closest(_DEOJ_SKIP)) return;
      const label = span.getAttribute('aria-label') || '';
      span.replaceWith(document.createTextNode(emojiToText(label)));
    });
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      // Skip UI elements that use unicode symbols as functional icons
      if (node.parentElement && node.parentElement.closest(_DEOJ_SKIP)) continue;
      if (EMOJI_RE.test(node.textContent)) {
        EMOJI_RE.lastIndex = 0; // reset regex state
        node.textContent = emojiToText(node.textContent);
      }
    }
  }

  /** Apply or remove text-emoji mode on all chat messages */
  function applyTextEmojis(enabled) {
    document.body.classList.toggle('text-emojis', enabled);
    if (enabled) {
      document.querySelectorAll('.msg .body').forEach(deEmojify);
    }
  }

  // Observe chat history for new/changed messages — de-emojify on the fly
  let _deEmojifyTimer = null;
  const _chatObs = new MutationObserver(() => {
    if (!document.body.classList.contains('text-emojis')) return;
    clearTimeout(_deEmojifyTimer);
    _deEmojifyTimer = setTimeout(() => {
      document.querySelectorAll('.msg .body').forEach(deEmojify);
    }, 150);
  });
  const _chatBox = document.getElementById('chat-history');
  if (_chatBox) _chatObs.observe(_chatBox, { childList: true, subtree: true });

  // Migrate old toolbar visibility key if present
  (function migrateOldToolbarVis() {
    const OLD_KEY = 'openclank-toolbar-visibility';
    try {
      const old = Storage.getJSON(OLD_KEY, null);
      if (old && typeof old === 'object') {
        const current = loadUIVis();
        let migrated = false;
        Object.entries(old).forEach(([btnId, val]) => {
          if (current[btnId] === undefined) {
            current[btnId] = val;
            migrated = true;
          }
        });
        if (migrated) saveUIVis(current);
        Storage.remove(OLD_KEY);
      }
    } catch {}
  })();

  // Expose UI visibility functions for admin.js
  window.loadUIVis = loadUIVis;
  window.saveUIVis = saveUIVis;
  window.applyUIVis = applyUIVis;
  window.UI_VIS_ADMIN_ONLY = UI_VIS_ADMIN_ONLY;
  window.UI_VIS_DEFAULT_OFF = UI_VIS_DEFAULT_OFF;

  (function initUIVisibility() {
    // Apply saved visibility on load
    applyUIVis(loadUIVis());

    // The only two modals without a per-module makeWindowDraggable call. Wire
    // them onto the shared helper, drag-only, to match their old behavior.
    try {
      ['custom-preset-modal', 'rename-session-modal'].forEach((id) => {
        const m = document.getElementById(id);
        if (!m) return;
        const content = m.querySelector('.modal-content');
        const header = m.querySelector('.modal-header');
        if (!content || !header) return;
        makeWindowDraggable(m, {
          content, header,
          skipSelector: '.close-btn',
          enableDock: false,
          enableResize: false,
        });
        // Re-center on open (these persist in the DOM). Guard on the
        // hidden→visible edge so it never fires mid-drag.
        let wasHidden = m.classList.contains('hidden');
        new MutationObserver(() => {
          const isHidden = m.classList.contains('hidden');
          if (wasHidden && !isHidden) {
            content.style.position = '';
            content.style.left = '';
            content.style.top = '';
            content.style.right = '';
            content.style.bottom = '';
            content.style.margin = '';
          }
          wasHidden = isHidden;
        }).observe(m, { attributes: true, attributeFilter: ['class'] });
      });
    } catch (e) { console.error('Dialog drag init error:', e); }
  })();

  // Unmanaged applets use the same registry and bottom row as built-ins.
  // Register on first minimize so a tool's explicit controller keeps ownership.
  (function initModalMinimize() {
    const SKIP_IDS = new Set(['styled-confirm-overlay', 'custom-preset-modal']);
    let anonymousId = 0;
    function injectMinimizeButton(modal) {
      if (!modal?.classList?.contains('modal')) return;
      if (SKIP_IDS.has(modal.id) || /^email-reader-/.test(modal.id)) return;
      if (modalManagerDock.isRegistered(modal.id)) return;
      const header = modal.querySelector('.modal-header');
      if (!header || header.querySelector('.minimize-btn, .modal-minimize-btn')) return;
      const closeBtn = header.querySelector('.close-btn, .modal-close');
      if (!closeBtn) return;
      if (!modal.id) {
        do { anonymousId += 1; } while (document.getElementById(`applet-window-${anonymousId}`));
        modal.id = `applet-window-${anonymousId}`;
      }
      const minBtn = document.createElement('button');
      minBtn.className = 'minimize-btn';
      minBtn.type = 'button';
      minBtn.title = 'Minimize';
      minBtn.setAttribute('aria-label', 'Minimize');
      minBtn.innerHTML = uiIcon('remove', 14);
      minBtn.addEventListener('mousedown', (event) => event.stopPropagation());
      minBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        if (!modalManagerDock.isRegistered(modal.id)) {
          const title = header.querySelector('h4, h3, h2')?.textContent?.trim()
            || modal.id.replace(/-modal$|-overlay$|-popup$/, '').replace(/-/g, ' ');
          modalManagerDock.register(modal.id, {
            label: title,
            icon: 'document',
            closeFn: () => {
              // Delegate confirmation/veto and teardown to the original button.
              // Keep the registry until that controller actually closes; an
              // asynchronous confirmation must never be interpreted as consent.
              if (modalManagerDock.isMinimized(modal.id)) modalManagerDock.restore(modal.id);
              closeBtn.click();
              return false;
            },
          });
        }
        modalManagerDock.minimize(modal.id);
      });
      closeBtn.parentElement.insertBefore(minBtn, closeBtn);
      new MutationObserver(() => {
        if (!modalManagerDock.isMinimized(modal.id)
            && (modal.classList.contains('hidden') || modal.style.display === 'none')) {
          modalManagerDock.unregister(modal.id);
        }
      }).observe(modal, { attributes: true, attributeFilter: ['class', 'style'] });
    }
    document.querySelectorAll('.modal').forEach(injectMinimizeButton);
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType !== 1) continue;
          injectMinimizeButton(node);
          node.querySelectorAll?.('.modal').forEach(injectMinimizeButton);
        }
        for (const node of mutation.removedNodes) {
          if (node.nodeType !== 1 || node.isConnected) continue;
          const removed = node.matches?.('.modal') ? [node] : [];
          removed.push(...(node.querySelectorAll?.('.modal') || []));
          for (const modal of removed) {
            if (modalManagerDock.isRegistered(modal.id)) modalManagerDock.unregister(modal.id);
          }
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  })();

  // Preset button (in overflow menu)
  const overflowPresetBtn = el('overflow-preset-btn');
  if (overflowPresetBtn) {
    overflowPresetBtn.addEventListener('click', () => {
      if (presetsModule && presetsModule.openCustomPresetModal) {
        presetsModule.openCustomPresetModal();
      }
    });
  }

  // RAG directory
  const addDirBtn = el('add-directory-btn');
  if (addDirBtn) {
    addDirBtn.addEventListener('click', () => {
      ragModule.addRagDirectory(uiModule.showToast, uiModule.showError);
    });
  }
  
  const directoryInput = el('rag-directory');
  if (directoryInput) {
    directoryInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        ragModule.addRagDirectory(uiModule.showToast, uiModule.showError);
      }
    });

  }

  // Sidebar layout (extracted to js/sidebar-layout.js)
  initSidebarLayout(Storage, {
    documentModule, _closeCompareIfActive, _deactivateIncognito,
    presetsModule, sessionModule, el, _defaultChat, _syncResearchIndicator
  });

  // Mobile: horizontal swipe on a tabbed window switches tabs. Works for any
  // tab bar whose buttons are siblings and switch on click (Prompt, Library,
  // Brain, Theme) — we just click the prev/next tab so the existing switch
  // logic runs. Swipes that start on interactive controls (sliders, inputs,
  // the chip dock) are ignored so they don't fight text selection / dragging.
  (function initTabSwipe() {
    if (window.innerWidth > 768) return;
    // [tab-bar selector, tab-button selector] for each tabbed window.
    const SYSTEMS = [
      ['.preset-tabs', '.preset-tab'],
      ['.lib-tabs', '.lib-tab'],
      ['.memory-tabs', '.memory-tab'],
      ['.admin-tabs', '.admin-tab'],
    ];
    const _IGNORE = '.chat-input-bar, input, textarea, select, [contenteditable="true"], .preset-range, ' +
      '.note-cl-row, .minimized-dock-chip, canvas, .email-card-reader';
    let sx = 0, sy = 0, tracking = false;

    document.addEventListener('touchstart', (e) => {
      if (window.innerWidth > 768 || e.touches.length !== 1) { tracking = false; return; }
      if (e.target.closest && e.target.closest(_IGNORE)) { tracking = false; return; }
      sx = e.touches[0].clientX; sy = e.touches[0].clientY; tracking = true;
    }, { passive: true });

    document.addEventListener('touchend', (e) => {
      if (!tracking) return;
      tracking = false;
      const t = e.changedTouches[0];
      if (!t) return;
      const dx = t.clientX - sx, dy = t.clientY - sy;
      // Require a deliberate, mostly-horizontal swipe.
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      for (const [barSel, tabSel] of SYSTEMS) {
        const bar = document.querySelector(barSel);
        if (!bar || bar.offsetParent === null) continue;  // not the visible window
        // Only act if the swipe happened inside this bar's window (not some
        // other on-screen element).
        const host = bar.closest('.modal, #notes-pane, .preset-modal-content, .admin-card') || bar.parentElement;
        const startEl = document.elementFromPoint(sx, sy);
        if (host && startEl && !host.contains(startEl)) continue;
        const tabs = [...bar.querySelectorAll(tabSel)];
        if (tabs.length < 2) continue;
        let idx = tabs.findIndex(tb => tb.classList.contains('active'));
        if (idx < 0) idx = 0;
        // Swipe left (dx<0) → next tab; swipe right (dx>0) → previous.
        const nextIdx = dx < 0 ? idx + 1 : idx - 1;
        if (nextIdx < 0 || nextIdx >= tabs.length) return;  // at an edge
        tabs[nextIdx].click();
        return;
      }
    }, { passive: true });
  })();

  // Elastic overscroll (rubber-band bounce) — desktop wheel only, on chat-history not container
  (function initElasticScroll() {
    const hist = el('chat-history');
    if (!hist) return;
    const SNAP_BACK = 'transform 0.25s cubic-bezier(0.25, 0.46, 0.45, 0.94)';

    let wheelPull = 0;
    let wheelTimer = null;
    hist.addEventListener('wheel', (e) => {
      const atTop = hist.scrollTop <= 0 && e.deltaY < 0;
      const atBottom = hist.scrollTop + hist.clientHeight >= hist.scrollHeight - 1 && e.deltaY > 0;
      if (!atTop && !atBottom) { wheelPull = 0; return; }

      wheelPull += e.deltaY * -0.03;
      wheelPull = Math.max(-7, Math.min(7, wheelPull));
      hist.style.transition = 'none';
      hist.style.transform = `translateY(${wheelPull}px)`;

      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => {
        wheelPull = 0;
        hist.style.transition = SNAP_BACK;
        hist.style.transform = '';
      }, 120);
    }, { passive: true });
  })();

  function _hintNewChat() {
    const accountId = document.body?.dataset.accountId;
    if (!accountId) return;
    window.__odysseusAuthContextPromise?.then(auth => {
      if (!auth?.newChatIntent || auth.accountId !== accountId || document.body?.dataset.accountId !== accountId) return;
      return fetch('/api/auth/new-chat-intent', {
        method: 'POST', credentials: 'same-origin', headers: { 'X-Openclank-Account': accountId },
      });
    }).catch(() => {});
  }

  async function _handleNewChatAction({ preferModel = true, focus = true } = {}) {
      if (!sessionModule) return;
      if (_closeCompareIfActive()) return;
      _deactivateIncognito();
      chatWorkspaceModule.restoreChat();
      if (preferModel) _hintNewChat();
      // Clear character on new chat
      if (presetsModule && presetsModule.deactivateCharacter) presetsModule.deactivateCharacter();
      // Clear research mode if active
      const _resChk = el('research-toggle');
      if (_resChk && _resChk.checked) _syncResearchIndicator(false);
      if (preferModel && await _createDirectChatFromPreferredModel()) return;
      // No models at all — show welcome screen
      _startFreshChat();
      const docBtn3 = el('overflow-doc-btn');
      if (docBtn3) docBtn3.classList.remove('active', 'has-docs');
      document.querySelectorAll('.session-item.active').forEach(s => s.classList.remove('active'));
      if (focus) {
        const input = el('message');
        if (input) { try { input.focus(); } catch (_) {} }
      }
  }

  const openBuddyChat = async (element, owner, selection, onAccepted, draftQuestion = false) => {
    const input = el('message');
    const sameAccount = () => (document.body?.dataset.accountId || window.currentAccountId) === owner;
    if (!sameAccount() || !input) return false;
    if (compareModule?.isActive() || groupModule?.isActive() || el('incognito-toggle')?.checked) {
      uiModule.showToast('Return to a regular chat to ask Buddy.');
      return false;
    }
    if (input.value.trim() || fileHandlerModule.getPendingCount() || getPendingAssistantContext()) {
      uiModule.showToast('Finish your current draft, then ask Buddy again.');
      return false;
    }
    const navigation = sessionModule.getSessionNavigationToken();
    await _handleNewChatAction({preferModel:false,focus:false});
    if (!sameAccount() || sessionModule.getSessionNavigationToken() !== navigation+1 || sessionModule.getCurrentSessionId()) return false;
    if (draftQuestion) {
      if (input !== el('message') || input.value.trim() || fileHandlerModule.getPendingCount() || getPendingAssistantContext()) return false;
      setChatMode('chat', {silent:true});
      input.value = selection;
      input.dispatchEvent(new Event('input', {bubbles:true}));
      onAccepted?.();
      input.focus();
      return true;
    }
    let accepted = false;
    await chatModule.sendBuddyExplanation(element, selection, () => {
      accepted = true;
      onAccepted?.();
    });
    return accepted;
  };
  bindBuddyLauncher([el('buddy-launcher'), el('rail-buddy')], openBuddyChat);
  let handoff = 0;
  async function checkPhoneExplanation() {
    const match = /^#phone-(explain|question)=([A-Za-z0-9_-]{43})$/.exec(location.hash);
    if (!match) return;
    // Take the single-use ticket out of history before session routing runs.
    // init.js resolves the signed-in account asynchronously on a cold launch.
    history.replaceState(history.state, '', location.pathname + location.search);
    const attempt = ++handoff;
    const previous = document.body.dataset.accountId;
    try {
      // app.js may run at readyState=interactive, before init.js has even
      // installed its promise. All deferred modules precede DOMContentLoaded.
      if (!window.__odysseusAuthContextPromise && document.readyState !== 'complete') {
        await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, {once:true}));
      }
      const [, devices] = await Promise.all([window.__odysseusAuthContextPromise, import('./js/devices.js')]);
      if (attempt !== handoff) return;
      const owner = document.body.dataset.accountId;
      if (!owner || (previous && previous !== owner) || !devices.trusted) {
        uiModule.showToast(uiMessage('Sign in on the paired site, then select the text or area again.'));
        return;
      }
      const question = match[1] === 'question';
      await devices.phoneExplanation(match[2], (text, accepted) =>
        openBuddyChat('Selected text', owner, text, accepted, question), question);
    } catch {
      uiModule.showToast(uiMessage('Could not open the phone selection. Check the connection and select it again.'));
    }
  }
  window.addEventListener('hashchange', checkPhoneExplanation);
  checkPhoneExplanation();

  // New session button on icon rail
  const railNewSession = el('rail-new-session');
  if (railNewSession) {
    railNewSession.addEventListener('click', async (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      await _handleNewChatAction();
    });
  }

  // Mobile new chat button — always go to blank welcome screen.
  // The send path at chat.js:354 will auto-create a session using /api/default-chat
  // on first submit, so users can start typing before models finish loading and
  // the default model attaches when they hit send.
  const mobileNewChat = el('mobile-new-chat-btn');
  if (mobileNewChat) {
    mobileNewChat.addEventListener('click', () => {
      if (!sessionModule) return;
      if (_closeCompareIfActive()) return;
      _deactivateIncognito();
      chatWorkspaceModule.restoreChat();
      _hintNewChat();
      _startFreshChat();
      document.querySelectorAll('.session-item.active').forEach(s => s.classList.remove('active'));
      // Focus the composer synchronously so mobile keyboards pop open.
      // iOS Safari only honours programmatic focus inside the original click
      // callback — a setTimeout breaks the user-gesture chain.
      const _input = el('message');
      if (_input) { try { _input.focus(); } catch (_) {} }
    });
  }

  // Logo click → new chat (same logic as rail new-session button)
  const brandBtn = el('sidebar-brand-btn');
  if (brandBtn) {
    brandBtn.addEventListener('click', async (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      await _handleNewChatAction();
    });
  }

  const sidebarNewChatBtn = el('sidebar-new-chat-btn');
  if (sidebarNewChatBtn) {
    sidebarNewChatBtn.addEventListener('click', async (e) => {
      if (e) { e.preventDefault(); e.stopImmediatePropagation(); }
      await _handleNewChatAction();
    });
  }

  // Delete session button on icon rail
  const railDelete = el('rail-delete-session');
  if (railDelete) {
    railDelete.addEventListener('click', async () => {
      if (!sessionModule) return;
      const currentId = sessionModule.getCurrentSessionId();
      if (!currentId) return;
      const sessions = sessionModule.getSessions();
      const current = sessions.find(s => s.id === currentId);
      const name = current ? current.name : 'this session';
      if (!await uiModule.styledConfirm(`Delete "${name}"?`, { confirmText: 'Delete', danger: true })) return;
      try {
        // Find the next session below the current one before deleting
        const idx = sessions.findIndex(s => s.id === currentId);
        const nextSession = sessions.filter(s => !s.archived && s.id !== currentId)[Math.max(0, idx)] ||
                            sessions.find(s => !s.archived && s.id !== currentId);
        const res = await fetch(`${API_BASE}/api/session/${currentId}`, { method: 'DELETE' });
        if (res.ok) {
          await sessionModule.loadSessions();
          if (nextSession) {
            await sessionModule.selectSession(nextSession.id);
          }
          uiModule.showToast('Session deleted');
        } else {
          uiModule.showError('Failed to delete session');
        }
      } catch (e) {
        uiModule.showError('Failed to delete session: ' + e);
      }
    });
  }

  // Textarea auto-resize
  const textarea = el('message');
  if (textarea) {
    mountComposerHeight(textarea, uiModule.autoResize);
    _syncMobileEnterKeyHint(textarea);
    window.addEventListener('odysseus:chat-busy-change', () => _syncMobileEnterKeyHint(textarea));
    uiModule.autoResize(textarea);
    let previousTextareaValue = textarea.value || '';
    textarea.addEventListener('beforeinput', (e) => {
      if (_isLineBreakInputEvent(e) && _shouldQueueFromMobileLineBreak(textarea)) {
        e.preventDefault();
        e.stopPropagation();
        _submitMobileQueuedInput(textarea);
      }
    });
    textarea.addEventListener('input', (e) => {
      const currentValue = textarea.value || '';
      const insertedLineBreak = _isLineBreakInputEvent(e)
        || _countLineBreaks(currentValue) > _countLineBreaks(previousTextareaValue);
      if (insertedLineBreak && _shouldQueueFromMobileLineBreak(textarea)) {
        textarea.value = currentValue.replace(/\n+$/g, '');
        previousTextareaValue = textarea.value || '';
        _submitMobileQueuedInput(textarea);
        return;
      }
      previousTextareaValue = currentValue;
      uiModule.autoResize(textarea);
      _syncMobileEnterKeyHint(textarea);
    });
    textarea.addEventListener('paste', () => {
      setTimeout(() => uiModule.autoResize(textarea), 1);
    });
    textarea.addEventListener('keydown', (e) => {
      const isMobile = _isMobileChatInput();

      if (_shouldQueueFromMobileEnter(e, textarea) || (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isMobile)) {
        const forceAfterTurn = e.ctrlKey && !e.altKey && !e.metaKey;
        // The explicit queue shortcut sends the draft as typed.
        if (!forceAfterTurn && window._ghostAutocomplete && window._ghostAutocomplete.isActive()) {
          e.preventDefault();
          e.stopPropagation();
          window._ghostAutocomplete.accept();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        // Check if already submitting before triggering form submission
        const form = el('chat-form');
        if (form) {
          if (_submitComposerFollowUp(forceAfterTurn, textarea)) return;
          _submitChatFormDirect(form);
        }
      }
    });
  }

  // ── Ghost text autocomplete for /new and /create commands ──
  (function initGhostAutocomplete() {
    const textarea = el('message');
    const ghost = document.getElementById('message-ghost');
    if (!textarea || !ghost) return;

    let modelCache = null;     // { models: [{ mid, url, endpointId, displayName }], ts }
    let filtered = [];         // currently matching models
    let cycleIdx = 0;          // index into filtered[]
    let active = false;        // is ghost visible?
    const CACHE_TTL = 60000;   // re-fetch after 60s
    const CMD_RE = /^\/(new|create)\s/i;

    async function fetchModels() {
      if (modelCache && Date.now() - modelCache.ts < CACHE_TTL) return modelCache.models;
      try {
        const res = await fetch(`${API_BASE}/api/models`, { credentials: 'same-origin' });
        const data = await res.json();
        const models = [];
        (data.items || []).forEach(ep => {
          const displayNames = ep.models_display || ep.models || [];
          (ep.models || []).forEach((mid, i) => {
            models.push({
              mid,
              url: ep.url,
              endpointId: ep.endpoint_id || null,
              displayName: displayNames[i] || mid,
            });
          });
        });
        modelCache = { models, ts: Date.now() };
        return models;
      } catch (e) {
        console.warn('Ghost autocomplete: failed to fetch models', e);
        return modelCache ? modelCache.models : [];
      }
    }

    function hide() {
      active = false;
      filtered = [];
      cycleIdx = 0;
      ghost.textContent = '';
      ghost.style.display = 'none';
    }

    function show(typed, suggestion) {
      active = true;
      ghost.innerHTML = '';
      // Invisible portion matches what user typed (keeps alignment)
      const span1 = document.createElement('span');
      span1.style.visibility = 'hidden';
      span1.textContent = typed;
      // Visible faded suggestion portion
      const span2 = document.createElement('span');
      span2.className = 'ghost-suggestion';
      span2.textContent = suggestion;
      ghost.appendChild(span1);
      ghost.appendChild(span2);
      ghost.style.display = 'block';
    }

    function syncSize() {
      // Match ghost overlay dimensions to textarea
      const cs = getComputedStyle(textarea);
      ghost.style.width = cs.width;
      ghost.style.height = cs.height;
    }

    async function update() {
      const val = textarea.value;
      const match = val.match(CMD_RE);
      if (!match) { hide(); return; }

      const prefix = val.slice(match[0].length); // text after "/new " or "/create "
      const models = await fetchModels();
      if (!models.length) { hide(); return; }

      // Filter models whose mid or displayName starts with the typed prefix (case-insensitive)
      const lp = prefix.toLowerCase();
      filtered = models.filter(m =>
        m.mid.toLowerCase().startsWith(lp) || m.displayName.toLowerCase().startsWith(lp)
      );

      if (!filtered.length) { hide(); return; }

      // Clamp cycle index
      cycleIdx = cycleIdx % filtered.length;
      const chosen = filtered[cycleIdx];
      // Determine which name matched for completion
      const name = chosen.mid.toLowerCase().startsWith(lp) ? chosen.mid : chosen.displayName;
      const remainder = name.slice(prefix.length);
      if (!remainder && filtered.length <= 1) { hide(); return; }

      syncSize();
      show(val, remainder);
    }

    // --- Event listeners ---

    textarea.addEventListener('input', () => {
      cycleIdx = 0;
      update();
    });

    textarea.addEventListener('keydown', (e) => {
      if (!active) return;

      if (e.key === 'Tab') {
        // Tab fills the current suggestion into the textarea
        e.preventDefault();
        e.stopPropagation();
        const val = textarea.value;
        const match = val.match(CMD_RE);
        if (match && filtered.length) {
          const prefix = val.slice(match[0].length);
          const chosen = filtered[cycleIdx % filtered.length];
          const lp = prefix.toLowerCase();
          const name = chosen.mid.toLowerCase().startsWith(lp) ? chosen.mid : chosen.displayName;
          textarea.value = match[0] + name;
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        cycleIdx = (cycleIdx + 1) % filtered.length;
        update();
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        cycleIdx = (cycleIdx - 1 + filtered.length) % filtered.length;
        update();
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        hide();
        return;
      }
    });

    textarea.addEventListener('blur', hide);

    // Observe textarea resize (from autoResize) to keep ghost in sync
    const ro = new ResizeObserver(() => { if (active) syncSize(); });
    ro.observe(textarea);

    // Public API for the Enter handler above
    window._ghostAutocomplete = {
      isActive() { return active && filtered.length > 0; },
      accept() {
        if (!active || !filtered.length) return;
        const val = textarea.value;
        const match = val.match(CMD_RE);
        if (!match) { hide(); return; }
        const prefix = val.slice(match[0].length);
        const chosen = filtered[cycleIdx % filtered.length];
        const lp = prefix.toLowerCase();
        const name = chosen.mid.toLowerCase().startsWith(lp) ? chosen.mid : chosen.displayName;
        textarea.value = match[0] + name;
        hide();
        // Trigger input event so autoResize fires
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        // Now submit the form (the /new command handler will process it)
        setTimeout(() => {
          const form = el('chat-form');
          _submitChatFormDirect(form);
        }, 0);
      }
    };
  })();

  // Keyboard shortcuts (extracted to js/keyboard-shortcuts.js)
  initKeyboardShortcuts({
    el, Storage, sessionModule, uiModule, chatModule,
    adminModule, settingsModule, searchChatModule,
    _closeCompareIfActive, _deactivateIncognito, API_BASE
  });
  
}

// ============================================
// INITIALIZATION ON PAGE LOAD
// ============================================
function startOdysseusApp() {
  mountUiIcons(document);
  // Usage entry ownership lives in usageEntry.js so optional app startup errors
  // cannot create duplicate listeners or refresh owners.
  tasksModule?.startNotificationPolling?.();
  if (window.__odysseusAppStarted) return;
  window.__odysseusAppStarted = true;
  const _bumpChatPriority = (ms = 10000) => {
    try {
      window.__odysseusChatBusyUntil = Math.max(window.__odysseusChatBusyUntil || 0, Date.now() + ms);
    } catch (_) {}
  };
  _bumpChatPriority(10000);
  // Set CSS variables
  document.documentElement.style.setProperty('--line-height', '20px');
  initRailHoverLabels();

  // Smooth keyboard open/close on mobile — keep chat scrolled to bottom
  if (window.visualViewport && 'ontouchstart' in window) {
    let _prevVPH = visualViewport.height;
    visualViewport.addEventListener('resize', () => {
      const delta = visualViewport.height - _prevVPH;
      _prevVPH = visualViewport.height;
      // Keyboard opened (viewport shrank significantly)
      if (delta < -50) {
        const hist = document.getElementById('chat-history');
        if (hist) {
          hist.style.scrollBehavior = 'smooth';
          hist.scrollTop = hist.scrollHeight;
          // Reset after animation
          setTimeout(() => { hist.style.scrollBehavior = ''; }, 300);
        }
      }
    });
  }

  // Initialize all event listeners
  // Permission mode has its own lifecycle/error boundary and must not depend
  // on the monolithic listener initializer below succeeding.
  try {
    initPermissionModeControl({ showToast: uiModule?.showToast, openReview: () => settingsModule.open('file-access') });
  } catch (e) {
    console.error('Permission mode init error:', e);
  }
  try { initializeEventListeners(); } catch(e) { console.error('Event init error:', e); }

  // Reveal the toolbar now that all toggle/overflow state is resolved
  // (hidden via inline style="visibility:hidden" in HTML to prevent FOUC)
  const _inputBottom = document.querySelector('.chat-input-bottom');
  if (_inputBottom) _inputBottom.style.visibility = '';

  fileHandlerModule.init(API_BASE);
  modelsModule.init(API_BASE);
  ragModule.init(API_BASE);
  presetsModule.init(API_BASE);
  searchModule.init(API_BASE);
  chatModule.init(API_BASE);
  chatModule.initListeners();
  groupModule.init(API_BASE);
  copalModule.init(API_BASE);
  void restoreCookbookJobs().catch(error => console.warn('Cookbook restore unavailable:', error));
  researchPanelModule.init(API_BASE, markdownModule, sessionModule);
  // Initialize document editor module
  if (documentModule) {
    documentModule.init(API_BASE);
    // Restore document panel if it was open before refresh
    const _curSession = sessionModule && sessionModule.getCurrentSessionId();
    if (_curSession && localStorage.getItem('openclank-doc-open-' + _curSession) === '1') {
      documentModule.loadSessionDocs(_curSession);
    }
  }  
  // Initialize search chat module
  if (searchChatModule) {
    searchChatModule.init(API_BASE);
  }

  // Search buttons — icon rail + sidebar
  const railSearchBtn = el('rail-search-btn');
  if (railSearchBtn) {
    railSearchBtn.addEventListener('click', () => {
      if (searchChatModule) searchChatModule.openSearch();
    });
  }

  // Rail tool buttons — delegate to sidebar tool buttons
  const _railToolMap = {
    'rail-compare':   'tool-compare-btn',
    'rail-research':  'tool-research-btn',
    'rail-cookbook':   'tool-cookbook-btn',
    'rail-tasks':     'tool-tasks-btn',
    'rail-calendar':  'tool-calendar-btn',
    'rail-notes':     'tool-code-btn',
    'rail-memory':    'tool-memory-btn',
    'rail-theme':     'tool-theme-btn',
    'rail-email':     'email-section-title',
  };
  Object.entries(_railToolMap).forEach(([railId, toolId]) => {
    const railBtn = el(railId);
    if (railBtn) {
      railBtn.addEventListener('click', () => {
        const toolBtn = el(toolId);
        if (toolBtn) toolBtn.click();
      });
    }
  });

  // Rail chats — click to open the completed background session
  const _railChatsBtn = el('rail-chats');
  if (_railChatsBtn) {
    _railChatsBtn.addEventListener('click', () => {
      const targetSid = _railChatsBtn.dataset.targetSession;
      if (targetSid && window.sessionModule) {
        window.sessionModule.selectSession(targetSid);
      }
      // Clear notification — session will call clearStreamComplete on load
      _railChatsBtn.classList.remove('rail-notify', 'rail-notify-success');
      delete _railChatsBtn.dataset.targetSession;
      _syncRailDynamic();
    });
  }

  // Rail documents — toggle doc panel on/off (not library)
  const _railDocsBtn = el('rail-documents');
  if (_railDocsBtn) {
    _railDocsBtn.addEventListener('click', () => {
      const ob = el('overflow-doc-btn');
      if (ob) ob.click();
    });
  }

  // The compact rail opens the same Settings window as the full sidebar.
  const _railSettings = el('rail-settings');
  if (_railSettings) _railSettings.addEventListener('click', () => settingsModule.open());

  // Rail: admin button
  const _railAdmin = el('rail-admin');
  if (_railAdmin) {
    _railAdmin.addEventListener('click', () => {
      // Try to open admin modal
      const adminBtn = document.querySelector('[data-modal="admin-modal"]') || el('tool-admin-btn');
      if (adminBtn) adminBtn.click();
    });
  }

  // Sync the contextual rail icons. Tool launchers (calendar/compare/cookbook/
  // research/gallery/tasks/archive/memory/notes/theme/email) are now
  // always-visible launchers, so only the doc + background-chat indicators
  // are shown/hidden dynamically here.
  function _syncRailDynamic() {
    // Show doc icon if panel is open OR session has documents
    const docPanelOpen = window.documentModule && window.documentModule.isPanelOpen();
    const docIndicator = el('doc-indicator-btn');
    const hasDocs = docIndicator && docIndicator.classList.contains('visible');
    const docOpen = docPanelOpen || hasDocs;
    const hasChatNotif = el('rail-chats')?.classList.contains('rail-notify');

    const _show = (id, visible) => { const b = el(id); if (b) b.style.display = visible ? '' : 'none'; };
    _show('rail-documents', docOpen);
    _show('rail-chats', !!hasChatNotif);
  }
  window._syncRailDynamic = _syncRailDynamic;
  _syncRailDynamic();
  const railIndicators = new MutationObserver(_syncRailDynamic);
  for (const indicator of [el('doc-indicator-btn'), el('rail-chats')]) {
    if (indicator) railIndicators.observe(indicator, { attributes: true, attributeFilter: ['class'] });
  }
  document.addEventListener('overflow-state-change', _syncRailDynamic);

  const sidebarSearchBtn = el('sidebar-search-btn');
  if (sidebarSearchBtn) {
    sidebarSearchBtn.addEventListener('click', () => {
      if (searchChatModule) searchChatModule.openSearch();
    });
  }
  // Modify form submit to handle special modes
  const chatForm = document.getElementById('chat-form');
  const originalSubmit = chatModule.handleChatSubmit;
  let _submitting = false;
  const _messageInput = document.getElementById('message') || document.getElementById('message-input');
  if (_messageInput) {
    _messageInput.addEventListener('focus', () => _bumpChatPriority(15000));
    _messageInput.addEventListener('input', () => _bumpChatPriority(15000));
    _messageInput.addEventListener('pointerdown', () => _bumpChatPriority(15000), { passive: true });
  }

  function handleSubmit(e) {
    if (e) e.preventDefault();
    _bumpChatPriority(30000);
    // The debounce protects a fresh send from duplicate form events, but it
    // must never swallow an immediate Stop click.  The send button enters its
    // streaming state before the first response bytes arrive, so a user can
    // legitimately click Stop during this 300ms window.  Let an empty
    // streaming submit through to chat.js; its abort path is idempotent.
    const _submitButton = document.querySelector('.send-btn');
    const _submitInput = document.getElementById('message') || document.getElementById('message-input');
    const _isImmediateStop = _submitButton?.dataset?.mode === 'streaming'
      && !((_submitInput?.value || '').trim());
    // Debounce: prevent double-submit while a request is being initiated.
    if (_submitting && !_isImmediateStop) return;
    if (!_isImmediateStop) {
      _submitting = true;
      // Release after a short delay (stream start sets its own isStreaming guard)
      setTimeout(() => { _submitting = false; }, 300);
    }

    // Compare mode: route submit to compare handler (same message to all panes)
    if (compareModule && compareModule.isActive()) {
      return compareModule.handleCompareSubmit(e);
    }

    // Group chat: route to group module
    if (groupModule && groupModule.isActive()) {
      console.log('[group] Submit intercepted');
      const msgInput = document.getElementById('message');
      const msg = msgInput ? msgInput.value.trim() : '';
      if (!msg) { console.log('[group] Empty message, skipping'); return; }
      console.log('[group] Sending:', msg);
      chatRenderer.hideWelcomeScreen();
      chatRenderer.addMessage('user', msg);
      msgInput.value = '';
      groupModule.sendMessage(msg);
      return;
    }

    chatRenderer.hideWelcomeScreen();
    return originalSubmit.call(chatModule, e);
  }

  chatForm.onsubmit = handleSubmit;

  // ── Dual-purpose send/mic button ──
  const sendBtn = document.querySelector('.send-btn');
  const messageInput = el('message');

  function _readComposerPromptHistory() {
    const chatBox = document.getElementById('chat-history');
    if (!chatBox) return [];
    return Array.from(chatBox.querySelectorAll('.msg-user'))
      .reverse()
      .map(msg => {
        const body = msg.querySelector('.body');
        return msg.dataset?.raw || (body ? body.textContent : '') || '';
      })
      .filter(Boolean);
  }

  if (messageInput && !messageInput._odysseusPromptRecallCapture) {
    messageInput._odysseusPromptRecallCapture = true;
    let recallHistory = [];
    let recallIndex = -1;
    let lastRecalled = '';
    const norm = (v) => String(v || '').replace(/\r\n/g, '\n').trimEnd();
    messageInput.addEventListener('input', () => {
      if (norm(messageInput.value) === norm(lastRecalled)) return;
      recallHistory = [];
      recallIndex = -1;
      lastRecalled = '';
      try { delete messageInput.dataset.odysseusRecallIndex; } catch {}
    }, true);
    messageInput.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
      if (window._ghostAutocomplete?.isActive?.()) return;
      const fresh = _readComposerPromptHistory();
      const history = fresh.length ? fresh : recallHistory;
      if (!history.length) return;
      const current = norm(messageInput.value);
      let currentIndex = current ? history.findIndex(item => norm(item) === current) : -1;
      if (current && currentIndex < 0 && current === norm(lastRecalled)) currentIndex = recallIndex;
      if (current && currentIndex < 0) {
        const markedIndex = Number(messageInput.dataset.odysseusRecallIndex);
        if (Number.isInteger(markedIndex) && markedIndex >= 0 && markedIndex < history.length) {
          currentIndex = markedIndex;
        }
      }
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.key === 'ArrowDown') {
        if (currentIndex < 0) return;
        const nextIndex = currentIndex - 1;
        if (nextIndex < 0) {
          recallHistory = history;
          recallIndex = -1;
          lastRecalled = '';
          try { delete messageInput.dataset.odysseusRecallIndex; } catch {}
          messageInput.value = '';
          try { messageInput.selectionStart = messageInput.selectionEnd = 0; } catch {}
          try { uiModule.autoResize(messageInput); } catch {}
          return;
        }
        const recalled = history[nextIndex];
        recallHistory = history;
        recallIndex = nextIndex;
        lastRecalled = recalled;
        try { messageInput.dataset.odysseusRecallIndex = String(nextIndex); } catch {}
        messageInput.value = recalled;
        try { messageInput.selectionStart = messageInput.selectionEnd = recalled.length; } catch {}
        try { uiModule.autoResize(messageInput); } catch {}
        return;
      }
      const nextIndex = currentIndex >= 0 ? Math.min(currentIndex + 1, history.length - 1) : 0;
      const recalled = history[nextIndex];
      if (!recalled) return;
      recallHistory = history;
      recallIndex = nextIndex;
      lastRecalled = recalled;
      try { messageInput.dataset.odysseusRecallIndex = String(nextIndex); } catch {}
      messageInput.value = recalled;
      try { messageInput.selectionStart = messageInput.selectionEnd = recalled.length; } catch {}
      try { uiModule.autoResize(messageInput); } catch {}
    }, true);
  }

  const _sendIcon = uiIcon("up",16,{"role":"inherit"});
  const _micIcon = uiIcon("microphone",16,{"role":"inherit"});
  const _stopIcon = uiIcon("stop",16,{"role":"inherit"});
  const _newChatIcon = uiIcon("add",16,{"role":"inherit"});

  // Expose icons globally so chat.js updateSubmitButton can use them
  window._odysseusBtnIcons = { send: _sendIcon, mic: _micIcon, stop: _stopIcon, newChat: _newChatIcon };

  function _isSttEnabled() {
    return voiceRecorderModule._sttProvider && voiceRecorderModule._sttProvider !== 'disabled';
  }

  function _hasAttachments() {
    return fileHandlerModule.getPendingCount && fileHandlerModule.getPendingCount() > 0;
  }

  function _updateStreamingSubmitButton() {
    if (!sendBtn || sendBtn.dataset.mode !== 'streaming') return false;
    const hasText = !!messageInput?.value.trim() || _hasAttachments();
    const nextPhase = hasText ? 'queue' : 'processing';
    if (sendBtn.dataset.phase === nextPhase) return true;
    sendBtn.dataset.phase = nextPhase;
    sendBtn.classList.remove('mic-mode', 'newchat-mode', 'newchat-expanded', 'anim-spin', 'anim-launch', 'anim-land');
    if (hasText) {
      sendBtn.innerHTML = _sendIcon;
      sendBtn.title = 'Send follow-up (Ctrl+Enter to queue)';
    } else {
      sendBtn.innerHTML = _stopIcon;
      sendBtn.title = 'Stop generation';
    }
    return true;
  }

  function _updateSendBtnIcon() {
    if (!sendBtn) return;
    if (sendBtn.dataset.mode === 'streaming') {
      _updateStreamingSubmitButton();
      return;
    }
    // Don't override if recording
    if (sendBtn.dataset.mode === 'recording') return;
    const prevMode = sendBtn.dataset.mode || '';
    const hasText = messageInput && messageInput.value.trim().length > 0;
    const hasFiles = _hasAttachments();
    let newMode;
    if (!hasText && !hasFiles && _isSttEnabled()) {
      clearTimeout(sendBtn._collapseTimer);
      sendBtn.innerHTML = _micIcon;
      sendBtn.title = 'Record voice';
      newMode = 'mic';
      sendBtn.classList.add('mic-mode');
      sendBtn.classList.remove('newchat-mode', 'newchat-expanded');
    } else if (!hasText && !hasFiles && !_isSttEnabled()) {
      clearTimeout(sendBtn._collapseTimer);
      // Group chat: always show send button, never newchat mode
      if (groupModule && groupModule.isActive()) {
        sendBtn.innerHTML = _sendIcon;
        sendBtn.title = 'Send to group';
        newMode = 'idle';
        sendBtn.classList.remove('mic-mode', 'newchat-mode', 'newchat-expanded');
      } else {
      // Check if we're already on a fresh empty session (welcome screen visible)
      const isEmptySession = document.getElementById('chat-container')?.classList.contains('welcome-active');
      if (isEmptySession) {
        // Already on new chat — show arrow in muted style (ready to type)
        sendBtn.innerHTML = _sendIcon;
        sendBtn.title = 'Send message';
        newMode = 'idle';
        sendBtn.classList.add('newchat-mode'); // muted gray style
        sendBtn.classList.remove('mic-mode', 'newchat-expanded');
        clearTimeout(sendBtn._expandTimer);
      } else {
        sendBtn.innerHTML = _newChatIcon + '<span class="send-btn-label">+ New</span>';
        sendBtn.title = 'New chat';
        newMode = 'newchat';
        sendBtn.classList.add('newchat-mode');
        sendBtn.classList.remove('mic-mode');
        // The button stays a 32px compact icon (no auto-expand to label —
        // the "+ New" label inside is for screen readers only; sighted users
        // see the spinning + on hover + the title tooltip).
        clearTimeout(sendBtn._expandTimer);
        sendBtn.classList.remove('newchat-expanded');
      }
      } // close group-else
    } else {
      newMode = 'send';
      clearTimeout(sendBtn._expandTimer);
      const wasExpanded = sendBtn.classList.contains('newchat-expanded');
      const wasNewchat = prevMode === 'newchat' || prevMode === 'mic';
      if (wasExpanded || wasNewchat) {
        // Collapse pill if expanded, then spin arrow in (same as + spin-in)
        if (wasExpanded) sendBtn.classList.remove('newchat-expanded');
        const delay = wasExpanded ? 300 : 0;
        setTimeout(() => {
          if (sendBtn.dataset.mode !== 'send') return;
          sendBtn.innerHTML = _sendIcon;
          sendBtn.title = 'Send message';
          sendBtn.classList.remove('mic-mode', 'newchat-mode', 'anim-spin-swap');
          sendBtn.classList.add('anim-spin');
          sendBtn.addEventListener('animationend', () => sendBtn.classList.remove('anim-spin'), { once: true });
        }, delay);
      } else {
        sendBtn.innerHTML = _sendIcon;
        sendBtn.title = 'Send message';
        sendBtn.classList.remove('mic-mode', 'newchat-mode', 'newchat-expanded', 'anim-spin', 'anim-launch', 'anim-land');
      }
    }
    // Animate icon spin — when switching TO newchat or mic (the + or mic
    // appearing). The previous `prevMode && ...` guard skipped this after
    // streaming ended (dataset.mode is reset to '' there, an empty falsy
    // string), which let the lingering anim-land class from the stop icon's
    // entry replay on the +, making it look like the + comes from below.
    // Never animate into send mode (arrow) — it should just appear instantly.
    if (newMode !== prevMode && (newMode === 'newchat' || newMode === 'mic')) {
      if (!sendBtn.classList.contains('anim-spin')) {
        sendBtn.classList.remove('anim-launch', 'anim-land');
        sendBtn.classList.add('anim-spin');
        sendBtn.addEventListener('animationend', () => sendBtn.classList.remove('anim-spin'), { once: true });
      }
    }
    sendBtn.dataset.mode = newMode;
  }

  if (sendBtn) {
    sendBtn.addEventListener('click', (e) => {
      e.preventDefault();

      // If recording, stop recording
      if (sendBtn.dataset.mode === 'recording' || voiceRecorderModule.getIsRecording()) {
        voiceRecorderModule.stopRecording();
        return;
      }

      const hasText = messageInput && messageInput.value.trim().length > 0;
      const hasFiles = _hasAttachments();

      if ((hasText || hasFiles) && chatModule.queueStreamingComposerRequest()) return;
      if (sendBtn.dataset.mode === 'streaming') {
        handleSubmit(e);
        return;
      }

      // New chat mode — empty input, no attachments, no STT
      if (!hasText && !hasFiles && sendBtn.dataset.mode === 'newchat') {
        if (sessionModule) {
          const sessions = sessionModule.getSessions();
          const currentId = sessionModule.getCurrentSessionId();
          const current = sessions.find(s => s.id === currentId);
          if (current && current.endpoint_url && current.model) {
            sessionModule.createDirectChat(current.endpoint_url, current.model, current.endpoint_id);
          } else {
            // Fallback to rail button
            const railNew = el('rail-new-session');
            if (railNew) railNew.click();
          }
        }
        return;
      }

      // If input is empty and STT is enabled, start recording
      if (!hasText && !hasFiles && _isSttEnabled()) {
        sendBtn.innerHTML = _stopIcon;
        sendBtn.title = 'Stop recording';
        sendBtn.dataset.mode = 'recording';
        sendBtn.classList.add('recording');
        const addition = fileHandlerModule.captureFileAddition();
        voiceRecorderModule.startRecording(
          (audioFile) => fileHandlerModule.addFiles([audioFile], {addition}),
          uiModule.showToast,
          uiModule.showError
        );
        return;
      }

      // Otherwise, send message
      handleSubmit(e);
    });
  }

  // Enter to send (shift+enter for newline), or new chat when empty
  if (messageInput) {
    messageInput.addEventListener('keydown', (e) => {
      if (e.defaultPrevented) return;
      const isMobile = _isMobileChatInput();

      if (_shouldQueueFromMobileEnter(e, messageInput) || (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isMobile)) {
        e.preventDefault();
        // Flush the debounced icon update so dataset.mode reflects the current
        // text state. Without this, a fast type-and-Enter would still see the
        // stale 'newchat' mode and open a new chat instead of sending.
        try { _updateSendBtnIcon(); } catch {}
        if (sendBtn && sendBtn.dataset.mode === 'newchat') {
          const railNew = el('rail-new-session');
          if (railNew) railNew.click();
          return;
        }
        if (_submitComposerFollowUp(e.ctrlKey && !e.altKey && !e.metaKey, messageInput)) return;
        _submitChatFormDirect(document.getElementById('chat-form'));
      }
    });
  }

  // Update the send button and compact plan indicator as the draft changes
  if (messageInput) {
    const _debouncedUpdateIcon = uiModule.debounce(_updateSendBtnIcon, 50);
    const syncPlanStatus = () => {
      const text = messageInput.value.trim();
      el('plan-mode-status')?.classList.toggle('plan-mode-status-autohide',
        (_isMobileChatInput() && !!text) || text.replace(/\s/g, '').length >= 23);
    };
    window.syncComposerPlanStatus = syncPlanStatus;
    syncPlanStatus();
    messageInput.addEventListener('input', () => {
      syncPlanStatus();
      if (sendBtn && sendBtn.dataset.mode === 'streaming') {
        _updateSendBtnIcon();
      } else {
        _debouncedUpdateIcon();
      }
    }, { passive: true });
  }

  // Collapse "New Session" label on scroll
  const _chatScroll = document.getElementById('chat-container');
  if (_chatScroll && sendBtn) {
    _chatScroll.addEventListener('scroll', () => {
      if (sendBtn.classList.contains('newchat-expanded')) {
        sendBtn.classList.remove('newchat-expanded');
      }
    }, { passive: true });
  }

  // Expose globally so voiceRecorder can trigger update after async fetch
  window._updateSendBtnIcon = _updateSendBtnIcon;

  // Initial icon state
  _updateSendBtnIcon();

  // Auto-focus input on load
  if (messageInput) {
    setTimeout(() => messageInput.focus(), 100);
  }

  // Add drag and drop handlers for the chat container
  const chatContainer = el('chat-container');

  // Prevent default to allow drop
  const chatInputBar = chatContainer.querySelector('.chat-input-bar');
  function _showDropHighlight() {
    chatContainer.style.backgroundColor = 'rgba(0, 170, 255, 0.1)';
    chatContainer.style.transition = 'background-color 0.2s ease';
    if (chatInputBar) {
      chatInputBar.style.outline = '2px dashed color-mix(in srgb, var(--accent, #0af) 50%, transparent)';
      chatInputBar.style.outlineOffset = '-2px';
      chatInputBar.style.background = 'color-mix(in srgb, var(--accent, #0af) 8%, var(--bg))';
      chatInputBar.style.transition = 'outline 0.2s ease, background 0.2s ease';
    }
  }
  function _hideDropHighlight() {
    chatContainer.style.backgroundColor = '';
    if (chatInputBar) {
      chatInputBar.style.outline = '';
      chatInputBar.style.outlineOffset = '';
      chatInputBar.style.background = '';
    }
  }

  chatContainer.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.stopPropagation();
    _showDropHighlight();
  });

  chatContainer.addEventListener('drop', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    _hideDropHighlight();
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    const added = await fileHandlerModule.addFiles(files);
    if (added) uiModule.showToast(`Added ${added} file${added > 1 ? 's' : ''} to chat`);
  });

  chatContainer.addEventListener('dragleave', (e) => {
    e.preventDefault();
    _hideDropHighlight();
  });
  
  // Make the attachment strip also a drop target
  const attachStrip = el('attach-strip');
  attachStrip.addEventListener('dragover', (e) => {
    e.preventDefault();
    attachStrip.style.backgroundColor = 'rgba(0, 170, 255, 0.1)';
    attachStrip.style.borderRadius = '4px';
  });
  
  attachStrip.addEventListener('drop', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    attachStrip.style.backgroundColor = '';
    
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    const added = await fileHandlerModule.addFiles(files);

    if (added) uiModule.showToast(`Added ${added} file${added > 1 ? 's' : ''} to chat`);

  });
  
  attachStrip.addEventListener('dragleave', (e) => {
    e.preventDefault();
    attachStrip.style.backgroundColor = '';
  });

  // ── Compare-mode file drop shield ──────────────────────────────────────────
  // Compare reuses #chat-container, but each pane renders into a sandboxed
  // <iframe>. Iframes swallow drag-and-drop events: a file dropped on a pane is
  // handled by the iframe, not the parent, so the browser loads the file *inside
  // the pane* ("behind" the app) instead of attaching it. The chatContainer drop
  // handler above never sees it because the event doesn't bubble out of the frame.
  //
  // Fix: while a file drag is active in Compare, raise a single full-window shield
  // that sits above every pane/iframe and becomes the drop target. The drop then
  // lands on the parent document and we route the files into the shared composer
  // (the same pending-files pipeline the picker and paste use). Scoped to Compare
  // via the .compare-active class, so normal chat and the tool dropzones (gallery,
  // RAG, document editor, …) are unaffected.
  let _cmpDropShield = null;
  const _isFileDrag = (e) => {
    const types = e.dataTransfer && e.dataTransfer.types;
    return !!types && Array.prototype.indexOf.call(types, 'Files') !== -1;
  };
  const _compareActive = () => {
    const c = el('chat-container');
    return !!c && c.classList.contains('compare-active');
  };
  const _showCmpShield = () => {
    if (!_cmpDropShield) {
      _cmpDropShield = document.createElement('div');
      _cmpDropShield.id = 'compare-drop-shield';
      _cmpDropShield.setAttribute('aria-hidden', 'true');
      _cmpDropShield.style.cssText = 'position:fixed;inset:0;z-index:2147483646;' +
        'display:none;align-items:center;justify-content:center;' +
        'background:color-mix(in srgb, var(--accent, #0af) 16%, rgba(0,0,0,0.5));' +
        'backdrop-filter:blur(2px);';
      const _box = document.createElement('div');
      _box.style.cssText = 'pointer-events:none;border:2px dashed rgba(255,255,255,0.9);' +
        'border-radius:14px;padding:20px 28px;background:rgba(0,0,0,0.4);' +
        'font:600 16px/1.4 system-ui,sans-serif;color:#fff;';
      _box.textContent = 'Drop files to attach';
      _cmpDropShield.appendChild(_box);
      document.body.appendChild(_cmpDropShield);
    }
    _cmpDropShield.style.display = 'flex';
  };
  const _hideCmpShield = () => { if (_cmpDropShield) _cmpDropShield.style.display = 'none'; };
  // Capture phase so we raise the shield before the pointer reaches an iframe.
  window.addEventListener('dragenter', (e) => {
    if (_isFileDrag(e) && _compareActive()) _showCmpShield();
  }, true);
  window.addEventListener('dragover', (e) => {
    if (!_isFileDrag(e) || !_compareActive()) return;
    e.preventDefault();                       // mark as a valid drop target
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    _showCmpShield();
  }, true);
  window.addEventListener('dragleave', (e) => {
    // Hide only when the drag actually leaves the window (no relatedTarget).
    if (_compareActive() && !e.relatedTarget) _hideCmpShield();
  }, true);
  window.addEventListener('dragend', _hideCmpShield, true);
  window.addEventListener('drop', async (e) => {
    if (!_isFileDrag(e) || !_compareActive()) return;
    e.preventDefault();
    e.stopPropagation();
    _hideCmpShield();
    const files = Array.from(e.dataTransfer.files || []);
    if (!files.length) return;
    const added = await fileHandlerModule.addFiles(files);
    if (added) uiModule.showToast(`Added ${added} file${added > 1 ? 's' : ''} to attach`);
  }, true);

  // Load initial data
  presetsModule.loadPresets(uiModule.showError);

  if (sessionModule) {
    sessionModule.initDependencies({
      API_BASE: API_BASE,
      el: el,
      showToast: uiModule.showToast,
      showError: uiModule.showError,
      addMessage: chatModule.addMessage,
      renderContent: markdownModule.renderContent,
      scrollHistory: uiModule.scrollHistoryInstant
    });

    // Load sessions first (critical path) — remove loader when done
    let sessionsLoaded = false;
    sessionModule.loadSessions()
      .then((loaded) => { sessionsLoaded = loaded === true; })
      .catch(e => console.warn('loadSessions error:', e))
      .finally(() => {
        const loader = document.getElementById('app-loader');
        if (loader) {
          loader.style.pointerEvents = 'none';
          loader.style.opacity = '0';
          setTimeout(() => {
            loader.remove();
            if (sessionsLoaded) window.__openClankShellMounted?.(true);
          }, 300);
        } else if (sessionsLoaded) {
          window.__openClankShellMounted?.(true);
        }
        // Fire any URL route opener now that sessions + module wiring are
        // ready. Deferred from up top of init for exactly this reason.
        if (window._odysseusRouteOpener) {
          try { window._odysseusRouteOpener(); } catch (_) {}
          window._odysseusRouteOpener = null;
        }
      });
  } else {
    console.error('Session module not loaded!');
  }

  const runNonCriticalStartup = (fn, delay = 4000) => {
    let tries = 0;
    const run = () => {
      const busy = !!window.__odysseusChatBusy
        || Date.now() < (window.__odysseusChatBusyUntil || 0)
        || !!document.querySelector('.send-btn[data-mode="streaming"], .send-btn.send-pending');
      if (busy && tries < 12) {
        tries += 1;
        setTimeout(run, 2500);
        return;
      }
      try { fn(); } catch (e) { console.warn('non-critical startup task failed:', e); }
    };
    setTimeout(() => {
      if ('requestIdleCallback' in window) {
        window.requestIdleCallback(run, { timeout: 5000 });
      } else {
        run();
      }
    }, delay);
  };

  // Non-critical startup work must not compete with first paint, chat send, or
  // chat switching. Panels load their own data when opened; these are only warmups.
  runNonCriticalStartup(() => {
    modelsModule.refreshModels(false).then(() => {
      try { sessionModule.updateModelPicker(); } catch (_) {}
    }).catch(() => {});
  }, 3500);
  runNonCriticalStartup(() => modelsModule.refreshProviders(), 6500);
  runNonCriticalStartup(() => ragModule.loadPersonalDocs(), 9000);
	  runNonCriticalStartup(() => memoryModule.loadMemories(), 12000);

	  // Ensure proper initial state
	  voiceRecorderModule.init();
	  if (censorModule) censorModule.init();

	  // ── Mobile pull-to-refresh for the active chat ──
	  (function initMobileChatPullRefresh() {
	    const historyEl = document.getElementById('chat-history');
	    const container = document.getElementById('chat-container');
	    if (!historyEl || !container || !('ontouchstart' in window || navigator.maxTouchPoints > 0)) return;

	    const THRESHOLD = 72;
	    const MAX_PULL = 104;
	    let startY = 0;
	    let pullY = 0;
	    let tracking = false;
	    let refreshing = false;
	    let spinner = null;
	    const indicator = document.createElement('div');
	    indicator.className = 'chat-pull-refresh';
	    indicator.setAttribute('aria-hidden', 'true');
	    indicator.innerHTML = '<div class="chat-pull-refresh-spinner"></div>';
	    container.prepend(indicator);
	    const spinnerMount = indicator.querySelector('.chat-pull-refresh-spinner');
	    try {
	      spinner = spinnerModule.createWhirlpool(18);
	      spinnerMount.replaceChildren(spinner.element);
	    } catch (_) {}

	    function setPull(px, active = false) {
	      pullY = Math.max(0, Math.min(MAX_PULL, px));
	      const pct = Math.min(1, pullY / THRESHOLD);
	      indicator.style.setProperty('--pull-refresh-y', `${pullY}px`);
	      indicator.style.setProperty('--pull-refresh-progress', `${pct}`);
	      indicator.classList.toggle('is-visible', active || refreshing || pullY > 2);
	      indicator.classList.toggle('is-ready', pct >= 1 && !refreshing);
	      indicator.classList.toggle('is-refreshing', refreshing);
	    }

	    async function runRefresh() {
	      if (refreshing) return;
	      if (_isForegroundChatBusy()) {
	        setPull(0, false);
	        return;
	      }
	      refreshing = true;
	      setPull(THRESHOLD, true);
	      const safetyTimer = setTimeout(() => {
	        refreshing = false;
	        setPull(0, false);
	      }, 8000);
	      try {
	        const sid = sessionModule && sessionModule.getCurrentSessionId && sessionModule.getCurrentSessionId();
	        if (sid && sessionModule.selectSession) {
	          await sessionModule.selectSession(sid, { keepSidebar: true, showLoading: false, immediateLoading: true });
	        } else if (sessionModule && sessionModule.loadSessions) {
	          await sessionModule.loadSessions();
	        }
	      } catch (err) {
	        console.warn('pull refresh failed:', err);
	      } finally {
	        clearTimeout(safetyTimer);
	        refreshing = false;
	        setPull(0, false);
	      }
	    }

	    historyEl.addEventListener('touchstart', (e) => {
	      if (refreshing || window.innerWidth > 768) return;
	      if (document.querySelector('.modal:not(.hidden)')) return;
	      if (historyEl.scrollTop > 0) return;
	      if (e.target && e.target.closest && e.target.closest('.chat-input-bar, textarea, input, button, select, a')) return;
	      tracking = true;
	      startY = e.touches[0].clientY;
	      setPull(0, false);
	    }, { passive: true });

	    historyEl.addEventListener('touchmove', (e) => {
	      if (!tracking || refreshing) return;
	      const dy = e.touches[0].clientY - startY;
	      if (dy <= 0) {
	        setPull(0, false);
	        return;
	      }
	      if (historyEl.scrollTop <= 0) {
	        e.preventDefault();
	        setPull(dy * 0.62, true);
	      }
	    }, { passive: false });

	    historyEl.addEventListener('touchend', () => {
	      if (!tracking) return;
	      tracking = false;
	      if (pullY >= THRESHOLD) runRefresh();
	      else setPull(0, false);
	    }, { passive: true });

	    historyEl.addEventListener('touchcancel', () => {
	      tracking = false;
	      if (!refreshing) setPull(0, false);
	    }, { passive: true });
	  })();

	  // Auto-focus message input on load
	  const msgEl = document.getElementById('message');
  if (msgEl) msgEl.focus();
  
  // Initialize mouse-based drag for sidebar sections
  const sidebar = document.getElementById('sidebar');
  const sidebarInner = sidebar ? sidebar.querySelector('.sidebar-inner') : sidebar;

  // ── Subtle elastic overscroll for sidebar ──
  if (sidebarInner) {
    const MAX_PULL = 8;
    let _overscroll = 0;
    let _resetTimer = null;
    sidebarInner.addEventListener('wheel', (e) => {
      const el = sidebarInner;
      const atTop = el.scrollTop <= 0 && e.deltaY < 0;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1 && e.deltaY > 0;
      if (!atTop && !atBottom) { _overscroll = 0; return; }
      // Accumulate overscroll with diminishing returns
      _overscroll += Math.abs(e.deltaY) * 0.15;
      const pull = Math.min(_overscroll, MAX_PULL);
      const dir = atTop ? 1 : -1;
      el.style.transition = 'none';
      el.style.transform = `translateY(${dir * pull}px)`;
      // Reset after scrolling stops
      clearTimeout(_resetTimer);
      _resetTimer = setTimeout(() => {
        el.style.transition = 'transform 0.3s cubic-bezier(0.25, 1, 0.5, 1)';
        el.style.transform = '';
        _overscroll = 0;
      }, 120);
    }, { passive: true });
  }

  // ── Global touch-scroll guard for sidebar ──
  // Suppress click events when the user was scrolling (finger moved).
  // This prevents accidental session/model/setting selection while swiping.
  if (sidebarInner && 'ontouchstart' in window) {
    let _sidebarTouchMoved = false;
    let _sidebarTouchStartY = 0;
    sidebarInner.addEventListener('touchstart', (e) => {
      _sidebarTouchMoved = false;
      _sidebarTouchStartY = e.touches[0].clientY;
    }, { passive: true });
    sidebarInner.addEventListener('touchmove', (e) => {
      // Only flag as scroll if finger moved more than 8px vertically
      if (Math.abs(e.touches[0].clientY - _sidebarTouchStartY) > 8) {
        _sidebarTouchMoved = true;
      }
    }, { passive: true });
    sidebarInner.addEventListener('click', (e) => {
      if (_sidebarTouchMoved) {
        e.stopPropagation();
        e.preventDefault();
        _sidebarTouchMoved = false;
      }
    }, true); // capture phase — intercepts before any child handlers
  }

  // Section collapse/expand + drag reorder (extracted to js/section-management.js)
  initSectionCollapse(Storage);
  initSectionDrag(Storage, loadUIVis);
  
  // Handle drag over and out for individual sections
  const sections = document.querySelectorAll('.section[draggable="true"]');
  sections.forEach(section => {
    section.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      
      // Only show visual feedback if we're not dragging over the active element
      const activeId = e.dataTransfer.getData('text/plain');
      if (activeId && activeId !== section.id) {
        section.setAttribute('dnd-over', 'true');
      }
    });
    
    section.addEventListener('dragleave', (e) => {
      // Check if we're actually leaving the element
      const rect = section.getBoundingClientRect();
      if (e.clientY < rect.top || e.clientY > rect.bottom || 
          e.clientX < rect.left || e.clientX > rect.right) {
        section.setAttribute('dnd-over', 'false');
      }
    });
  });
  
  // Restore saved order on load
  const savedOrder = Storage.get(Storage.KEYS.SECTION_ORDER);
  if (savedOrder) {
    try {
      const order = JSON.parse(savedOrder);
      const innerContainer = sidebarInner || document.getElementById('sidebar');

      // Create a document fragment to minimize reflows
      const fragment = document.createDocumentFragment();

      // First, collect all sections in the desired order
      for (const id of order) {
        const section = document.getElementById(id);
        if (section) {
          fragment.appendChild(section);
        }
      }

      // Append any remaining sections (in case new ones were added)
      sections.forEach(section => {
        if (!order.includes(section.id)) {
          fragment.appendChild(section);
        }
      });

      // Finally, add all sections back to the container
      innerContainer.appendChild(fragment);
    } catch (e) {
      console.error('Failed to restore sidebar order:', e);
    }
  }
  
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startOdysseusApp, { once: true });
} else {
  startOdysseusApp();
}
