// static/sw.js — Odysseus PWA Service Worker
// Strategy:
//   - Protected HTML: network only; a cached app shell cannot prove a session.
//   - JS/CSS (/static/*.js|.css): network-first, cache fallback for offline.
//     (So code/style edits show up on a normal reload, no manual cache clear.)
//   - Other allowed static assets (icons/fonts/libs/translations): network-first, offline fallback.
//   - API / non-GET: never cached.
// Bump CACHE_NAME whenever the precache list or SW logic changes.
const CACHE_NAME = 'open-clank-v376-fr';

// Mirror of static/js/appletRoutes.js SHELL_PATHS + SHELL_PATH_PREFIXES.
// The service worker cannot import the ES module, so keep this list in sync
// with the registry (pinned by tests/test_shell_applet_routes_s13.py).
const SHELL_NAV_PATHS = [
  '/', '/editor', '/wiki', '/files', '/graph', '/treehouse', '/clankshop', '/timeline',
  '/todo', '/browser', '/calendar', '/notes', '/code', '/bases', '/mind', '/galaxy',
  '/email', '/memory', '/tasks', '/library', '/cookbook', '/usage', '/settings',
];
const SHELL_NAV_PREFIXES = ['/settings/', '/copal/'];

function isShellNavigation(pathname) {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (SHELL_NAV_PATHS.includes(path)) return true;
  return SHELL_NAV_PREFIXES.some((prefix) => path === prefix.replace(/\/$/, '') || path.startsWith(prefix));
}

// Cache static code/assets for offline use; protected HTML is never precached.
// The list is the static import graph of index.html and login.html plus the
// hand-kept entries above the generated marker; tests/data_sw_precache.mjs
// fails when a module of the graph is missing and regenerates the list
// (DATA_WRITE_PRECACHE=1 node tests/data_sw_precache.mjs).
//
// What this worker does and does not do: it is registered from
// /static/sw.js without a Service-Worker-Allowed header, so its scope is
// /static/ and it does not control the application page at /. A start
// without the server therefore shows the browser's own error page, and by
// design would do so under a wider scope too (HTML is network-only above).
const PRECACHE = [
  '/static/style.css',
  '/static/app.js',
  '/static/js/i18n.js',
  '/static/js/util/uiMessage.js',
  '/static/js/custom-context-menu.js',
  '/static/js/cardActionMenu.js',
  '/static/js/filesResourceActions.js',
  '/static/js/contextualHelp.js',
  '/static/js/statsUsage.js',
  '/static/js/chatWorkspace.js',
  '/static/js/browserApplet.js',
  '/static/js/browser/previewSession.js',
  '/static/css/browserApplet.css',
  '/static/i18n/registry.json',
  '/static/i18n/en.json',
  '/static/i18n/ja.json',
  '/static/i18n/zh-Hans.json',
  '/static/i18n/zh-Hant.json',
  '/static/i18n/ru.json',
  '/static/i18n/hi.json',
  '/static/i18n/es.json',
  '/static/i18n/es-419.json',
  '/static/i18n/ar.json',
  '/static/i18n/ko.json',
  '/static/i18n/fr.json',
  '/static/manifest.en.json',
  '/static/manifest.ja.json',
  '/static/manifest.zh-Hans.json',
  '/static/manifest.zh-Hant.json',
  '/static/manifest.ru.json',
  '/static/manifest.hi.json',
  '/static/manifest.es.json',
  '/static/manifest.es-419.json',
  '/static/manifest.ar.json',
  '/static/manifest.ko.json',
  '/static/manifest.fr.json',
  '/static/js/storage.js',
  '/static/js/ui.js',
  '/static/js/markdown.js',
  '/static/js/dragSort.js',
  '/static/js/sessions.js',
  '/static/js/memory.js',
  '/static/js/skills.js',
  '/static/js/tourHints.js',
  '/static/js/buddyTip.js',
  '/static/js/toolWindowZOrder.js',
  '/static/js/editor/filesPaneContext.js',
  '/static/js/fileHandler.js',
  '/static/js/voiceRecorder.js',
  '/static/js/models.js',
  '/static/js/rag.js',
  '/static/js/presets.js',
  '/static/js/search.js',
  '/static/js/spinner.js',
  '/static/js/tts-ai.js',
  '/static/js/document.js',
  '/static/js/chatRenderer.js',
  '/static/js/codeRunner.js',
  '/static/js/chatStream.js',
  '/static/js/chat.js',
  '/static/js/chatStopControl.js',
  '/static/js/chatModelProvenance.js',
  '/static/js/chatStreamErrors.js',
  '/static/js/liveThinkingThrottle.js',
  '/static/js/cookbookEntry.js',
  '/static/js/search-chat.js',
  '/static/js/magicBox.js',
  '/static/js/magicBoxActions.js',
  '/static/css/magicBox.css',
  '/static/js/theme.js',
  '/static/js/censor.js',
  '/static/js/settings.js',
  '/static/js/devices.js',
  '/static/js/deviceControllers.js',
  '/static/css/devices.css',
  '/static/js/admin.js',
  '/static/js/init.js',
  '/static/js/slashCommands.js',
  '/static/js/emailInbox.js',
  '/static/js/emailLibrary/utils.js',
  '/static/js/emailLibrary/signatureFold.js',
  '/static/js/emailLibrary/state.js',
  '/static/js/notes.js',
  '/static/js/tasks.js',
  '/static/js/calendar.js',
  '/static/js/calendar/utils.js',
  '/static/js/calendar/reminders.js',
  '/static/js/group.js',
  '/static/js/keyboard-shortcuts.js',
  '/static/js/permission-mode.js',
  '/static/js/interaction-mode.js',
  '/static/js/sidebar-layout.js',
  '/static/js/section-management.js',
  '/static/js/highlighter.js',
  // The rest of the shell's static import graph (generated, see tests/data_sw_precache.mjs).
  '/static/css/agentRunInspector.css',
  '/static/css/appletFrame.css',
  '/static/css/backgrounds-shared.css',
  '/static/css/brand-wordmark.css',
  '/static/css/chatTurnRail.css',
  '/static/css/chatWorkspacePanel.css',
  '/static/css/clankshop.css',
  '/static/css/comic-clank.css',
  '/static/css/editorRichComments.css',
  '/static/css/liveInstanceBadge.css',
  '/static/css/taskWorkload.css',
  '/static/js/a11y.js',
  '/static/js/achievementClient.js',
  '/static/js/achievementProducer.js',
  '/static/js/adminAgentAccess.js',
  '/static/js/agentRunInspector.js',
  '/static/js/annotator.js',
  '/static/js/annotatorTargets.js',
  '/static/js/appletRoutes.js',
  '/static/js/assistant.js',
  '/static/js/browser/connectionPanel.js',
  '/static/js/browser/dependencyManifest.js',
  '/static/js/browser/inlineDependencies.js',
  '/static/js/browser/previewMount.js',
  '/static/js/browser/previewViewport.js',
  '/static/js/browser/reportProgress.js',
  '/static/js/browser/reportProgressController.js',
  '/static/js/browser/widgetState.js',
  '/static/js/browser/widgetStateOwner.js',
  '/static/js/buddyDiagnostics.js',
  '/static/js/buddyExplain.js',
  '/static/js/buddyTextSelection.js',
  '/static/js/chatCapturedResource.js',
  '/static/js/chatChangeStats.js',
  '/static/js/chatContextInspector.js',
  '/static/js/chatContinuityPanel.js',
  '/static/js/chatHtmlPreview.js',
  '/static/js/chatInputDelivery.js',
  '/static/js/chatMainAgentStats.js',
  '/static/js/chatMetaplan.js',
  '/static/js/chatPrint.js',
  '/static/js/chatTranscript.js',
  '/static/js/chatTurnRail.js',
  '/static/js/chatWorkStatus.js',
  '/static/js/chatWorkspacePanel.js',
  '/static/js/clipboard-text.js',
  '/static/js/codeEvidenceComposer.js',
  '/static/js/codeIndexSettings.js',
  '/static/js/color/hex.js',
  '/static/js/colorPicker.js',
  '/static/js/commandCatalog.js',
  '/static/js/compare/icons.js',
  '/static/js/compare/models.js',
  '/static/js/compare/scoreboard.js',
  '/static/js/compare/state.js',
  '/static/js/compare/vote.js',
  '/static/js/composerArrowUpRecall.js',
  '/static/js/composerDraftRestore.js',
  '/static/js/composerHeight.js',
  '/static/js/copal.js',
  '/static/js/copal/accountScope.js',
  '/static/js/copal/bases.js',
  '/static/js/copal/codeActivityModel.js',
  '/static/js/copal/codeGraphModel.js',
  '/static/js/copal/codeIndexObserver.js',
  '/static/js/copal/codeInvestigation.js',
  '/static/js/copal/disposer.js',
  '/static/js/copal/documentBuffers.js',
  '/static/js/copal/documentLinks.js',
  '/static/js/copal/documentMutations.js',
  '/static/js/copal/documentNavigation.js',
  '/static/js/copal/documentNeighbors.js',
  '/static/js/copal/documentSave.js',
  '/static/js/copal/documentSources.js',
  '/static/js/copal/editorDock.js',
  '/static/js/copal/editorFilesBrowser.js',
  '/static/js/copal/editorFilesTabs.js',
  '/static/js/copal/graphBudgetSummary.js',
  '/static/js/copal/graphModel.js',
  '/static/js/copal/graphSettings.js',
  '/static/js/copal/graphSurface.js',
  '/static/js/copal/inputContext.js',
  '/static/js/copal/journalDocuments.js',
  '/static/js/copal/journalSurface.js',
  '/static/js/copal/launcher.js',
  '/static/js/copal/markdownRenderer.js',
  '/static/js/copal/markdownResources.js',
  '/static/js/copal/navigation.js',
  '/static/js/copal/noteOutline.js',
  '/static/js/copal/notesCloseTransactions.js',
  '/static/js/copal/notesDocumentBuffers.js',
  '/static/js/copal/notesFeature.js',
  '/static/js/copal/orbImageDrop.js',
  '/static/js/editor/audioPlayer.js',
  '/static/js/editor/photoCraft.js',
  '/static/js/copal/orbVisuals.js',
  '/static/js/navigationDrawer.js',
  '/static/css/orbAudio.css',
  '/static/css/orbVisuals.css',
  '/static/js/copal/topics.css',
  '/static/js/copal/notesMedia.js',
  '/static/js/copal/notesModel.js',
  '/static/js/copal/notesResourceNavigation.js',
  '/static/js/copal/notesSaveTransactions.js',
  '/static/js/copal/notesTabSelection.js',
  '/static/js/copal/notesWorkspace.js',
  '/static/js/copal/overlays.js',
  '/static/js/copal/panelPosition.js',
  '/static/js/copal/resourceDestinations.js',
  '/static/js/copal/resourceGraphCommands.js',
  '/static/js/copal/resourceHandoffs.js',
  '/static/js/copal/resourceModel.js',
  '/static/js/copal/resourcePicker.js',
  '/static/js/copal/sharedTextBuffer.js',
  '/static/js/copal/sharedTextClient.js',
  '/static/js/copal/sheetController.js',
  '/static/js/copal/sheetModel.js',
  '/static/js/copal/sheetView.js',
  '/static/js/copal/sourceEvents.js',
  '/static/js/copal/spelling.js',
  '/static/js/copal/storage.js',
  '/static/js/copal/tableModel.js',
  '/static/js/copal/tableTypes.js',
  '/static/js/copal/templateModel.js',
  '/static/js/copal/wikiAuthoring.js',
  '/static/js/copal/wikiGenerate.js',
  '/static/js/copal/wikiWorkspace.js',
  '/static/js/copal/windows.js',
  '/static/js/dialogPrimitives.js',
  '/static/js/documentLibrary.js',
  '/static/js/editor/attachmentEditBridge.js',
  '/static/js/editor/clipboard-and-drop.js',
  '/static/js/editor/entryModel.js',
  '/static/js/editor/explorerLayout.js',
  '/static/js/editor/feedbackScope.js',
  '/static/js/editor/hostFileUpdates.js',
  '/static/js/editor/hostRasterOriginal.js',
  '/static/js/editor/imageCloseTransaction.js',
  '/static/js/editor/imagePersistence.js',
  '/static/js/editor/imageSession.js',
  '/static/js/editor/languageRegistry.js',
  '/static/js/editor/previewModel.js',
  '/static/js/editor/slideModel.js',
  '/static/js/editor/state.js',
  '/static/js/editor/workbookEmbed.js',
  '/static/js/editor/workbookModel.js',
  '/static/js/emailLibrary.js',
  '/static/js/emailLibrary/replyRecipients.js',
  '/static/js/emailShared.js',
  '/static/js/emojiPicker.js',
  '/static/js/emojiShortcodes.js',
  '/static/js/escMenuStack.js',
  '/static/js/explicitMemory.js',
  '/static/js/filesFacadeClient.js',
  '/static/js/filesImageBrowser.js',
  '/static/js/filesSelectionModel.js',
  '/static/js/frameTask.js',
  '/static/js/generalHexLibrary.js',
  '/static/js/generatedSummaryComposer.js',
  '/static/js/goals.js',
  '/static/js/graphics/backend-canvas2d.js',
  '/static/js/graphics/backend-webgl2.js',
  '/static/js/graphics/background-canvas.js',
  '/static/js/graphics/backgrounds/clanker-emoji-drift.js',
  '/static/js/graphics/backgrounds/clanker-gem-drift.js',
  '/static/js/graphics/backgrounds/clanker-kene-weave.js',
  '/static/js/graphics/backgrounds/clanker-lcars.js',
  '/static/js/graphics/backgrounds/clanker-routefield.js',
  '/static/js/graphics/backgrounds/clanker-starfield.js',
  '/static/js/graphics/backgrounds/code-rain.js',
  '/static/js/graphics/backgrounds/constellations.js',
  '/static/js/graphics/backgrounds/controls.js',
  '/static/js/graphics/backgrounds/drift.js',
  '/static/js/graphics/backgrounds/embers.js',
  '/static/js/graphics/backgrounds/emoji-pool.js',
  '/static/js/graphics/backgrounds/perlin-flow.js',
  '/static/js/graphics/backgrounds/petals.js',
  '/static/js/graphics/backgrounds/rain.js',
  '/static/js/graphics/backgrounds/registry.js',
  '/static/js/graphics/backgrounds/shared.js',
  '/static/js/graphics/backgrounds/sparkles.js',
  '/static/js/graphics/backgrounds/synapse.js',
  '/static/js/graphics/capability.js',
  '/static/js/graphics/consumer.js',
  '/static/js/graphics/drift-sprites.js',
  '/static/js/graphics/frameRate.js',
  '/static/js/graphics/imageRegion.js',
  '/static/js/graphics/junction-rain.js',
  '/static/js/graphics/kene-paint.js',
  '/static/js/graphics/kene-pulse.js',
  '/static/js/graphics/kene-tail-batch.js',
  '/static/js/graphics/lcars-scanner.js',
  '/static/js/graphics/lcars-status-sweep.js',
  '/static/js/graphics/mediaImageAuthority.js',
  '/static/js/graphics/mediaImageExposure.js',
  '/static/js/graphics/mediaImageGeometry.js',
  '/static/js/graphics/presentationPolicy.js',
  '/static/js/graphics/renderingSettings.js',
  '/static/js/graphics/resources.js',
  '/static/js/graphics/scene-owner.js',
  '/static/js/graphics/scene-state.js',
  '/static/js/graphics/starfield.js',
  '/static/js/graphics/surfaceBudget.js',
  '/static/js/harnessModelSettings.js',
  '/static/js/historyChangeSets.js',
  '/static/js/historyFolderModel.js',
  '/static/js/historySettings.js',
  '/static/js/historyView.js',
  '/static/js/interactionFeel.js',
  '/static/js/interactiveBuddy.js',
  '/static/js/desktopWidgets.js?v=buddy2',
  '/static/css/desktopWidgets.css?v=buddy2',
  '/static/js/knowledgeSnapshot.js',
  '/static/js/knowledgeSnapshotBundle.js',
  '/static/js/langIcons.js',
  '/static/js/liveInstanceBadge.js',
  '/static/js/loggingSettings.js',
  '/static/js/markdown/tableRow.js',
  '/static/js/mcpHealthPanel.js',
  '/static/js/mediaInputNotice.js',
  '/static/js/memoryBatchReview.js',
  '/static/js/memoryExportDialog.js',
  '/static/js/memoryImportDismiss.js',
  '/static/js/memoryJournalCoverage.js',
  '/static/js/memoryRelationReview.js',
  '/static/js/memoryShadowRanking.js',
  '/static/js/memoryUpdateBatch.js',
  '/static/js/migrateBrowserPreferences.js',
  '/static/js/modalManager.js',
  '/static/js/modalSnap.js',
  '/static/js/model/matchKey.js',
  '/static/js/modelCatalog.js',
  '/static/js/modelLabels.js',
  '/static/js/modelPicker.js',
  '/static/js/modelRequestOptions.js',
  '/static/js/modelSort.js',
  '/static/js/nativeAgentSettings.js',
  '/static/js/nativeCatalogRefresh.js',
  '/static/js/nativeLogs.js',
  '/static/js/nativeSettingsReference.js',
  '/static/js/nativeSettingsReferenceUI.js',
  '/static/js/nativeSurfaceCatalog.js',
  '/static/js/operationExplanation.js',
  '/static/js/planFeedback.js',
  '/static/js/platform.js',
  '/static/js/providerControl.js',
  '/static/js/providerSprite.js',
  '/static/js/providers.js',
  '/static/js/research/jobs.js',
  '/static/js/research/panel.js',
  '/static/js/researchSynapse.js',
  '/static/js/responseStyle.js',
  '/static/js/serverFollowups.js',
  '/static/js/sharedTextStream.js',
  '/static/js/showInFiles.js',
  '/static/js/signature.js',
  '/static/js/skeletonKey.js',
  '/static/js/skillMarketplace.js',
  '/static/js/skillSnapshot.js',
  '/static/js/skillUseReceipt.js',
  '/static/js/standingGuidanceRequirement.js',
  '/static/js/statsLifecycle.js',
  '/static/js/storageInventory.js',
  '/static/js/storageKeys.js',
  '/static/js/streamingRenderer.js',
  '/static/js/streamingSegmenter.js',
  '/static/js/taskWorkload.js',
  '/static/js/theme/deliverableAppearance.js',
  '/static/js/theme/tokens.js',
  '/static/js/themeDefaults.js',
  '/static/js/themeEmojiAssets.js',
  '/static/js/tileManager.js',
  '/static/js/tileWidths.js',
  '/static/js/toolResultReceipt.js',
  '/static/js/tourAutoplay.js',
  '/static/js/uiIcons.js',
  '/static/js/usageCharts.js',
  '/static/js/usageData.js',
  '/static/js/usageEntry.js',
  '/static/js/usageMetrics.js',
  '/static/js/usageOverview.js',
  '/static/js/usageScope.js',
  '/static/js/usageTranscript.js',
  '/static/js/util/httpError.js',
  '/static/js/util/memoryExport.js',
  '/static/js/util/memoryGraph.js',
  '/static/js/util/memoryTrust.js',
  '/static/js/util/request.js',
  '/static/js/util/subscriptions.js',
  '/static/js/welcomeOutline.js',
  '/static/js/windowDrag.js',
  '/static/js/windowResize.js',
  '/static/js/workbenchCommands.js',
  '/static/js/workbenchMenu.css',
  '/static/js/workbenchMenu.js',
  '/static/js/workerChat.js',
  '/static/js/workflowHomework.js',
  '/static/js/workspace.js',
];

function cacheableAsset(path) {
  if (!path.startsWith('/static/') || path.split('/').some(p => p === '.' || p === '..')) return false;
  return /\.(js|css|woff2?|ttf|otf)$/.test(path)
    || /^\/static\/icons\/[^/]+\.(png|svg|ico)$/.test(path)
    || /^\/static\/i18n\/[A-Za-z0-9_-]+\.json$/.test(path)
    || /^\/static\/manifest(?:\.[A-Za-z0-9_-]+)?\.json$/.test(path);
}

function safeAssetResponse(response) {
  return response && response.ok && !response.redirected
    && !/text\/html/i.test(response.headers.get('content-type') || '');
}

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then(cache => Promise.all(
    PRECACHE.filter(path => cacheableAsset(path.split('?')[0])).map(path =>
      fetch(path, { cache: 'reload' })
        .then(response => safeAssetResponse(response) ? cache.put(path, response) : null)
        .catch(() => null)
    )
  )));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.map(async key => {
    if (key !== CACHE_NAME) return caches.delete(key);
    const cache = await caches.open(key);
    // Purge shells/private resources even if they were placed in this cache
    // by an older worker or a partially completed installation.
    const requests = await cache.keys();
    await Promise.all(requests.filter(request => !cacheableAsset(new URL(request.url).pathname))
      .map(request => cache.delete(request)));
  }))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || e.request.method !== 'GET') return;

  // App HTML always reaches the authenticated server, including direct static
  // HTML and old shell aliases. Public login remains available from the server.
  if (e.request.mode === 'navigate' || /\.html?$/.test(url.pathname)) {
    e.respondWith(fetch(e.request, { cache: 'no-store' }).catch(() => Response.error()));
    return;
  }
  if (!cacheableAsset(url.pathname)) return;

  // Preserve the PWA's offline static assets. Authentication redirects or HTML
  // never enter an asset cache and cannot become a cached app shell.
  e.respondWith(fetch(e.request).then(async response => {
    if (safeAssetResponse(response)) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(e.request, response.clone());
    }
    return response;
  }).catch(async () => {
    const cached = await caches.match(e.request);
    return safeAssetResponse(cached) ? cached : Response.error();
  }));
});
