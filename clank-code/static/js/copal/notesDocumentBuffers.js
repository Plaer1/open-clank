import { sameSaveScope } from './documentSave.js';
import { workspaceLeaves } from './notesWorkspace.js';
import { cloneEnvelope } from './resourceModel.js';

export function createNotesDocumentBuffers({
  registry, state, context, currentScope, bufferScope, workspaceDocuments, documentContexts, ownsSessionDocuments,
  getSharedDocumentState, editorConsumer, idleDelay, isJournalPage, scheduleJournalSave, saveDocument, saveResource,
  saveHostBuffer, updateLeafStatus, setLeafSaveState, syncDocumentEditors,
}) {
  const wikiOwns = buffer => Boolean(ownsSessionDocuments(context()) && context()?.noteWorkspace && workspaceLeaves(context().noteWorkspace).some(leaf => context()?.noteBuffers?.get(leaf.docId) === buffer));
  // Journal recovery is scoped to the browser tab and survives a refresh.
  // Wiki retains its existing durable recovery policy for other sources.
  const buffers = {
    ...registry,
    persistDraft:buffer => buffer.journalRecovery ? registry.persistDraft(buffer, { consumer:'journal' })
      : editorConsumer || !wikiOwns(buffer) ? false : registry.persistDraft(buffer, { consumer:'wiki' }),
    scheduleDraft:buffer => {
      if (buffer.journalRecovery) registry.scheduleDraft(buffer, { consumer:'journal', delay:idleDelay, onPersist:() => {
        const current = context();
        for (const cache of current?.noteLeafViews?.values() || []) {
          if (current.noteBuffers?.get(cache.docId) === buffer) updateLeafStatus(cache);
        }
      } });
      else if (!editorConsumer && wikiOwns(buffer)) registry.scheduleDraft(buffer, { consumer:'wiki', delay:idleDelay, shouldPersist:wikiOwns });
    },
    recoverDraft:(handle, options) => editorConsumer ? null : registry.recoverDraft(handle, options),
    discardDraft:(buffer, options = {}) => editorConsumer
      ? buffer.journalRecovery ? registry.discardDraft(buffer, { consumer:'journal' })
        : registry.hasWikiDraft(buffer) ? registry.discardDraft(buffer, { consumer:'wiki' })
        : options.explicitDiscard ? registry.discardDraft(buffer, { verifyOwner:true }) : true
      : registry.discardDraft(buffer, { consumer:buffer.journalRecovery ? 'journal' : 'wiki' }),
  };

  // Sheet leaves can mount before their first dirty edit creates a shared
  // ResourceBuffer. Keep this notification scoped to the Notes context so a
  // later buffer is attached to every sibling leaf without a polling loop.
  function subscribeToDocumentBuffer(docId, listener) {
    const current = context();
    if (!current || typeof listener !== 'function') return () => {};
    current.noteBufferCreationListeners ||= new Map();
    const listeners = current.noteBufferCreationListeners.get(docId) || new Set();
    listeners.add(listener);
    current.noteBufferCreationListeners.set(docId, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) current.noteBufferCreationListeners.delete(docId);
    };
  }

  function notifyDocumentBufferCreated(docId, buffer) {
    const listeners = context()?.noteBufferCreationListeners?.get(docId);
    for (const listener of [...(listeners || [])]) listener(buffer);
  }

  function bindSharedDocumentState(current = context()) {
    if (!current || !getSharedDocumentState) return;
    const shared = getSharedDocumentState();
    if (current.noteSharedDocumentState && current.noteSharedDocumentState !== shared) for (const buffer of current.noteBuffers?.values() || []) buffers.persistDraft(buffer);
    current.noteSharedDocumentState = shared;
    for (const key of ['noteDrafts', 'noteSaveRuns', 'noteSaveTargets', 'noteRevisionCounters', 'noteBuffers', 'noteAcceptedEnvelopes', 'noteBufferCreationListeners', 'noteRecoveryChoices']) {
      shared[key] ||= key === 'noteRecoveryChoices' ? new Set() : new Map(); current[key] = shared[key];
    }
  }

  function sourceEditBuffer(doc, fallbackEnvelope = null, { recoverJournal = false } = {}) {
    const current = context();
    if (!current) return null;
    bindSharedDocumentState(current);
    current.noteBuffers ||= new Map(); current.noteAcceptedEnvelopes ||= new Map();
    const existing = current.noteBuffers.get(doc.id);
    if (existing) return existing;
    const indexed = state.docs.find(item => item.id === doc.id) || doc;
    const scopeObject = bufferScope(current), scope = currentScope(current);
    const resource = doc.resource || (doc.resourceKey ? { key:doc.resourceKey, revision:{ kind:'copalHead', value:String(indexed.head || '0') }, locator:{ displayName:doc.name || doc.id, locationLabel:doc.name || doc.id }, representation:'nativeNote', capabilities:{ read:true, edit:doc.readOnly !== true } } : null);
    if (!resource?.key || !scopeObject) return null;
    // Acquiring a history/pending-edit owner is not a source edit. Include the
    // Host representation metadata in its accepted baseline so opening or
    // cancelling a rich comment cannot manufacture a dirty document.
    const accepted = cloneEnvelope(current.noteAcceptedEnvelopes.get(doc.id) || fallbackEnvelope || {
      text:String(doc.text ?? ''), properties:doc.properties, relations:doc.relations,
      ...(doc.extensions == null ? {} : { extensions:doc.extensions }),
    });
    if (doc.sourceMetadata && accepted.metadata == null) accepted.metadata = cloneEnvelope(doc.sourceMetadata);
    current.noteAcceptedEnvelopes.set(doc.id, cloneEnvelope(accepted));
    const shared=doc.sharedText;
    const options = { actorId:`${scopeObject.accountId}:${scopeObject.workspace}`, epoch:scopeObject.epoch, scope:scopeObject, ...(shared ? {acceptVerifiedMerge:true, sharedStatusCurrent:()=>shared.isCurrent()} : {}), save:async (snapshot, flushOptions = {}) => {
      if (shared) return shared.isCurrent() && shared.adapter ? shared.adapter.save(snapshot) : {outcome:'failed',retryable:false,message:'Shared editing unavailable.'};
      if (flushOptions.scope && !sameSaveScope(flushOptions.scope, scopeObject)) return false;
      if (scope !== currentScope(current)) return false;
      const target = state.docs.find(item => item.id === doc.id) || indexed;
      const targetResource = target.resource || (target.resourceKey ? { key:target.resourceKey } : null);
      if (snapshot.key?.provider === 'host' && typeof saveResource === 'function') return saveHostBuffer(snapshot, { resource:targetResource, document:target, scope:scopeObject });
      return saveDocument({ ...target, head:snapshot.expectedRevision.value }, snapshot.envelope?.text ?? '', false, 'notes', { snapshot, returnReceipt:true, scope:scopeObject, viaBuffer:true, sheet:flushOptions.sheet === true });
    } };
    const buffer = recoverJournal
      ? registry.recoverDraft(resource, { ...options, consumer:'journal', envelope:accepted })
      : buffers.acquire(resource, accepted, options);
    if (!buffer) return null;
    if (isJournalPage(doc)) buffer.journalRecovery = true;
    if (recoverJournal && buffer.uncertainSave && buffer.status === 'error' && buffer.error?.result?.retryable !== false) {
      buffer.journalReplayOnRecovery = true;
    }
    current.noteBuffers.set(doc.id, buffer);
    notifyDocumentBufferCreated(doc.id, buffer);
    return buffer;
  }

  function registerPendingSourceEdit(doc, edit) {
    const buffer = sourceEditBuffer(doc);
    if (!buffer || !edit?.id) return false;
    buffer.pendingEdits.set(String(edit.id), edit); buffer.pendingEditRevision += 1; buffer.status = 'unsaved';
    buffers.scheduleDraft(buffer); setLeafSaveState(doc.id, 'unsaved');
    return true;
  }

  function removePendingSourceEdit(doc, id) {
    const buffer = context()?.noteBuffers?.get(doc.id);
    if (!buffer) return false;
    const removed = buffer.pendingEdits.delete(String(id)); buffer.pendingEditRevision += 1;
    if (buffer.state().dirty) {
      buffers.scheduleDraft(buffer);
      if (removed && !buffer.pendingEdits.size) scheduleJournalSave(doc, buffer);
    } else {
      // A same-source editor notification while a comment was staged may
      // have retained the legacy draft marker. Once the last staged edit is
      // cancelled and the resource equals its accepted envelope, both owners
      // must report the same clean checkpoint.
      context()?.noteDrafts?.delete(doc.id);
      buffer.pending = null; buffer.status = 'saved';
      if (!buffers.discardDraft(buffer)) context()?.window?.setStatus('Recovery cleanup failed. Retry before closing.', true);
    }
    setLeafSaveState(doc.id, buffer.state().dirty ? 'unsaved' : 'saved');
    return removed;
  }

  function flushPendingSourceEdits(docId) {
    const buffer = context()?.noteBuffers?.get(docId);
    for (const edit of [...(buffer?.pendingEdits?.values() || [])]) {
      let result;
      try { result = edit.flush?.(); } catch (error) { result = { outcome:'failed', message:error.message }; }
      if (!result || !['queued', 'unchanged'].includes(result.outcome)) {
        context()?.window?.setStatus(result?.message || 'A staged comment needs correction before saving. Reopen its rich editor or discard its draft.', true);
        return false;
      }
      buffer.pendingEdits.delete(String(edit.id)); buffer.pendingEditRevision += 1;
    }
    return true;
  }

  function pruneSessionHistory() {
    const current = context();
    if (!current?.noteBuffers) return;
    const active = new Set();
    for (const owner of documentContexts()) {
      if (!owner?.noteWorkspace || owner.noteBuffers !== current.noteBuffers) continue;
      for (const leaf of workspaceLeaves(owner.noteWorkspace)) active.add(leaf.docId);
    }
    const retained = [...current.noteBuffers].filter(([id, buffer]) => !active.has(id) && !buffer.state().dirty && !buffer.running && !buffer.drainPromise && !buffer.uncertainSave && !buffer.recoveryError);
    let bytes = retained.reduce((sum, [, buffer]) => sum + buffer.historyBytes + buffer.redoBytes, 0);
    while (retained.length > 32 || bytes > 64 * 1024 * 1024) {
      const [id, buffer] = retained.shift(); bytes -= buffer.historyBytes + buffer.redoBytes;
      buffers.release(buffer.key, { actorId:buffer.actorId, epoch:buffer.epoch }); current.noteBuffers.delete(id);
    }
  }

  function persistRecovery() {
    for (const buffer of context()?.noteBuffers?.values() || []) {
      if (buffer.state().dirty) buffers.persistDraft(buffer);
    }
  }

  function publishBufferDraft(docId, buffer) {
    const current = context(), doc = workspaceDocuments().find(item => item.id === docId);
    if (!current || !doc) return false;
    const snapshot = buffer.snapshot(), envelope = buffer.envelope;
    Object.assign(doc, cloneEnvelope(envelope));
    if (buffer.state().dirty) {
      current.noteDrafts.set(docId, { doc, value:String(envelope.text ?? ''), envelope:cloneEnvelope(envelope), base:buffer.handle.revision.value, localRevision:buffer.localRevision, actionId:snapshot.actionId, resourceKey:buffer.key, scope:currentScope(current), scopeObject:bufferScope(current) });
      buffers.scheduleDraft(buffer);
    } else {
      current.noteDrafts.delete(docId);
      if (!buffers.discardDraft(buffer)) current.window?.setStatus('The saved content is restored, but recovery cleanup failed. Retry before closing.', true);
    }
    current.noteRevisionCounters.set(docId, buffer.localRevision);
    scheduleJournalSave(doc, buffer);
    syncDocumentEditors(docId, String(envelope.text ?? ''));
    const status = buffer.state().status;
    setLeafSaveState(docId, status === 'conflict' ? 'conflict' : status === 'error' ? 'error' : buffer.state().dirty ? 'unsaved' : 'saved');
    return true;
  }

  function undoDocument(docId, redo = false) {
    const buffer = context()?.noteBuffers?.get(docId);
    if (!buffer || !(redo ? buffer.redo() : buffer.undo())) return false;
    return publishBufferDraft(docId, buffer);
  }

  return {
    buffers, bindSharedDocumentState, subscribeToDocumentBuffer, sourceEditBuffer, registerPendingSourceEdit,
    removePendingSourceEdit, flushPendingSourceEdits, pruneSessionHistory, persistRecovery, publishBufferDraft, undoDocument,
  };
}
