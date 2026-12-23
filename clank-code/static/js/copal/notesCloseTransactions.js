import { uiMessage as t } from '../util/uiMessage.js';
import { styledConfirm } from '../dialogPrimitives.js';
import { captureImageCloseTargets, closeImageTransaction } from '../editor/imageCloseTransaction.js';
import {
  canRetainClosedImageRecovery, commitWorkspaceClose, findWorkspaceGroup, findWorkspaceLeaf,
  serializeNotesWorkspace, stageWorkspaceClose, workspaceGroups, workspaceLeaves,
} from './notesWorkspace.js';
import { getActiveInputContext } from './inputContext.js';
import { wireDialog } from './overlays.js';
import { copalStorageKey } from './storage.js';

export function createNotesCloseTransactions({
  h, state, presentationId, context, currentScope, commandButton, imageRecoveryInScope,
  resolveDirtyDocuments, cancelPendingPersist, disposeLeaf, syncSelectionToModel, render
}) {
  function captureTabCloseFocus(owner) {
    const focused=document.activeElement;
    if (!focused || !owner.window.body.contains(focused)) return null;
    return {
      leafId:focused.closest('.copal-note-tab[data-leaf-id], .copal-note-leaf[data-leaf-id]')?.dataset.leafId,
      groupId:focused.closest('.copal-note-group[data-group-id]')?.dataset.groupId,
    };
  }

  function workspaceHasUnclaimedFocus() {
    const focused=document.activeElement;
    return !focused || focused===document.body || focused===document.documentElement;
  }

  function restoreFocusAfterTabClose(owner, workspace, scope) {
    const activeId=workspace.activeLeafId;
    requestAnimationFrame(() => {
      if (context()!==owner || currentScope(owner)!==scope || owner.noteWorkspace!==workspace ||
          !owner.window?.visible || !owner.window.root?.isConnected || workspace.activeLeafId!==activeId ||
          !workspaceHasUnclaimedFocus()) return;
      const input=getActiveInputContext();
      if (input?.windowId && input.windowId!==owner.window.id) return;
      const selector=activeId
        ? `.copal-note-tab[data-leaf-id="${CSS.escape(activeId)}"] .copal-note-tab-label`
        : '.copal-notes-empty-workspace';
      owner.window.body.querySelector(selector)?.focus({preventScroll:true});
    });
  }

  async function requestCloseLeaves(leaves, options = {}) {
    const current=context(), workspace=current?.noteWorkspace, scope=currentScope(current);
    if (!workspace) return false;
    const originalFocus=captureTabCloseFocus(current);
    const captured=[...new Set(leaves.filter(Boolean))].filter(leaf=>options.closingWindow || !leaf.pinned);
    const membership=()=>JSON.stringify(workspaceGroups(workspace).map(group=>[group.id,group.tabs.map(leaf=>[leaf.id,leaf.docId,leaf.pinned===true])]));
    const layout=membership();
    const imageTargets=captureImageCloseTargets({leaves:workspaceLeaves(workspace),selected:captured,imageMap:current.noteImages});
    const isCurrent=()=>context()===current && scope===currentScope(current) && current.noteWorkspace===workspace &&
      (options.closingWindow ? current.window?.physicalVisible ?? current.window?.visible : current.window?.visible) && current.window.root?.isConnected && layout===membership() &&
      captured.every(leaf=>findWorkspaceLeaf(workspace,leaf.id)===leaf) &&
      (!options.replacing || workspace.activeLeafId===captured[0]?.id) &&
      imageTargets.isCurrent(workspaceLeaves(workspace),current.noteImages) && (!options.isCurrent || options.isCurrent());
    if (!imageTargets.ready) {
      current.window?.setStatus('Finish opening the image or cancel the canvas size dialog, then close again.',true);
      return false;
    }
    if (!isCurrent()) return false;
    if (imageTargets.unavailable) {
      current.window?.setStatus('This image recovery identity changed. Reopen the Editor and try again.',true);
      return false;
    }
    const explicitDiscards=new Set();
    const closeBlocked=(image, reason) => {
      const recovery=image.entry.session.recoveryStatus().state;
      const message={
        image_import_must_settle_or_cancel:'Finish or cancel the image import before closing.',
        result_outcome_unknown:'The image result is still pending. Check its outcome before closing.',
        retained_result_unresolved:'Apply the retained image result, keep a draft, or explicitly discard it.',
        image_not_fully_saved:'The image still has unsaved changes.',
        result_memory_only:'Download, apply, or explicitly discard the in-memory image result before closing.',
      }[reason] || {
        in_flight:'Wait for the image operation to finish, then close again.',
        copy_pending:'Reconcile the previous Save Copy before closing.',
        save_uncertain:'Check the original save outcome before closing. Image recovery remains preserved.',
        draft_uncertain:'The draft outcome is unknown. Image recovery remains preserved.',
        scope_unavailable:'Return to the original account and workspace to recover this image.',
      }[recovery] || (image.isOpen() ? 'Image close could not be completed. Review its edits and recovery status before closing again.' : 'Reopen the image or recover its draft before closing. Image recovery remains preserved.');
      current.window?.setStatus(message,true);
    };
    try { return await closeImageTransaction({images:imageTargets.images,isCurrent,onBlocked:closeBlocked,
      stageLayout:prepared=>{
        const placeholders=options.closingWindow ? [] : imageTargets.placeholders;
        const placeholderIds=new Set(placeholders.map(({leaf})=>leaf.id));
        const recoveringIds=new Set(prepared.filter(({choice})=>choice==='close_recovery').flatMap(({image})=>image.leafIds));
        const emptyIds=new Set(prepared.filter(({choice})=>choice==='close_uninitialized').flatMap(({image})=>image.leafIds));
        for (const id of imageTargets.importIds) emptyIds.add(id);
        const remove=captured.filter(leaf=>!leaf.pinned && (options.closingWindow ? emptyIds.has(leaf.id) || recoveringIds.has(leaf.id) || explicitDiscards.has(leaf.docId) :
          !options.replacing || placeholderIds.has(leaf.id))).map(leaf=>({...leaf,remember:!emptyIds.has(leaf.id) && !explicitDiscards.has(leaf.docId)}));
        const recoveryByDocument=new Map();
        for (const {leaf,recovery,recoveryIdentity} of placeholders) {
          const previous=recoveryByDocument.get(leaf.docId);
          if (previous && previous.recoveryIdentity!==recoveryIdentity) throw new Error('These image views have conflicting recovery details. The tabs remain open.');
          recoveryByDocument.set(leaf.docId,{recovery,recoveryIdentity});
        }
        const retain=[...recoveryByDocument.values()].map(record=>record.recovery);
        const forget=[];
        const refresh=[];
        for (const {image,choice} of prepared) {
          if (choice==='close_recovery' || choice==='keep_draft' || choice==='save') {
            const recovery=image.entry.session.serializeRecovery();
            refresh.push(recovery);
            if (choice==='close_recovery' || choice==='keep_draft' && !options.closingWindow) retain.push(recovery);
          } else if (choice==='discard' && (!options.closingWindow || explicitDiscards.has(image.docId))) forget.push(image.docId);
        }
        if (!remove.length && !retain.length && !forget.length && !refresh.length) return {rollback(){},commit(){}};
        if (current.noteStorageNeedsMigration || (retain.length || refresh.length) && !scope ||
            [...retain,...refresh].some(recovery=>!imageRecoveryInScope(recovery,current))) {
          throw new Error('Recovery could not be stored in this account and workspace. The tabs remain open.');
        }
        const next=stageWorkspaceClose(workspace,{remove,retain,forget,refresh});
        const key=copalStorageKey(`openclank-copal-${presentationId}-layout`,state.workspace);
        let previous;
        try {
          previous=localStorage.getItem(key);
          localStorage.setItem(key,serializeNotesWorkspace(next));
        } catch (_) {
          throw new Error('Editor layout could not be saved. The tabs and recovery details remain open. Restore browser storage access and try again.');
        }
        const focus=workspaceHasUnclaimedFocus() ? originalFocus : captureTabCloseFocus(current);
        const focusRemoved=focus && (remove.some(leaf=>leaf.id===focus.leafId) ||
          focus.groupId && !findWorkspaceGroup(next,focus.groupId));
        return {
          rollback() {
            if (previous===null) localStorage.removeItem(key); else localStorage.setItem(key,previous);
          },
          commit() {
            cancelPendingPersist();
            commitWorkspaceClose(workspace,next);
            for (const leaf of remove) disposeLeaf(leaf.id);
            if (!options.closingWindow) {
              syncSelectionToModel(workspace);
              if (!options.replacing || remove.length) {
                render();
                if (focusRemoved) restoreFocusAfterTabClose(current,current.noteWorkspace,scope);
              }
            }
          },
        };
      },
      choose:async image => {
        if (image.canCloseUninitializedBlank()) return 'close_uninitialized';
        if (image.isOpen() && image.entry.session.recoveryStatus().state==='draft_uncertain') {
          if (!await image.getPersistenceController()?.reconcileDraft?.() || !isCurrent()) { closeBlocked(image); return 'cancel'; }
        }
        if (image.isOpen() && image.getPersistenceController()?.canCloseWithRecovery?.()) {
          if (!canRetainClosedImageRecovery(workspace)) { closeBlocked(image); return 'cancel'; }
          const accepted=await styledConfirm('Close this image? Its saved draft keeps the interrupted operation for recovery. Later local edits will be discarded.',{title:'Close image',confirmText:'Close and keep recovery',cancelText:'Cancel'});
          return accepted ? 'close_recovery' : 'cancel';
        }
        if (!image.isOpen() || image.entry.session.recoveryStatus().state !== 'ready') { closeBlocked(image); return 'cancel'; }
        const dirty=image.isDirty();
        if (dirty == null) { closeBlocked(image); return 'cancel'; }
        if (image.getPersistenceController()?.isPhotoCraft) {
          if (!dirty) return 'discard';
          const discard=await styledConfirm(t('Download a layered project before closing to keep your edits.'), {
            title:t('Close image without saving?'), confirmText:t('Discard'), cancelText:t('Keep editing'), danger:true,
          });
          if (discard) explicitDiscards.add(image.docId);
          return discard ? 'discard' : 'cancel';
        }
        const results=image.getPersistenceController()?.retainedResultStatus().records || [];
        if (results.some(result=>result.kind==='import' && result.status==='reserved')) { current.window?.setStatus('Finish or cancel the image import before closing.',true); return 'cancel'; }
        if (dirty === false && results.every(item=>item.status==='resolved')) return 'discard';
        const memoryOnly=results.some(result=>result.status==='memory_only');
        return new Promise(resolve => {
          const dialog = h('dialog',{class:'copal-dialog'},h('h2',{text:'Close image'}),h('p',{text:memoryOnly ? 'A retained result exists only in memory and will be lost on reload or discard. Download or apply it before closing, or explicitly discard it.' : results.some(item=>['unknown','unavailable'].includes(item.status)) ? 'An earlier image operation has no recoverable result. Save the visible image, keep its draft, or discard your edits.' : 'Choose what to do with the image changes.'}));
          let settled = false;
          const finish = choice => { if (settled) return; if (choice==='keep_draft' && !canRetainClosedImageRecovery(workspace)) { current.window?.setStatus('This workspace layout cannot safely retain draft recovery.',true); return; } settled = true; if (choice==='discard') explicitDiscards.add(image.docId); if (dialog.open) dialog.close(); dialog.remove(); resolve(choice); };
          const viewId=image.entry.views.get(findWorkspaceLeaf(workspace,image.leafIds[0])?.image?.viewId)?.id;
          const choices = [...(image.entry.session.capabilities(viewId).save && results.every(item=>['resolved','unknown','unavailable'].includes(item.status)) ? [['Save','save']] : []), ['Keep draft','keep_draft'],['Discard','discard'],['Cancel','cancel']];
          dialog.append(h('footer',{class:'copal-dialog-actions'},...choices.map(([label,choice]) => commandButton(label,() => finish(choice)))));
          wireDialog(dialog); document.body.append(dialog);
          dialog.addEventListener('close',()=>finish('cancel'),{once:true});
          dialog.showModal();
        });
      },
      resolveOthers:() => resolveDirtyDocuments([...captured.map(leaf => leaf.docId), ...(options.extraDocIds || [])], { closingLeafIds:captured.map(leaf => leaf.id), ...options }),
    }); } catch (error) { current.window?.setStatus(error.message || 'Image close failed.', true); return false; }
  }

  async function beforeWindowClose() {
    const current = context(), scope = currentScope(current);
    if (!current?.noteWorkspace) return true;
    const layout = JSON.stringify(workspaceLeaves(current.noteWorkspace).map(leaf => [leaf.id, leaf.docId]));
    const resources = () => JSON.stringify([...new Set([...(current?.noteDrafts?.keys() || []), ...(current?.noteBuffers?.keys() || [])])].sort());
    const resourceSet = new Set(JSON.parse(resources()));
    return requestCloseLeaves(current?.noteWorkspace ? workspaceLeaves(current.noteWorkspace) : [], {closingWindow:true, title:'Close Editor', extraDocIds:[...resourceSet], isCurrent:() => scope === currentScope(current) && JSON.parse(resources()).every(id => resourceSet.has(id)) && layout === JSON.stringify(workspaceLeaves(current.noteWorkspace).map(leaf => [leaf.id, leaf.docId]))});
  }

  return { requestCloseLeaves, beforeWindowClose };
}
