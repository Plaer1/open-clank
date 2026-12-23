import { installOrbVisuals } from './orbVisuals.js';
import { extractDocumentReferences, buildReferenceIndex, resolveReference } from './markdownResources.js';
import { normalizeGraphSettings, resolveGraphSettings, mountGraphSettings } from './graphSettings.js';
import { graphStorageKey, normalizeGraphState, GRAPH_MODES, isDocumentGraph, graphCorpus, structureEntries } from './graphModel.js';
import { relationPanel } from './documentNeighbors.js';
import { resolveJournalConnection } from './documentNavigation.js';
import { cloneEnvelope } from './resourceModel.js';
import { sameSaveScope } from './documentSave.js';
import { openWorkspaceBrowser, bindWorkspacePath } from '../workspace.js';
import { mountWorkbenchMenu } from '../workbenchMenu.js';
import { uiIcon } from '../uiIcons.js';
import { copalStorageKey } from './storage.js';
import { installEditorFilesStyles } from './editorFilesBrowser.js';

// Resolve only against the installed manual. A same-named user page must
// never redirect a built-in edge or become part of this graph.
const GUIDE_GROUPS = [
  ['Overview', ['home','index','credits','getting-work-done','limits']],
  ['Editor', ['editor','formatting-demo','files-imps','source-editing','graph','journal']],
  ['Chat', ['chat-workspaces','agent-settings','accounts-models','memory-lore','workspace-hexes']],
  ['Timeline', ['calendar-email','tasks','usage','deliverables']],
  ['Settings', ['setup','desktop-host','settings-themes','recovery','app-windows']],
  ['Tools', []],
];
function handbookGraph({articles}) {
  const docs = articles.map(article => ({
    id:article.docId, head:article.docId, name:article.name, aliases:article.aliases,
    kind:'note', builtin:true, text:article.body,
    tags:[GUIDE_GROUPS.find(([,topics])=>!topics.length || topics.includes(article.docId.replace(/^openclank-docs-/,'')))[0]],
  }));
  const index = buildReferenceIndex(docs);
  for (const origin of docs) {
    const links = new Set();
    for (const ref of extractDocumentReferences(origin.text).references) {
      const match = resolveReference(ref, {documents:docs, origin, index});
      if (match.status === 'resolved' && match.target.id !== origin.id) links.add(match.target.id);
    }
    origin.links = [...links];
  }
  return {docs, coverage:{complete:true}};
}

export function createGraphSurface({
  state, views, getViewContext, h, ensureAccount, saveScope, featureFor, open, openDocument,
  api, findByName, acceptIndexedDocument, loadJournalDocument, pendingSource, pendingSourceLoad,
  loadDocuments, activateView, updateRoute, setStatus, setViewStatus,
  renderView, refreshIndexedDocument, attachmentTextHash, openCommittedCodeMention,
  updateDocumentViewStatus, visibleDocs, ensurePlanningFeature, planningData, importVault,
  openCommittedCitation, openResource, showForm,
}) {
  let graphRenderTicket = 0;
  let structureGraphView = null;
  let codeGraphController = null;
  let codeGraphMenuGeneration=0;
  let codeGraphSelection = null; // Canonical code workspace, never Copal's document workspace.
  let codeGraphContextEpoch = 0;
  let graphFolderTicket = 0;

  function invalidateCodeGraphContext(event) {
    // Chat workspace display is independent from the explicitly bound Code folder.
    if(event?.type==='workspace-change')return;
    const account=event?.detail?.accountId;
    if(typeof account==='string'&&account&&account===state.accountId)return;
    codeGraphContextEpoch += 1; codeGraphController?.dispose();
    const visible = getViewContext('graph')?.window.body?.querySelector('[data-code-graph]');
    if (visible) { visible.replaceChildren(h('p',{role:'status',text:'Account authorization changed. Choose an authorized code folder after signing in.'})); getViewContext('graph')?.window.setStatus('Code context unavailable'); }
  }

  let graphView = null;
  let graphScopeKey = null;

  function getGraphView() {
    const key = graphStorageKey(state.accountId, state.workspace);
    if (!graphView || key !== graphScopeKey) {
      let saved = {};
      try { saved = key ? JSON.parse(localStorage.getItem(key) || '{}') : {}; } catch (_) {}
      graphView = normalizeGraphState(saved);
      if (!saved?.mode && lastCodeFolder(state.accountId)) graphView.mode = 'code';
      else if (saved?.version === 5 && saved.mode === 'journal' && !saved.modes?.journal?.filters?.folders?.length &&
          !saved.modes?.journal?.filters?.search && !saved.source && !saved.modes?.journal?.selection?.nodeId)
        graphView.mode = 'guide';
      graphScopeKey = key;
    }
    return graphView;
  }

  function readCodeSettings(workspaceId){
    const key=graphStorageKey(state.accountId,'code:'+workspaceId);
    try {
      const saved=JSON.parse(localStorage.getItem(key)||'{}');
      if(workspaceId && !saved.settings)return readCodeSettings('');
      return normalizeGraphState(saved).settings;
    } catch {return normalizeGraphSettings();}
  }
  function writeCodeSettings(workspaceId,value){
    const key=graphStorageKey(state.accountId,'code:'+workspaceId);if(!key||!state.accountId)return;
    let saved={};try{saved=JSON.parse(localStorage.getItem(key)||'{}');}catch{}
    localStorage.setItem(key,JSON.stringify({...normalizeGraphState(saved),settings:normalizeGraphSettings(value)}));
  }
  function effectiveCodeSettings(workspaceId) {
    const saved = readCodeSettings(workspaceId);
    return resolveGraphSettings(saved, saved.presentation);
  }

  function graphSettingsPanel(context) {
    if (!context.settingsPanel) {
      context.settingsPanel = h('section',{class:'graph-sidebar-settings','aria-label':'Graph settings'});
      context.inspector.append(context.settingsPanel);
    }
    return context.settingsPanel;
  }

  function mountFamilySettings(context, view) {
    const panel = graphSettingsPanel(context);
    const mode = view.mode;
    const settingsOwner = isDocumentGraph(mode) ? view.modes[mode] : view;
    const presentation = mode !== 'code' ? settingsOwner.settings.presentation : 'common';
    if (context.settingsView === view && context.settingsMode === mode && context.settingsPresentation === presentation) return;
    context.settingsPresentation = presentation;
    context.disposeFamilySettings?.();
    panel.replaceChildren();
    context.settingsView = view;
    context.settingsMode = mode;
    if (mode === 'code') return;
    const current = () => context.window.visible && view === getGraphView() && mode === view.mode;
    context.disposeFamilySettings = mountGraphSettings(panel,{
      family:mode, mode:presentation, read:()=>settingsOwner.settings, isCurrent:current,
      write:value=>{if(current()){settingsOwner.settings=value;persistGraphView(view);}},
      onChange:()=>{if(current())renderView('graph');},
    });
  }

  function revealGraphSidebar() {
    if (getViewContext('notes')?.editorMode === 'graph' && !getViewContext('graph')?.sidebar.isConnected) featureFor('notes').toggleViewSidebar();
  }

  function showFamilyGraphSettings() {
    getViewContext('graph').openInspector();
    graphSettingsPanel(getViewContext('graph')).querySelector('h3')?.focus();
  }
  function persistGraphView(view = getGraphView()) {
    if (view !== getGraphView() || !graphScopeKey) return;
    try {
      const serializable = structuredClone(view);
      for (const mode of Object.values(serializable.modes || {})) {
        if (mode.navigation?.collapsed instanceof Set) mode.navigation.collapsed = [...mode.navigation.collapsed];
      }
      localStorage.setItem(graphScopeKey, JSON.stringify(serializable));
    } catch (_) { /* optional presentation state */ }
  }

  function mindModeState() {
    // Legacy name kept for call sites; Graph structure mode owns this state.
    const mode = getGraphView().modes.structure;
    mode.navigation ||= { docId:null, collapsed:[], selectedLine:null, editingLine:null, draggingLine:null };
    if (!(mode.navigation.collapsed instanceof Set)) mode.navigation.collapsed = new Set(mode.navigation.collapsed || []);
    return mode.navigation;
  }

  function resolveView(view, mode = null) {
    if (mode === 'documents') mode = 'journal';
    if (view === 'editor') view = 'notes';
    // Bases is an Editor leaf now. Keep the old URL as a compatibility alias so
    // bookmarks open the selected Base in the shared Editor workspace.
    if (view === 'bases') view = 'notes';
    // Mind is a legacy deep-link alias for the document-structure mode of the
    // shared Graph family. It opens Graph's structure view, never a separate Mind
    // surface, so saved Mind entrypoints resolve into the Graph page.
    if (view === 'mind') {
      getGraphView().mode = 'structure';
      persistGraphView();
      return 'graph';
    }
    if (view === 'galaxy' || (view === 'graph' && GRAPH_MODES.includes(mode))) {
      getGraphView().mode = view === 'galaxy' ? 'galaxy' : mode;
      persistGraphView();
    }
    if (view === 'galaxy') return 'graph';
    return view === 'graph' || views.includes(view) ? view : 'notes';
  }

  function journalConnections(selected,direction,kind,current) {
    const scope=saveScope();
    const live=()=>sameSaveScope(scope,saveScope()) && current();
    const read=params=>api('/documents/'+encodeURIComponent(selected.id)+'/neighbors?'+new URLSearchParams({kind,...params}),{},scope.workspace);
    return relationPanel({h,direction,current:live,read,open:async(row,direction,structure,valid)=>{
      const resolved = await resolveJournalConnection({
        row, direction, valid, read, refreshDocument:id => refreshIndexedDocument(id, scope), hashText:attachmentTextHash,
        isRevisionCurrent:doc => sameSaveScope(scope,saveScope()) &&
          state.docs.some(item => item.id === doc.id && item.head === doc.head) &&
          [featureFor('notes'), featureFor('wiki')].every(feature => {
            const draft = feature?.getDraftSnapshot?.(doc.id);
            return !draft || draft.envelope?.text === doc.text;
          }),
      });
      if (!resolved || !valid() || !resolved.matches()) return;
      const {doc, range, line, fragment, matches} = resolved;
      if (structure) {
        const graph=getGraphView(), nav=mindModeState();
        graph.source={...graphSourceEnvelope(doc),connection:{workspace:scope.workspace,head:doc.head,fragment,range,line}};
        nav.docId=doc.id;
        nav.collapsed.clear();
        nav.selectedLine=structureEntries(doc.text).filter(entry=>entry.line<=line).at(-1)?.line || null;
        nav.editingLine=null;
        persistGraphView();
        await open('graph',true,{mode:'structure',doc:doc.id});
      } else {
        const view=doc.kind==='wiki'?'wiki':'notes';
        openDocument(doc.id,view,true,{mode:'source'});
        if(range) featureFor(view).focusSourceRange(doc.id,range,matches);
        else featureFor(view).focusSourceLine(doc.id,line,matches);
      }
    }});
  }

  function graphSourceEnvelope(doc) {
    const snapshot = featureFor('notes')?.getDraftSnapshot?.(doc?.id);
    const resource = doc?.resource?.key || doc?.resourceKey || null;
    const revision = snapshot?.expectedRevision || doc?.resource?.revision || { kind:'copalHead', value:String(doc?.head || '') };
    return {
      kind:'document', docId:doc?.id ? String(doc.id) : null,
      resourceKey:resource ? cloneEnvelope(resource) : null,
      revision:cloneEnvelope(revision), state:'selected',
    };
  }

  async function readGraphEvidence(doc, scope, current) {
    const selection = codeGraphSelection;
    let receipt = codeGraphController?.publishedContext?.()?.receipt;
    if (selection?.owner === scope.accountId && selection.workspaceId && receipt?.workspace_id !== selection.workspaceId) {
      const response = await fetch(`${state.api}/api/memory/code/graph`, {method:'POST',cache:'no-store',
        credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({workspace_id:selection.workspaceId,query:{operation:'capabilities',fields:[],channels:[]}})});
      receipt = response.ok ? (await response.json()).receipt : null;
    }
    if (!current() || codeGraphSelection !== selection) throw new Error('Graph selection changed');
    const code = selection?.owner === scope.accountId && receipt && receipt.workspace_id === selection.workspaceId
      ? {codeWorkspaceId:selection.workspaceId,codeReceipt:receipt} : null;
    const data = await api(`/documents/${encodeURIComponent(doc.id)}/graph-evidence`,{method:'POST',readOnly:true,
      body:JSON.stringify({head:doc.head,...(code ? {code} : {})})},scope.workspace);
    if (!current() || codeGraphSelection !== selection || data.page.id !== doc.id || data.page.revision !== doc.head)
      throw new Error('Graph selection changed');
    return data;
  }

  async function openGraphEvidence(doc, row, valid, current) {
    if (row.kind === 'mentions') return openCommittedCodeMention({document:doc,revisionId:doc.head,
      spelling:row.label,startLine:row.line,endLine:row.line,isCurrent:valid});
    if (row.to.kind === 'fact') return window.memoryModule?.openReference?.(row.to.id);
    const view = doc.kind === 'wiki' ? 'wiki' : 'notes';
    if (!state.docs.some(item => item.id === doc.id && item.head === doc.head)) {
      const scope = saveScope();
      const fresh = await api('/documents/' + encodeURIComponent(doc.id) + '?expected_head=' + encodeURIComponent(doc.head), {}, scope.workspace);
      if (!valid() || !current()) return;
      acceptIndexedDocument(fresh, scope);
    }
    openDocument(doc.id,view,true);
    featureFor(view)?.focusSourceLine(doc.id,row.line,()=>current() && state.docs.some(d=>d.id===doc.id && d.head===doc.head));
  }

  function renderGraph() {
    const context = getViewContext('graph');
    if (!context?.window.visible) return;
    const ticket = ++graphRenderTicket;
    codeGraphController?.dispose(); codeGraphController = null;
    const body = context.window.body;
    const scope = saveScope();
    const view = getGraphView();
    const modeId = view.mode;
    mountFamilySettings(context,view);
    context.modePicker.value = modeId;
    context.filter = view.modes[modeId].documentSearch || '';
    context.search.value = context.filter;
    context.sidebarContent.replaceChildren();
    context.detailContent.replaceChildren();
    context.search.hidden = modeId === 'code' || (context.search.hidden && !context.filter);
    let mountedGraph = null;
    const isCurrent = () => ticket === graphRenderTicket && context?.window.body === body
      && body?.isConnected && context === getViewContext('graph')
      && context.window.visible && (modeId==='code'?scope.accountId===state.accountId&&scope.epoch===state.contextEpoch:sameSaveScope(scope, saveScope()))
      && getGraphView().mode === modeId && (!mountedGraph || (mountedGraph.isConnected && !mountedGraph._copalDisposed));
    body.querySelector('[data-memery-graph]')?._copalDestroy?.();
    if (modeId === 'memery') {
      context.search.hidden = true;
      body.querySelector('.copal-graph-wrap')?._copalDestroy?.();
      const wrap = mountedGraph = h('section', {class:'copal-graph-wrap','data-memery-graph':true});
      body.replaceChildren(wrap);
      let mounted;
      wrap._copalDestroy = () => { wrap._copalDisposed = true; mounted?.dispose(); };
      void import('./memeryGraphView.js').then(({mountMemeryGraphView}) => {
        if (!isCurrent()) return;
        mounted = mountMemeryGraphView(wrap, view.settings, value => {
          view.settings.presentation = value;
          view.settings.presentationPreference = 'explicit';
          persistGraphView(view);
          renderGraph();
        },view.modes.memery);
      }).catch(() => { if (isCurrent()) context.window.setStatus('Memery graph unavailable.', true); });
      return;
    }
    if (modeId === 'code') {
      const codeEpoch = codeGraphContextEpoch;
      const selection = codeGraphSelection;
      const isCodeCurrent = () => isCurrent() && codeEpoch === codeGraphContextEpoch && selection === codeGraphSelection;
      body.querySelector('.copal-graph-wrap')?._copalDestroy?.();
      body.replaceChildren(h('p', { role:'status', text:'Loading Code Graph…' }));
      const workbench = selection?.owner === scope.accountId && selection.overlay
        ? Promise.all([import('./staticFunctionOverlay.js'), import('./traceOverlay.js')]).then(parts => Object.assign({}, ...parts))
        : import('./codeGraphWorkbench.js');
      return Promise.all([workbench, import('./codeGraphView.js')]).then(([dependencies, { mountCodeGraph }]) => {
        if (isCodeCurrent()) renderCodeGraph({ body, isCurrent }, dependencies, mountCodeGraph);
      }).catch(error => {
        if (!isCodeCurrent()) return;
        body.replaceChildren(h('p', { role:'status', text:'Code Graph unavailable.' }));
        context.window.setStatus('Code Graph unavailable.', true);
        console.error('[copal] Code Graph could not open', error);
      });
    }
    const needsPlanning = modeId === 'galaxy';
    const linked = isDocumentGraph(modeId);
    const sourcePending = pendingSource(needsPlanning);
    if (!linked && state.sourceRefreshPending && !sourcePending) void loadDocuments();
    const loaded = needsPlanning ? state.planningLoaded : state.documentsLoaded;
    const loadError = needsPlanning ? state.planningLoadError : state.documentLoadError;
    if (!linked && !loaded) {
      body.querySelector('.copal-graph-wrap')?._copalDestroy?.();
      body.replaceChildren(h('div', { class:'copal-empty', role:'status' },
        h('p', { text:loadError ? (needsPlanning ? 'Planning is unavailable.' : 'Documents are unavailable.') : 'Loading Graph…' }),
        loadError ? h('button', { class:'copal-btn', text:'Retry', onclick:() => { if (isCurrent()) void loadDocuments(); } }) : null,
      ));
      if (!loadError && !sourcePending) void loadDocuments();
      if (loadError) updateDocumentViewStatus('graph');
      else setViewStatus('graph', 'Loading…');
      return;
    }
    if (!linked) updateDocumentViewStatus('graph');
    function visibleFolders(docs) {
      let saved;
      try { saved = JSON.parse(localStorage.getItem(copalStorageKey('openclank-copal-notes-layout', state.workspace))); } catch {}
      if (saved?.left?.showDotFolders === true) return docs;
      return docs.filter(doc => doc.kind === 'wiki' || doc.name.split('/').includes('.memes') ||
        !doc.name.split('/').some(part => part.startsWith('.')));
    }
    if (modeId === 'structure' && structureGraphView) return structureGraphView.render();
    const previous = body.querySelector('.copal-graph-wrap');
    if (previous?.dataset?.graphFamily !== modeId) {
      previous?._copalDestroy?.();
      body.replaceChildren(h('p', { role:'status', text:'Loading Graph…' }));
    }
    if (modeId === 'structure') {
      return import('./structureGraphView.js').then(({ createStructureGraphView }) => {
        if (!isCurrent()) return;
        structureGraphView ||= createStructureGraphView({
          h, getContext:() => getViewContext('graph'), getGraphView, mindModeState, getScope:saveScope,
          getVisibleDocuments:filter => visibleDocs(undefined, filter),
          findDocument:id => state.docs.find(doc => doc.id === id),
          graphSourceEnvelope, draftSnapshot:id => featureFor('notes')?.getDraftSnapshot?.(id),
          applyTransaction:(...args) => featureFor('notes')?.applyDocumentTransaction?.(...args),
          refreshDocuments:loadDocuments, openEditor:() => open('notes'), openDocument,
          selectDocument:id => { if (state.view === 'graph') state.selected = id; },
          setStatus:(message, bad) => setViewStatus('graph', message, bad), persistGraphView, renderGraph,
        });
        return structureGraphView.render();
      }).catch(reportGraphLoadFailure);
    }
    const query = context.filter.trim();
    const diskCache = linked && resolveGraphSettings(view.modes[modeId].settings, view.modes[modeId].settings.presentation).journalDiskCache;
    const graphPath = '/graph/documents?' + new URLSearchParams({source:modeId,diskCache});
    return Promise.all([
      import('./sourceGraphView.js'),
      needsPlanning ? ensurePlanningFeature() : null,
      modeId === 'guide' ? api('/official/docs', {}, scope.workspace).then(handbookGraph)
        : linked ? api(graphPath, {}, scope.workspace) : null,
      linked && modeId !== 'guide' && query ? api(graphPath + '&query=' + encodeURIComponent(query), {}, scope.workspace) : null,
    ]).then(([{ renderSourceGraph }, planning, projection, search]) => {
      if (!isCurrent() || (needsPlanning && !planning)) return;
      let docs = projection?.docs || visibleDocs(undefined, context.filter);
      if (search) {
        const matches = new Map(search.matches);
        docs = docs.filter(doc => matches.get(doc.id) === doc.head || doc.name.toLowerCase().includes(query.toLowerCase()));
      }
      docs = visibleFolders(docs);
      if (projection) setViewStatus('graph', docs.length + ' documents');
      const openSource = async (id, target) => {
        if (modeId === 'guide') {
          try {
            if (await window.openClankHandbook({articleId:id,isCurrent})) return;
          } catch (error) {
            if (isCurrent()) setViewStatus('graph',error.message,true);
            return;
          }
          if (isCurrent()) setViewStatus('graph','This guide page is unavailable.',true);
          return;
        }
        if (!projection) return openDocument(id, target);
        const row = docs.find(doc => doc.id === id);
        if (!row) return;
        try {
          const fresh = await api('/documents/' + encodeURIComponent(id) + '?expected_head=' + encodeURIComponent(row.head), {}, scope.workspace);
          if (!isCurrent()) return;
          acceptIndexedDocument(fresh, scope);
          openDocument(id, target);
        } catch (error) { if (isCurrent()) setViewStatus('graph', error.message, true); }
      };
      renderSourceGraph({
        body, sidebar:context.sidebarContent, detailContent:context.detailContent, openInspector:context.openInspector, view, docs, scope, h, verifiedSources:projection?.verified,
        projectionCoverage:projection?.coverage,
        planning:modeId === 'galaxy' ? { data:planningData(), feature:planning, error:state.planningLoadError } : null,
        findByName, findDocument:id => state.docs.find(doc => doc.id === id), visibleDocs, request:api,
        getFacetScope:() => ({ account:state.accountId, workspace:state.workspace }),
        isCurrent, isScopeCurrent:() => sameSaveScope(scope,saveScope()), persistGraphView,
        rerender:renderGraph, setMountedGraph:graph => { mountedGraph = graph; },
        setStatus:(message) => setViewStatus('graph', message),
        openDocument:openSource, graphSourceEnvelope, journalConnections,
        readEvidence:(doc, current) => readGraphEvidence(doc, scope, current),
        openEvidence:openGraphEvidence,
      });
    }).catch(reportGraphLoadFailure);

    function reportGraphLoadFailure(error) {
      if (!isCurrent()) return;
      body.querySelector('.copal-graph-wrap')?._copalDestroy?.();
      body.replaceChildren(h('p', { role:'status', text:'Graph unavailable. Switch views to retry.' }));
      context.window.setStatus('Graph unavailable.', true);
      console.error('[copal] Graph could not open', error);
    }
  }

  function captureCodeActivityPreference({accountID, workspaceID} = {}) {
    if (!accountID || accountID !== state.accountId || !workspaceID || codeGraphSelection?.owner !== accountID ||
        codeGraphSelection.workspaceId !== workspaceID || !codeGraphController?.isCurrent?.()) return false;
    const saved=readCodeSettings(workspaceID);
    return resolveGraphSettings(saved,saved.presentation).agentActivity === true;
  }

  function observeCodeActivity(event, {accountID, chatID} = {}) {
    if (!accountID || accountID !== state.accountId || !chatID || event?.hostChatID !== chatID ||
        event?.accountID !== accountID || !codeGraphController?.isCurrent?.()) return false;
    return codeGraphController.observeActivity?.(event, chatID) === true;
  }

  async function openCodeGraphBinding(binding,{isCurrent=()=>false,dirty=false}={}) {
    if (!state.storageNamespace) await ensureAccount();
    if(!state.accountId||!isCurrent()||!binding?.workspace?.id||binding.workspace.archived||typeof binding.open_relative!=='string')return false;
    const owner=state.accountId,epoch=state.contextEpoch;
    codeGraphContextEpoch++;
    codeGraphSelection={owner,workspaceId:binding.workspace.id,label:binding.workspace.name,
      openRelative:binding.open_relative,savedSourceNotice:dirty===true};
    getGraphView().mode='code';persistGraphView();
    await open('graph');
    return owner===state.accountId&&epoch===state.contextEpoch&&isCurrent();
  }

  async function openStaticFunctionOverlay({workspaceID,dossierID,expectedDossierRevision,sourceRef,accountID,client,watchRoot},{isCurrent=()=>false}={}) {
    if (!state.storageNamespace) await ensureAccount();
    if(!state.storageNamespace||!isCurrent()||!watchRoot?.isConnected||!accountID||accountID!==state.accountId||typeof workspaceID!=='string'||!workspaceID||typeof dossierID!=='string'||!dossierID||!expectedDossierRevision||typeof sourceRef!=='string'||typeof client?.staticAnalysisOverlay!=='function')return false;
    const owner=state.accountId,epoch=state.contextEpoch;
    codeGraphContextEpoch++;
    codeGraphSelection={owner,workspaceId:workspaceID,label:'Static functions',overlay:{workspaceID,dossierID,expectedDossierRevision,sourceRef,client,watchRoot,isCurrent}};
    getGraphView().mode='code';persistGraphView();await open('graph');
    return owner===state.accountId&&epoch===state.contextEpoch&&isCurrent();
  }

  function chooseGraphWorkspace(isCurrent) {
    return new Promise(resolve=>{
      let cancelled=false, pending=null;
      const current=()=>!cancelled&&isCurrent();
      void openWorkspaceBrowser({
        selectionKind:'app_folder',
        title:'Open folder',
        useLabel:'Open folder',
        successLabel:'Graph folder opened',
        note:'Choose a folder to index and explore in Code Graph.',
        onCancel:()=>{cancelled=true;resolve(null);},
        onSelect:path=>{
          if(!current())throw new Error('The graph changed. Close this picker and open it from the active graph.');
          if(pending)return pending;
          pending=(async()=>{
            try {
              const binding=await bindWorkspacePath(path,'app_folder');
              if (!current() || binding.archived) throw new Error('The graph or folder changed. Reopen the picker.');
              resolve(binding);
            } finally {
              pending=null;
            }
          })();
          return pending;
        },
      }).catch(()=>resolve(null));
    });
  }

  const validCodeWorkspaceId = id => typeof id === 'string' && /^[^\x00-\x20\x7f]{1,256}$/.test(id);
  function codeFolderPreference(owner) {
    return owner ? 'copal-code-folder:v1:' + encodeURIComponent(owner) : null;
  }

  function lastCodeFolder(owner) {
    const key = codeFolderPreference(owner);
    try {
      const id = key && localStorage.getItem(key);
      return validCodeWorkspaceId(id) ? id : '';
    } catch { return ''; }
  }

  function rememberCodeFolder(owner, id) {
    const key = codeFolderPreference(owner);
    if (!key || !validCodeWorkspaceId(id)) return;
    try { localStorage.setItem(key, id); } catch { /* Local preference is optional. */ }
  }

  function forgetCodeFolder(owner, id) {
    const key = codeFolderPreference(owner);
    if (!key) return;
    try { if (localStorage.getItem(key) === id) localStorage.removeItem(key); } catch { /* Local preference is optional. */ }
  }

  async function openGraphFolder(context) {
    if(!context || context!==getViewContext('graph'))return;
    const mode=getGraphView().mode;
    const ticket=++graphFolderTicket, owner=state.accountId, epoch=state.contextEpoch, codeEpoch=codeGraphContextEpoch;
    const current=()=>ticket===graphFolderTicket&&owner===state.accountId&&epoch===state.contextEpoch
      && codeEpoch===codeGraphContextEpoch&&context===getViewContext('graph')&&context.window.root.isConnected
      && context.window.visible!==false&&getGraphView().mode===mode;
    if(!current())return;
    const binding=await chooseGraphWorkspace(current);
    if(!binding?.id||!current())return;
    codeGraphContextEpoch++;
    codeGraphSelection={owner,workspaceId:binding.id,label:binding.name||binding.path||binding.id,chosenFolder:binding.id};
    rememberCodeFolder(owner, binding.id);
    getGraphView().mode='code';
    persistGraphView();
    renderView('graph');
    updateRoute('graph', true);
  }

  function renderCodeGraph({ body, isCurrent }, dependencies, mountCodeGraph) {
    codeGraphMenuGeneration++;
    const graphContext = getViewContext('graph');
    if (graphContext) graphContext.search.hidden = true;
    const owner = state.accountId;
    if (codeGraphSelection?.owner !== owner || codeGraphSelection.revoked) codeGraphSelection = { owner, workspaceId:'' };
    const selectedWorkspace = codeGraphSelection;
    return mountCodeGraph({
      body, graphContext, isCurrent, getScope:saveScope, getCodeEpoch:() => codeGraphContextEpoch,
      selectedWorkspace, selectionCurrent:() => codeGraphSelection === selectedWorkspace,
      setController:controller => { codeGraphController = controller; }, getController:() => codeGraphController,
      base:state.api, h, api, readCodeSettings, writeCodeSettings, effectiveCodeSettings,
      chooseGraphWorkspace, rememberCodeFolder, forgetCodeFolder, lastCodeFolder, graphSettingsPanel,
      openCommittedCitation, openDocument, openResource, refreshIndexedDocument, showForm,
      refreshDocuments:loadDocuments, ensureDocumentIndex:() => !state.documentsLoaded || state.documentLoadError || state.sourceRefreshPending
        ? (pendingSourceLoad(false)) : null,
      listNotes:() => state.docs.filter(doc => doc?.kind === 'note' && typeof doc.id === 'string' && typeof doc.name === 'string')
        .slice(0, 100).map(doc => ({ id:doc.id, name:doc.name })),
      captureSummaryTarget:() => featureFor('notes')?.captureSummaryDocumentTarget?.() || null,
      insertSummarySection:(...args) => featureFor('notes')?.insertSummaryDocumentSection?.(...args),
      ...dependencies,
    });
  }

  function createEditorGraphMode(windowApi) {
    installEditorFilesStyles();
    const graphSearch = h('input', { class:'copal-search', type:'search', hidden:true, placeholder:'Search documents…', 'aria-label':'Search Graph documents' });
    const status = h('p', { class:'copal-editor-graph-status', role:'status' });
    const body = h('div', { class:'copal-editor-graph-body', tabindex:'-1', role:'region', 'aria-label':'Graph canvas', 'data-editor-help-mode':'graph' });
    const host = h('section', { class:'copal-editor-graph', hidden:true, 'aria-label':'Editor Graph mode' });
    const modePicker = h('select', { 'data-graph-mode':true },
      h('option', { value:'guide', text:'Open Clank guide' }),
      h('option', { value:'journal', text:'Journal' }),
      h('option', { value:'wiki', text:'Wiki' }),
      h('option', { value:'structure', text:'Structure' }),
      h('option', { value:'galaxy', text:'Galaxy' }),
      h('option', { value:'code', text:'Code' }),
      h('option', { value:'memery', text:'Memery' }));
    const sidebarContent = h('div');
    const sidebar = h('aside', { class:'copal-editor-graph-sidebar', 'aria-label':'Graph sidebar' },
      h('label', {}, 'Source', modePicker), graphSearch, sidebarContent, status);
    installOrbVisuals();
    const detailContent = h('div');
    const inspector = h('aside',{class:'orb-graph-inspector','aria-label':'Graph inspector'},detailContent);
    const setInspector = visible => {
      inspector.hidden = !visible;
      toggle.setAttribute('aria-expanded', String(visible));
    };
    const toggle = h('button',{type:'button',class:'copal-btn',text:'Graph inspector',onclick:()=>setInspector(inspector.hidden)});
    const actions = h('div',{class:'orb-graph-actions'},
      h('button',{type:'button',class:'copal-btn',text:'Open Clank guide',onclick:()=>{
        const guide = getGraphView().modes.guide;
        guide.filters = normalizeGraphState().modes.guide.filters;
        guide.documentSearch = '';
        selectGraphFamily('guide');
      }}),
      h('button',{type:'button',class:'copal-btn',text:'Open folder…',onclick:()=>openGraphFolder(context)}),
      toggle);
    const content = h('div', { class:'copal-editor-graph-content' }, actions, body, inspector);
    setInspector(false);
    let wide;
    const inspectorSize = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (!width || wide === (width > 810)) return;
      wide = width > 810;
      setInspector(wide);
    });
    inspectorSize.observe(host);
    content.addEventListener('keydown',event=>{
      if (event.key === 'Escape' && !event.defaultPrevented && !inspector.hidden) {
        event.stopPropagation(); setInspector(false); toggle.focus();
      }
    });
    host.append(content);
    windowApi.body.after(host);
    const context = { view:'graph', host, layout:content, inspectorSize, inspector, detailContent, openInspector:()=>setInspector(true), sidebar, modePicker, sidebarContent, search:graphSearch, selected:null, filter:'', reading:false,
      window: {
        id:windowApi.id, root:windowApi.root, content:host, heading:windowApi.heading, body, status,
        get visible() { return host.isConnected && !host.hidden && windowApi.visible; },
        show:trigger => windowApi.show(trigger), focus:() => windowApi.focus(),
        requestClose:fromManager => windowApi.requestClose(fromManager),
        setStatus(message, bad = false) { status.textContent = message || ''; status.classList.toggle('error', bad); },
      },
    };
    function selectGraphFamily(mode) {
      getGraphView().mode = mode;
      persistGraphView();
      context.window.setStatus('');
      renderGraph();
      updateRoute('graph', true);
      if (mode === 'code' || mode === 'memery' || isDocumentGraph(mode)) return;
      const needsSource = mode === 'galaxy' ? !state.planningLoaded || state.planningLoadError
        : !state.documentsLoaded || state.documentLoadError;
      if (needsSource || state.sourceRefreshPending) void loadDocuments();
      else updateDocumentViewStatus('graph');
    }
    modePicker.addEventListener('change', () => selectGraphFamily(modePicker.value));
    graphSearch.addEventListener('input', () => {
      activateView('graph');
      context.filter = graphSearch.value;
      const graph = getGraphView();
      graph.modes[graph.mode].documentSearch = context.filter;
      persistGraphView(graph);
      renderGraph();
      graphSearch.hidden = false;
    });
    const activate = callback => (...args) => { activateView('graph'); return callback(...args); };
      const capture=()=>({account:state.accountId,epoch:state.contextEpoch,workspace:state.workspace,mode:getGraphView().mode,
        generation:codeGraphMenuGeneration,code:getGraphView().mode==='code'?JSON.stringify(codeGraphController?.menuCapture?.()||null):null});
      const isCurrent=c=>host.isConnected&&!host.hidden&&c.account===state.accountId&&c.epoch===state.contextEpoch&&c.workspace===state.workspace&&c.mode===getGraphView().mode
        && (c.mode !== 'code' || (c.generation === codeGraphMenuGeneration
          && (c.code === 'null' || codeGraphController?.menuScopeCurrent?.(JSON.parse(c.code)))));
      context.graphMenu=mountWorkbenchMenu({host,container:windowApi.content,before:windowApi.body,id:'editor-graph',kind:'graph',label:'Graph',surface:{capture,isCurrent,commands:c=>{
        const family=GRAPH_MODES.map(mode=>({id:'graph.family-'+mode,menu:'View',label:modePicker.querySelector('option[value="'+mode+'"]')?.textContent || mode,checked:c.mode===mode,
          run:()=>selectGraphFamily(mode)}));
        const openFolder={id:'graph.choose',menu:'File',label:'Open folder…',run:()=>openGraphFolder(context)};
        const exportGraph={id:'graph.export-visible',menu:'File',label:'Export current graph…',run:()=>{
          body.querySelector('.copal-document-map')?.dispatchEvent(new Event('openclank:export-graph'));
        }};
        if(c.mode==='memery') return [...family,exportGraph, {id:'graph.settings',menu:'View',label:'Graph settings…',run:activate(showFamilyGraphSettings)},
          {id:'graph.refresh-memory',menu:'Graph',label:'Refresh Memery',run:activate(renderGraph)}];
        if(c.mode==='code'){const wikiWorkspace=codeGraphSelection&&!codeGraphSelection.overlay?codeGraphSelection.workspaceId:'';
          const commands=codeGraphController?.menuCommands?.(JSON.parse(c.code))||[];
          return [...family,openFolder,...commands.filter(command=>command.id!==openFolder.id),
            {id:'graph.wiki-generate',menu:'Graph',label:'Generate code wiki…',disabledReason:wikiWorkspace?'':'Choose a Code Graph workspace first.',
              run:async()=>{
                const selectionCurrent = () => isCurrent(c) && codeGraphSelection?.workspaceId === wikiWorkspace;
                if (!wikiWorkspace || !selectionCurrent()) return;
                const {openWikiGenerate} = await import('./wikiGenerate.js');
                if (selectionCurrent()) openWikiGenerate({workspaceId:wikiWorkspace,copalWorkspace:state.workspace,base:state.api,isCurrent:selectionCurrent,onCaptureDocument:()=>featureFor('notes')?.captureSummaryDocumentTarget?.()||null,onInsertWiki:(handle,payload)=>featureFor('notes')?.insertWikiPages?.(handle,payload)||{outcome:'failed',message:'Document unavailable.'}});
              }}];}
        return [...family,openFolder,exportGraph,
          {id:'graph.document-import',menu:'File',label:'Import Obsidian vault…',run:activate(importVault)},
          {id:'graph.document-export',menu:'File',label:'Export Obsidian vault…',run:()=>{window.location.href=`/api/copal/export/obsidian?workspace=${encodeURIComponent(state.workspace)}`;}},
          {id:'graph.document-search',menu:'View',label:'Search documents…',run:()=>{revealGraphSidebar();const search=context.sidebar.querySelector('.copal-graph-search') || context.search;search.hidden=false;search.focus();}},
          {id:'graph.settings',menu:'View',label:'Graph settings…',run:activate(showFamilyGraphSettings)},
          {id:'graph.document-refresh',menu:'Graph',label:'Refresh documents',run:activate(()=>isDocumentGraph(getGraphView().mode) ? renderGraph() : loadDocuments())}];
      }}});
    context.graphMenu.element.hidden = true;
    return context;
  }

  // --- Per-entry Copal visibility (Appearance) ---
  // Visibility is a per-user appearance preference (not authorization): hiding a
  // launcher only removes its sidebar link. `open(view)` and open windows keep
  // working, so direct links/commands/agent actions still reach hidden features
  // and no data is touched. Driven by the same VIEWS/LABELS registry as navigation.

  function suspendGraph(graph) {
    ++graphRenderTicket;
    graph.window.body.querySelector('.copal-graph-wrap')?._copalDestroy?.();
    codeGraphController?.dispose();
    codeGraphController = null;
    graph.window.body.replaceChildren();
    graph.sidebarContent.replaceChildren();
    graph.detailContent.replaceChildren();
  }

  function suspendScope() {
    codeGraphController?.dispose();
    codeGraphController = null;
    codeGraphSelection = null;
    graphRenderTicket += 1;
    graphView = null;
    graphScopeKey = null;
  }

  function listen() {
    for (const eventName of ['openclank:auth-context-changed','workspace-change']) window.addEventListener(eventName, invalidateCodeGraphContext);
    document.addEventListener('openclank:auth-context-changed', invalidateCodeGraphContext);
    window.addEventListener('openclank:graph-settings',async()=>{if(!state.storageNamespace)await ensureAccount();if(!state.storageNamespace)return;const owner=state.accountId,epoch=state.contextEpoch;await open('graph');if(owner!==state.accountId||epoch!==state.contextEpoch)return;getViewContext('graph')?.openInspector(); if(getGraphView().mode==='code')codeGraphController?.openSettings?.();else showFamilyGraphSettings();});
  }

  return {
    getGraphView, resolveView, renderGraph, createEditorGraphMode, journalConnections, suspendGraph, suspendScope,
    listen, captureCodeActivityPreference, observeCodeActivity, openCodeGraphBinding, openStaticFunctionOverlay,
    getCodeSelection:() => codeGraphSelection,
    getCodeReceipt:() => codeGraphController?.publishedContext?.()?.receipt,
    hasCodeGraph:() => codeGraphController?.isMounted?.() && codeGraphController.isCurrent(),
  };
}
