// static/js/chatStream.js
// SSE event handlers extracted from chat.js handleChatSubmit
// Handles: ui_control events, background stream management

import uiModule from './ui.js';
import Storage from './storage.js';
import themeModule from './theme.js';
import markdownModule from './markdown.js';
import sessionModule from './sessions.js';
import documentModule from './document.js?v=20260722emailfastindex1';
import { openBlankImage } from './copal.js';
import { continuityScopeCurrent, focusCurrentQuestion } from './chatContinuityPanel.js';

function notificationText(source, subject) {
  const label = window.openClankI18n?.t(source) ?? source;
  return subject === undefined ? label : label.replace('{0}', () => subject);
}

function notificationScopeCurrent(scope, sessionId) {
  return !!scope && scope.chat === sessionId && continuityScopeCurrent(scope, {chat:false}) &&
    !!sessionModule?.getSessions()?.some(s => s.id === sessionId);
}
function openNotificationChat(scope, sessionId) {
  if (!notificationScopeCurrent(scope, sessionId)) return;
  window.focus();
  if (sessionModule.getCurrentSessionId() !== sessionId) sessionModule.selectSession(sessionId);
}

// Bounded presentation-only deduplication; these IDs confer no question authority.
const questionNotices = new Map();
function retireQuestionNotice(event) {
  const value = event?.detail || {};
  if (value.kind !== 'question' || typeof value.sessionId !== 'string' || typeof value.requestId !== 'string') return;
  for (const item of questionNotices.values()) {
    if (item.chat === value.sessionId && (item.requestID === value.requestId || item.cardID === value.requestId)) {
      item.active = false;
      try { item.notice.close(); } catch (_) {}
    }
  }
}
function clearQuestionNotices() {
  for (const item of questionNotices.values()) { item.active = false; try { item.notice.close(); } catch (_) {} }
  questionNotices.clear();
}
document.addEventListener('odysseus:interactive-resolved', retireQuestionNotice);
document.addEventListener('openclank:auth-context-changed', clearQuestionNotices);
window.addEventListener('openclank:auth-context-changed', clearQuestionNotices);

/** An actual SSE can suggest attention; only the later current card can be focused. */
export function notifyBackgroundQuestion(scope, hostChat, value) {
  const valid = item => typeof item === 'string' && item.length > 0 && new TextEncoder().encode(item).length <= 256;
  if (!scope || !continuityScopeCurrent(scope, {chat:false}) || scope.chat !== hostChat ||
      value?.session_id !== hostChat || !valid(value?.request_id) ||
      (value.native_request_id !== undefined && value.native_request_id !== null && !valid(value.native_request_id)) ||
      !sessionModule?.getSessions()?.some(item => item.id === hostChat) ||
      (!document.hidden && sessionModule.getCurrentSessionId() === hostChat) ||
      !('Notification' in window) || Notification.permission !== 'granted') return;
  const requestID = value.request_id, cardID = value.native_request_id || requestID;
  const key = JSON.stringify([scope.account, scope.authEpoch, hostChat, requestID, cardID]);
  if (questionNotices.has(key)) return;
  let notice;
  try { notice = new Notification(notificationText('Chat needs attention'), { body: notificationText('A chat has a question.') }); }
  catch (_) { return; }
  const item = { chat:hostChat, requestID, cardID, active:true, notice };
  questionNotices.set(key,item);
  if (questionNotices.size > 128) {
    const oldest = questionNotices.keys().next().value, previous = questionNotices.get(oldest);
    if (previous) { previous.active = false; try { previous.notice.close(); } catch (_) {} }
    questionNotices.delete(oldest);
  }
  notice.onclick = () => { void (async () => {
    try {
      if (!item.active || !continuityScopeCurrent(scope,{chat:false}) || !sessionModule.getSessions()?.some(row => row.id === hostChat)) return;
      window.focus();
      if (sessionModule.getCurrentSessionId() !== hostChat &&
          !(await sessionModule.selectSession(hostChat, {awaitSessionState:true}))) return;
      if (!item.active || !continuityScopeCurrent(scope) || sessionModule.getCurrentSessionId() !== hostChat) return;
      if (!focusCurrentQuestion(scope,hostChat,requestID,cardID)) uiModule.showToast('The question card is unavailable.', 3000);
    } catch (_) {
      if (continuityScopeCurrent(scope,{chat:false})) uiModule.showToast('The question card is unavailable.', 3000);
    } finally { try { notice.close(); } catch (_) {} }
  })(); };
  setTimeout(() => { try { notice.close(); } catch (_) {} }, 10000);
}

/**
 * Handle a ui_control SSE event — AI-driven UI manipulation.
 * Extracted from the duplicated ui_control + tool_output.ui_event handlers.
 */
export function handleUIControl(uiData) {
  var uiEvent = uiData.ui_event || uiData;
  var esc = uiModule.esc;

  try {
    if (uiEvent === 'toggle' || uiData.ui_event === 'toggle') {
      var toggleMap = {
        web: 'web-toggle', bash: 'bash-toggle', rag: 'rag-toggle',
        research: 'research-toggle', incognito: 'incognito-toggle',
      };
      var btnMap = {
        web: 'web-toggle-btn', bash: 'bash-toggle-btn', rag: 'rag-indicator-btn',
      };
      var chkId = toggleMap[uiData.toggle_name];
      var btnId = btnMap[uiData.toggle_name];
      if (uiData.toggle_name === 'rag' && window._syncRagIndicator) {
        window._syncRagIndicator(!!uiData.state);
      } else {
        if (chkId) {
          var chk = document.getElementById(chkId);
          if (chk) chk.checked = !!uiData.state;
        }
        if (btnId) {
          var btn = document.getElementById(btnId);
          if (btn) btn.classList.toggle('active', !!uiData.state);
        }
      }
      var ts = Storage.getJSON(Storage.KEYS.TOGGLES, {});
      ts[uiData.toggle_name] = !!uiData.state;
      Storage.setJSON(Storage.KEYS.TOGGLES, ts);

    } else if (uiEvent === 'switch_model' || uiData.ui_event === 'switch_model') {
      var modelDisplay = document.querySelector('.current-model-name, #current-model');
      if (modelDisplay) modelDisplay.textContent = uiData.model;

    } else if (uiEvent === 'set_theme' || uiData.ui_event === 'set_theme') {
      var tm = themeModule;
      if (tm && tm.THEMES && tm.applyTheme) {
        var themeName = uiData.theme_name;
        if (themeName === 'chatgpt') themeName = 'gpt';  // renamed preset
        var customThemes = tm.getCustomThemes ? tm.getCustomThemes() : {};
        var colors = tm.THEMES[themeName] || customThemes[themeName] || uiData.colors;
        if (colors) {
          tm.applyTheme(themeName, colors);
        }
      }

    } else if (uiEvent === 'create_theme' || uiData.ui_event === 'create_theme') {
      var tm2 = themeModule;
      if (tm2 && tm2.applyColors && tm2.save) {
        var colors2 = uiData.colors;
        var name = uiData.theme_name || 'custom';
        if (colors2) {
          tm2.applyColors(colors2);
          tm2.save(name, colors2);
          // Background effects (animated pattern / frosted glass) the model
          // optionally set — apply them live and persist with the theme so
          // they survive re-applying it later.
          var bg = uiData.bg || null;
          var opts = {};
          if (bg) {
            if (bg.pattern && tm2.applyBgPattern) { tm2.applyBgPattern(bg.pattern); opts.bgPattern = bg.pattern; }
            if (bg.effectColor && tm2.applyBgEffectColor) { tm2.applyBgEffectColor(bg.effectColor); opts.bgEffectColor = bg.effectColor; }
            if (bg.effectIntensity != null && tm2.applyBgEffectIntensity) { tm2.applyBgEffectIntensity(bg.effectIntensity); opts.bgEffectIntensity = bg.effectIntensity; }
            if (bg.effectSize != null && tm2.applyBgEffectSize) { tm2.applyBgEffectSize(bg.effectSize); opts.bgEffectSize = bg.effectSize; }
            if (bg.frosted != null && tm2.applyFrostedGlass) { tm2.applyFrostedGlass(bg.frosted); opts.frosted = bg.frosted; }
          }
          if (tm2.saveCustomTheme) tm2.saveCustomTheme(name, colors2, Object.keys(opts).length ? opts : undefined);
        }
      }

    } else if (uiEvent === 'highlight' || uiData.ui_event === 'highlight') {
      document.querySelectorAll('.odysseus-highlight').forEach(function(e) { e.classList.remove('odysseus-highlight'); });
      document.querySelectorAll('.odysseus-hl-label').forEach(function(e) { e.remove(); });
      var target = document.querySelector(uiData.selector);
      if (target) {
        target.classList.add('odysseus-highlight');
        target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        if (uiData.label) {
          var lbl = document.createElement('div');
          lbl.className = 'odysseus-hl-label';
          lbl.textContent = uiData.label;
          if (!target.style.position) target.style.position = 'relative';
          target.appendChild(lbl);
        }
      }

    } else if (uiEvent === 'clear_highlight' || uiData.ui_event === 'clear_highlight') {
      document.querySelectorAll('.odysseus-highlight').forEach(function(e) { e.classList.remove('odysseus-highlight'); });
      document.querySelectorAll('.odysseus-hl-label').forEach(function(e) { e.remove(); });

    } else if (uiEvent === 'research_started' || uiData.ui_event === 'research_started') {
      // Agent kicked off deep research — adopt the session into the
      // sidebar immediately so the user sees it without waiting for
      // the 12s active-poll.
      var rsid = uiData.research_session_id || uiData.session_id;
      if (rsid) {
        import('./research/jobs.js').then(function(mod) {
          var fn = mod.adoptSession || (mod.default && mod.default.adoptSession);
          if (fn) fn(rsid);
        }).catch(function(){});
        // The clickable "Open in Deep Research" link is now emitted by the
        // agent loop as a `#research-<id>` markdown anchor in the assistant's
        // response text — it renders as a regular clickable chat link AND
        // persists across refresh (saved with the message). No ephemeral
        // chip injection needed here anymore.
      }

    } else if (uiEvent === 'open_panel' || uiData.ui_event === 'open_panel') {
      var panel = uiData.panel;
      if (panel === 'documents') {
        import('./documentLibrary.js').then(function(mod) {
          var fn = mod.openLibrary || (mod.default && mod.default.openLibrary);
          if (fn) fn();
        }).catch(function(){});
      } else if (panel === 'files' || panel === 'gallery') {
        import('./files.js').then(function(mod) {
          var fn = mod.open || (mod.default && mod.default.open);
          if (fn) fn();
        }).catch(function(){});
      } else if (panel === 'imps') {
        openBlankImage({name:'Imps'}).catch(function(error) {
          uiModule.showToast?.(error.message || 'Unable to open the image editor');
        });
      } else if (panel === 'email') {
        import('./emailLibrary.js?v=20260722emailfastindex1').then(function(mod) {
          var fn = mod.openEmailLibrary || (mod.default && mod.default.openEmailLibrary);
          if (fn) fn();
        }).catch(function(){});
      } else if (panel === 'sessions') {
        import('./sessions.js').then(function(mod) {
          var fn = mod.openLibrary || (mod.default && mod.default.openLibrary);
          if (fn) fn();
        }).catch(function(){});
      } else if (panel === 'cookbook') {
        import('./cookbook.js').then(function(mod) {
          var fn = mod.open || (mod.default && mod.default.open);
          if (fn) fn();
        }).catch(function(){});
      } else if (panel === 'notes') {
        import('./notes.js').then(function(mod) {
          var fn = mod.openPanel || mod.openNotes || (mod.default && (mod.default.openPanel || mod.default.openNotes));
          if (fn) fn();
        }).catch(function(){});
      } else if (panel === 'memories' || panel === 'skills' || panel === 'settings') {
        // These live in the sidebar / settings drawer — most just need
        // an existing button click.
        var ids = { memories: 'tool-memory-btn', skills: 'skills-btn', settings: 'open-settings-btn' };
        var btn = document.getElementById(ids[panel]);
        if (btn) btn.click();
      }

    } else if (uiEvent === 'open_email_reply' || uiData.ui_event === 'open_email_reply') {
      try {
        var activeCtx = documentModule && documentModule.getActiveEmailComposerContext
          ? documentModule.getActiveEmailComposerContext()
          : null;
        var sameActiveDraft = activeCtx
          && String(activeCtx.sourceUid || '') === String(uiData.uid || '')
          && String(activeCtx.sourceFolder || 'INBOX') === String(uiData.folder || 'INBOX');
        var existingDocId = sameActiveDraft && activeCtx.docId
          ? activeCtx.docId
          : (documentModule && documentModule.findEmailDocId
            ? documentModule.findEmailDocId(uiData.uid, uiData.folder || 'INBOX')
            : null);
        if (existingDocId && documentModule.replaceEmailReplyBody) {
          if (documentModule.loadDocument) documentModule.loadDocument(existingDocId);
          documentModule.replaceEmailReplyBody(existingDocId, uiData.body || '', { force: true });
          if (uiModule && uiModule.showToast) uiModule.showToast('Wrote reply into the open email');
          return;
        }
      } catch (e) {
        console.warn('open_email_reply existing draft update failed:', e);
      }
      import('./emailInbox.js?v=20260722emailfastindex1').then(function(mod) {
        var fn = mod.openReplyDraft || (mod.default && mod.default.openReplyDraft);
        if (fn) fn(uiData.uid, uiData.folder || 'INBOX', uiData.mode || 'reply', uiData.body || '');
      }).catch(function(e) {
        console.warn('open_email_reply failed:', e);
      });
    }
  } catch(e) {
    console.warn('ui_control handler error:', e);
  }
}

/**
 * Notify user when a background stream completes.
 */
export function notifyStreamComplete(sessionId, query, scope) {
  if (!notificationScopeCurrent(scope, sessionId)) return;
  var isHidden = document.hidden;
  var isOtherSession = sessionModule && sessionModule.getCurrentSessionId() !== sessionId;
  if (!isHidden && !isOtherSession) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  var body = query ? notificationText('Response to “{0}” is ready', query.substring(0, 60)) : notificationText('Your chat response has completed');
  var notification = new Notification(notificationText('Response Complete'), {
    body: body,
    tag: 'stream-' + sessionId,
  });
  notification.onclick = function() {
    openNotificationChat(scope, sessionId);
    notification.close();
  };
  setTimeout(function() { notification.close(); }, 10000);
}

/**
 * Insert a clickable in-chat toast when a background stream finishes.
 */
export function insertStreamDoneToast(sessionId, query, scope) {
  if (!notificationScopeCurrent(scope, sessionId)) return;
  var box = document.getElementById('chat-history');
  if (!box) return;
  var sessions = sessionModule ? sessionModule.getSessions() : [];
  var sess = sessions.find(function(s) { return s.id === sessionId; });
  var name = sess ? sess.name : 'another session';
  var preview = query ? '"' + query.substring(0, 50) + (query.length > 50 ? '...' : '') + '"' : '';
  var div = document.createElement('div');
  div.className = 'msg msg-system stream-done-toast';
  div.innerHTML = '<div class="body">'
    + '<span class="stream-done-indicator">●</span>'
    + '<span>Response ready in <strong>' + (name || 'session').replace(/</g, '&lt;') + '</strong>'
    + (preview ? ' &mdash; ' + preview.replace(/</g, '&lt;') : '')
    + '</span>'
    + '</div>';
  div.addEventListener('click', function() {
    if (notificationScopeCurrent(scope, sessionId)) sessionModule.selectSession(sessionId);
  });
  box.appendChild(div);
  uiModule.scrollHistory();
}

/**
 * Notify when research completes (browser notification).
 */
export function notifyResearchComplete(sessionId, query, scope) {
  if (!notificationScopeCurrent(scope, sessionId)) return;
  var isHidden = document.hidden;
  var isOtherSession = sessionModule && sessionModule.getCurrentSessionId() !== sessionId;
  if (!isHidden && !isOtherSession) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  var body = query ? notificationText('Research on “{0}” is ready', query.substring(0, 60)) : notificationText('Your deep research has completed');
  var notification = new Notification(notificationText('Research Complete'), {
    body: body,
    tag: 'research-' + sessionId,
  });
  notification.onclick = function() {
    openNotificationChat(scope, sessionId);
    notification.close();
  };
  setTimeout(function() { notification.close(); }, 10000);
}

const chatStream = {
  handleUIControl,
  notifyStreamComplete,
  notifyBackgroundQuestion,
  insertStreamDoneToast,
  notifyResearchComplete,
};

export default chatStream;
