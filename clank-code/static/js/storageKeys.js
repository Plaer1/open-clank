// The one declaration of every browser-storage key the UI reads or writes.
// tests/data_storage_registry.mjs fails when a key used under static/js is
// missing here. storage.js builds KEYS from the rows that carry an id, and
// storageInventory.js lists what this browser holds against these rows.
//
// Row: [key, area, match, scope, shape, version, owner, id]
//   area     'local' (localStorage) or 'session' (sessionStorage)
//   match    'exact', or 'prefix' when the key continues with an account, a
//            workspace, a chat or another id
//   scope    'browser' (one value per browser profile), 'account',
//            'workspace' or 'chat' (the key names that owner)
//   shape    'text' (a plain string) or 'json'
//   version  version of the stored shape; a shape change takes a new version
//            and a new key, never a silent reinterpretation
//   owner    the module that writes it (the reader where nothing writes it;
//            js/storage.js where the scan found no use outside the KEYS table)
//
// On a change of signed-in user, init.js removes every localStorage key that
// does not contain ':scope:' and clears sessionStorage (survivesUserSwitch).
// Shapes and scopes of rows owned by other modules come from reading their
// call sites, not from a run.
export const STORAGE_KEYS = Object.freeze([
  ['admin-last-tab', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'ADMIN_LAST_TAB'],
  ['cal-filters-collapsed', 'local', 'exact', 'browser', 'text', 1, 'js/calendar.js'],
  ['cal-notif-fired', 'local', 'exact', 'browser', 'json', 1, 'js/calendar/reminders.js'],
  ['cal-week-start', 'local', 'exact', 'browser', 'text', 1, 'js/calendar.js'],
  ['cal-wk-hour-px', 'local', 'exact', 'browser', 'text', 1, 'js/calendar.js'],
  ['compare-blind', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'COMPARE_BLIND'],
  ['compare-continue-chat', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'COMPARE_CHAT'],
  ['compare-randomize', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'COMPARE_RANDOM'],
  ['compare-save-results', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'COMPARE_SAVE'],
  ['cookbook-last-state', 'local', 'exact', 'browser', 'json', 1, 'js/cookbook.js'],
  ['cookbook-presets', 'local', 'exact', 'browser', 'json', 1, 'js/cookbook.js'],
  ['cookbook-removed-tasks', 'local', 'exact', 'browser', 'json', 1, 'js/cookbookRunning.js'],
  ['cookbook-serve-favorite-models', 'local', 'exact', 'browser', 'json', 1, 'js/cookbookRunning.js'],
  ['cookbook-serve-state', 'local', 'exact', 'browser', 'json', 1, 'js/cookbookRunning.js'],
  ['cookbook-tasks', 'local', 'exact', 'browser', 'json', 1, 'js/cookbookRunning.js'],
  ['cookbook_cached_models_scan_v3_ltx_video', 'local', 'exact', 'browser', 'json', 1, 'js/cookbookServe.js'],
  ['cookbook_dl_tab_folded_v1', 'local', 'exact', 'browser', 'text', 1, 'js/cookbook.js'],
  ['copal-graph:v1:', 'local', 'prefix', 'account', 'json', 1, 'js/copal/graphSurface.js'],
  ['currentSessionId', 'local', 'exact', 'browser', 'text', 1, 'js/nativeAgentSettings.js', 'CURRENT_SESSION'],
  ['doclib-pos', 'local', 'exact', 'browser', 'json', 1, 'js/documentLibrary.js'],
  ['files-tree:', 'local', 'prefix', 'account', 'json', 1, 'js/files.js'],
  ['gallery-fresh-chat-upload', 'local', 'exact', 'browser', 'text', 1, 'js/fileHandler.js'],
  ['ge-right-panel-width', 'local', 'exact', 'browser', 'text', 1, 'js/editor/build/right-panel.js'],
  ['ge-shortcuts-pos', 'local', 'exact', 'browser', 'json', 1, 'js/editor/shortcuts-popover.js'],
  ['ge-tool-model-route-', 'local', 'prefix', 'browser', 'text', 1, 'js/editor/ai-models.js'],
  ['hwfit_fit_only_v1', 'local', 'exact', 'browser', 'text', 1, 'js/cookbook-hwfit.js'],
  ['hwfit_manual_hardware_v1', 'local', 'exact', 'browser', 'json', 1, 'js/cookbook-hwfit.js'],
  ['hwfit_scan_cache_v1', 'local', 'exact', 'browser', 'json', 1, 'js/cookbook-hwfit.js'],
  ['hwfit_target_context_v1', 'local', 'exact', 'browser', 'text', 1, 'js/cookbook-hwfit.js'],
  ['imps.pendingSaveCopy', 'local', 'exact', 'browser', 'json', 1, 'js/imps.js'],
  ['lastSessionId', 'local', 'exact', 'browser', 'text', 1, 'js/keyboard-shortcuts.js'],
  ['models-order:scope:', 'local', 'prefix', 'account', 'json', 1, 'js/models.js'],
  ['ody-session-cost', 'local', 'exact', 'browser', 'json', 1, 'js/chatRenderer.js'],
  ['ody-session-date-section-collapsed', 'local', 'exact', 'browser', 'json', 1, 'js/sessions.js'],
  ['ody-swipe-hint-shown', 'local', 'exact', 'browser', 'text', 1, 'js/sessions.js'],
  ['openclank-annotator:scope:', 'local', 'prefix', 'account', 'json', 1, 'js/annotator.js'],
  ['openclank-auth-owner', 'local', 'exact', 'browser', 'text', 1, 'js/init.js'],
  ['openclank-auth-user', 'local', 'exact', 'browser', 'text', 1, 'js/init.js'],
  ['openclank-browser-namespace-v1', 'local', 'exact', 'browser', 'text', 1, 'js/migrateBrowserPreferences.js'],
  ['openclank-calendar-badge-seen', 'local', 'exact', 'browser', 'text', 1, 'js/calendar.js'],
  ['openclank-calendar-cache', 'local', 'exact', 'browser', 'json', 1, 'js/calendar.js'],
  ['openclank-capability-probe', 'local', 'exact', 'browser', 'text', 1, 'js/platform.js'],
  ['openclank-char-sessions', 'local', 'exact', 'browser', 'json', 1, 'js/presets.js'],
  ['openclank-code-pane-width', 'local', 'exact', 'browser', 'text', 1, 'js/codeEditor.js'],
  ['openclank-code-workspace', 'local', 'prefix', 'account', 'text', 1, 'js/codeEditor.js'],
  ['openclank-compare-selections', 'local', 'exact', 'browser', 'json', 1, 'js/compare/selector.js'],
  ['openclank-compare-selections-', 'local', 'prefix', 'browser', 'json', 1, 'js/compare/models.js'],
  ['openclank-compare-synth-', 'local', 'prefix', 'browser', 'json', 1, 'js/compare/models.js'],
  ['openclank-compare-votes', 'local', 'exact', 'browser', 'json', 1, 'js/compare/vote.js'],
  ['openclank-cookbook-bg-leader', 'local', 'exact', 'browser', 'json', 1, 'js/cookbookRunning.js'],
  ['openclank-cookbook-shared-state-leader', 'local', 'exact', 'browser', 'json', 1, 'js/cookbook.js'],
  ['openclank-copal-', 'local', 'prefix', 'workspace', 'json', 1, 'js/copal/notesFeature.js'],
  ['openclank-copal-notes-layout', 'local', 'prefix', 'workspace', 'json', 1, 'js/copal/graphSurface.js'],
  ['openclank-copal-personal-words-v2:', 'local', 'prefix', 'workspace', 'json', 2, 'js/copal/spelling.js'],
  ['openclank-copal-view', 'local', 'prefix', 'workspace', 'text', 1, 'js/copal.js'],
  ['openclank-copal-wiki-layout', 'local', 'prefix', 'workspace', 'json', 1, 'js/copal.js'],
  ['openclank-copal-workspace', 'local', 'prefix', 'workspace', 'text', 1, 'js/chatWorkspace.js'],
  ['openclank-custom-context-menu', 'local', 'exact', 'browser', 'text', 1, 'js/settings.js'],
  ['openclank-custom-themes', 'local', 'exact', 'browser', 'json', 1, 'js/theme.js'],
  ['openclank-custom-themes:scope:', 'local', 'prefix', 'account', 'json', 1, 'js/theme.js'],
  ['openclank-default-chat-cache', 'local', 'exact', 'browser', 'json', 1, 'app.js'],
  ['openclank-density', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'DENSITY'],
  ['openclank-doc-actions-recent', 'local', 'exact', 'browser', 'json', 1, 'js/document.js'],
  ['openclank-doc-fontsize', 'local', 'exact', 'browser', 'text', 1, 'js/document.js'],
  ['openclank-doc-minimized-', 'local', 'prefix', 'chat', 'text', 1, 'js/document.js'],
  ['openclank-doc-open-', 'local', 'prefix', 'chat', 'text', 1, 'app.js'],
  ['openclank-edge-dock-width:', 'local', 'prefix', 'browser', 'text', 1, 'js/modalSnap.js'],
  ['openclank-editor-rich-comments:', 'local', 'prefix', 'account', 'text', 1, 'js/codeEditor.js'],
  ['openclank-email-doc-split-width', 'local', 'exact', 'browser', 'text', 1, 'js/modalSnap.js'],
  ['openclank-email-last-seen-uid', 'local', 'exact', 'browser', 'text', 1, 'js/emailInbox.js'],
  ['openclank-explorer-layout-v1:', 'local', 'prefix', 'account', 'json', 1, 'js/editor/explorerLayout.js'],
  ['openclank-files-pane-width', 'local', 'exact', 'browser', 'text', 1, 'js/files.js'],
  ['openclank-folder-order', 'local', 'exact', 'browser', 'json', 1, 'js/sessions.js'],
  ['openclank-folder-state', 'local', 'exact', 'browser', 'json', 1, 'js/sessions.js'],
  ['openclank-group-sessions', 'local', 'exact', 'browser', 'json', 1, 'js/group.js'],
  ['openclank-group-state', 'local', 'exact', 'browser', 'json', 1, 'js/group.js'],
  ['openclank-hidden-presets', 'local', 'exact', 'browser', 'json', 1, 'js/presets.js'],
  ['openclank-hint-drag-to-snap-seen', 'local', 'exact', 'browser', 'text', 1, 'js/tourHints.js'],
  ['openclank-incognito', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'INCOGNITO'],
  ['openclank-last-user', 'local', 'exact', 'browser', 'text', 1, 'js/init.js'],
  ['openclank-mcp-active', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'MCP_ACTIVE'],
  ['openclank-modal-remembered-dock-', 'local', 'prefix', 'browser', 'text', 1, 'js/modalManager.js'],
  ['openclank-model-endpoints', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'MODEL_ENDPOINTS'],
  ['openclank-model-expanded', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'MODELS_EXPANDED'],
  ['openclank-model-favorites', 'local', 'prefix', 'browser', 'json', 1, 'js/models.js'],
  ['openclank-model-sort', 'local', 'prefix', 'browser', 'text', 1, 'app.js'],
  ['openclank-model-usage', 'local', 'prefix', 'browser', 'json', 1, 'js/models.js'],
  ['openclank-models-collapsed', 'local', 'prefix', 'browser', 'json', 1, 'js/models.js'],
  ['openclank-msg-actions-recent', 'local', 'exact', 'browser', 'json', 1, 'js/chatRenderer.js'],
  ['openclank-note-draft-', 'local', 'prefix', 'browser', 'json', 1, 'js/notes.js'],
  ['openclank-notes-first-open-hint-v1', 'local', 'exact', 'browser', 'text', 1, 'js/notes.js'],
  ['openclank-notes-reminder-active-highlight', 'local', 'exact', 'browser', 'json', 1, 'js/notes.js'],
  ['openclank-notes-reminder-dismissed-at', 'local', 'exact', 'browser', 'text', 1, 'js/notes.js'],
  ['openclank-notes-reminder-fired', 'local', 'exact', 'browser', 'json', 1, 'js/notes.js'],
  ['openclank-notes-reminder-glowed', 'local', 'exact', 'browser', 'json', 1, 'js/notes.js'],
  ['openclank-notes-reminder-pending-highlight', 'local', 'exact', 'browser', 'json', 1, 'js/notes.js'],
  ['openclank-notes-view', 'local', 'exact', 'browser', 'text', 1, 'js/notes.js'],
  ['openclank-rag-active', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'RAG_ACTIVE'],
  ['openclank-recent-colors', 'local', 'exact', 'browser', 'json', 1, 'js/colorPicker.js'],
  ['openclank-research-dismissed', 'local', 'exact', 'browser', 'json', 1, 'js/research/jobs.js'],
  ['openclank-research-settings', 'local', 'exact', 'browser', 'json', 1, 'js/research/panel.js'],
  ['openclank-research-settings-collapsed', 'local', 'exact', 'browser', 'text', 1, 'js/research/panel.js'],
  ['openclank-search-scope', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'CHAT_SEARCH_SCOPE'],
  ['openclank-selected-model', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'MODEL_SELECTED'],
  ['openclank-sensitive-blur', 'local', 'exact', 'browser', 'text', 1, 'js/settings.js'],
  ['openclank-session-sort', 'local', 'exact', 'browser', 'text', 1, 'js/sessions.js'],
  ['openclank-sessions-sort', 'local', 'exact', 'browser', 'text', 1, 'js/storage.js', 'SORT_ORDER'],
  ['openclank-setup-guide-messages', 'local', 'exact', 'browser', 'text', 1, 'js/slashCommands.js'],
  ['openclank-shuffle-pool-excluded', 'local', 'exact', 'browser', 'json', 1, 'js/compare/models.js'],
  ['openclank-sidebar-mode', 'local', 'exact', 'browser', 'text', 1, 'js/sidebar-layout.js'],
  ['openclank-suggestions-', 'local', 'prefix', 'chat', 'json', 1, 'js/document.js'],
  ['openclank-theme', 'local', 'exact', 'browser', 'json', 1, 'js/theme.js', 'THEME'],
  ['openclank-theme:scope:', 'local', 'prefix', 'account', 'json', 1, 'js/theme.js'],
  ['openclank-thinking-expanded', 'local', 'exact', 'browser', 'json', 1, 'js/markdown.js'],
  ['openclank-toggles', 'local', 'exact', 'browser', 'json', 1, 'js/chatStream.js', 'TOGGLES'],
  ['openclank-tool-splash-counts', 'local', 'exact', 'browser', 'json', 1, 'app.js'],
  ['openclank-toolbar-visibility', 'local', 'exact', 'browser', 'json', 1, 'app.js'],
  ['openclank-tour-autoplay-seen-', 'local', 'prefix', 'browser', 'text', 1, 'js/tourAutoplay.js'],
  ['openclank-treehouse-actor', 'local', 'prefix', 'workspace', 'text', 1, 'js/copal/treehouse.js'],
  ['openclank-treehouse-course', 'local', 'prefix', 'workspace', 'text', 1, 'js/copal/treehouse.js'],
  ['openclank-treehouse-mode', 'local', 'prefix', 'workspace', 'text', 1, 'js/copal/treehouse.js'],
  ['openclank-treehouse-section', 'local', 'prefix', 'workspace', 'text', 1, 'js/copal/treehouse.js'],
  ['openclank-ui-scale', 'local', 'exact', 'browser', 'text', 1, 'js/theme.js', 'UI_SCALE'],
  ['openclank-ui-visibility', 'local', 'exact', 'browser', 'json', 1, 'app.js'],
  ['openclank-user-actions-recent', 'local', 'exact', 'browser', 'json', 1, 'js/chatRenderer.js'],
  ['openclank-workspace', 'local', 'exact', 'browser', 'text', 1, 'js/workspace.js', 'WORKSPACE'],
  ['openclank-workspace-id', 'local', 'exact', 'browser', 'text', 1, 'js/workspace.js', 'WORKSPACE_ID'],
  ['openclank.analysis-snapshot.pending.v1:', 'local', 'prefix', 'account', 'json', 1, 'js/analysisNoteFlow.js'],
  ['openclank.cal.detailH', 'local', 'exact', 'browser', 'text', 1, 'js/calendar.js'],
  ['openclank.chat-status.', 'local', 'prefix', 'chat', 'text', 1, 'js/chatWorkspacePanel.js'],
  ['openclank.email.bubblesDisabled', 'local', 'exact', 'browser', 'text', 1, 'js/emailLibrary.js'],
  ['openclank.email.lastAccountId', 'local', 'exact', 'browser', 'text', 1, 'js/emailLibrary.js'],
  ['openclank.email.showTags', 'local', 'exact', 'browser', 'text', 1, 'js/emailLibrary.js'],
  ['openclank.email.summaryCollapsed', 'local', 'exact', 'browser', 'text', 1, 'js/emailLibrary.js'],
  ['openclank.files.journal-conversion.', 'local', 'prefix', 'account', 'json', 1, 'js/copal/journalManager.js'],
  ['openclank.locale', 'local', 'exact', 'browser', 'text', 1, 'js/i18n.js'],
  ['openclank.locale.prompted.', 'local', 'prefix', 'browser', 'text', 1, 'js/i18n.js'],
  ['openclank.minimizedDockOrder.v1', 'local', 'exact', 'browser', 'json', 1, 'js/modalManager.js'],
  ['openclank.prepared-recovery.v1:', 'local', 'prefix', 'account', 'text', 1, 'js/memory.js'],
  ['openclank.signature.smoothness', 'local', 'exact', 'browser', 'text', 1, 'js/signature.js'],
  ['openclank.usage.scope.v2:', 'local', 'prefix', 'account', 'json', 2, 'js/usageScope.js'],
  ['openclank:achievement-art:v1:', 'local', 'prefix', 'account', 'json', 1, 'js/copal/treehouseAchievementArt.js'],
  ['openclank:achievement-pending:', 'local', 'prefix', 'account', 'json', 1, 'js/achievementProducer.js'],
  ['openclank:chat-mode:', 'local', 'prefix', 'account', 'text', 1, 'app.js'],
  ['openclank_prompt_command_used', 'local', 'exact', 'browser', 'text', 1, 'js/slashCommands.js'],
  ['openclankArrowRecallDebug', 'local', 'exact', 'browser', 'text', 1, 'js/composerArrowUpRecall.js'],
  ['research.synapseMinimized', 'local', 'exact', 'browser', 'text', 1, 'js/research/panel.js'],
  ['section-collapsed', 'local', 'exact', 'browser', 'json', 1, 'js/section-management.js'],
  ['session-order', 'local', 'exact', 'browser', 'json', 1, 'js/sessions.js'],
  ['sidebar-collapsed', 'local', 'exact', 'browser', 'text', 1, 'js/document.js', 'SIDEBAR_COLLAPSED'],
  ['sidebar-section-order', 'local', 'exact', 'browser', 'json', 1, 'js/section-management.js', 'SECTION_ORDER'],
  ['sidebar-side', 'local', 'exact', 'browser', 'text', 1, 'js/sidebar-layout.js', 'SIDEBAR_SIDE'],
  ['sidebar-width', 'local', 'exact', 'browser', 'text', 1, 'js/init.js', 'SIDEBAR_WIDTH'],
  ['skillsSectionsCollapsed', 'local', 'exact', 'browser', 'json', 1, 'js/skills.js'],
  ['["openclank.graph.topology.original.v1"', 'session', 'prefix', 'account', 'text', 1, 'js/copal/codeGraphWorkbench.js'],
  ['memory:explicit-add-batch:', 'session', 'prefix', 'account', 'json', 1, 'js/memoryBatchReview.js'],
  ['ody-incognito-sessions', 'session', 'exact', 'browser', 'json', 1, 'js/sessions.js'],
  ['ody-prefetch-features', 'session', 'exact', 'browser', 'text', 1, 'app.js'],
  ['ody-prefetch-sessions', 'session', 'exact', 'browser', 'text', 1, 'js/sessions.js'],
  ['ody-prefetch-settings', 'session', 'exact', 'browser', 'text', 1, 'app.js'],
  ['ody-session-active', 'session', 'exact', 'browser', 'text', 1, 'js/sessions.js'],
  ['open-clank:provider-families:v1', 'session', 'exact', 'browser', 'json', 1, 'js/providerControl.js'],
  ['openclank-capability-probe', 'session', 'exact', 'browser', 'text', 1, 'js/platform.js'],
  ['openclank-browser-namespace-v1', 'session', 'exact', 'browser', 'text', 1, 'js/migrateBrowserPreferences.js'],
  ['openclank.email.list.', 'session', 'prefix', 'browser', 'json', 1, 'js/emailLibrary.js'],
  ['openclank.fork.v1:', 'session', 'prefix', 'account', 'text', 1, 'js/slashCommands.js'],
  ['skills:marketplace:pending:', 'session', 'prefix', 'account', 'json', 1, 'js/skillMarketplace.js'],
  ['skills:snapshot:pending:', 'session', 'prefix', 'account', 'json', 1, 'js/skillSnapshot.js'],
  ['treehouse-share:', 'session', 'prefix', 'browser', 'text', 1, 'js/copal/treehouse.js'],
]);

export const AREAS = Object.freeze({ local: 'localStorage', session: 'sessionStorage' });

const rowOf = ([key, area, match, scope, shape, version, owner, id = null]) => ({ key, area, match, scope, shape, version, owner, id });

// The declaration for a stored key, or null when it is not registered. An
// exact row wins over a prefix row; the longest prefix wins among prefixes.
export function describeKey(name, area = 'local') {
  let best = null;
  for (const row of STORAGE_KEYS) {
    if (row[1] !== area) continue;
    if (row[2] === 'exact' ? row[0] === name : name.startsWith(row[0])) {
      if (row[2] === 'exact') return rowOf(row);
      if (!best || row[0].length > best[0].length) best = row;
    }
  }
  return best ? rowOf(best) : null;
}

export const survivesUserSwitch = (name) => name.includes(':scope:');
