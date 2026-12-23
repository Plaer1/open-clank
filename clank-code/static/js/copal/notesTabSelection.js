import { createEditorFilesTabs } from './editorFilesTabs.js';
import {
  activateWorkspaceLeaf, findWorkspaceLeaf, groupForLeaf, openWorkspaceEditorView,
  openWorkspaceFiles, workspaceGroups,
} from './notesWorkspace.js';

export function createNotesTabSelection({
  h, state, context, currentScope, ensureWorkspace, workspaceDocuments, editorConsumer, activateNotes,
  persistActiveContext, persist, render, shellViewport, afterRender, requestCloseLeaves, trackDocumentNavigation,
  syncFocusedImage, syncImageExplorer, onEditorTabActive
}) {
  function activeLeaf(workspace = ensureWorkspace()) {
    return workspace ? findWorkspaceLeaf(workspace) : null;
  }

  function activeGroup(workspace = ensureWorkspace()) {
    return workspace ? groupForLeaf(workspace, workspace.activeLeafId) || workspaceGroups(workspace)[0] : null;
  }

  function activeDoc(workspace = ensureWorkspace()) {
    const leaf = activeLeaf(workspace);
    return leaf ? workspaceDocuments().find((doc) => doc.id === leaf.docId) || null : null;
  }

  function inspectorDoc(workspace) {
    const id = workspace.right.pinnedDocId || activeLeaf(workspace)?.docId;
    return workspaceDocuments().find((doc) => doc.id === id) || null;
  }

  function setActive(groupId, leafId) {
    const workspace = ensureWorkspace();
    if (!workspace || !activateWorkspaceLeaf(workspace, groupId, leafId)) return;
    const current = context();
    current.noteActivationSequence = Number(current.noteActivationSequence || 0) + 1;
    syncSelectionToModel(workspace);
    persist(true);
    render();
  }

  function syncSelectionToModel(workspace) {
    const current = context();
    if (!current) return;
    activateNotes?.();
    current.selected = findWorkspaceLeaf(workspace)?.docId || null;
    state.selected = current.selected;
    persistActiveContext();
  }

  function filesTabGroup(current = context()) {
    const workspace = current?.noteWorkspace;
    if (!workspace || activeLeaf(workspace)?.view !== 'files') return null;
    return groupForLeaf(workspace, workspace.activeLeafId)?.id || null;
  }

  function syncFilesTabs(current = context(), workspace = current?.noteWorkspace) {
    const leaf = workspace && activeLeaf(workspace);
    return current?.noteFilesTabs?.sync(leaf?.view === 'files' ? leaf.id : null) || Promise.resolve(null);
  }

  function filesTabPanel(current, leaf) {
    if (!current.noteFilesTabs) {
      const scope = currentScope(current);
      const controller = createEditorFilesTabs({
        h, parentWindow:current.window,
        isVisible:() => current === context() && currentScope(current) === scope
          && Boolean(current.window.visible && !current.window.body.hidden
            && !current.window.root.classList.contains('modal-minimized')),
        focusTab:id => {
          const workspace = current.noteWorkspace, group = workspace && groupForLeaf(workspace, id);
          if (!group || group.activeLeafId !== id || workspace.activeLeafId === id
            || !activateWorkspaceLeaf(workspace, group.id, id)) return;
          current.noteActivationSequence = Number(current.noteActivationSequence || 0) + 1;
          syncSelectionToModel(workspace);
          trackDocumentNavigation(current, workspace);
          syncFocusedImage(current, workspace);
          current.window.body.querySelectorAll('.copal-note-group').forEach(node => node.classList.toggle('active-group', node.dataset.groupId === group.id));
          void syncFilesTabs(current, workspace);
          afterRender?.(current.noteShellCache?.shell, activeLeaf(workspace));
          persist(true);
        },
        closeTab:id => {
          const workspace = current.noteWorkspace;
          if (workspace && current === context() && currentScope(current) === scope) {
            void requestCloseLeaves([findWorkspaceLeaf(workspace, id)]);
          }
        },
        onActive:(id, browser) => {
          if (!id && !current.window.body.hidden) current.window.setNavigationAdapter?.(current.noteDocumentNavigation || null);
          onEditorTabActive?.(id, browser);
        },
      });
      current.noteFilesTabs = controller;
      const events = current.noteFilesTabEvents ||= new AbortController();
      for (const type of ['odysseus:modal-minimized', 'odysseus:modal-restored']) {
        window.addEventListener(type, event => {
          if (event.detail?.id === current.window.id && current.noteFilesTabs === controller) void syncFilesTabs(current);
        }, {signal:events.signal});
      }
    }
    return current.noteFilesTabs.panel(leaf.id);
  }

  async function openFilesTab({ groupId, newTab = false } = {}) {
    const current = context();
    const workspace = current?.window.visible && !current.window.body.hidden && ensureWorkspace();
    if (!editorConsumer || !workspace) return null;
    const leaf = openWorkspaceFiles(workspace, { groupId, newTab });
    if (!leaf) return null;
    syncImageExplorer(current, leaf);
    if (!shellViewport().narrow) workspace.left.open = true;
    workspace.left.tab = 'files';
    current.noteDrawer = null;
    current.noteActivationSequence = Number(current.noteActivationSequence || 0) + 1;
    syncSelectionToModel(workspace);
    persist(true);
    render();
    const browser = await syncFilesTabs(current, workspace);
    if (browser && (document.activeElement === document.body || document.activeElement === current.window.body)) {
      browser.element?.querySelector('[data-files-body]')?.focus({ preventScroll:true });
    }
    return browser;
  }

  function openViewTab(view) {
    const workspace = ensureWorkspace();
    if (!editorConsumer || !workspace) return;
    const leaf = openWorkspaceEditorView(workspace, view);
    if (!leaf) return;
    if (view === 'text') {
      workspace.left.tab = 'files';
      if (!shellViewport().narrow) workspace.left.open = true;
      workspace.left.binderContext = null;
    }
    setActive(groupForLeaf(workspace, leaf.id).id, leaf.id);
  }

  return { activeLeaf, activeGroup, activeDoc, inspectorDoc, setActive, syncSelectionToModel, filesTabGroup, syncFilesTabs, filesTabPanel, openFilesTab, openViewTab };
}
