export function createEditorDock({
  h, open, updateRoute, getEditor, featureFor, getWikiWorkspace, openConfiguredJournal,
  suspendGraph,
}) {
  let railSelection = 0;
  function createEditorActivityRail(editor) {
    const buttons = Object.fromEntries([['notes', 'Text', 'text'], ['graph', 'Graph', 'graph'], ['wiki', 'Wiki', 'puzzle']].map(([view, label, icon]) => [
      view, h('button', { type:'button', icon, class:view === 'notes' ? 'active' : '',
        title:label, 'aria-label':label, 'aria-current':view === 'notes' ? 'page' : null, 'data-editor-mode-button':view,
        onclick:async () => {
          if (view === 'notes') {
            featureFor('notes').openViewTab('text');
            updateRoute('notes', true);
          } else if (editor.editorMode === view && !editor.window.body.querySelector(':scope > .copal-notes-workspace > .copal-notes-explorer')) {
            featureFor('notes').toggleViewSidebar();
          } else await open(view, true, { focusRail:true });
        },
      }),
    ]));
    const journal = h('button', {type:'button', icon:'journal', title:'Journal', 'aria-label':'Journal',
      'data-editor-journal-button':'', onclick:() => openConfiguredJournal().catch(error =>
        window.uiModule?.showError?.(error.message || 'Could not open the Journal.')),
    });
    const files = h('button', { type:'button', icon:'folder-open', title:'Explorer', 'aria-label':'Explorer',
      'data-editor-explorer-button':'', 'data-editor-files-button':'', onclick:() => { void openFilesTab(); },
    });
    const images = h('button', { type:'button', icon:'image', title:'Images', 'aria-label':'Images',
      'data-editor-mode-button':'image', onclick:() => {
        void open('notes', true, {imageLanding:true}).catch(error => editor.window.setStatus(error.message, true));
      },
    });
    const navigation = h('button', {type:'button', icon:'menu', title:'Toggle Editor sidebar',
      'aria-label':'Toggle Editor sidebar', 'aria-controls':'copal-notes-left-sidebar',
      'aria-expanded':'false', 'data-orb-sidebar-toggle':'',
      onclick:() => featureFor('notes').toggleViewSidebar(),
    });
    const documentControls = h('div', { class:'copal-editor-document-activity' });
    const rail = h('nav', { class:'copal-notes-ribbon copal-editor-activity-rail', 'aria-label':'Editor activity' },
      h('div', { class:'copal-editor-mode-buttons', role:'group', 'aria-label':'Editor modes' }, files, buttons.notes, journal, images, buttons.graph, buttons.wiki),
      navigation, documentControls);
    // A slow initial Files open must yield to a newer choice in the rail.
    rail.addEventListener('click', event => {
      if (event.target.closest('.copal-editor-mode-buttons button')) railSelection++;
    }, true);
    editor.activityRail = { rail, navigation, buttons:{ ...buttons, files, journal, image:images }, documentControls, journalVisible:false };
    editor.window.root.dataset.editorMode = editor.editorMode = 'notes';
    editor.window.body.prepend(rail);
  }

  function dockEditorSidebar(editor) {
    const shell = editor.window.body.querySelector(':scope > .copal-notes-workspace');
    const aside = shell?.querySelector(':scope > [data-editor-sidebar]');
    editor.activityRail.navigation.setAttribute('aria-expanded',
      String(Boolean(shell?.querySelector(':scope > .copal-notes-explorer'))));
    const slot = aside?.querySelector('[data-editor-sidebar-body]');
    const browser = featureFor('notes')?.getActiveFilesBrowser();
    if (editor.dockedFilesBrowser && editor.dockedFilesBrowser !== browser) {
      editor.dockedFilesBrowser.setEditorSidebar?.(null);
    }
    editor.dockedFilesBrowser = browser;
    browser?.setEditorSidebar?.(aside?.dataset.editorSidebar === 'files' ? slot : null, featureFor('notes').toggleViewSidebar);
    getWikiWorkspace()?.setEditorSidebar?.(aside?.dataset.editorSidebar === 'wiki' ? slot : null);
    const controls = editor.graphMode?.sidebar;
    if (controls) {
      if (aside?.dataset.editorSidebar === 'graph') {
        if (slot && controls.parentElement !== slot) slot.append(controls);
      } else if (controls.parentElement) controls.remove();
    }
  }

  function syncEditorRailSelection(editor) {
    const { buttons, documentControls, journalVisible } = editor.activityRail;
    const inNotes = editor.editorMode === 'notes';
    const current = inNotes && editor.window.root.dataset.editorActiveTab === 'files' ? 'files'
      : inNotes && editor.focusedLeafView === 'image' ? 'image' : inNotes && journalVisible ? 'journal' : editor.editorMode;
    documentControls.hidden = !inNotes || current === 'files';
    if (editor.noteWorkbenchMenu) editor.noteWorkbenchMenu.element.hidden = !inNotes;
    for (const [mode, button] of Object.entries(buttons)) {
      button.classList.toggle('active', mode === current);
      if (mode === current) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
  }

  function showEditorMode(view, closing = false) {
    const editor = getEditor();
    if (!editor) return [];
    const changed = editor.editorMode !== view;
    const {graphMode:graph, wikiMode:wiki} = editor;
    editor.editorMode = view;
    editor.window.root.dataset.editorMode = view;
    editor.window.status.hidden = view === 'graph';
    editor.documentActions.hidden = view === 'graph';
    if (changed) editor.noteWorkbenchMenu?.close({ restore:false });

    const entered = [];
    for (const surface of [graph, wiki]) {
      if (!surface) continue;
      const visible = !closing && editor.window.visible && editor.window.body.contains(surface.host);
      const wasVisible = !surface.host.hidden;
      // Keep hidden command owners attached between activations. Split groups
      // can show a graph or wiki while the adjacent document owns the menu.
      if (!visible && !surface.host.isConnected) editor.window.body.after(surface.host);
      surface.host.hidden = !visible;
      if (visible && !wasVisible) entered.push(surface.view);
      const menu = surface === graph ? surface.graphMenu : surface.noteWorkbenchMenu;
      if (menu) {
        if (view !== surface.view && !menu.element.hidden) menu.close({restore:false});
        menu.element.hidden = view !== surface.view;
      }
      if (surface === wiki) {
        wiki.window.body.hidden = !visible;
        wiki.host.inert = !visible;
        if (!visible && wasVisible) featureFor('wiki').suspendHiddenLeaves();
      } else if (wasVisible && !visible) {
        suspendGraph(graph);
      }
    }
    syncEditorRailSelection(editor);
    return entered;
  }

  let filesWindowOpening = null;

  async function openFilesTab({ newTab = false, newWindow = false } = {}) {
    const editor = getEditor();
    if (!editor?.window.visible || editor.window.root.classList.contains('modal-minimized')) {
      const selection = railSelection;
      filesWindowOpening ||= open('notes', false).finally(() => { filesWindowOpening = null; });
      await filesWindowOpening;
      if (selection !== railSelection) return null;
    } else editor.window.show(document.activeElement);
    const current = getEditor();
    if (!current?.window.visible) return null;
    return featureFor('notes').openFilesTab({ newTab:newTab || newWindow });
  }

  function getActiveFilesBrowser() {
    const browser = featureFor('notes')?.getActiveFilesBrowser();
    return browser?.currentPane?.() || browser || null;
  }

  return { createEditorActivityRail, dockEditorSidebar, syncEditorRailSelection, showEditorMode, openFilesTab, getActiveFilesBrowser };
}
