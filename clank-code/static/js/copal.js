import { createCopalAccountScope } from './copal/accountScope.js';
import { beginNoteCreation, confirmedNote } from './humanActivity.js';
import { createCopalLauncher } from './copal/launcher.js';
import { createCopalSourceEvents } from './copal/sourceEvents.js';
import { createJournalSurface } from './copal/journalSurface.js';
import { createDocumentMutations } from './copal/documentMutations.js';
import { createEditorDock } from './copal/editorDock.js';
import { createResourceHandoffs } from './copal/resourceHandoffs.js';
import { createDocumentLinks } from './copal/documentLinks.js';
import { createGraphSurface } from './copal/graphSurface.js';
import { recordPresentation, acknowledgeVisible, achievementOwner } from './achievementProducer.js';
import { uiIcon } from './uiIcons.js';
import { openCalendar } from './calendar.js';
import { formatBaseCell } from './copal/bases.js';
import { createNotesFeature } from './copal/notesFeature.js';
import { createBufferRegistry } from './copal/documentBuffers.js';
import { createDocumentSources } from './copal/documentSources.js';
import { createWikiWorkspace } from './copal/wikiWorkspace.js';
import { moveHeadingSection, moveHeadingSectionTo, outlineEntries, reparentHeading } from './copal/notesModel.js';
import { createCopalWindow } from './copal/windows.js';
import { wireDialog } from './copal/overlays.js';
import { copalStorageKey } from './copal/storage.js';
import { filesFacadeClient } from './filesFacadeClient.js';
import { sameSaveScope } from './copal/documentSave.js';
import { isDocumentGraph, graphCorpus, isOfficialDocument } from './copal/graphModel.js';
import { canHandleInput } from './copal/inputContext.js';
import { officialArticleId, openHandbookArticle, WIKI_LESSON_ID } from './copal/documentNavigation.js';
import { navigationIntentFromEvent, editorTabView } from './copal/notesWorkspace.js';
import { updateAppletRoute, resolveAppletLocation } from './appletRoutes.js';
import { styledConfirm, styledPrompt } from './ui.js';

const VIEWS = ['notes', 'wiki', 'timeline', 'treehouse', 'clankshop', 'achievements', 'todo'];
// Mind is not a separate destination.  Its label is kept only as the legacy
// deep-link alias text; Graph owns both views and Mind opens structure mode.
const LABELS = { notes: 'Editor', wiki: 'Wiki', timeline: 'Timeline', galaxy: 'Galaxy', graph: 'Graph', mind: 'Graph', bases: 'Bases', treehouse: 'TreeHouse', clankshop: 'Clankshop', achievements: 'Achievements', todo: 'Meatbag Tasks' };
// Code and Notes remain accepted route/DOM aliases, but only the canonical
// Editor destination participates in visible Copal launcher preferences.
const COPAL_LAUNCHER_IDS = ['journal', 'notes', 'files', 'timeline', 'treehouse', 'clankshop', 'achievements', 'todo', 'calendar'];
const LAUNCHER_LABELS = { ...LABELS, journal:'Journal', code: 'Editor', files: 'Files', calendar: 'Calendar' };
const MEMES_MIME = 'application/vnd.openclank.memes+json';
const HIDDEN_KINDS = new Set(['asset', 'planning', 'calendar-projection', 'treehouse-state', 'copal-tracks', 'copal-migration', 'image-session']);
const state = {
  api: '', workspace: 'default', storageNamespace: null, view: 'notes', docs: [], planning: { tracks: [], floatingTodos: [] }, selected: null,
  filter: '', reading: false, saveTimers: new Map(),
  windows: new Map(),
  root: null, content: null, body: null,

  title: null, status: null, search: null, ignoreEventsUntil: 0, documentLoadToken: 0,
  documentWriteVersion:0, documentWriteVersions:new Map(), journalCatalog:null,
  projectedPlanningHead: null, projectingPlanning: null,
  baseId: null, baseDefinition: null,
  noteEditors: new Set(),
  filesMutationEvents: null, filesMutationBridgeInstallations: 0,
  accountId: null, contextEpoch: 0,
  documentsLoaded: false, planningLoaded: false, documentLoadError: null, planningLoadError: null, sourceRefreshPending: false,
};
let planningFeature = null;
let pendingPlanningFeature = null;
let notesFeature = null;
let wikiFeature = null;
let wikiWorkspace = null;
let pendingDocumentLoad = null;
let pendingPlanningLoad = null;
let editorNavigationTicket = 0;
const sharedDocumentRegistry = createBufferRegistry();
let sharedDocumentState = null;
function documentState() {
  const scope = JSON.stringify(saveScope());
  if (sharedDocumentState?.scope !== scope) sharedDocumentState = { scope };
  return sharedDocumentState;
}
function featureFor(view) { return view === 'wiki' ? wikiFeature : notesFeature; }


function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'icon') { /* mounted after the text attributes below */ }
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) node.setAttribute(key, '');
    else if (value !== false && value != null) node.setAttribute(key, String(value));
  }
  if (attrs.icon) {
    const icon = document.createElement('span');
    icon.innerHTML = uiIcon(attrs.icon, 14, { role:'inherit', style:attrs.text ? 'margin-right:4px;' : '' });
    node.prepend(icon);
  }
  for (const child of children.flat()) {
    if (child == null) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function getViewContext(view) {
  const editor = state.windows.get('notes');
  if (view === 'graph') return editor?.graphMode;
  if (view === 'wiki') return editor?.wikiMode;
  return state.windows.get(view);
}

function editorDocumentContexts() {
  const editor = state.windows.get('notes');
  return [editor, editor?.wikiMode].filter(Boolean);
}

function visibleViewEntries() {
  return [...state.windows].map(([view, context]) => {
    const active = view === 'notes' ? context.editorMode : view;
    return [active, getViewContext(active)];
  }).filter(([, context]) => context?.window.visible);
}

function persistActiveContext() {
  const context = getViewContext(state.view);
  if (!context) return;
  context.selected = state.selected;
  context.filter = state.filter;
  context.reading = state.reading;
}

function activateView(view, { navigation = true } = {}) {
  if (navigation) editorNavigationTicket += 1;
  // Foreground changes do not close another still-visible applet window.
  if (state.view !== view) persistActiveContext();
  const context = getViewContext(view);
  if (!context) return null;
  if (navigation && ['notes','wiki','graph'].includes(view)) showEditorMode(view);
  state.view = view;
  state.root = context.window.root;
  state.content = context.window.content;
  state.body = context.window.body;
  state.title = context.window.heading;
  state.status = context.window.status;
  state.search = context.search;
  state.selected = context.selected || null;
  state.filter = context.filter || '';
  state.reading = !!context.reading;
  return context;
}

async function api(path, options = {}, workspace = state.workspace) {
  const epoch = state.contextEpoch;
  const separator = path.includes('?') ? '&' : '?';
  const mutating = options.method && options.method !== 'GET' && !options.readOnly;
  if (mutating) state.ignoreEventsUntil = Date.now() + 5000;
  const contentHeaders = options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' };
  const response = await fetch(`${state.api}/api/copal${path}${separator}workspace=${encodeURIComponent(workspace)}`, {
    ...options,
    headers: { ...contentHeaders, ...(state.accountId ? { 'X-Copal-Account':state.accountId } : {}), ...(options.headers || {}) },
  });
  if (epoch !== state.contextEpoch) throw Object.assign(new Error('The active account changed.'), { code:'stale_scope' });
  if (response.ok) {
    const value = await response.json();
    if (epoch !== state.contextEpoch) throw Object.assign(new Error('The active account changed.'), { code:'stale_scope' });
    if (mutating) {
      state.ignoreEventsUntil = Date.now() + 1000;
    }
    return value;
  }
  const error = await response.json().catch(() => ({}));
  if (epoch !== state.contextEpoch) throw Object.assign(new Error('The active account changed.'), { code:'stale_scope' });
  const detail = error.detail;
  const message = typeof detail === 'string'
    ? detail
    : detail?.outcome === 'stale'
      ? 'A newer version exists.'
      : detail?.diagnostics?.[0]?.message || detail?.message || 'Copal operation failed.';
  const failure = new Error(message);
  failure.status = response.status;
  failure.detail = detail;
  throw failure;
}

async function attachmentTextHash(value) {
  const bytes = new TextEncoder().encode(String(value || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((item) => item.toString(16).padStart(2, '0')).join('');
}

async function uploadAttachment({ actionId, documentId, name, mime, bytes, content, sourceText, base, caption = '' }) {
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(await bytes.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < raw.length; offset += 0x8000) binary += String.fromCharCode(...raw.subarray(offset, offset + 0x8000));
  const sourceTextHash = await attachmentTextHash(sourceText);
  try {
    return await api('/attachments', {
      method:'POST',
      body:JSON.stringify({ actionId, documentId, name, mime, contentBase64:btoa(binary), content, base, caption, prepareOnly:true, sourceTextHash }),
    });
  } catch (error) {
    // A provider may have created the asset before the POST response was
    // lost. Reconcile through the typed lifecycle status once; never replay
    // the upload blindly and never fall back to client-side insertion.
    if (error?.name === 'AbortError' || (Number(error?.status) >= 400 && Number(error?.status) < 500 && Number(error?.status) !== 408 && Number(error?.status) !== 429)) throw error;
    try {
      const recovered = await api(`/attachments/${encodeURIComponent(actionId)}/status`);
      const preparation = recovered && ['staged', 'consumed'].includes(String(recovered.phase || '').toLowerCase())
        && recovered.action_id === actionId && recovered.document_id === documentId
        && recovered.base === base && recovered.source_text_hash === sourceTextHash
        && recovered.asset_id && recovered.asset_name
        ? recovered : null;
      if (preparation) return { outcome:'prepared', actionId, asset:{ id:preparation.asset_id, name:preparation.asset_name }, preparation };
    } catch (_) { /* original transport error remains the visible failure */ }
    throw error;
  }
}

async function commitAttachment({ actionId, documentId, content, base, sourceTextHash, assetId, assetName }) {
  return api('/attachments/commit', {
    method:'POST', body:JSON.stringify({ actionId, documentId, content, base, sourceTextHash, assetId, assetName }),
  });
}

async function abortAttachment(actionId) {
  return api(`/attachments/${encodeURIComponent(actionId)}`, { method:'DELETE' });
}

function setStatus(message, bad = false) {
  const context = getViewContext(state.view);
  if (context) context.window.setStatus(message, bad);
}

function normalizeName(name) {
  return String(name || '').replace(/\.md$/i, '').toLowerCase();
}

function findByName(name) {
  const wanted = normalizeName(name);
  return state.docs.find((doc) => normalizeName(doc.name) === wanted || normalizeName(doc.name.split('/').pop()) === wanted);
}

function planningData() {
  return state.planning || { tracks: [], floatingTodos: [] };
}

function visibleDocs(corpus, filter = state.filter) {
  const query = filter.trim().toLowerCase();
  return state.docs.filter((doc) => {
    if (HIDDEN_KINDS.has(doc.kind)) return false;
    if (corpus === 'wiki' && doc.kind !== 'wiki') return false;
    if (corpus === 'notes' && doc.kind === 'wiki') return false;
    return !query || doc.name.toLowerCase().includes(query) || String(doc.text || '').toLowerCase().includes(query);
  });
}

function projectionChanged(payload) {
  const projection = payload?.calendar_projection;
  if (!projection?.enabled || projection.ok === false) return;
  window.dispatchEvent(new CustomEvent('calendar-refresh'));
}

async function reconcileCalendarProjection(force = false) {
  const scope = saveScope();
  // Empty planning is a real revision too. Include identities and legacy
  // planning heads so deletion/replacement cannot collide with an old result.
  const sources = [
    state.planning?.trackRegistry,
    ...allPlanningTasks(),
    ...(state.planning?.floatingTodos || []),
    ...state.docs.filter((doc) => doc.kind === 'planning'),
  ].filter(Boolean).map((doc) => [doc.id, doc.head]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const revision = JSON.stringify([scope, sources]);
  if (!force && revision === state.projectedPlanningHead) return;
  const pending = state.projectingPlanning;
  if (pending && sameSaveScope(pending.scope, scope)) {
    if (pending.revision === revision) return pending.promise;
    // Serialize changed revisions, then read the latest state rather than
    // replaying every intermediate SSE snapshot. Failures remain retryable.
    await pending.promise.catch(() => {});
    if (sameSaveScope(scope, saveScope())) return reconcileCalendarProjection(force);
    return;
  }
  const job = { scope, revision, promise:null };
  state.projectingPlanning = job;
  job.promise = (async () => {
    try {
      const result = await api('/calendar/reconcile', {
        method: 'POST', body: JSON.stringify({}),
      }, scope.workspace);
      if (!sameSaveScope(scope, saveScope())) return;
      const projections = result.projections || [];
      if (result.ok === false || projections.some((projection) => projection.ok === false)) return;
      state.projectedPlanningHead = revision;
      if (projections.some((projection) => projection.enabled)) window.dispatchEvent(new CustomEvent('calendar-refresh'));
    } finally {
      if (state.projectingPlanning === job) state.projectingPlanning = null;
    }
  })();
  return job.promise;
}

const documentSources = createDocumentSources({
  api, binders:options => filesFacadeClient.binders(options), currentScope:saveScope,
  onAuthorityFailure:() => {
    retireCopalScope();
    window.uiModule?.showError?.('Workspace access changed. Open the applet again to reconnect.');
  },
});

function loadDocuments(render = true, watchedDocuments = null) {
  const scope = saveScope();
  if (!scope.storageNamespace) return Promise.resolve(false);
  const loadToken = ++state.documentLoadToken;
  state.sourceRefreshPending = false;
  const current = () => loadToken === state.documentLoadToken && sameSaveScope(scope, saveScope());
  const sources = refreshDocumentSources({ scope, render, watchedDocuments, current });
  const pending = sources.documents.finally(() => {
    if (pendingDocumentLoad === pending) pendingDocumentLoad = null;
  });
  const planning = sources.planning.finally(() => {
    if (pendingPlanningLoad === planning) pendingPlanningLoad = null;
  });
  pendingDocumentLoad = pending;
  pendingPlanningLoad = planning;
  return pending;
}

function pendingSourceLoad(planning) {
  if (planning ? !pendingPlanningLoad : !pendingDocumentLoad) loadDocuments(false);
  return planning ? pendingPlanningLoad : pendingDocumentLoad;
}

function updateDocumentViewStatus(view) {
  const mode = view === 'graph' ? getGraphView().mode : null;
  if (mode === 'guide' || mode === 'code' || mode === 'memery') return;
  const planning = view === 'timeline' || mode === 'galaxy';
  const failure = planning ? state.planningLoadError : state.documentLoadError;
  if (failure) {
    setViewStatus(view, `${planning ? 'Planning' : 'Documents'} unavailable · ${failure.message}`, true);
  } else if (planning && state.planning.migrationRequired) {
    setViewStatus(view, 'Saved Timeline notes need explicit workspace migration; source preserved.', true);
  } else if (view === 'timeline') {
    setViewStatus(view, '');
  } else if (!['achievements', 'treehouse'].includes(view)) {
    const count = isDocumentGraph(mode) ? state.docs.filter(doc => graphCorpus(doc) === mode).length : state.docs.length;
    setViewStatus(view, `${count} documents`);
  }
}

function refreshDocumentSources({ scope, render, watchedDocuments, current }) {
  const writeVersion = state.documentWriteVersion;
  function renderSourceViews(planning, result) {
    if (!render) return;
    const active = state.view;
    for (const [view] of visibleViewEntries()) {
      const mode = view === 'graph' ? getGraphView().mode : null;
      if (mode === 'guide' || mode === 'code' || mode === 'memery') continue;
      if (planning !== (view === 'timeline' || mode === 'galaxy')) continue;
      const hadSnapshot = planning ? state.planningLoaded : state.documentsLoaded;
      if (result.status === 'fulfilled' || (!hadSnapshot && (view === 'graph' || view === 'timeline'))) renderView(view);
      updateDocumentViewStatus(view);
    }
    activateView(active, { navigation:false });
  }
  function settle(callback) {
    return result => {
      if (!current() || result.reason?.code === 'stale_scope') return false;
      try {
        callback(result);
        return result.status === 'fulfilled';
      } catch (error) {
        if (current()) setStatus(error.message, true);
        return false;
      }
    };
  }
  const sources = documentSources.refresh(scope, {
    documents:settle(result => {
      state.documentLoadError = result.reason || null;
      if (result.status === 'fulfilled') {
        const editorImages = notesFeature?.retainedImageDocuments() || [];
        const imageIds = new Set(editorImages.map(doc => doc.id));
        const newer = new Map(state.docs.filter(doc => state.documentWriteVersions.get(doc.id) > writeVersion).map(doc => [doc.id, doc]));
        const indexed = (result.value.docs || []).filter(doc => !imageIds.has(doc.id)).map(doc => {
          const committed = newer.get(doc.id);
          newer.delete(doc.id);
          return committed || notesFeature?.projectDocument?.(doc, scope) || doc;
        });
        indexed.push(...newer.values());
        state.docs = [...indexed, ...editorImages];
        state.documentsLoaded = true;
        if (state.selected && !state.docs.some((doc) => doc.id === state.selected)) state.selected = null;
        taskProjection?.resetTaskProjection(true);
      }
      renderSourceViews(false, result);
      if (watchedDocuments && result.status === 'fulfilled') {
        for (const id of watchedDocuments) {
          if (!current()) break;
          void notesFeature?.invalidateBaseLeaves?.(id);
        }
      }
    }),
    planning:settle(result => {
      state.planningLoadError = result.reason || null;
      if (result.status === 'fulfilled') {
        state.planning = result.value;
        state.planningLoaded = true;
        taskProjection?.resetTaskProjection(true);
        if (render && getViewContext('todo')?.window.visible) renderView('todo');
      }
      renderSourceViews(true, result);
    }),
    binders:settle(result => { if (result.status === 'fulfilled') acceptJournalCatalog(result.value); }),
  });
  void Promise.all([sources.documents, sources.planning]).then(([documents, planning]) => {
    if (documents && planning && current()) return reconcileCalendarProjection();
  }).catch(() => {});
  return sources;
}

function updateRoute(view, replace = false) {
  const selected = getViewContext(view)?.selected || (state.view === view ? state.selected : null);
  // Canonical direct applet address — never the legacy /copal prefix. The
  // live rewrite keeps unconsumed one-shot query tokens (TreeHouse share) so
  // this normalization cannot eat a deep link before its consumer accepts it.
  const opts = { doc: selected || undefined };
  if (view === 'graph') opts.mode = getGraphView().mode;
  updateAppletRoute(view, opts, replace);
}

function markActive() {
  document.querySelectorAll('[data-copal-view]').forEach((link) => {
    const visible = getViewContext(link.dataset.copalView)?.window.visible;
    link.classList.toggle('active', !!visible);
    if (link.dataset.copalView === state.view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

export function openResolvedRoute(resolved) {
  if (resolved?.target !== 'editor') return;
  if (['wiki','graph'].includes(resolved.view) && resolved.canonicalPath !== location.pathname + location.search) {
    history.replaceState(history.state, '', resolved.canonicalPath + location.hash);
  }
  const legacyGraph = resolved.view === 'graph' && ['mind', 'galaxy'].includes(resolved.mode);
  const view = resolved.openBases ? 'bases' : legacyGraph ? resolved.mode : resolved.view || 'notes';
  return open(view, false, { mode:resolved.mode, doc:resolved.doc, imageLanding:resolved.openImages });
}

async function open(view = 'notes', push = true, { mode = null, doc = null, focusRail = false, textLanding = false, imageLanding = false, deferDocumentIndex = false } = {}) {
  const navigationTicket=++editorNavigationTicket;
  // A launcher can recover an earlier failed /status without using an
  // unscoped preference key. Concurrent opens share the same scope lookup.
  if (!state.storageNamespace) {
    const pending = init(state.api || window.location.origin);
    const epoch = state.contextEpoch;
    await pending;
    if (epoch !== state.contextEpoch || navigationTicket !== editorNavigationTicket) return;
    if (!state.storageNamespace) {
      if (push) window.uiModule?.showError?.('Could not open this applet. Open it again to retry.');
      return;
    }
  }
  if (view === 'calendar') {
    if (push || location.pathname.startsWith('/calendar')) {
      history.replaceState({}, '', '/calendar');
    }
    openCalendar();
    return;
  }
  const requestedView = String(view || 'notes').toLowerCase();
  const openingBases = requestedView === 'bases' || requestedView === 'base';
  view = resolveView(view, mode);
  if (view === 'graph') {
    const targetMode = getGraphView().mode;
    if (isDocumentGraph(targetMode) || targetMode === 'galaxy') {
      // Let the view module load during the source request. renderGraph owns errors.
      void import('./copal/sourceGraphView.js').catch(() => {});
    }
  }
  const scope = saveScope();
  const context = ensureViewWindow(view);
  if ((textLanding || imageLanding) && view === 'notes') {
    context.window.show(document.activeElement);
    const shownTicket = editorNavigationTicket;
    if (!context.noteWorkspace && !state.documentsLoaded) {
      await (pendingDocumentLoad || loadDocuments(false));
    }
    if (!sameSaveScope(scope, saveScope()) || !context.window.visible || shownTicket !== editorNavigationTicket) return;
    if (imageLanding) {
      try {
        if (!notesFeature.focusOpenImage()) notesFeature.openBlankImage();
      } catch (error) { context.window.setStatus(error.message, true); return; }
    } else notesFeature.openViewTab('text');
    if (push) updateAppletRoute(imageLanding ? 'images' : 'notes');
    return;
  }
  const graphMode = view === 'graph' ? getGraphView().mode : null;
  const graphUsesOwnSource = graphMode === 'code' || graphMode === 'memery' || isDocumentGraph(graphMode);
  const hostedTab = view === 'graph' || view === 'wiki';
  if (hostedTab) {
    const editor = getViewContext('notes');
    editor.window.show(document.activeElement);
    const shownTicket = editorNavigationTicket;
    // Saved document references must survive workspace normalization.
    // A fresh Code or Memery Graph tab can mount with its own source.
    const restored = savedEditorDocumentIds(editor);
    if (isDocumentGraph(graphMode) && restored?.length && !editor.noteWorkspace && !state.documentsLoaded) {
      const known = new Set(state.docs.map(doc => doc.id));
      const missing = restored.filter(id => !known.has(id));
      for (let offset = 0; offset < missing.length; offset += 100) {
        const rows = await documentSources.selected(scope, missing.slice(offset, offset + 100));
        if (!sameSaveScope(scope, saveScope()) || !editor.window.visible || shownTicket !== editorNavigationTicket) return;
        for (const row of rows) if (!state.docs.some(doc => doc.id === row.id)) acceptIndexedDocument(row, scope);
      }
    }
    const requiresIndex = !graphUsesOwnSource || (isDocumentGraph(graphMode) ? restored === null : restored?.length !== 0);
    if (requiresIndex && !editor.noteWorkspace && !state.documentsLoaded) {
      await (pendingDocumentLoad || loadDocuments(false));
      if (!sameSaveScope(scope, saveScope()) || !editor.window.visible || shownTicket !== editorNavigationTicket) return;
    }
    editor.openingModeTab = view;
    try { notesFeature.openViewTab(view); }
    finally { editor.openingModeTab = null; }
  }
  if (doc) context.selected = doc;
  activateView(view);
  localStorage.setItem(copalStorageKey('openclank-copal-view'), view);
  context.window.show(document.activeElement);
  const modeButton = focusRail ? state.windows.get('notes')?.activityRail?.buttons[view] : null;
  modeButton?.focus({ preventScroll:true });
  markActive();
  if (push) updateRoute(view);
  if (deferDocumentIndex && view === 'notes') return;
  const usesPlanning = view === 'timeline' || graphMode === 'galaxy';
  const needsSource = usesPlanning ? !state.planningLoaded || state.planningLoadError
    : !state.documentsLoaded || state.documentLoadError;
  if (!graphUsesOwnSource && (needsSource || state.sourceRefreshPending)) {
    context.window.setStatus('Loading…');
    let pending = pendingSourceLoad(usesPlanning);
    await pending;
    const latest = () => usesPlanning ? pendingPlanningLoad : pendingDocumentLoad;
    while (sameSaveScope(scope, saveScope()) && latest() && latest() !== pending) {
      pending = latest();
      await pending;
    }
  }
  if (!sameSaveScope(scope, saveScope()) || !context.window.visible
      || (view === 'notes' && context.window.body.hidden)) return;
  const active = state.view;
  const retainedCode = view === 'graph' && getGraphView().mode === 'code'
    && graphSurface.hasCodeGraph();
  let rendered;
  if (view === 'wiki' && state.view === 'wiki') {
    const article = doc || state.docs.find(item => officialArticleId(item) === WIKI_LESSON_ID)?.id;
    if (article) wikiFeature.open(article, {reuse:true, ...(doc ? {} : {mode:'reading'})});
    else renderView(view);
    if (push) updateRoute(view, true);
  } else if (!retainedCode) rendered = renderView(view);
  if (state.documentsLoaded && state.planningLoaded && !state.documentLoadError && !state.planningLoadError) {
    reconcileCalendarProjection().catch(() => {});
  }
  updateDocumentViewStatus(view);
  activateView(active === 'notes' ? state.windows.get('notes')?.editorMode || active : active, { navigation:false });
  // `/copal/bases` remains a bookmark-compatible alias. Select the requested
  // Base before the shared Editor workspace normalizes its first leaf.
  if (openingBases && view === 'notes' && editorNavigationTicket === navigationTicket + 1) {
    const preferredId = state.baseId || (context.selected && state.docs.find((doc) => doc.id === context.selected && doc.kind === 'base')?.id);
    const base = state.docs.find((doc) => doc.kind === 'base' && doc.id === preferredId) || state.docs.find((doc) => doc.kind === 'base');
    if (base) { state.baseId = base.id; notesFeature?.open(base.id, { reuse:true }); context.selected = base.id; state.selected = base.id; renderView(view); }
  }
  if (!sameSaveScope(scope, saveScope())) return;
  if (['graph','timeline','todo'].includes(view) && rendered) await rendered;
  if (!sameSaveScope(scope, saveScope())) return;
  if (editorNavigationTicket === navigationTicket + 1 && !modeButton) context.window.focus();
  const surfaces = { notes:['editor'], wiki:['editor'], graph:['editor','graph'], treehouse:['treehouse'] }[view] || [];
  for (const surface of surfaces) {
    acknowledgeVisible(context.window.body, 'surface.visited', { surface, visited:true }, { accountId:state.accountId, workspaceId:state.workspace });
  }
}

function close(view = state.view, push = true, fromManager = false) {
  const context = getViewContext(resolveView(view));
  if (!context?.window.visible) return;
  clearTimeout(state.saveTimer);
  context.window.requestClose(fromManager);
  markActive();
  if (push) history.pushState({}, '', '/');
}

/** Help opens one canonical handbook in the chosen applet presentation. */
export async function openClankHandbook({ presentation = 'copal', articleId = 'openclank-docs-home', isCurrent = () => true } = {}) {
  const scope = saveScope();
  return openHandbookArticle({
    presentation, articleId, getDocuments:() => state.docs, refresh:() => loadDocuments(false),
    isCurrent:() => sameSaveScope(scope, saveScope()) && isCurrent() && !!notesFeature,
    openDocument,
  });
}
window.openClankHandbook = openClankHandbook;

async function openEditorManual() {
  if (!state.storageNamespace) await init(state.api || window.location.origin);
  const scope = saveScope();
  try {
    if (!await openClankHandbook({ presentation:'copal' }) && sameSaveScope(scope, saveScope())) {
      throw new Error('The Instruction Manual is unavailable.');
    }
  } catch (error) {
    if (sameSaveScope(scope, saveScope())) window.uiModule?.showError?.(error.message || 'Could not open the Instruction Manual.');
  }
}

function manualFooter() {
  return h('footer', { class:'copal-manual-footer' }, h('button', {
    type:'button', class:'copal-btn', text:'Instruction Manual', onclick:openEditorManual,
  }));
}

function openDocument(id, view = state.view, push = true, options = {}) {
  if (view === 'graph') view = 'notes';
  const context = ensureViewWindow(view);
  if (['notes', 'wiki'].includes(view) && featureFor(view)) {
    if (view === 'wiki') notesFeature.openViewTab('wiki');
    activateView(view);
    context.window.show(document.activeElement);
    featureFor(view).open(id, options);
    if (push) updateRoute(view);
    context.window.focus();
    return;
  }
  context.selected = id;
  activateView(view);
  context.window.show(document.activeElement);
  state.selected = id;
  persistActiveContext();
  if (push) updateRoute(view);
  renderView(view);
}

async function handleContextObjectCommand(command, target) {
  const node = target?.closest?.('[data-copal-context-object]') || target;
  if (!node) return false;
  if (command === 'open-file') {
    // Notes Explorer rows are Copal documents, even though they share the
    // Files object vocabulary.  Keep the captured document identity when the
    // Files adapter is mounted alongside the Editor.
    const documentId = String(node.dataset?.documentId || '').trim();
    if (documentId) { openDocument(documentId, 'notes'); return true; }
    if (typeof window.__openClankFilesContextCommand === 'function' && await window.__openClankFilesContextCommand(command, node)) return true;
    const resourceRef = String(node.dataset?.resourceRef || '').trim();
    if (resourceRef) { await openResource(resourceRef); return true; }
    const path = String(node.dataset?.path || '').trim();
    if (!path) return false;
    const code = window.codeEditorModule || await import('./codeEditor.js');
    await code.openPath(path);
    return true;
  }
  if (command === 'copy-file-path') {
    if (typeof window.__openClankFilesContextCommand === 'function' && await window.__openClankFilesContextCommand(command, node)) return true;
    const value = String(node.dataset?.path || node.dataset?.resourceRef || '').trim();
    if (!value || !navigator.clipboard?.writeText) throw new Error('Clipboard writing is unavailable in this browser.');
    await navigator.clipboard.writeText(value);
    return true;
  }
  if (command === 'open-image' && node instanceof HTMLImageElement) {
    window.open(node.currentSrc || node.src, '_blank', 'noopener,noreferrer');
    return true;
  }
  if (command === 'copy-image-address' && node instanceof HTMLImageElement) {
    const value = node.currentSrc || node.src;
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard writing is unavailable in this browser.');
    await navigator.clipboard.writeText(value);
    return true;
  }
  if (command === 'copy-image-bytes' && node instanceof HTMLImageElement) {
    if (!navigator.clipboard?.write || typeof window.ClipboardItem !== 'function') return false;
    const response = await fetch(node.currentSrc || node.src);
    if (!response.ok) throw new Error('The image could not be read for copying.');
    const blob = await response.blob();
    await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'application/octet-stream']: blob })]);
    return true;
  }
  return false;
}

function saveScope() {
  return { workspace:state.workspace, storageNamespace:state.storageNamespace, accountId:state.accountId, epoch:state.contextEpoch };
}

function setViewStatus(view, message, bad = false) {
  getViewContext(view)?.window.setStatus(message, bad);
}

const { markdownRenderer, openCommittedCitation, openCommittedCodeMention } = createDocumentLinks({
  getDocuments:() => state.docs, getApiBase:() => state.api, getSelectedId:() => state.selected,
  getCodeSelection:() => graphSurface.getCodeSelection(), getCodeReceipt:() => graphSurface.getCodeReceipt(),
  featureFor, h, getViewContext, activateView, setStatus, findByName, loadDocuments, open, openDocument,
  saveScope, showForm, renderView, ensureViewWindow, openResource:(ref, options) => openResource(ref, options), api,
});
const { renderMarkdown, renderPreview } = markdownRenderer;

function destroyNoteEditors() {
  notesFeature?.destroy();
}

function installFilesMutationBridge() {
  if (state.filesMutationEvents) return;
  const events = new AbortController();
  window.addEventListener('openclank-files-resource-mutated', (event) => {
    const mutated = event.detail?.resource;
    const stableId = String(mutated?.id || '').trim();
    if (!stableId || String(mutated?.provider || '') !== 'copal') return;
    invalidateJournalDocuments();
    const doc = state.docs.find((candidate) => String(candidate.resource?.key?.resourceId || candidate.resourceKey?.resourceId || '') === stableId);
    if (!doc) return;
    if (mutated.name && doc.name !== mutated.name) doc.name = String(mutated.name);
    const rotatedRef = String(mutated.ref || '').trim();
    if (rotatedRef) notesFeature?.rotateResourceRef?.(doc.id, rotatedRef);
    const draft = notesFeature?.getDraftSnapshot?.(doc.id);
    if (draft?.doc) draft.doc.name = doc.name;
    if (rotatedRef) {
      const eventScope = saveScope();
      const bridge = events;
      void filesFacadeClient.openResource(rotatedRef).then((latest) => {
        if (state.filesMutationEvents === bridge && !bridge.signal.aborted && sameSaveScope(eventScope, saveScope()) && latest?.payload?.resource) {
          notesFeature?.rotateResourceRef?.(doc.id, rotatedRef, latest.payload.resource);
          notesFeature?.render?.();
        }
      }).catch(() => {
        if (state.filesMutationEvents === bridge && !bridge.signal.aborted && sameSaveScope(eventScope, saveScope())) notesFeature?.render?.();
      });
    } else notesFeature?.render?.();
  }, { signal:events.signal });
  state.filesMutationEvents = events;
  state.filesMutationBridgeInstallations += 1;
}

export function getFilesMutationBridgeInstallations() {
  return state.filesMutationBridgeInstallations;
}

async function renameNote(doc, name) {
  const scope = saveScope();
  const originalName = doc.name;
  // A rename advances the document head. Commit the current Editor snapshot
  // first so the same user's pending body edit is not left behind on the old
  // CAS base and reported later as an unrelated external conflict.
  if (!await notesFeature?.resolveDirtyDocuments?.([doc.id], { force:true, title:'Rename document' })) {
    throw new Error('The document was not renamed; resolve its unsaved changes first.');
  }
  if (!sameSaveScope(scope, saveScope()) || doc.name !== originalName) {
    throw new Error('This Journal or document changed. Try the move again.');
  }
  const result = await api(`/documents/${encodeURIComponent(doc.id)}/rename`, { method:'POST', body:JSON.stringify({ name }) });
  if (sameSaveScope(scope, saveScope())) {
    invalidateJournalDocuments();
    await loadDocuments();
  }
  return result;
}

function renderNotes() {
  notesFeature?.render();
}
function renderWiki() {
  wikiFeature?.render();
}

function openLinkedDocument(target, event = null) {
  if (!target) return;
  const intent = navigationIntentFromEvent(event);
  openDocument(target.id, target.kind === 'wiki' ? 'wiki' : 'notes', true, { intent });
}

async function exportWikiMemes() {
  const response = await fetch(`${state.api}/api/copal/export/memes?workspace=${encodeURIComponent(state.workspace)}`, {
    headers:state.accountId ? { 'X-Copal-Account':state.accountId } : {},
  });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || 'Wiki export failed');
  const blob = await response.blob();
  const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'wiki.memes'; link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
  setStatus('Wiki exported as wiki.memes');
}

function canMakeEditableWikiCopy(doc) {
  // Resolve the current document identity before deciding: copy preparation
  // strips official metadata, but that must not grant a built-in article copy authority.
  const source = state.docs.find((item) => item.id === doc?.id) || doc;
  return source?.kind === 'wiki' && source.readOnly === true && !isOfficialDocument(source);
}

async function makeEditableWikiCopy(doc) {
  if (!canMakeEditableWikiCopy(doc)) throw new Error('This Wiki article is not available to copy.');
  const scope = saveScope(), sourceId = doc.id, sourceRevision = doc.head;
  const proposed = `${doc.name} copy`;
  const name = await styledPrompt('Choose a name for the editable Wiki copy.', { title: 'Make editable copy', defaultValue: proposed, confirmText: 'Create copy', maxLength: 512 });
  if (!name || !sameSaveScope(scope, saveScope())) return;
  if (!canMakeEditableWikiCopy(doc)) throw new Error('This Wiki article is not available to copy.');
  const actionId = `wiki-copy-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const result = await api('/documents', {
    method:'POST',
    body:JSON.stringify({ actionId, name, kind:'wiki', corpus:'wiki', copySourceId:sourceId, copySourceRevision:sourceRevision }),
  });
  await loadDocuments(false);
  const copy = result?.doc?.id ? state.docs.find((item) => item.id === result.doc.id) : null;
  if (copy) openDocument(copy.id, 'wiki');
  setStatus(`Created editable Wiki copy ${name}.`);
}

async function createWikiArticle() {
  const name = await styledPrompt('Choose the page name shown in Wiki.', { title:'New Wiki article', defaultValue:'Untitled article', confirmText:'Create', maxLength:160 });
  if (!name) return;
  const result = await api('/documents', { method:'POST', body:JSON.stringify({ name, kind:'wiki', content:'', corpus:'wiki' }) });
  await loadDocuments(false);
  if (result?.doc?.id) openDocument(result.doc.id, 'wiki');
}

function importWikiMemesFromEditor() {
  const input = h('input', { type:'file', accept:`.memes,${MEMES_MIME}`, hidden:true, 'aria-label':'Import .memes file' });
  input.addEventListener('change', () => {
    const file = input.files?.[0]; input.remove();
    if (file) previewWikiMemes(file).catch(error => setStatus(error.message, true));
  }, { once:true });
  document.body.append(input); input.click();
}

function exportWikiMemesFromEditor() {
  return exportWikiMemes().catch(error => setStatus(error.message, true));
}

async function previewWikiMemes(file) {
  if (!file || (!file.name.toLowerCase().endsWith('.memes') && file.type !== MEMES_MIME)) {
    setStatus('Choose a .memes file.', true); return;
  }
  const submitMemesImport = async (restore = false) => {
    const form = new FormData(); form.append('file', file, file.name);
    const operation = restore ? 'restore' : 'import';
    const imported = await fetch(`${state.api}/api/copal/import/memes?workspace=${encodeURIComponent(state.workspace)}&mode=${operation}`, {
      method:'POST', headers:state.accountId ? { 'X-Copal-Account':state.accountId } : {}, body:form,
    });
    if (!imported.ok) throw new Error((await imported.json().catch(() => ({}))).detail || 'The .memes import failed');
    dialog.close(); await loadDocuments(false); renderView(state.view); setStatus(restore ? 'Wiki .memes restore complete' : 'Wiki .memes import complete');
  };
  const form = new FormData(); form.append('file', file, file.name);
  const response = await fetch(`${state.api}/api/copal/preview/memes?workspace=${encodeURIComponent(state.workspace)}`, {
    method:'POST', headers:state.accountId ? { 'X-Copal-Account':state.accountId } : {}, body:form,
  });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || 'The .memes file could not be previewed');
  const preview = await response.json();
  const dialog = h('dialog', { class:'copal-dialog' }, h('h2', { text:'Preview .memes import' }),
    h('p', { text:'No changes have been made. Review the native Wiki records, then choose Import for new scoped copies or Restore current Wiki for an exact guarded restore.' }),
    h('p', { text:`${preview.documents.length} memes · ${preview.assets.length} assets` }),
    h('ul', {}, ...preview.documents.map(document => h('li', { text:document.name }))));
  dialog.append(h('div', { class:'copal-dialog-actions' },
    h('button', { class:'copal-btn', text:'Cancel', onclick:() => dialog.close() }),
    h('button', { class:'copal-btn', text:'Restore current Wiki', onclick:() => submitMemesImport(true).catch(error => setStatus(error.message, true)) }),
    h('button', { class:'copal-btn primary', text:'Import .memes', onclick:() => submitMemesImport(false).catch(error => setStatus(error.message, true)) })));
  wireDialog(dialog); document.body.append(dialog); dialog.showModal();
}


function allPlanningTasks(data = planningData()) {
  return (data.tracks || []).flatMap((track) => (track.tasks || []).map((task) => ({ ...task, track, primaryTrackId: track.id })));
}

function renderTimeline(body = state.body) {
  if (!state.planningLoaded) {
    const failure = state.planningLoadError;
    const status = h('div',{class:'copal-empty',role:'status',text:failure ? failure.message : 'Loading…'});
    if (failure) status.append(h('button',{type:'button',class:'copal-btn',text:'Retry',onclick:()=>loadDocuments(true)}));
    body.replaceChildren(status);
    return;
  }
  return usePlanningFeature(body, feature => feature.renderTimeline(body));
}

let baseFeature = null;
let pendingBaseFeature = null;

function loadBaseFeature() {
  return pendingBaseFeature ||= import('./copal/baseFeature.js').then(({ createBaseFeature }) => {
    baseFeature = createBaseFeature({
      h, api, setStatus, getDocuments:() => state.docs, saveScope, saveDocument,
      getNotesFeature:() => notesFeature, loadDocuments, openDocument, showHistory, showTrash,
      deleteDocument, getSelectedId:() => state.baseId, setSelectedId:id => { state.baseId = id; },
      getDefinition:() => state.baseDefinition, setDefinition:value => { state.baseDefinition = value; },
    });
    return baseFeature;
  }).catch(error => {
    pendingBaseFeature = null;
    throw error;
  });
}

async function renderBases() {
  const scope = saveScope(), owner = getViewContext('bases');
  const current = () => sameSaveScope(scope, saveScope()) &&
    owner === getViewContext('bases') && owner?.window.visible;
  try {
    const feature = await loadBaseFeature();
    if (current()) return feature.renderBases(owner.window.body);
  } catch (error) {
    if (current()) owner.window.setStatus(error.message, true);
  }
}

let taskProjection = null;
let pendingTaskProjection = null;

function visibleTasksWindow() {
  const window = getViewContext('todo')?.window;
  return window?.visible ? window : null;
}

async function renderTodo() {
  const owner = visibleTasksWindow();
  if (!owner) return;
  const scope = saveScope();
  const current = () => visibleTasksWindow() === owner && sameSaveScope(scope, saveScope());
  if (taskProjection) return taskProjection.renderTodo();
  try {
    pendingTaskProjection ||= import('./copal/taskProjection.js').then(({ createTaskProjection }) => {
      taskProjection = createTaskProjection({
        api, getDocuments:() => state.docs, getNotesFeature:() => notesFeature, getView:() => state.view,
        getBody:() => visibleTasksWindow()?.body,
        getSelectedNoteId:() => state.windows.get('notes')?.selected || (state.view === 'notes' ? state.selected : null),
        visibleDocs, saveScope, setStatus, saveDocument, loadDocuments, openDocument, usePlanningFeature,
      });
    }).finally(() => { pendingTaskProjection = null; });
    await pendingTaskProjection;
    if (current()) return taskProjection.renderTodo();
  } catch (error) {
    if (current()) owner.setStatus(error.message, true);
  }
}

let treeHouse, clankshop;
async function loadTreeHouse() {
  const {createTreeHouseFeature} = await import('./copal/treehouse.js');
  treeHouse ??= createTreeHouseFeature({ h, api });
  return treeHouse;
}

function ensurePlanningFeature() {
  if (planningFeature) return Promise.resolve(planningFeature);
  if (pendingPlanningFeature) return pendingPlanningFeature;
  const scope = saveScope();
  const pending = import('./copal/planning.js').then(({ createPlanningFeature }) => {
    if (!sameSaveScope(scope, saveScope())) return null;
    planningFeature = createPlanningFeature({
      h,
      api,
      getPlanning: planningData,
      refresh: () => loadDocuments(true),
      setStatus,
      projectionChanged,
      openDocument,
      openMarkdownTask:(item) => taskProjection?.openMarkdownTask(item),
      loadMoreMarkdownTasks:() => taskProjection?.loadTaskProjection(),
      canLoadMoreMarkdownTasks:() => taskProjection?.canLoadMore() ?? false,
      createMarkdownTask:() => taskProjection?.createMarkdownTask(),
      queryMarkdownTasks:(options) => taskProjection?.loadTaskProjection(true, options),
      patchMarkdownTask:(item, checked) => taskProjection?.toggleTask(item, checked),
    });
    planningFeature.loadState(scope.workspace);
    return planningFeature;
  }).finally(() => {
    if (pendingPlanningFeature === pending) pendingPlanningFeature = null;
  });
  pendingPlanningFeature = pending;
  return pending;
}

function usePlanningFeature(body, render) {
  if (planningFeature) return render(planningFeature);
  return ensurePlanningFeature().then(feature => {
    if (feature && body.isConnected) return render(feature);
  }).catch(error => {
    if (body.isConnected) body.replaceChildren(h('p', { role:'status', text:'Planning unavailable. Reopen to retry.' }));
    console.error('[copal] Planning could not open', error);
  });
}

function openPlanningEvent(eventId) {
  if (planningFeature) return planningFeature.openEventEditor(eventId);
  const scope = saveScope();
  const navigationTicket = editorNavigationTicket;
  const current = () => sameSaveScope(scope, saveScope()) && navigationTicket === editorNavigationTicket;
  return ensurePlanningFeature().then(feature => {
    if (feature && current()) return feature.openEventEditor(eventId, document.activeElement, current);
  }).catch(error => {
    if (current()) window.uiModule?.showError?.('Planning unavailable. Reopen to retry.');
    console.error('[copal] Planning event could not open', error);
  });
}
function documentNavigation(view) {
  const scope = saveScope();
  return { presentation:view, workspaceId:scope.workspace, isCurrent:() => sameSaveScope(scope, saveScope()) };
}

function buildDocumentFeature(view) { return createNotesFeature({
  h,
  api,
  state,
  renderMarkdown:(body, seen, doc) => renderMarkdown(body, seen, doc, { navigation:documentNavigation(view) }),
  renderPreview:(body, doc) => renderPreview(body, doc, { navigation:documentNavigation(view) }),
  renderComment:(body, doc) => markdownRenderer.renderComment(body, doc, { navigation:documentNavigation(view) }),
  formatBaseCell,
  saveDocument,
  showDocumentConflict,
  renameNote,
  deleteDocument,
  deleteDocuments,
  showHistory,
  showTrash,
  showForm,
  importVault,
  loadDocuments,
  openDocument,
  mountEditorActivity:view === 'notes' ? (controls, journalVisible) => {
    const editor = state.windows.get('notes');
    if (!editor?.activityRail) return;
    editor.activityRail.documentControls.replaceChildren(controls);
    editor.activityRail.journalVisible = journalVisible;
    syncEditorRailSelection(editor);
  } : null,
  onEditorTabActive:view === 'notes' ? (id, browser) => {
    const editor = state.windows.get('notes');
    if (!editor) return;
    if (id) editor.window.root.dataset.editorActiveTab = 'files';
    else delete editor.window.root.dataset.editorActiveTab;
    if (browser) editor.window.root.dataset.editorActiveFilesBrowser = browser.id;
    else delete editor.window.root.dataset.editorActiveFilesBrowser;
    syncEditorRailSelection(editor);
    dockEditorSidebar(editor);
    window.dispatchEvent(new CustomEvent('editor-active-tab-changed', { detail:{ kind:id ? 'files' : 'document', browserId:browser?.id || null } }));
  } : null,
  persistActiveContext,
  saveResource:async(snapshot,options)=>{const {saveResourceSnapshot}=await import('./codeEditor.js');const receipt=await saveResourceSnapshot(snapshot,options);if(receipt?.snapshot?.envelope)window.dispatchEvent(new CustomEvent('openclank-files-resource-mutated',{detail:{action:'save',resource:options.resource,resourceRef:options.resource?.ref}}));return receipt;},
  uploadAttachment,
  commitAttachment,
  abortAttachment,
  activateNotes:() => activateView(view, {navigation:false}),
  editorModePanel:view === 'notes' ? mode => ensureViewWindow(mode).host : null,
  getContext:() => getViewContext(view),
  getDocumentContexts:editorDocumentContexts,
  presentationId:view, registerGlobalOpener:view === 'notes',
  resourceBufferRegistry:sharedDocumentRegistry, getSharedDocumentState:documentState,
  onSourceChanged:(id, value, changes) => featureFor(view === 'wiki' ? 'notes' : 'wiki')?.receiveDocumentSource(id, value, changes),
  onSaveStateChanged:(id, value) => featureFor(view === 'wiki' ? 'notes' : 'wiki')?.receiveSaveState(id, value),
  wikiCommands:view === 'wiki' ? (target, add) => wikiWorkspace.commands(target, add) : null,
  closeWikiTab:view === 'wiki' ? () => notesFeature.closeViewTab('wiki') : null,
  toggleParentSidebar:view === 'wiki' ? () => notesFeature.toggleViewSidebar() : null,
  afterRender:view === 'wiki' ? shell => wikiWorkspace?.decorate(shell) : (shell, leaf) => {
    const editor = getViewContext('notes');
    const mode = ['graph','wiki'].includes(editorTabView(leaf)) ? leaf.view : 'notes';
    editor.focusedLeafView = leaf?.view;
    const changed = editor.editorMode !== mode;
    const entered = showEditorMode(mode);
    dockEditorSidebar(editor);
    for (const visible of entered) if (visible !== editor.openingModeTab) renderView(visible);
    activateView(mode, {navigation:false});
    if (changed && !editor.openingModeTab && resolveAppletLocation(location.pathname, location.search)?.target === 'editor') updateRoute(mode, true);
  },
  renderTimeline,
  openEventEditor:openPlanningEvent,
  loadDocumentIndex:() => pendingSourceLoad(false),
  loadJournalPage,
  loadJournalDocument,
  onJournalCreated:() => documentSources.invalidateJournal(),
  loadBaseAdapter:() => loadBaseFeature().then(feature => feature.sheetAdapter),
  makeEditableWikiCopy,
  canCopyWikiArticle:canMakeEditableWikiCopy,
  createWikiArticle,
  importWikiMemes:importWikiMemesFromEditor,
  exportWikiMemes:exportWikiMemesFromEditor,
  manualFooter,
}); }
const getEditor = () => state.windows.get('notes');
const navigationTicket = () => editorNavigationTicket;
const ensureAccount = () => init(state.api || window.location.origin);
const documentMutations = createDocumentMutations({
  state, api, h, saveScope, featureFor, setStatus, setViewStatus, renderView, activateView,
  invalidateJournalDocuments:() => invalidateJournalDocuments(), projectionChanged, visibleViewEntries, loadDocuments,
});
const {
  refreshIndexedDocument, acceptIndexedDocument, showDocumentConflict, saveDocument, showHistory,
  showTrash, deleteDocument, deleteDocuments,
} = documentMutations;
const journal = createJournalSurface({
  state, documentSources, saveScope, featureFor, getEditor, activateView, acceptIndexedDocument,
  init:ensureAccount, open, navigationTicket, editorHandoffCurrent, pendingSourceLoad,
});
const {
  invalidateJournalDocuments, acceptJournalCatalog, refreshJournalPolicy, savedEditorDocumentIds,
  loadJournalPage, loadJournalDocument, openConfiguredJournal, manageJournals,
} = journal;

const graphSurface = createGraphSurface({
  state, views:VIEWS, getViewContext, h, ensureAccount, saveScope, featureFor, open, openDocument,
  api, findByName, acceptIndexedDocument, loadJournalDocument, pendingSource:planning => planning ? pendingPlanningLoad : pendingDocumentLoad,
  pendingSourceLoad, loadDocuments, activateView, updateRoute, setStatus, setViewStatus,
  renderView, refreshIndexedDocument, attachmentTextHash, openCommittedCodeMention,
  updateDocumentViewStatus, visibleDocs, ensurePlanningFeature, planningData, importVault,
  openCommittedCitation, openResource:(...args) => openResource(...args), showForm,
});
const {
  getGraphView, resolveView, renderGraph, createEditorGraphMode, journalConnections,
  captureCodeActivityPreference, observeCodeActivity, openCodeGraphBinding, openStaticFunctionOverlay,
} = graphSurface;

const launcher = createCopalLauncher({
  labels:{ ...LABELS, journal:'Journal', images:'Images', files:'Files', calendar:'Calendar' },
  saveScope, init:ensureAccount, open, openResolvedRoute, openConfiguredJournal, manageJournals,
  refreshJournalPolicy, openEditorManual,
});
const { whenReady, getAppearanceEntries, getEntryVisibility, updateEntryVisibility, setAllEntryVisibility, resetEntryVisibility } = launcher;

const sourceEvents = createCopalSourceEvents({
  state, saveScope, api, documentSources, retireScope:() => retireCopalScope(), invalidateJournalDocuments,
  visibleViewEntries, getGraphView, renderGraph, getEditor, featureFor, refreshIndexedDocument,
  renderView, activateView, loadDocuments,
});
const { init, retire:retireCopalScope, listen:listenForAccountChanges } = createCopalAccountScope({
  state, api, suspendCopalScope, bindSidebar:launcher.bindSidebar, navigationTicket, handleContextObjectCommand,
  loadTreeHouseState:() => treeHouse?.suspendScope(), connectEvents:sourceEvents.connect, openResolvedRoute,
});
const {
  createEditorActivityRail, dockEditorSidebar, syncEditorRailSelection, showEditorMode,
  openFilesTab, getActiveFilesBrowser,
} = createEditorDock({
  h, open, updateRoute, getEditor, featureFor, getWikiWorkspace:() => wikiWorkspace,
  openConfiguredJournal, suspendGraph:graphSurface.suspendGraph,
});
export {
  init, manageJournals, openFilesTab, getActiveFilesBrowser,
  captureCodeActivityPreference, observeCodeActivity, openCodeGraphBinding, openStaticFunctionOverlay,
  whenReady, getAppearanceEntries, getEntryVisibility, updateEntryVisibility, setAllEntryVisibility, resetEntryVisibility,
};

notesFeature = buildDocumentFeature('notes');
wikiFeature = buildDocumentFeature('wiki');
wikiWorkspace = createWikiWorkspace({ h, core:{
  manualFooter,
  connections:target=>journalConnections(target.doc,'incoming','both',()=>wikiFeature.captureEditorTarget()?.docId===target.docId),
  capture:() => wikiFeature.captureEditorTarget(),
  isCurrent:target => wikiFeature.editorTargetCurrent(target),
  documents:() => state.docs,
  pinned:() => wikiFeature.getContext()?.noteWorkspace?.bookmarks || [],
  recent:() => wikiFeature.getContext()?.noteWorkspace?.recent || [],
  isOfficial:isOfficialDocument,
  open:id => openDocument(id, 'wiki'), pin:id => wikiFeature.pinDocument(id),
  create:createWikiArticle, copy:makeEditableWikiCopy,
  canCopy:canMakeEditableWikiCopy,
  properties:() => wikiFeature.showDocumentPanel('properties'), links:() => wikiFeature.showDocumentPanel('links'),
  notify:message => wikiFeature.getContext()?.window.setStatus(message, true),
  insertMedia:target => wikiFeature.insertAttachment(target),
} });

async function renderTreeHouseSurface(view) {
  const owner = state.windows.get(view), scope = saveScope();
  if (!owner?.window.visible) return;
  const feature = await loadTreeHouse();
  if (!sameSaveScope(scope, saveScope()) || !owner.window.visible || state.windows.get(view) !== owner) return;
  if (view === 'achievements') return feature.renderAchievementsPanel(owner.window.body);
  return feature.render(owner.window.body);
}

async function renderClankshop() {
  const owner = state.windows.get('clankshop'), scope = saveScope();
  if (!owner?.window.visible) return;
  const {createClankshopFeature} = await import('./copal/clankshop.js');
  if (!sameSaveScope(scope, saveScope()) || !owner.window.visible || state.windows.get('clankshop') !== owner) return;
  clankshop ||= createClankshopFeature();
  return clankshop.render(owner.window.body, owner.window);
}

function showForm(title, fields, submit, { createsNote = false } = {}) {
  const dialog = h('dialog', { class: 'copal-dialog' }, h('h2', { text: title })); const controls = {};
  for (const [name, label, value, type = 'text'] of fields) { const control = h(type === 'textarea' ? 'textarea' : 'input', { name, value: type === 'textarea' ? null : value }); if (type === 'textarea') control.value = value; controls[name] = control; dialog.append(h('label', { text: label }), control); }
  const cancel = h('button', { type: 'button', class: 'copal-btn', text: 'Cancel', onclick: () => dialog.close() });
  const save = h('button', { type: 'button', class: 'copal-btn primary', text: 'Save', onclick: async event => {
    if (save.disabled) return;
    const values = Object.fromEntries(Object.entries(controls).map(([key, control]) => [key, control.value.trim()]));
    save.disabled = true;
    let committed = false;
    try {
      if (createsNote) {
        const credit = beginNoteCreation(event);
        await submit(values, () => {
          if (committed) return;
          committed = true;
          credit();
        });
      } else await submit(values);
      dialog.close();
    } catch (error) {
      // A refresh can fail after the server confirmed the new note. Only
      // offer another create attempt while the original save is unconfirmed.
      if (committed) dialog.close();
      else save.disabled = false;
      setStatus(error.message, true);
    }
  } });
  if (createsNote) save.dataset.humanNoteCreate = 'true';
  dialog.append(h('div', { class: 'copal-dialog-actions' }, cancel, save)); wireDialog(dialog); document.body.append(dialog); dialog.showModal(); controls[fields[0][0]]?.focus();
}

function createDocument() {
  const scope = saveScope();
  const defaultKind = state.view === 'wiki' ? 'wiki' : 'note';
  showForm('New document', [['name', 'Name', 'Untitled'], ['content', 'Starting text', '', 'textarea']], async ({ name, content }, created) => {
    if (!sameSaveScope(scope, saveScope())) throw new Error('The active workspace changed. Reopen New.');
    const result = await api('/documents', { method: 'POST', body: JSON.stringify({ name, kind: defaultKind, content }) });
    if (confirmedNote(result)) created?.();
    if (!sameSaveScope(scope, saveScope())) return;
    invalidateJournalDocuments();
    state.selected = result.doc.id; await loadDocuments();
  }, { createsNote: defaultKind === 'note' });
}

function importVault() {
  const input = h('input', { type: 'file', accept: '.zip,application/zip' });
  input.style.display = 'none'; document.body.append(input);
  input.addEventListener('change', async () => {
    const file = input.files?.[0]; input.remove();
    if (!file || !await styledConfirm(`Import ${file.name} into workspace “${state.workspace}”? Existing same-named documents are versioned, not silently replaced.`, { title: 'Import vault', confirmText: 'Import', danger: false })) return;
    const form = new FormData(); form.append('file', file);
    const controller = new AbortController();
    const progress = h('dialog', { class:'copal-dialog copal-import-progress' }, h('h2', { text:'Importing Obsidian vault' }), h('p', { text:file.name }), h('progress', { 'aria-label':'Import in progress' }), h('p', { class:'copal-dialog-hint', text:'Copal validates the archive before committing imported records.' }));
    progress.append(h('div', { class:'copal-dialog-actions' }, h('button', { class:'copal-btn', text:'Cancel import', onclick:() => controller.abort() })));
    wireDialog(progress, { dismissable:false }); document.body.append(progress); progress.showModal();
    setStatus('Importing vault…');
    try {
      const result = await api('/import/obsidian', { method: 'POST', body: form, signal:controller.signal });
      for (const projection of result.calendarProjections || []) projectionChanged({ calendar_projection: projection });
      invalidateJournalDocuments();
      await loadDocuments();
      setStatus(`Imported ${result.imported?.notes || 0} notes · ${result.imported?.assets || 0} assets`);
    } catch (error) { setStatus(error.name === 'AbortError' ? 'Import cancelled before completion' : error.message, error.name !== 'AbortError'); }
    finally { progress.close(); }
  }, { once: true });
  input.addEventListener('cancel', () => input.remove(), { once: true });
  input.click();
}

function renderView(view = state.view) {
  const target = getViewContext(view);
  if (!target || (view === 'notes' && target.window.body.hidden)
      || (['notes','wiki','graph'].includes(view) && !target.window.visible)) return;
  // A cold load can render/focus several visible windows. That is not a
  // newer navigation intent and must not cancel its own source handoff.
  const context = activateView(view, {navigation:false});
  if (!context?.window.body) return;
  const renderers = { notes: renderNotes, wiki: renderWiki, timeline: renderTimeline, graph: renderGraph, bases: renderBases, treehouse: () => renderTreeHouseSurface('treehouse'), clankshop: renderClankshop, achievements: () => renderTreeHouseSurface('achievements'), todo: renderTodo };
  const rendered = (renderers[view] || renderNotes)();
  persistActiveContext();
  return rendered;
}

function ensureViewWindow(view) {
  view = resolveView(view);
  if (view === 'graph' || view === 'wiki') {
    const editor = ensureViewWindow('notes');
    if (view === 'graph') return editor.graphMode ||= createEditorGraphMode(editor.window);
    return editor.wikiMode ||= createEditorWikiMode(editor.window);
  }
  if (state.windows.has(view)) return state.windows.get(view);
  const modalId = `copal-${view}-modal`;
  const windowApi = createCopalWindow({
    id:modalId,
    label:view === 'notes' ? 'the orb' : LABELS[view],
    icon: { wiki:'book', timeline:'timeline', treehouse:'treehouse', clankshop:'clankshop', achievements:'check', todo:'tasks' }[view] || 'document',
    titleEmoji: view === 'notes' ? '🔮' : '',
    subtitle:'Open Clank',
    navigationChrome:!['treehouse', 'achievements', 'clankshop'].includes(view),
    chatVisibleMaximize:view === 'notes',
    focusTarget:() => view === 'notes' ? getViewContext(state.windows.get('notes')?.editorMode)?.window.body : null,
    minWidth:['notes','timeline','todo'].includes(view) ? 300 : 560,
    minHeight:['notes','timeline','todo'].includes(view) ? 240 : 420,
    sizeKey:copalStorageKey(`openclank-copal-${view}-window-size`),
    className:`copal-view-window copal-${view}-window`,
    onActivate:() => {
      if (!state.windows.has(view)) return;
      const active = view === 'notes' ? state.windows.get(view).editorMode || 'notes' : view;
      const changed = state.view !== active;
      activateView(active, {navigation:changed});
      markActive();
      localStorage.setItem(copalStorageKey('openclank-copal-view'), active);
      if (changed && resolveAppletLocation(location.pathname, location.search)?.target === 'editor') updateRoute(active, true);
    },
  onBeforeClose:async () => {
    if (view !== 'notes') return true;
    if (!await notesFeature.beforeWindowClose()) return false;
    return wikiFeature.beforeWindowClose();
  },
  onClosed:() => {
    if (view === 'clankshop') clankshop?.destroy();
    if (view === 'notes') {
      showEditorMode('notes', true);
      notesFeature.destroy();
      wikiFeature.destroy();
    }
    markActive();
  },
  });
  const search = h('input', { class:'copal-search', type:'search', placeholder:`Search ${LABELS[view]}…`, 'aria-label':`Search ${LABELS[view]}` });
  const context = { view, window:windowApi, search, selected:null, filter:'', reading:false };
  if (['notes','wiki'].includes(view)) {
    // Real Editor interaction supersedes an awaited Graph source handoff;
    // programmatic show/focus/render callbacks above do not impersonate it.
    for (const eventName of ['pointerdown','keydown']) windowApi.root.addEventListener(eventName, () => {
      editorNavigationTicket += 1;
    }, {capture:true});
  }
  if (['notes', 'wiki'].includes(view)) {
    try {
      const saved = JSON.parse(localStorage.getItem(copalStorageKey(`openclank-copal-${view}-layout`, state.workspace)) || '{}');
      featureFor(view)?.loadSaved(context, saved);
      context.selected = saved.selected || null;
    } catch (_) {}
  }
  state.windows.set(view, context);
  if (view === 'notes') {
    createEditorActivityRail(context);
    for (const eventName of ['minimized', 'restored']) window.addEventListener('odysseus:modal-' + eventName, event => {
      if (event.detail?.id !== context.window.id || getViewContext('notes') !== context) return;
      if (eventName === 'minimized') {
        notesFeature.suspendHiddenLeaves();
        showEditorMode(context.editorMode);
      } else notesFeature.render();
    }, {signal:state.navigationEvents?.signal});
  }
  search.addEventListener('input', () => { activateView(view); context.filter = search.value; state.filter = search.value; renderView(view); });
  const activate = (callback) => (...args) => { activateView(view); return callback(...args); };
  if (['notes', 'wiki'].includes(view)) {
    context.documentActions = h('div', { class:'copal-editor-document-actions' },
      h('button', { class:'copal-btn', icon:'search', title:'Quick switcher', 'aria-label':'Quick switcher', onclick:() => featureFor(context.editorMode)?.showChooser() }),
      h('button', { class:'copal-btn', icon:'menu', title:'Editor commands', 'aria-label':'Editor commands', onclick:() => featureFor(context.editorMode)?.showCommands() }),
    );
    windowApi.actions.append(context.documentActions);
  } else if (['achievements', 'treehouse', 'clankshop'].includes(view)) {
    // Keep shared navigation adapters available to other window consumers.
  } else {
    windowApi.actions.append(search);
    if (view === 'wiki') windowApi.actions.append(h('button', { class:'copal-btn primary', icon:'add', text:'New', onclick:activate(createDocument) }));
    windowApi.actions.append(
      h('button', { class:'copal-btn copal-header-secondary', icon:'download', text:'Import', title:'Import Obsidian vault', onclick:activate(importVault) }),
      h('button', { class:'copal-btn copal-header-secondary', icon:'upload', text:'Export', title:'Export for Obsidian', onclick:() => { window.location.href = `/api/copal/export/obsidian?workspace=${encodeURIComponent(state.workspace)}`; } }),
      h('button', { class:'copal-btn', icon:'refresh', title:`Refresh ${LABELS[view]}`, 'aria-label':`Refresh ${LABELS[view]}`, onclick:activate(() => loadDocuments()) }),
    );
  }
  return context;
}

function createEditorWikiMode(windowApi) {
  const body = h('main', {class:'copal-view copal-editor-wiki-body', tabindex:'-1', hidden:true, 'aria-label':'Wiki articles', 'data-editor-help-mode':'wiki'});
  const host = h('section', {class:'copal-editor-wiki', hidden:true, inert:true, 'aria-label':'Editor Wiki mode'}, body);
  const search = h('input', {type:'search','aria-label':'Search Wiki'});
  const context = {view:'wiki', host, search, selected:null, filter:'', reading:false, window:{
    id:windowApi.id, root:windowApi.root, workbenchHost:host, content:windowApi.content, menuBefore:windowApi.body, body, heading:windowApi.heading, status:windowApi.status,
    get visible() { return windowApi.visible && !host.hidden; },
    get physicalVisible() { return windowApi.visible; },
    show:trigger=>windowApi.show(trigger), focus:()=>windowApi.focus(), requestClose:fromManager=>windowApi.requestClose(fromManager),
    setStatus:(message,bad)=>windowApi.setStatus(message,bad),
  }};
  try {
    const saved=JSON.parse(localStorage.getItem(copalStorageKey('openclank-copal-wiki-layout',state.workspace)) || '{}');
    wikiFeature.loadSaved(context,saved);
    context.selected=saved.selected || null;
  } catch { /* Preserve the existing layout recovery policy. */ }
  return context;
}

function suspendCopalScope() {
  if (state.storageNamespace && state.windows.size) {
    persistActiveContext();
  }
  notesFeature?.suspendScope();
  wikiFeature?.suspendScope();
  planningFeature?.suspendScope();
  planningFeature = null;
  pendingPlanningFeature = null;
  treeHouse?.suspendScope();
  baseFeature?.suspend();
  taskProjection?.suspend();
  sourceEvents.suspend();
  launcher.suspend();
  state.filesMutationEvents?.abort(); state.filesMutationEvents = null;
  for (const timer of state.saveTimers.values()) clearTimeout(timer);
  state.saveTimers.clear();
  for (const context of state.windows.values()) {
    context.graphMode?.inspectorSize?.disconnect();
    context.graphMode?.graphMenu.dispose();
    context.graphMode?.window.body.querySelector('.copal-graph-wrap')?._copalDestroy?.();
    context.window.destroy();
  }
  state.windows.clear();
  documentSources.invalidate();
  journal.suspend();
  pendingDocumentLoad = null;
  pendingPlanningLoad = null;
  graphSurface.suspendScope();
  for (const dialog of document.querySelectorAll('dialog.copal-dialog')) { dialog.close(); dialog.remove(); }
  for (const editor of state.noteEditors) editor.destroy();
  state.noteEditors.clear();
  Object.assign(state, {
    storageNamespace:null, accountId:null, workspace:'default', view:'notes', docs:[],
    documentWriteVersion:0, documentWriteVersions:new Map(), journalCatalog:null,
    documentsLoaded:false, planningLoaded:false, documentLoadError:null, planningLoadError:null, sourceRefreshPending:false,
    planning:{ tracks:[], floatingTodos:[] }, selected:null, filter:'', reading:false,
    root:null, content:null, body:null, title:null, status:null, search:null,
    projectedPlanningHead:null, projectingPlanning:null, ignoreEventsUntil:0,
    baseId:null, baseDefinition:null,
    filesMutationBridgeInstallations:0,
  });
}

export function getNotesSettings() {
  if (!state.storageNamespace) return {};
  ensureViewWindow('notes');
  return notesFeature?.getSettings() || {};
}

export function updateNotesSettings(patch = {}) {
  if (!state.storageNamespace) return {};
  ensureViewWindow('notes');
  return notesFeature?.updateSettings(patch) || {};
}

// A captured open can originate from any Editor tab. Keep the same active
// window and navigation ticket until the destination document leaf is ready.
function editorHandoffCurrent(ticket) {
  const editor = getViewContext('notes');
  return ticket === editorNavigationTicket && editor?.window.visible && state.view === editor.editorMode;
}

export const {
  openBlankImage, openRetainedHostImage, openPendingAttachment, openFilesImageInBlank,
  openImageResource, openSharedText, openSharedImage, openResource,
} = createResourceHandoffs({
  open, saveScope, getNotesFeature:() => notesFeature, getEditor:() => state.windows.get('notes'),
  getDocuments:() => state.docs, installFilesMutationBridge, getActiveFilesBrowser, loadDocuments,
  editorHandoffCurrent, startNavigation:() => ++editorNavigationTicket,
  navigationTicketForEditor:() => editorNavigationTicket,
});
export function customizeExplorer(view = 'notes') { const context = ensureViewWindow(view); activateView(view); context.window.show(document.activeElement); featureFor(view)?.render(); return featureFor(view)?.customizeExplorer(); }

export function getNotesPanels() { ensureViewWindow('notes'); return notesFeature?.getNotesPanels?.() || []; }
export function updateNotesPanel(id, patch = {}) { ensureViewWindow('notes'); return notesFeature?.updateNotesPanel?.(id, patch) || []; }

// Four-field, identifier-only pointer for the native read_copal/manage_copal
// contract. It never exposes drafts, owner identity, URLs, or user-authored
// content. The most recently activated visible Copal window is state.view.
export function getActiveAgentContext() {
  const current = getViewContext(state.view);
  if (!current?.window?.visible) {
    return { accountId: state.accountId || null, workspace: state.workspace || 'default', view: null, resourceKind: null, resourceId: null };
  }
  const view = state.view;
  let resourceKind = null;
  let resourceId = null;
  if (view === 'notes' || view === 'wiki' || view === 'mind' || view === 'bases') {
    resourceKind = view === 'wiki' ? 'wiki' : view === 'mind' ? 'mind-source' : view === 'bases' ? 'base' : 'note';
    resourceId = state.selected || current.selected || null;
  } else if (view === 'timeline') {
    resourceKind = 'timeline';
    resourceId = state.selected || current.selected || null;
  } else if (view === 'treehouse') resourceKind = 'treehouse';
  else if (view === 'todo') resourceKind = 'todo-projection';
  else resourceKind = `${view}-projection`;
  return { accountId: state.accountId || null, workspace: state.workspace || 'default', view, resourceKind, resourceId: resourceId || null };
}

// Files' New file creates a canonical empty note, rather than pretending the
// read-only Copal navigation projection implements arbitrary staged imports.
export async function createFilesNote({ name, workspace, corpus = 'notes', actionId }) {
  if (!actionId || !['notes', 'wiki'].includes(corpus)) throw new Error('Invalid document creation request.');
  const options = { method: 'POST', body: JSON.stringify({ name, kind: corpus === 'wiki' ? 'wiki' : 'note', corpus, content: '', actionId }) };
  let result;
  try { result = await api('/documents', options, workspace); }
  catch (error) {
    // Canonical actionId replay reconciles a lost transport response without
    // creating a second note. Validation and provider errors are not retried.
    if (!(error instanceof TypeError)) throw error;
    result = await api('/documents', options, workspace);
  }
  return result;
}

export async function flushActiveAgentResource() {
  // Notes owns the only currently shared draft queue. Other views either save
  // through their existing explicit controls or are projections; the method is
  // intentionally awaited so Chat can add future editor flushers centrally.
  if (['notes', 'wiki'].includes(state.view)) {
    const current = getViewContext(state.view);
    if (current?.noteDrafts?.size || [...(current?.noteBuffers?.values() || [])].some(buffer => buffer.state().dirty)) {
      featureFor(state.view)?.persistRecovery?.();
      throw new Error('The Editor has unsaved changes. Save explicitly before sharing its saved document with the agent.');
    }
  }
  return true;
}

graphSurface.listen();
listenForAccountChanges();

window.__odysseusGetActiveCopalContext = getActiveAgentContext;
window.__odysseusFlushActiveCopalResource = flushActiveAgentResource;

export default { init, open, openResolvedRoute, close, manageJournals, openFilesTab, getActiveFilesBrowser, openResource, openImageResource, openBlankImage, openRetainedHostImage, openPendingAttachment, openFilesImageInBlank, openCodeGraphBinding, getNotesSettings, updateNotesSettings, customizeExplorer, getNotesPanels, updateNotesPanel, getFilesMutationBridgeInstallations, getActiveAgentContext, flushActiveAgentResource, whenReady, getAppearanceEntries, getEntryVisibility, updateEntryVisibility, setAllEntryVisibility, resetEntryVisibility };
