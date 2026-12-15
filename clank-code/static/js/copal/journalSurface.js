import { filesFacadeClient } from '../filesFacadeClient.js';
import { sameSaveScope } from './documentSave.js';
import { workspaceLeaves } from './notesWorkspace.js';

export function createJournalSurface({
  state, documentSources, saveScope, featureFor, getEditor, activateView, acceptIndexedDocument,
  init, open, navigationTicket, editorHandoffCurrent, pendingSourceLoad,
}) {
  function invalidateJournalDocuments() {
    documentSources.invalidateJournal();
    const active = state.view;
    featureFor('notes')?.invalidateJournalDocuments?.();
    if (state.view !== active) activateView(active, {navigation:false});
  }

  function acceptJournalCatalog(catalog) {
    if (catalog?.accountId !== state.accountId || !Array.isArray(catalog.configuredIds) || !catalog.descriptors ||
        catalog.revision < state.journalCatalog?.revision) return false;
    const changed = state.journalCatalog?.revision !== catalog.revision;
    state.journalCatalog = catalog;
    if (changed) {
      documentSources.invalidateJournal();
      documentSources.invalidate('body');
      const active = state.view;
      featureFor('notes')?.syncJournalCatalog(catalog);
      if (state.view !== active) activateView(active, {navigation:false});
    }
    return true;
  }

  let journalPolicyGeneration = 0;
  let journalPolicyCheck = null;

  function refreshJournalPolicy() {
    const scope = saveScope();
    if (!scope.storageNamespace) return;
    const generation = ++journalPolicyGeneration;
    const current = () => generation === journalPolicyGeneration && sameSaveScope(scope, saveScope());
    documentSources.invalidate('binders');
    documentSources.invalidate('body');
    const prior = getEditor()?.noteWorkspace?.left.binderContext;
    const checking = documentSources.binders(scope).then(async catalog => {
      if (!current() || catalog?.accountId !== scope.accountId) return false;
      const descriptor = prior && catalog.descriptors?.[prior.descriptor.id];
      if (descriptor?.enabled && catalog.configuredIds?.includes(descriptor.id)) {
        await filesFacadeClient.resolveBinder(descriptor.id, catalog.revision, descriptor);
      }
      if (!current()) return false;
      const accepted = acceptJournalCatalog(catalog);
      if (accepted) journalPolicyCheck = null;
      return accepted;
    }).catch(() => false);
    journalPolicyCheck = checking;
    invalidateJournalDocuments();
  }

  async function checkJournalPolicy() {
    const pending = journalPolicyCheck;
    if (pending && (!await pending || journalPolicyCheck !== null && journalPolicyCheck !== pending))
      throw new Error('Journal access changed. Reopen Journal to reconnect.');
  }

  function savedEditorDocumentIds(context) {
    const saved = context.noteSaved;
    if (!saved || !Object.keys(saved).length) return [];
    if (saved.version !== 3 || !saved.root) return null;
    try {
      const refs = [
        ...workspaceLeaves(saved).map(leaf => leaf.docId),
        context.selected, saved.right?.pinnedDocId,
        ...[saved.recent, saved.closed, saved.left?.selected].flatMap(values => Array.isArray(values) ? values : []),
      ];
      return [...new Set(refs.filter(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)))];
    } catch {
      return null; // The full index retains the existing layout recovery behavior.
    }
  }

  async function loadJournalDocument({ id, head }, isCurrent = () => true) {
    const scope = saveScope();
    const generation = journalPolicyGeneration;
    const live = () => isCurrent() && generation === journalPolicyGeneration && sameSaveScope(scope, saveScope());
    await checkJournalPolicy();
    if (!live()) return null;
    const prior = state.docs.find(doc => doc.id === id);
    if (head && prior?.head === head) return prior;
    const writeVersion = state.documentWriteVersion;
    const fresh = await documentSources.body(scope, id, head);
    if (!live()) return null;
    const known = state.docs.find(doc => doc.id === id);
    if (known?.head === fresh.head) return known;
    if ((state.documentWriteVersions.get(id) || 0) > writeVersion || known && known !== prior)
      throw new Error('The captured document revision changed. Refresh and try again.');
    if (featureFor('notes')?.getDraftSnapshot?.(id) || featureFor('wiki')?.getDraftSnapshot?.(id)) return known || null;
    acceptIndexedDocument(fresh, scope);
    return state.docs.find(doc => doc.id === id);
  }

  async function openConfiguredJournal(binderId) {
    if (!state.storageNamespace) await init();
    if (!state.storageNamespace) return false;
    const scope = saveScope();
    const policyGeneration = journalPolicyGeneration;
    const opening = open('notes', true, {deferDocumentIndex:true});
    const ticket = navigationTicket();
    await opening;
    const context = getEditor();
    const current = () => editorHandoffCurrent(ticket) && policyGeneration === journalPolicyGeneration && sameSaveScope(scope, saveScope());
    if (!current()) return false;
    context.window.setStatus('Loading Journal…');
    try {
      const catalog = await documentSources.binders(scope);
      if (!current() || catalog.accountId !== scope.accountId || !acceptJournalCatalog(catalog)) return false;
      const descriptor = catalog.descriptors[binderId ?? catalog.defaultId];
      if (!descriptor?.enabled) throw new Error(binderId
        ? 'This Journal is no longer available. Refresh Manage journals and try again.'
        : 'Choose a default Journal in Manage journals.');
      if (descriptor.source.workspaceId !== scope.workspace) throw new Error('This Journal belongs to a different workspace.');
      const pendingEdits = context.noteDrafts?.size || [...(context.noteBuffers?.values() || [])].some(buffer =>
        buffer.state().dirty || buffer.running || buffer.drainPromise || buffer.recoveryError || buffer.uncertainSave);
      const { homeDocumentId, homeHead } = await filesFacadeClient.resolveBinder(descriptor.id, catalog.revision, descriptor, {openHome:true, refreshHome:!pendingEdits});
      if (!current()) return false;
      journalPolicyCheck = null;
      const binder = { accountId:catalog.accountId, workspace:scope.workspace, catalogRevision:catalog.revision, descriptor };
      const restored = savedEditorDocumentIds(context);
      if (!state.documentsLoaded && restored === null) {
        const loaded = await (pendingSourceLoad(false));
        if (!current()) return false;
        if (!loaded) throw new Error('Saved Editor tabs could not be restored. Reopen Journal to retry.');
      }
      if (!state.documentsLoaded && restored) {
        const known = new Set(state.docs.map(doc => doc.id));
        const missing = restored.filter(id => id !== homeDocumentId && !known.has(id));
        for (let offset = 0; offset < missing.length; offset += 100) {
          const loaded = await documentSources.selected(scope, missing.slice(offset, offset + 100));
          if (!current()) return false;
          for (const doc of loaded) {
            if (!state.docs.some(existing => existing.id === doc.id)) acceptIndexedDocument(doc, scope);
          }
        }
      }
      const loadHome = () => loadJournalDocument({ id:homeDocumentId, head:homeHead }, current);
      // Keep saved Home tabs intact when the workspace first normalizes.
      const savedHome = Boolean(homeDocumentId && restored?.includes(homeDocumentId));
      if (savedHome && (!await loadHome() || !current())) return false;
      if (!featureFor('notes').showJournal(binder, homeDocumentId, homeHead, {deferHome:true})) return false;
      context.window.setStatus('');
      if (homeDocumentId) {
        if (!savedHome && (!await loadHome() || !current())) return false;
        featureFor('notes').openJournalHome(homeDocumentId, homeHead);
      }
      return true;
    } catch (error) {
      if (!current()) return false;
      context.window.setStatus(error.message, true);
      throw error;
    }
  }

  async function manageJournals() {
    const origin = saveScope();
    const { openJournalManager } = await import('./journalManager.js');
    if (!sameSaveScope(origin, saveScope())) return null;
    return openJournalManager({
      getScope:() => ({ accountId:state.accountId, workspace:state.workspace, generation:state.contextEpoch }),
      openJournal:openConfiguredJournal,
      onCatalogChanged:acceptJournalCatalog,
    });
  }

  async function loadJournalPage(binder, options) {
    const generation = journalPolicyGeneration;
    const scope = saveScope();
    await checkJournalPolicy();
    const descriptor = state.journalCatalog?.descriptors[binder.descriptor.id];
    if (generation !== journalPolicyGeneration || descriptor && descriptor.revision !== binder.descriptor.revision)
      throw new Error('The Journal configuration changed. Reopen Journal to reconnect.');
    return documentSources.journalPage(scope, binder, options);
  }

  function suspend() {
    journalPolicyGeneration += 1;
    journalPolicyCheck = null;
  }

  return { invalidateJournalDocuments, acceptJournalCatalog, refreshJournalPolicy, savedEditorDocumentIds, loadJournalPage, loadJournalDocument, openConfiguredJournal, manageJournals, suspend };
}
