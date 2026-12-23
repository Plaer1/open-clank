import { sameSaveScope } from './documentSave.js';
import { isDocumentGraph } from './graphModel.js';
import { isCopalAuthorityFailure } from './accountScope.js';

export function createCopalSourceEvents({
  state, saveScope, api, documentSources, retireScope, invalidateJournalDocuments,
  visibleViewEntries, getGraphView, renderGraph, getEditor, featureFor, refreshIndexedDocument,
  renderView, activateView, loadDocuments,
}) {
  let activeSource = null;
  let reconnectTimer;
  let reloadTimer;

  function suspend() {
    activeSource?.close();
    activeSource = null;
    clearTimeout(reconnectTimer);
    clearTimeout(reloadTimer);
  }

  function connectEvents(reconnecting = false) {
    const scope = saveScope();
    suspend();
    const source = new EventSource(`${state.api}/api/copal/events?workspace=${encodeURIComponent(scope.workspace)}`);
    activeSource = source;
    const current = () => activeSource === source && sameSaveScope(scope, saveScope());
    const changed = new Set();
    const edits = new Map();
    let refreshAll = false;
    // The mutating client refreshes directly. Cache event IDs through its
    // suppression window, then read the index once for the whole batch.
    const scheduleRefresh = () => {
      if (!current()) return;
      clearTimeout(reloadTimer);
      const deferred = Math.max(0, state.ignoreEventsUntil - Date.now());
      reloadTimer = setTimeout(() => {
        if (!current()) return;
        if (Date.now() < state.ignoreEventsUntil) { scheduleRefresh(); return; }
        // SSE can precede the PUT response. Ignore only exact local echoes
        // after receipt validation. A concurrent edit to the same ID survives.
        for (const [actionId, doc] of edits) {
          const local = state.acknowledgedEdits?.get(actionId);
          if (!local || local.id !== doc.id || local.head !== doc.head || !sameSaveScope(local.scope, scope)) changed.add(doc.id);
        }
        edits.clear();
        if (!refreshAll && !changed.size) return;
        const watched = refreshAll ? [null] : [...changed];
        changed.clear(); refreshAll = false;
        invalidateJournalDocuments();
        const views = visibleViewEntries().map(([view]) => view);
        const linked = isDocumentGraph(getGraphView().mode);
        if (linked && views.includes('graph')) renderGraph();
        const visible = views.filter(view => view !== 'graph' || (!linked && !['code','memery'].includes(getGraphView().mode)));
        if (!visible.length) { state.sourceRefreshPending = true; return; }
        const binder = getEditor()?.noteWorkspace?.left.binderContext;
        if (!state.documentsLoaded && binder && visible.every(view => view === 'notes')) {
          const known = state.docs.filter(doc => !doc.resource?.key || doc.resource.key.provider === 'copal');
          const affected = known.filter(doc => watched.includes(null) || watched.includes(doc.id));
          if (!affected.length) return;
          const version = state.documentWriteVersion;
          void Promise.allSettled(affected.map(async doc => {
            try {
              await refreshIndexedDocument(doc.id, scope);
            } catch (error) {
              if (!current() || error.status !== 404 || state.documentWriteVersions.get(doc.id) > version
                  || featureFor('notes')?.getDraftSnapshot?.(doc.id) || featureFor('wiki')?.getDraftSnapshot?.(doc.id)) return;
              state.docs = state.docs.filter(item => item !== doc);
            }
          })).then(() => {
            if (!current()) return;
            const active = state.view;
            renderView('notes');
            activateView(active, {navigation:false});
          });
          return;
        }
        documentSources.invalidate('index');
        void loadDocuments(true, watched);
      }, Math.max(120, deferred + 20));
    };
    const refresh = (event) => {
      let docId;
      try {
        const payload = JSON.parse(event.data);
        docId = payload.id || payload.documentId || payload.doc?.id;
        if (event.type === 'document' && payload.actionId && payload.doc?.id && payload.doc.head && edits.size < 128) {
          edits.set(payload.actionId, { id:payload.doc.id, head:payload.doc.head });
          scheduleRefresh();
          return;
        }
      } catch { /* A notification without a usable ID invalidates all Base leaves. */ }
      if (docId) changed.add(docId); else refreshAll = true;
      scheduleRefresh();
    };
    source.addEventListener('document', refresh);
    source.addEventListener('deleted', refresh);
    source.addEventListener('ready', () => {
      if (!current() || (!reconnecting && !state.documentLoadError && !state.planningLoadError)) return;
      reconnecting = false;
      refreshAll = true;
      scheduleRefresh();
    });
    // A reset can refuse EventSource's own reconnect with an HTTP error.
    source.onerror = () => {
      if (!current()) return;
      reconnecting = true;
      if (source.readyState !== EventSource.CLOSED) return;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(async () => {
        if (!current()) return;
        // EventSource does not expose the HTTP rejection. Recheck the owner
        // before a retry, including a logout that left the stream closed.
        try {
          const status = await api('/status', { signal:AbortSignal.timeout(3000) }, scope.workspace);
          if (!current()) return;
          if (status?.storage_namespace !== scope.storageNamespace || (status?.account_id || null) !== scope.accountId) {
            retireScope();
            return;
          }
        } catch (error) {
          if (!current()) return;
          if (isCopalAuthorityFailure(error)) { retireScope(); return; }
        }
        if (current()) connectEvents(true);
      }, 5000);
    };
  }

  return { connect:connectEvents, suspend };
}
