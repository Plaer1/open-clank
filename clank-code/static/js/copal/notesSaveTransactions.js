import { achievementOwner, recordPresentation } from '../achievementProducer.js';
import { styledConfirm } from '../dialogPrimitives.js';
import { filesFacadeClient } from '../filesFacadeClient.js';
import { sameSaveScope } from './documentSave.js';
import { workspaceLeaves } from './notesWorkspace.js';
import { cloneEnvelope, normalizeResourceHandle, sameResourceKey, snapshotEnvelope } from './resourceModel.js';

export function createNotesSaveTransactions({
  api, state, context, bufferScope, currentScope, buffers, workspaceDocuments, saveDocument,
  documentContexts, ownsSessionDocuments, flushPendingSourceEdits, flushScheduledJournalSave, scheduleJournalSave,
  setLeafSaveState, syncDocumentEditors, transitionRevision, isHostDocument
}) {
  function detachSaveStatus(current) {
    current?.noteSaveStatus?.observer?.disconnect();
    if (current) current.noteSaveStatus = null;
  }

  function setSaveFailureStatus(current, docId, localRevision, message) {
    detachSaveStatus(current);
    current.window?.setStatus(message, true);
    const node = current.window?.status;
    if (!node) { current.noteSaveStatus = null; return; }
    const owned = { docId, localRevision, message, node, scope:currentScope(current), observer:null };
    current.noteSaveStatus = owned;
    // Any later writer of this shared header revokes Save's ownership, even
    // when another operation happens to use the same message text.
    owned.observer = new MutationObserver(() => {
      owned.observer.disconnect();
      if (current.noteSaveStatus === owned) current.noteSaveStatus = null;
    });
    owned.observer.observe(node, { childList:true, characterData:true, attributes:true, subtree:true });
  }

  function clearSaveFailureStatus(current, docId, localRevision, clean) {
    const owned = current.noteSaveStatus;
    if (!owned || owned.docId !== docId || owned.localRevision > localRevision || owned.scope !== currentScope(current)) return;
    const untouched = owned.node === current.window?.status && owned.node.textContent === owned.message
      && owned.node.classList.contains('error') && !owned.observer.takeRecords().length;
    owned.observer.disconnect(); current.noteSaveStatus = null;
    if (untouched) current.window?.setStatus(clean ? 'Saved.' : 'Saved captured version; newer changes remain unsaved.');
  }

  async function saveDraft(docId, { returnReceipt = false, snapshot = null } = {}) {
    const current = context();
    clearTimeout(state.saveTimers.get(docId));
    state.saveTimers.delete(docId);
    if (!flushPendingSourceEdits(docId)) return returnReceipt ? { outcome:'failed', message:'Correct or discard the staged comment before saving.' } : false;
    const buffer = current?.noteBuffers?.get(docId);
    let draft = current?.noteDrafts?.get(docId);
    if (!draft && buffer?.state().dirty) {
      // Recovery and shared views can own a dirty buffer without a local draft mirror.
      const scopeObject = bufferScope(current);
      if (!scopeObject || !sameSaveScope(buffer.scope, { ...scopeObject, epoch:String(scopeObject.epoch) })) return false;
      const doc = workspaceDocuments().find(item => item.id === docId);
      if (!doc) return false;
      draft = { doc, scope:currentScope(current), scopeObject };
    }
    if (!draft) return true;
    if (draft.scope && draft.scope !== currentScope(current)) return false;
    const target = snapshot || (buffer ? buffer.snapshot() : cloneEnvelope(draft));
    current.noteSaveTargets ||= new Map();
    const targetKey = `${docId}:${target.localRevision}`;
    let run = current.noteSaveTargets.get(targetKey);
    if (!run) {
      const accountId = achievementOwner(), workspaceId = state.workspace;
      const previous = current.noteSaveRuns.get(docId);
      run = (async () => {
        if (buffer?.journalRecovery) {
          // Only the initial same-base recovery can automatically replay an
          // uncertain action. A failed replay remains available for review.
          buffer.journalReplayOnRecovery = false;
          buffers.persistDraft(buffer);
        }
        setLeafSaveState(docId, 'saving');
        let receipt;
        if (buffer) receipt = await buffer.flush({ scope:draft.scopeObject, snapshot:target });
        else {
          if (previous) { const prior = await previous; if (prior === false || prior?.outcome === 'conflict') return prior; }
          if (draft.scope !== currentScope(current)) return false;
          const latest = state.docs.find(item => item.id === docId) || draft.doc;
          receipt = await saveDocument({ ...latest, head:previous ? latest.head : draft.base }, draft.value, false, 'notes', {
            snapshot:cloneEnvelope({ key:draft.resourceKey || latest.resource?.key, expectedRevision:{ kind:'copalHead', value:String((previous ? latest.head : draft.base) || '') }, localRevision:target.localRevision, actionId:target.actionId, scope:draft.scopeObject, envelope:target.envelope }),
            returnReceipt:true, scope:draft.scopeObject, viaBuffer:true, sheet:draft.sheet === true,
          });
        }
        if (draft.scope !== currentScope(current)) return false;
        if (receipt === false || receipt?.outcome === 'conflict' || receipt?.outcome === 'failed') {
          if (buffer?.journalRecovery) buffers.persistDraft(buffer);
          setLeafSaveState(docId, receipt?.outcome === 'conflict' || buffer?.state().status === 'conflict' ? 'conflict' : 'error');
          setSaveFailureStatus(current, docId, target.localRevision, buffer?.error?.message || receipt?.message || (receipt?.outcome === 'conflict' ? 'Save conflict. Review the saved version before retrying.' : 'Save failed; your changes remain open.'));
          return receipt || false;
        }
        const queued = current.noteDrafts.get(docId);
        const clean = buffer ? !buffer.state().dirty : queued?.localRevision === target.localRevision;
        const accepted = buffer?.acceptedEnvelope || target.envelope;
        current.noteAcceptedEnvelopes.set(docId, cloneEnvelope(accepted));
        const doc = workspaceDocuments().find(item => item.id === docId) || draft.doc;
        if (buffer && doc?.resource) { doc.resource = buffer.handle; doc.resourceKey = buffer.key; if (buffer.handle.revision.kind === 'copalHead') doc.head = buffer.handle.revision.value; }
        if (buffer && doc && isHostDocument(doc) && accepted) {
          doc.text = accepted.text;
          doc.sourceMetadata = accepted.metadata || doc.sourceMetadata;
          doc.resourceSnapshot = snapshotEnvelope({ key:buffer.key, expectedRevision:buffer.handle.revision, envelope:accepted });
        }
        if (clean) {
          current.noteDrafts.delete(docId);
          if (buffer && !buffers.discardDraft(buffer)) current.window?.setStatus('Saved. Recovery cleanup failed; retry before discarding or closing.', true);
        } else {
          if (queued && buffer) queued.base = buffer.handle.revision.value;
          if (buffer) {
            if (buffer.journalRecovery) buffers.persistDraft(buffer);
            else buffers.scheduleDraft(buffer);
            if (!state.saveTimers.has(docId)) scheduleJournalSave(doc, buffer);
          }
        }
        if (receipt?.outcome === 'applied') {
          void recordPresentation('document.saved', { confirmed:true }, { kind:'R', occurrenceId:target.actionId, accountId, workspaceId }).catch(() => {});
          for (const evidence of draft.savedEvidence || []) void recordPresentation(evidence.type, { ...evidence.fields, revisionId:String(receipt.revision?.value || '') }, { ...evidence.options, occurrenceId:`${docId}:${receipt.revision?.value || ''}` }).catch(() => {});
        }
        setLeafSaveState(docId, clean ? 'saved' : 'unsaved');
        clearSaveFailureStatus(current, docId, target.localRevision, clean);
        return receipt;
      })().catch(error => { if (draft.scope !== currentScope(current)) return false; setLeafSaveState(docId, 'error'); setSaveFailureStatus(current, docId, target.localRevision, error?.message || 'Save failed'); return false; });
      current.noteSaveTargets.set(targetKey, run); current.noteSaveRuns.set(docId, run);
      run.finally(() => { current.noteSaveTargets.delete(targetKey); if (current.noteSaveRuns.get(docId) === run) current.noteSaveRuns.delete(docId); });
    }
    const receipt = await run;
    return returnReceipt ? receipt : receipt !== false && receipt?.outcome !== 'conflict' && receipt?.outcome !== 'failed';
  }

  async function resolveDirtyDocuments(docIds, { closingLeafIds = null, closingWindow = false, force = false, title = 'Unsaved changes' } = {}) {
    const current = context(), scope = currentScope(current);
    if (!current) return false;
    const closing = new Set(closingLeafIds || []);
    const hasSurvivor = (id) => {
      if (force || !closingLeafIds && !closingWindow) return false;
      for (const owner of documentContexts()) {
        if (!ownsSessionDocuments(owner) || !owner.noteWorkspace || closingWindow && owner.window.root === current.window.root) continue;
        if (workspaceLeaves(owner.noteWorkspace).some(leaf => leaf.docId === id && (owner !== current || !closingWindow && !closing.has(leaf.id)))) return true;
      }
      return false;
    };
    const candidates = [...new Set(docIds)];
    // A write can already be on disk while its receipt is still in flight.
    // Let the submitted Save finish before deciding whether to prompt.
    const saving = candidates.filter(id => !hasSurvivor(id)).map(id =>
      ((closingWindow || closingLeafIds) && current.noteBuffers?.get(id)?.journalRecovery ? flushScheduledJournalSave(id) : null) || current.noteSaveRuns?.get(id)
    ).filter(Boolean);
    if (saving.length) {
      await Promise.allSettled(saving);
      if (scope !== currentScope(current)) return false;
    }
    const ids = candidates.filter(id => !hasSurvivor(id) && (current.noteDrafts?.has(id) || current.noteBuffers?.get(id)?.state().dirty || current.noteBuffers?.get(id)?.recoveryError));
    if (!ids.length) return true;
    const captured = new Map(ids.map(id => [id, transitionRevision(current, id)]));
    const stillCurrent = () => scope === currentScope(current) && ids.every(id => transitionRevision(current, id) === captured.get(id));
    const docs = ids.map(id => workspaceDocuments().find(doc => doc.id === id)).filter(Boolean);
    const choice = await styledConfirm(`Changes in ${docs.map(doc => doc.name).join(', ')}`, { title, confirmText:'Save', alternateText:'Discard changes', cancelText:'Cancel' });
    if (choice === false || !stillCurrent()) return false;
    if (choice !== 'alternate') {
      for (const id of ids) if (!flushPendingSourceEdits(id)) return false;
      for (const id of ids) captured.set(id, transitionRevision(current, id));
      const results = await Promise.all(ids.map(id => saveDraft(id)));
      return stillCurrent() && results.every(Boolean) && ids.every(id => !current.noteDrafts.has(id) && !current.noteBuffers.get(id)?.state().dirty && !current.noteBuffers.get(id)?.recoveryError);
    }
    // Settle submitted saves, then read authoritative bytes before resetting a
    // draft. A rejected/aborted request may already have committed remotely.
    await Promise.all(ids.map(id => current.noteSaveRuns?.get(id) || current.noteBuffers?.get(id)?.drainPromise || Promise.resolve()));
    if (!stillCurrent()) return false;
    const accepted = [];
    try {
      if (ids.some(id => current.noteBuffers?.get(id)?.uncertainSave)) throw new Error('A previous Save outcome is unknown. Discard is pending; retry the captured Save to reconcile it before closing.');
      for (const doc of docs) {
        const buffer = current.noteBuffers.get(doc.id);
        if (buffer?.running || buffer?.drainPromise) return false;
        if (isHostDocument(doc)) {
          const ref = doc.resource?.locator?.opaqueRef || doc.resourceRef;
          if (!ref) throw new Error('Reopen this authorized file before discarding its draft.');
          const opened = await filesFacadeClient.openResource(ref);
          const payload = opened.payload || {}, handle = normalizeResourceHandle(payload.resource);
          if (!sameResourceKey(handle.key, doc.resource.key)) throw new Error('The discard resource changed.');
          accepted.push({ doc, buffer, envelope:cloneEnvelope({ text:String(payload.text ?? payload.content ?? ''), ...(handle.metadata ? { metadata:handle.metadata } : {}) }), revision:handle.revision, handle });
        } else {
          const fresh = await api(`/documents/${encodeURIComponent(doc.id)}`);
          if (!fresh?.head || fresh.id !== doc.id) throw new Error('Saved document could not be verified for discard.');
          accepted.push({ doc, buffer, envelope:cloneEnvelope({ text:String(fresh.text ?? ''), properties:fresh.properties, relations:fresh.relations, ...(fresh.extensions == null ? {} : { extensions:fresh.extensions }) }), revision:{ kind:'copalHead', value:fresh.head }, fresh });
        }
      }
      if (!stillCurrent()) return false;
      for (const item of accepted) {
        if (item.buffer && !buffers.discardDraft(item.buffer, { explicitDiscard:!force && Boolean(closingLeafIds || closingWindow) })) {
          for (const prior of accepted) if (prior.buffer?.state().dirty) buffers.persistDraft(prior.buffer);
          throw new Error('Recovery storage could not be cleared. Discard is pending; retry before closing.');
        }
      }
      if (!stillCurrent()) return false;
      for (const item of accepted) {
        clearTimeout(state.saveTimers.get(item.doc.id)); state.saveTimers.delete(item.doc.id);
        if (item.fresh) Object.assign(item.doc, item.fresh);
        if (item.handle) item.doc.resource = item.handle;
        Object.assign(item.doc, cloneEnvelope(item.envelope));
        if (item.buffer) { item.buffer.resolveExternal(item.envelope, item.revision, { force:true }); item.buffer.discard(); }
        current.noteDrafts.delete(item.doc.id); current.noteAcceptedEnvelopes.set(item.doc.id, cloneEnvelope(item.envelope));
        syncDocumentEditors(item.doc.id, item.envelope.text); setLeafSaveState(item.doc.id, 'saved');
      }
      return true;
    } catch (error) { current.window?.setStatus(error.message || 'Discard failed; changes remain open.', true); return false; }
  }

  async function prepareDelete(docId) {
    if (!await resolveDirtyDocuments([docId], { force:true, title:'Move document to Trash' })) {
      context()?.window?.setStatus('Could not save the latest edit, so the note was not moved to Trash.', true);
      return false;
    }
    clearTimeout(state.saveTimers.get(docId));
    state.saveTimers.delete(docId);
    context()?.noteDrafts?.delete(docId);
    return true;
  }

  async function flushAll() {
    const ids = [...(context()?.noteDrafts?.keys() || [])];
    return Promise.all(ids.map(saveDraft));
  }

  return { saveDraft, resolveDirtyDocuments, prepareDelete, flushAll, detachSaveStatus };
}
