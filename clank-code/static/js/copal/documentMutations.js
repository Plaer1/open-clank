import { styledConfirm } from '../ui.js';
import { wireDialog } from './overlays.js';
import { databaseRelations } from './notesModel.js';
import { prepareDocumentSave, commitDocumentSave, sameSaveScope } from './documentSave.js';

export function createDocumentMutations({
  state, api, h, saveScope, featureFor, setStatus, setViewStatus, renderView, activateView,
  invalidateJournalDocuments, projectionChanged, visibleViewEntries, loadDocuments,
}) {
  async function refreshIndexedDocument(id, scope = saveScope()) {
    const writeVersion = state.documentWriteVersion;
    const fresh = await api(`/documents/${encodeURIComponent(id)}`, {}, scope.workspace);
    if (!sameSaveScope(scope, saveScope())) return fresh;
    if (state.documentWriteVersions.get(id) > writeVersion) return refreshIndexedDocument(id, scope);
    acceptIndexedDocument(fresh, scope);
    return fresh;
  }

  function acceptIndexedDocument(fresh, scope) {
    const projected = featureFor('notes')?.projectDocument?.(fresh, scope) || fresh;
    const index = state.docs.findIndex((doc) => doc.id === fresh.id);
    if (index >= 0) state.docs[index] = projected;
    else state.docs.push(projected);
  }

  function showDocumentConflict(doc, localContent, remote, view, submittedSnapshot = null) {
    const scope = saveScope();
    const snapshot = featureFor('notes')?.getDraftSnapshot?.(doc.id) || submittedSnapshot;
    const envelope = structuredClone(snapshot?.envelope || { text:localContent, properties:doc.properties || {}, relations:doc.relations || [], ...(doc.extensions == null ? {} : { extensions:doc.extensions }) });
    localContent = String(envelope.text || '');
    const current = () => sameSaveScope(scope, saveScope());
    const draftUnchanged = () => !snapshot || featureFor('notes')?.getDraftSnapshot?.(doc.id)?.localRevision === snapshot.localRevision;
    document.querySelector(`#copal-conflict-${CSS.escape(doc.id)}`)?.close();
    const dialog = h('dialog', { id:`copal-conflict-${doc.id}`, class:'copal-dialog copal-conflict-dialog' },
      h('h2', { text:`Resolve conflict · ${doc.name}` }),
      h('p', { text:'The saved version changed since this edit began. Your draft is preserved; compare both versions and choose explicitly.' }),
      h('p', { class:'copal-dialog-hint', text:`Your base: ${doc.head || 'unknown'} · latest: ${remote.head || 'unknown'}` }));
    const comparison = h('div', { class:'copal-conflict-comparison' },
      h('section', {}, h('h3', { text:'Your unsaved version' }), h('pre', { text:localContent }), h('pre', { text:JSON.stringify({ properties:envelope.properties, relations:envelope.relations }, null, 2) })),
      h('section', {}, h('h3', { text:'Latest saved version' }), h('pre', { text:String(remote.text || '') }), h('pre', { text:JSON.stringify({ properties:remote.properties || {}, relations:remote.relations || [] }, null, 2) })));
    const close = () => dialog.close();
    const checkDraft = () => {
      if (!current()) { close(); return false; }
      if (draftUnchanged()) return true;
      close();
      showDocumentConflict(doc, localContent, remote, view);
      setViewStatus(view, 'Your draft changed. Review the updated comparison before resolving.', true);
      return false;
    };
    dialog.append(comparison, h('div', { class:'copal-dialog-actions' },
      h('button', { class:'copal-btn', text:'Keep editing mine', onclick:close }),
      h('button', { class:'copal-btn', text:'Copy mine', onclick:async() => { await navigator.clipboard.writeText(localContent); setViewStatus(view, 'Copied your unsaved version'); } }),
      h('button', { class:'copal-btn', text:'Copy latest', onclick:async() => { await navigator.clipboard.writeText(String(remote.text || '')); setViewStatus(view, 'Copied latest saved version'); } }),
      h('button', { class:'copal-btn', text:'Load latest', onclick:async() => {
        if (!checkDraft()) return;
        close();
        try {
          const fresh = await refreshIndexedDocument(doc.id, scope);
          if (!current()) return;
          if (!draftUnchanged() || fresh.head !== remote.head) {
            showDocumentConflict(doc, localContent, fresh, view);
            setViewStatus(view, 'The comparison changed. Review the latest versions.', true);
            return;
          }
          if (featureFor('notes')?.acceptSavedDocument(doc.id, String(fresh.text || ''), { expectedLocalRevision:snapshot?.localRevision, document:fresh }) === false) return;
          if (state.windows.get('notes')?.window.visible) renderView('notes');
          setViewStatus(view, 'Loaded latest saved version');
        } catch (error) { if (current()) setViewStatus(view, error.message, true); }
      } }),
      h('button', { class:'copal-btn primary', text:'Save mine over latest', onclick:async() => {
        if (!checkDraft()) return;
        close();
        if (snapshot) {
          const saved = await featureFor('notes')?.retrySaveAtRevision?.(doc.id, snapshot.localRevision, { kind:'copalHead', value:remote.head });
          if (saved != null) {
            if (current() && state.windows.get('notes')?.window.visible) renderView('notes');
            return;
          }
        }
        const rebased = snapshot ? { ...snapshot, expectedRevision:{ kind:'copalHead', value:remote.head }, envelope } : null;
        const receipt = await saveDocument({ ...doc, ...envelope, head:remote.head }, localContent, false, view, { snapshot:rebased, scope, returnReceipt:true });
        if (!current() || receipt?.outcome !== 'applied') return;
        const accepted = featureFor('notes')?.acceptSavedDocument(doc.id, localContent, { expectedLocalRevision:snapshot?.localRevision, document:receipt.doc, acknowledge:true });
        if (accepted === false) setViewStatus(view, 'The reviewed version was saved; your newer edits remain unsaved.');
        if (state.windows.get('notes')?.window.visible) renderView('notes');
      } })));
    wireDialog(dialog); document.body.append(dialog);
    dialog.showModal();
  }

  async function saveDocument(doc, content, rerender = false, view = state.view, options = {}) {
    const scope = options.scope || saveScope();
    const current = () => sameSaveScope(scope, saveScope());
    if (!current()) return options.returnReceipt ? { outcome:'failed', message:'The editing session changed' } : false;
    // Base definitions share the same source resource queue as Notes. Existing
    // callers can continue to await a boolean; the queue owns CAS/action
    // identity and serializes commands per resource. `viaBuffer` prevents the
    // queue's own save callback from re-entering this seam.
    if (!options.viaBuffer && (doc?.kind === 'base' || doc?.resource?.representation === 'base')) {
      const queued = await featureFor('notes')?.queueDocumentSave?.(doc, content, {
        flush:!['notes', 'wiki'].includes(view),
        snapshot:options.snapshot || null,
        baseRevision:options.baseRevision ?? null,
      });
      if (options.returnReceipt) return queued && typeof queued === 'object' ? queued : queued ? { outcome:'applied' } : { outcome:'failed' };
      return !!queued;
    }
    setViewStatus(view, 'Saving…');
    let receipt = null, writeStarted = false;
    try {
      const prepared = prepareDocumentSave(doc, content, { snapshot:options.snapshot, scope, relationsFor:(text) => databaseRelations(text, state.docs, doc) });
      content = prepared.payload.content;
      receipt = await commitDocumentSave(prepared, (id, payload) => { writeStarted = true; return api(`/documents/${encodeURIComponent(id)}`, {
        method:'PUT', body:JSON.stringify(payload),
        headers:scope.accountId ? { 'X-Copal-Account':scope.accountId } : {},
      }, scope.workspace); });
      if (!current()) return options.returnReceipt ? { outcome:'failed', message:'The editing session changed' } : false;
      if (receipt.outcome !== 'applied') throw Object.assign(new Error('A newer version exists.'), { status:409, detail:{ doc:receipt.remote } });
      const result = receipt.result;
      doc.head = receipt.revision.value;
      state.documentWriteVersions.set(doc.id, ++state.documentWriteVersion);
      acceptIndexedDocument(receipt.doc, scope);
      const bufferedText = options.viaBuffer && !rerender && ['note','wiki','markdown'].includes(doc.kind)
        && typeof receipt.doc.text === 'string' && receipt.doc.name === doc.name;
      if (bufferedText) {
        // The validated PUT already returns the same resource view as GET.
        // Refreshing the whole binder remounts the editor during typing.
        const notes = featureFor('notes');
        notes?.updateJournalRow?.(receipt.doc);
        state.acknowledgedEdits ||= new Map();
        state.acknowledgedEdits.set(receipt.actionId, { id:doc.id, head:doc.head, scope });
        if (state.acknowledgedEdits.size > 128) state.acknowledgedEdits.delete(state.acknowledgedEdits.keys().next().value);
        void notes?.invalidateBaseLeaves?.(doc.id)?.catch(() => {});
      } else {
        invalidateJournalDocuments();
        try { await refreshIndexedDocument(doc.id, scope); } catch (_) { /* next invalidation retries the read */ }
      }
      if (!current()) return options.returnReceipt ? { outcome:'failed', message:'The editing session changed' } : false;
      if (/^---\n[\s\S]*?^copal_type:\s*["']?event["']?\s*$/m.test(content)) {
        const planning = await api('/planning', {}, scope.workspace);
        if (!current()) return options.returnReceipt ? { outcome:'failed', message:'The editing session changed' } : false;
        state.planning = planning;
      }
      projectionChanged(result);
      const taskProjection = receipt.projections?.tasks;
      const latestDraft = options.viaBuffer && featureFor('notes')?.getDraftSnapshot?.(doc.id);
      const newerEdits = latestDraft && latestDraft.localRevision > receipt.acknowledgedLocalRevision;
      setViewStatus(view, newerEdits ? 'Saved captured version · newer edits unsaved'
        : taskProjection && taskProjection.status !== 'ready' ? 'Saved · indexing pending' : 'Saved');
      const active = state.view;
      for (const [openView] of visibleViewEntries()) {
        if (bufferedText && ['notes','wiki','clankshop','achievements','treehouse'].includes(openView)) continue;
        if (openView !== view) renderView(openView);
      }
      if (rerender) renderView(view);
      activateView(active, {navigation:false});
      return options.returnReceipt ? receipt : true;
    } catch (error) {
      if (!current()) return options.returnReceipt ? { outcome:'failed', message:'The editing session changed' } : false;
      if (receipt?.outcome === 'applied') {
        setViewStatus(view, 'Saved · view refresh pending');
        return options.returnReceipt ? receipt : true;
      }
      if (error.status === 409 && error.detail?.doc) {
        setViewStatus(view, 'Conflict: nothing overwritten; choose how to resolve it.', true);
        if (!options.sheet) showDocumentConflict(doc, content, error.detail.doc, view, options.snapshot);
        return options.returnReceipt ? { outcome:'conflict', remote:error.detail.doc } : false;
      }
      setViewStatus(view, error.message, true);
      const status = Number(error.status || 0);
      const retryable = error.retryable !== false && !(status >= 400 && status < 500);
      return options.returnReceipt ? { outcome:'failed', code:error.code, retryable, status, uncertain:writeStarted && (status === 0 || status >= 500 || [408, 429].includes(status) || error.code === 'receipt_identity'), message:error.message } : false;
    }
  }

  async function showHistory(doc) {
    if (doc?.readOnly && doc?.resourceRef) {
      setStatus('History is not available for a read-only Files resource.', true);
      return;
    }
    const dialog = h('dialog', { class: 'copal-dialog' }, h('h2', { text: `History · ${doc.name}` }));
    const list = h('div', { text: 'Loading…' });
    dialog.append(list, h('div', { class: 'copal-dialog-actions' }, h('button', { class: 'copal-btn', text: 'Close', onclick: () => dialog.close() })));
    wireDialog(dialog); document.body.append(dialog);
    dialog.showModal();
    try {
      const result = await api(`/documents/${doc.id}/history`);
      list.replaceChildren();
      for (const change of result.changes || []) {
        const restore = h('button', { class: 'copal-btn', text: 'Restore', onclick: async () => {
          const restored = await api(`/documents/${doc.id}/restore`, { method: 'POST', body: JSON.stringify({ commit: change.commit }) });
          projectionChanged(restored);
          dialog.close(); await loadDocuments();
        } });
        list.append(h('div', { class: 'copal-task-row' }, h('span', { text: `${new Date(change.ts).toLocaleString()}${change.message ? ` · ${change.message}` : ''}` }), restore));
      }
    } catch (error) { list.textContent = error.message; }
  }

  async function showTrash(kind = null) {
    const dialog = h('dialog', { class: 'copal-dialog' }, h('h2', { text: kind === 'base' ? 'Deleted Bases' : 'Deleted documents' }));
    const list = h('div', { text: 'Loading…' });
    dialog.append(list, h('div', { class: 'copal-dialog-actions' }, h('button', { class: 'copal-btn', text: 'Close', onclick: () => dialog.close() })));
    wireDialog(dialog); document.body.append(dialog);
    dialog.showModal();
    try {
      const result = await api('/trash');
      list.replaceChildren();
      const docs = (result.docs || []).filter((doc) => !kind || doc.kind === kind);
      for (const doc of docs) list.append(h('div', { class: 'copal-task-row' }, h('span', { text: doc.name }), h('small', { text: new Date(doc.ts).toLocaleString() }), h('button', { class: 'copal-btn', text: 'Restore', onclick: async () => {
        const restored = await api(`/trash/${encodeURIComponent(doc.id)}/restore`, { method: 'POST' });
        projectionChanged(restored);
        if (kind === 'base') state.baseId = restored.doc?.id || doc.id;
        dialog.close();
        await loadDocuments();
        setStatus(`Restored ${doc.name} from Trash`);
      } })));
      if (!docs.length) list.textContent = 'Trash is empty.';
    } catch (error) { list.textContent = error.message; }
  }

  async function deleteDocument(doc) {
    if (!doc || doc.readOnly) {
      setStatus('Built-in knowledge is read only.', true);
      return false;
    }
    if (!await styledConfirm(`Move “${doc.name}” to Trash? You can restore it later.`, { title: 'Move document to Trash', confirmText: 'Move to Trash', danger: true })) return false;
    if (featureFor('notes')?.prepareDelete && !await featureFor('notes').prepareDelete(doc.id)) return false;
    clearTimeout(state.saveTimers.get(doc.id));
    state.saveTimers.delete(doc.id);
    try {
      const deleted = await api(`/documents/${encodeURIComponent(doc.id)}`, { method: 'DELETE' });
      projectionChanged(deleted);
      invalidateJournalDocuments();
      state.selected = null;
      if (state.baseId === doc.id) state.baseId = null;
      await loadDocuments();
      setStatus(`Moved ${doc.name} to Trash`);
      return true;
    } catch (error) {
      setStatus(error.message, true);
      return false;
    }
  }

  async function deleteDocuments(docs) {
    const unique = [...new Map((docs || []).filter((doc) => doc && !doc.readOnly).map((doc) => [doc.id, doc])).values()];
    if (!unique.length || !await styledConfirm(`Move ${unique.length} selected document${unique.length === 1 ? '' : 's'} to trash?`, { title: 'Move documents to Trash', confirmText: 'Move to Trash', danger: true })) return false;
    for (const doc of unique) {
      if (featureFor('notes')?.prepareDelete && !await featureFor('notes').prepareDelete(doc.id)) return false;
      clearTimeout(state.saveTimers.get(doc.id));
      state.saveTimers.delete(doc.id);
    }
    try {
      for (const doc of unique) {
        const deleted = await api(`/documents/${encodeURIComponent(doc.id)}`, { method:'DELETE' });
        projectionChanged(deleted);
        if (state.baseId === doc.id) state.baseId = null;
      }
    } catch (error) {
      invalidateJournalDocuments();
      await loadDocuments();
      setStatus(error.message, true);
      return false;
    }
    invalidateJournalDocuments();
    if (unique.some((doc) => doc.id === state.selected)) state.selected = null;
    await loadDocuments();
    setStatus(`Moved ${unique.length} document${unique.length === 1 ? '' : 's'} to Trash`);
    return true;
  }

  return { refreshIndexedDocument, acceptIndexedDocument, showDocumentConflict, saveDocument, showHistory, showTrash, deleteDocument, deleteDocuments };
}
