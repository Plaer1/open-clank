import { acknowledgeVisible, achievementOwner, recordPresentation } from '../achievementProducer.js';
import { mountDocumentMap, guideColors, kindColors } from './documentMapScene.js';
import { documentNeighborhood } from './documentNeighbors.js';
import { createFacetCatalog } from './graphFacetCatalog.js';
import { mountGraphFilters } from './graphFilterControls.js';
import { deriveFacets, documentGraph, documentLinkBatches, galaxyGraph, isDocumentGraph, matchesFilters, mergeFacets, officialDocsRoot, reconcileFilters } from './graphModel.js';
import { resolveGraphSettings } from './graphSettings.js';
import { journalEvidence } from './journalEvidence.js';
import { extractDocumentReferences } from './markdownResources.js';

const graphNeighborhoods = new WeakMap();
const galaxyCaches = new WeakMap();
function scopedGalaxyGraph(view, feature) {
  const population = feature.galaxyPopulation();
  if (!galaxyCaches.has(view)) galaxyCaches.set(view, {});
  return galaxyGraph(population.tracks, population.events, {
    registryHead:population.registryHead, cache:galaxyCaches.get(view),
    showUnassigned:view.modes.galaxy.filters.showUnassigned,
  });
}

function mountGraphProjection({
  nodes, edges, onOpen, view, facets, catalog, isCurrent, documentProjection, openInspector,
  onNeighborhood, onFullGraph, neighborhoodCoverage, journalInspector,
  h, graphSourceEnvelope, persistGraphView, rerender, isScopeCurrent, workspace, request, projected, projectionCoverage,
  findDocument, openDocument, journalConnections, readEvidence, openEvidence,
}) {
  const root = h('div', { class:'copal-graph-wrap', 'data-graph-family':view.mode });
  const mode = view.mode;
  const modeState = view.modes[mode];
  // Real facet state derived from server-scoped metadata/folders/values. The
  // saved filter set is reconciled against the loaded snapshot so renamed or
  // deleted values recover instead of silently hiding the graph.
  const reconciled = reconcileFilters(modeState.filters, facets);
  if (mode === 'galaxy') reconciled.showUnassigned = modeState.filters.showUnassigned === true;
  modeState.filters = reconciled;
  const graphState = {
    searchQuery:reconciled.search,
    activeKinds:new Set(reconciled.kinds),
    activeFolders:new Set(reconciled.folders),
    activeTags:new Set(reconciled.tags),
    activeProperties:Object.fromEntries(Object.entries(reconciled.properties || {}).map(([key, values]) => [key, new Set(values)])),
    includeOfficial:reconciled.includeOfficial === true,
    selectedNodeId:modeState.selection?.nodeId || null,
  };
  const settings = (isDocumentGraph(mode) ? modeState : view).settings;
  const presentation=settings.presentation;
  const graphSettings=resolveGraphSettings(settings,presentation);
  const cameraOwner=achievementOwner(),cameraViewId=crypto.randomUUID();
  let cameraTimer=null,initialCamera=null,destroyed=false;
  const checkpointCamera=()=>{
    cameraTimer=null;
    if(!isScopeCurrent())return;
    persistGraphView(view);
    const final=modeState.networkCameras[presentation],first=initialCamera;
    initialCamera=null;
    if(!final||!first||!root.isConnected||cameraOwner!==achievementOwner())return;
    const facts=p=>({accepted:true,populatedView:nodes.length>0,viewId:cameraViewId,scale:p.scale,panX:-p.cx*p.scale,panY:-p.cy*p.scale});
    const options={accountId:cameraOwner,workspaceId:workspace};
    void recordPresentation('graph.camera.gesture',{...facts(first),start:true},options).then(()=>{
      if(isScopeCurrent()&&cameraOwner===achievementOwner())return recordPresentation('graph.camera.gesture',facts(final),options);
    }).catch(()=>{});
  };
  const MAX_MOUNTED=mode==='galaxy'?graphSettings.galaxyItems:graphSettings.documentItems;
  const MAX_EDGES=mode==='galaxy'?graphSettings.galaxyEdges:graphSettings.documentEdges;
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const persist = () => {
    modeState.filters = {
      search:graphState.searchQuery,
      kinds:[...graphState.activeKinds],
      folders:[...graphState.activeFolders],
      tags:[...graphState.activeTags],
      properties:Object.fromEntries(Object.entries(graphState.activeProperties).map(([key, values]) => [key, [...values]])),
      includeOfficial:graphState.includeOfficial,
      ...(mode === 'galaxy' ? {showUnassigned:modeState.filters.showUnassigned === true} : {}),
    };
    const selected = nodesById.get(graphState.selectedNodeId);
    if (selected) modeState.selection = { ...selected.selection, nodeId:selected.id };
    else if (!graphState.selectedNodeId) modeState.selection = null;
    persistGraphView(view);
  };
  const adjacentEdges = new Map();
  for (const edge of edges) {
    if (!adjacentEdges.has(edge.from)) adjacentEdges.set(edge.from, []);
    if (!adjacentEdges.has(edge.to)) adjacentEdges.set(edge.to, []);
    adjacentEdges.get(edge.from).push(edge);
    adjacentEdges.get(edge.to).push(edge);
  }

  // Inspector panel (B3)
  let selectedBody = null;
  const inspector = h('div', { class: 'copal-graph-inspector' });

  function updateInspector(node) {
    const focusedConnection = journalInspector.controls?.contains(document.activeElement) ? document.activeElement : null;
    if (!node || node.doc?.id !== journalInspector.docId) journalInspector.controls = null;
    inspector.querySelector('.copal-graph-evidence')?.disposeEvidence();
    inspector.textContent = '';
    if (!node) return;
    const name = h('div', { class: 'copal-graph-inspector-name', text: node.label || '' });
    const kindLabel = h('span', { class: `copal-graph-inspector-kind kind-${node.kind || 'note'}`, text: (node.kind || 'note').charAt(0).toUpperCase() + (node.kind || 'note').slice(1) });
    const meta = h('div', { class: 'copal-graph-inspector-meta' });

    // Find connected nodes
    const connected = adjacentEdges.get(node.id) || [];
    const links = h('div', { class: 'copal-graph-inspector-links' });
    for (const edge of connected.slice(0,graphSettings.connections)) {
      const otherId = edge.from === node.id ? edge.to : edge.from;
      const otherNode = nodesById.get(otherId);
      if (!otherNode) continue;
      const chip = h('button', { class: 'copal-graph-inspector-chip', text: `${edge.type === 'embed' ? '⬒ ' : edge.type === 'relation' ? '⋯ ' : '→ '}${otherNode.label || otherId}`, onclick: () => onOpen(otherNode) });
      links.append(chip);
    }

    const openBtn = h('button', { class:'copal-graph-inspector-open', text:node.kind === 'track' ? 'Edit track' : node.task ? 'Open event' : 'Open in Editor', onclick:() => onOpen(node) });

    meta.textContent = `${connected.length} connection${connected.length !== 1 ? 's' : ''}`;
    inspector.append(name, kindLabel, meta);
    if (connected.length) inspector.append(links);
    if (connected.length > graphSettings.connections) inspector.append(h('p',{text:`Showing ${graphSettings.connections} of ${connected.length} connections.`}));
    if (mode === 'galaxy' && node.task?.documentId) {
      const source = findDocument(node.task.documentId);
      if (source) {
        const targets = new Set([source.id]);
        for (const relation of source.relations || []) {
          if (relation.targetDocumentId) targets.add(relation.targetDocumentId);
        }
        for (const id of targets) {
          const target = findDocument(id);
          if (target) inspector.append(h('button', {type:'button', text:id === source.id ? 'Open event note' : `Open linked note · ${target.name}`,
            onclick:() => { if (isCurrent() && findDocument(id)) openDocument(id, 'notes'); }}));
        }
      }
    }
    if (mode !== 'guide' && isDocumentGraph(mode) && node.doc && documentProjection) {
      const doc = node.doc;
      const current = () => isCurrent() && isScopeCurrent();
      inspector.append(journalEvidence({
        h, current,
        load:() => readEvidence(doc, current),
        open:(row, valid) => openEvidence(doc, row, valid, current),
      }));

      journalInspector.focusNeighborhood = onNeighborhood;
      if (journalInspector.docId !== doc.id || journalInspector.head !== doc.head || !journalInspector.controls) {
        journalInspector.docId = doc.id;
        journalInspector.head = doc.head;
        const direction = h('select', {'aria-label':'Connection direction'},
          ...[['both','Both'],['incoming','Incoming'],['outgoing','Outgoing']].map(([value,text])=>h('option',{value,text})));
        const kinds = h('select', {'aria-label':'Connection type'},
          ...[['both','Links and embeds'],['link','Links'],['embed','Embeds']].map(([value,text])=>h('option',{value,text})));
        const depth = h('select', {'aria-label':'Connection depth'},
          h('option',{value:'1',text:'One level'}), h('option',{value:'2',text:'Two levels'}));
        const focus = h('button',{type:'button',text:'Focus connections',onclick:()=>{
          if (isCurrent()) journalInspector.focusNeighborhood?.(node.id,{direction:direction.value,depth:Number(depth.value),kinds:kinds.value==='both'?['link','embed']:[kinds.value]});
        }});
        const panels=h('div');
        const updatePanels=()=>panels.replaceChildren(...(direction.value==='both'?['incoming','outgoing']:[direction.value])
          .map(value=>journalConnections(doc,value,kinds.value,current)));
        direction.addEventListener('change',updatePanels);
        kinds.addEventListener('change',updatePanels);
        updatePanels();
        journalInspector.controls = h('div',{},direction,kinds,depth,focus,panels);
      }
      inspector.append(h('p',{text:'The canvas shows loaded pages. Browse connections across this journal below.'}),journalInspector.controls);
      if (focusedConnection?.isConnected) focusedConnection.focus({preventScroll:true});
      if (neighborhoodCoverage) inspector.append(h('p',{text:`Neighborhood limit omitted ${neighborhoodCoverage.omittedNodes} nodes and ${neighborhoodCoverage.omittedEdges} edges; ${neighborhoodCoverage.filteredEdges} loaded graph edges excluded by type.`}));
      if (onFullGraph) inspector.append(h('button',{type:'button',text:'Return to full graph',onclick:()=>{if(isCurrent())onFullGraph();}}));
      const passages = h('div');
      inspector.append(passages);
      const renderPassages = bodyText => {
        const parsed = extractDocumentReferences(bodyText || '');
        if (parsed.truncated || parsed.unresolvedDefinitions) passages.append(h('p',{text:`Link extraction is partial${parsed.truncated ? ' (source or link limit)' : ''}${parsed.unresolvedDefinitions ? `; ${parsed.unresolvedDefinitions} reference definitions unavailable` : ''}.`}));
        for (const edge of connected.slice(0,50)) {
          if (edge.from !== node.id || !edge.sourceLine) continue;
          const sourceLine = String(bodyText || '').split('\n')[edge.sourceLine - 1];
          if (sourceLine != null) passages.append(h('p',{text:`Line ${edge.sourceLine}${edge.fragment ? ` #${edge.fragment}` : ''}: ${sourceLine.trim().slice(0,160)}`}));
        }
        const notices = (documentProjection.notices || []).filter(item=>item.sourceNodeId===node.id);
        for (const item of notices.slice(0,50)) {
          const sourceLine = item.sourceLine ? String(bodyText || '').split('\n')[item.sourceLine-1] : null;
          passages.append(h('p',{text:`${item.kind}: ${item.reason}${item.locator ? ' · '+item.locator : ''}${item.fragment ? ' #'+item.fragment : ''}${sourceLine != null ? ` · line ${item.sourceLine}: ${sourceLine.trim().slice(0,160)}` : ''}`}));
        }
        if (notices.length>50) passages.append(h('p',{text:`${notices.length-50} more notices not shown.`}));
      };
      if (projected && typeof doc.text !== 'string') {
        const identity = JSON.stringify([doc.id,doc.head]);
        if (selectedBody?.identity !== identity) {
          const path = '/documents/' + encodeURIComponent(doc.id) + '?expected_head=' + encodeURIComponent(doc.head);
          selectedBody = {identity, result:request(path, {}, workspace)};
        }
        selectedBody.result.then(row => {
          if (isCurrent() && !destroyed && passages.isConnected && row.id === doc.id && row.head === doc.head) renderPassages(row.text || '');
        }).catch(() => {
          if (selectedBody?.identity === identity) selectedBody = null;
          if (isCurrent() && !destroyed && passages.isConnected) passages.textContent = 'Source passage unavailable. Reopen the page to check its current revision.';
        });
      } else renderPassages(doc.text || '');
      if (documentProjection.coverage?.omittedNotices || documentProjection.coverage?.omittedEdges) inspector.append(h('p',{text:`Loaded graph limits omitted ${documentProjection.coverage.omittedNotices || 0} notices and ${documentProjection.coverage.omittedEdges || 0} connection occurrences.`}));
    }
    inspector.append(openBtn);
  }

  function clearInspector() { journalInspector.controls = null; inspector.querySelector('.copal-graph-evidence')?.disposeEvidence(); inspector.textContent = ''; }

  const viewport = h('div',{class:'copal-document-map code-map-viewport'});
  const controls = h('div',{class:'copal-graph-controls'});
  const selectItem = node => {
    graphState.selectedNodeId = node?.id ?? null;
    if (mode !== 'guide' && node?.doc) view.source = graphSourceEnvelope(node.doc);
    if (itemBrowser.open) renderItemPage(true);
    if (node) { updateInspector(node); openInspector?.(); } else clearInspector();
    persist();
  };
  const scene = mountDocumentMap(viewport,{
    nodes,settings:graphSettings,presentation, controls,
    select:selectItem, open:onOpen, family:mode,viewState:modeState,
    savedCamera:modeState.networkCameras?.[presentation],
    onCamera:(before,after)=>{
      if(destroyed||!isCurrent())return;
      modeState.networkCameras ||= {};
      if(after){initialCamera ||= before;modeState.networkCameras[presentation]=after;}
      else {initialCamera=null;delete modeState.networkCameras[presentation];}
      clearTimeout(cameraTimer);cameraTimer=setTimeout(checkpointCamera,220);
    },
    canvasLabel:mode==='guide'?'Open Clank guide':mode==='galaxy'?'Galaxy graph':mode==='wiki'?'Wiki graph':'Journal graph',
    journalName:mode==='guide'?'Open Clank guide':mode==='galaxy'?'Galaxy':mode==='wiki'?'Wiki':'Journal',
    onPresentation:value=>{
      settings.presentation=value;
      settings.presentationPreference='explicit';
      persistGraphView(view);
      rerender();
    },
  });

  const presentKinds = new Set(nodes.map((n) => n.kind || 'note'));
  const presentEdgeTypes = new Set(edges.map((e) => e.type || 'link'));
  const legendItems = [];
  const kindOrder = ['note', 'event', 'wiki', 'base', 'track'];
  const kindLabels = { note:'Documents', event:'Events', wiki:'Wiki', base:'Bases', track:'Tracks' };
  if (mode === 'guide') {
    for (const [text,color] of Object.entries(guideColors)) {
      legendItems.push(h('span',{class:'copal-graph-legend-item'},h('span',{style:'color:'+color,text:'●'}),h('span',{text})));
    }
  } else for (const kind of kindOrder) {
    if (!presentKinds.has(kind)) continue;
    legendItems.push(h('span',{class:'copal-graph-legend-item'}, h('span',{style:'color:'+(kindColors[kind] || 'currentColor'),text:'●'}),h('span',{text:kindLabels[kind]})));
  }
  const edgeOrder = [...presentEdgeTypes];
  const edgeLabels = { link:'Links', embed:'Embeds', relation:'Relations', primary:'Primary track', shared:'Shared track' };
  for (const type of edgeOrder) {
    if (!presentEdgeTypes.has(type)) continue;
    legendItems.push(h('span', { class:'copal-graph-legend-item' }, h('span', { text:'→', class:`copal-graph-edge edge-${type}` }), h('span', { text:edgeLabels[type] || type })));
  }
  const legend = h('div', { class: 'copal-graph-legend' }, ...legendItems);
  controls.append(h('details', { class:'copal-graph-legend-disclosure' }, h('summary', { text:'Legend' }), legend));
  // Discovery and predicate edits are independent: opening/searching a picker
  // never filters the graph. Catalog refinement updates this same toolbar.
  const toolbar = h('div', { class:'copal-graph-toolbar' });
  let pendingAchievementFacet = null, previousResultCount = null;
  facets ||= { kinds:[...presentKinds].map(value => ({ value })), folders:[], tags:[], properties:{}, incomplete:true };
  const filterControls = mountGraphFilters({ element:toolbar, graphState, facets, mode, catalog,
    isCurrent:() => !destroyed && isCurrent(),
    onChange:detail => { pendingAchievementFacet = detail || null; rebuildGraph(); } });
  const info = h('div', { class: 'copal-graph-info', role: 'status', 'aria-live': 'polite' }, h('span', { text: `Graph showing ${nodes.length} nodes and ${edges.length} edges` }));

  // The canvas budget limits painting. The item picker can reach every
  // matching record using native keyboard navigation and bounded DOM pages.
  const pageSize = 50;
  let matchingIds = [], itemPage = 0;
  const itemPicker = h('select', {'aria-label':'Graph item', onchange:() => {
    if (!isCurrent() || !itemPicker.value) return;
    const node=nodesById.get(itemPicker.value);
    if (!node) return;
    graphState.selectedNodeId=node.id;
    rebuildGraph();
    selectItem(node);
    scene.focus(node);
  }});
  const previousItems = h('button',{type:'button',class:'copal-btn',text:'Previous items',onclick:()=>{ itemPage--; renderItemPage(false); }});
  const nextItems = h('button',{type:'button',class:'copal-btn',text:'Next items',onclick:()=>{ itemPage++; renderItemPage(false); }});
  const itemRange = h('span',{'aria-live':'polite'});
  const itemBrowser = h('details', {class:'copal-graph-legend-disclosure'},
    h('summary',{text:'Browse items'}),itemPicker,previousItems,nextItems,itemRange);
  controls.append(itemBrowser);
  itemBrowser.addEventListener('toggle',()=>{ if (itemBrowser.open) renderItemPage(true); });
  function renderItemPage(followSelection) {
    const selectedIndex = followSelection ? matchingIds.indexOf(graphState.selectedNodeId) : -1;
    if (selectedIndex >= 0) itemPage = Math.floor(selectedIndex/pageSize);
    itemPage = Math.max(0,Math.min(itemPage,Math.ceil(matchingIds.length/pageSize)-1));
    const start = itemPage*pageSize, page = matchingIds.slice(start,start+pageSize);
    itemPicker.replaceChildren(h('option',{value:'',text:'Choose an item'}),
      ...page.map(id=>h('option',{value:id,text:nodesById.get(id).label || id})));
    if (page.includes(graphState.selectedNodeId)) itemPicker.value=graphState.selectedNodeId;
    previousItems.disabled = !itemPage;
    nextItems.disabled = start+page.length >= matchingIds.length;
    itemPicker.disabled = !page.length;
    itemRange.textContent = page.length ? `${start+1}–${start+page.length} of ${matchingIds.length}` : 'No matching items';
  }

  // Rebuild on filter/search change. Facet filters are AND-ed across
  // dimensions and OR-ed within one dimension, matching the model predicate.
  let bodySearch = {query:'', matches:new Map()}, searchTimer;
  function rebuildGraph() {
    const activeFilters = {
      search:graphState.searchQuery,
      kinds:[...graphState.activeKinds],
      folders:[...graphState.activeFolders],
      tags:[...graphState.activeTags],
      properties:Object.fromEntries(Object.entries(graphState.activeProperties).map(([key, values]) => [key, [...values]])),
      includeOfficial:graphState.includeOfficial,
    };
    const needle = activeFilters.search.trim();
    if (projected && bodySearch.query !== needle) {
      clearTimeout(searchTimer);
      const search = bodySearch = {query:needle, matches:new Map(), pending:!!needle};
      if (needle) searchTimer = setTimeout(async () => {
        try {
          const result = await request('/graph/documents?' + new URLSearchParams({source:mode,query:needle}), {}, workspace);
          if (bodySearch !== search || destroyed || !isCurrent()) return;
          search.matches = new Map(result.matches);
        } catch { search.failed = true; }
        if (bodySearch !== search || destroyed || !isCurrent()) return;
        search.pending = false;
        rebuildGraph();
      }, 200);
    }
    const otherFilters = {...activeFilters, search:''};
    const visibleIds = new Set();
    for (const node of nodes) {
      const doc = node.doc;
      if (doc) {
        // Documents are filtered through the real facet predicate so folder,
        // tag and property values govern visibility, not just node kind.
        if (!matchesFilters(doc, bodySearch.matches.get(doc.id) === doc.head ? otherFilters : activeFilters, facets)) continue;
      } else if (!graphState.activeKinds.has(node.kind || 'note')) {
        continue;
      }
      if (!doc && activeFilters.search.trim() && !String(node.label || '').toLowerCase().includes(activeFilters.search.trim().toLowerCase())) continue;
      visibleIds.add(node.id);
    }
    if (nodesById.has(graphState.selectedNodeId) && !visibleIds.has(graphState.selectedNodeId)) graphState.selectedNodeId = null;
    matchingIds = [...visibleIds];
    if (itemBrowser.open) renderItemPage(true);
    const mounted = new Set(matchingIds.slice(0,MAX_MOUNTED));
    if (graphState.selectedNodeId && !mounted.has(graphState.selectedNodeId)) {
      mounted.delete(matchingIds[MAX_MOUNTED-1]);
      mounted.add(graphState.selectedNodeId);
    }
    const visibleEdges = edges.filter(edge=>visibleIds.has(edge.from) && visibleIds.has(edge.to));
    const counts=new Map(), links=[];
    for (const edge of visibleEdges) {
      if (links.length>=MAX_EDGES) break;
      if (!mounted.has(edge.from) || !mounted.has(edge.to)) continue;
      if ((counts.get(edge.from)||0)>=graphSettings.documentConnections ||
          (counts.get(edge.to)||0)>=graphSettings.documentConnections) continue;
      links.push(edge);
      for (const id of new Set([edge.from,edge.to])) counts.set(id,(counts.get(id)||0)+1);
    }
    scene.update([...mounted].map(id=>nodesById.get(id)),links,graphState.selectedNodeId);
    info.textContent=visibleIds.size ? `Graph showing ${mounted.size} of ${visibleIds.size} matching items and ${links.length} of ${visibleEdges.length} matching edges. Browse or search all matches.` : 'No graph results. Reset filters or search again.';
    if (facets?.incomplete) info.textContent+=` · Facets partial${facets.status ? ' ('+facets.status+')' : ''}`;
    if (pendingAchievementFacet && previousResultCount != null && previousResultCount !== visibleIds.size
        && facets?.generation && facets.generation !== 'local') {
      acknowledgeVisible(root, 'graph.filter.applied', { ...pendingAchievementFacet, facetFromScopedGeneration:true,
        resultCountBefore:previousResultCount, resultCountAfter:visibleIds.size }, { accountId:cameraOwner, workspaceId:workspace });
    }
    if (bodySearch.pending) info.append(' Searching page text…');
    if (bodySearch.failed) info.append(' Page text search unavailable.');
    if (projectionCoverage?.complete === false) info.append(' Graph coverage incomplete.');
    pendingAchievementFacet = null;
    previousResultCount = visibleIds.size;
    updateInspector(graphState.selectedNodeId ? nodesById.get(graphState.selectedNodeId) : null);
    persist();
  }

  root.append(toolbar, controls, viewport, inspector, info);
  root._updateGraphFacets = next => {
    if (destroyed || !isCurrent()) return;
    // Keep picker references and text/caret intact while canonical knowledge
    // changes. Only complete canonical catalogs may prune unavailable values.
    const updated = reconcileFilters({ search:graphState.searchQuery, kinds:[...graphState.activeKinds],
      folders:[...graphState.activeFolders], tags:[...graphState.activeTags],
      properties:Object.fromEntries(Object.entries(graphState.activeProperties).map(([key, values]) => [key,[...values]])),
      includeOfficial:graphState.includeOfficial }, next);
    for (const [field, values] of [['activeKinds',updated.kinds],['activeFolders',updated.folders],['activeTags',updated.tags]]) {
      graphState[field].clear(); for (const value of values) graphState[field].add(value);
    }
    for (const [key, values] of Object.entries(graphState.activeProperties)) {
      values.clear(); for (const value of Object.hasOwn(updated.properties, key) ? updated.properties[key] : []) values.add(value);
    }
    facets = next; filterControls.updateFacets(next); rebuildGraph();
  };
  rebuildGraph();
  root._copalDestroy = (retainedCatalog = null) => {
    if (destroyed) return;
    destroyed=true; clearTimeout(searchTimer);
    if(cameraTimer){clearTimeout(cameraTimer);checkpointCamera();}
    root._copalDisposed=true;
    inspector.querySelector('.copal-graph-evidence')?.disposeEvidence();
    scene.dispose();
    filterControls.dispose();
    if (catalog !== retainedCatalog) catalog?.dispose();
  };
  return root;
}

// Each mounted graph owns its discovery requests and cache. Account/workspace
// transitions, closing and mode changes invalidate both canonical and picker work.
function makeGraphFacetCatalog(mode, docs, getScope, request) {
  return createFacetCatalog({
    getScope,
    getDocuments:() => docs,
    request:(parameters, scope) => request(`/graph/facets?${new URLSearchParams({...parameters, source:mode})}`, {}, scope.workspace),
  });
}

export function renderSourceGraph({
  body, sidebar, detailContent, openInspector, view, docs, scope, planning, verifiedSources, projectionCoverage, h, findByName, findDocument, visibleDocs, request, getFacetScope,
  isCurrent, isScopeCurrent, persistGraphView, rerender, setMountedGraph, setStatus,
  openDocument, graphSourceEnvelope, journalConnections, readEvidence, openEvidence,
}) {
  const modeId = view.mode;
  const verified = new Map();
  for (const {id, head, targets} of verifiedSources || []) {
    for (const [locator, result] of targets) verified.set(JSON.stringify([id, head, locator]), result);
  }
  let projection = view.mode === 'galaxy' ? scopedGalaxyGraph(view, planning.feature) : documentGraph(docs, findByName, verified);
  const facetCatalog = modeId !== 'guide' && isDocumentGraph(view.mode) ? makeGraphFacetCatalog(modeId, docs, getFacetScope, request) : null;
  const focusedId = body.contains(document.activeElement) ? document.activeElement?.getAttribute('data-graph-id') : null;
  const openNode = (node, trigger) => {
    if (!isScopeCurrent()) return;
    if (node.task) return planning.feature.openEventEditor(node.task.id, trigger, isScopeCurrent);
    if (node.track) return planning.feature.openTrackEditor(node.track.id, trigger, isScopeCurrent);
    if (node.doc) openDocument(node.doc.id, modeId === 'wiki' ? 'wiki' : 'notes');
  };
  const scopeState = view.modes[modeId];
  let mountedGraph = null;
  let neighborhood = graphNeighborhoods.get(scopeState) || null, currentFacets = null;
  const changeNeighborhood = value => {
    neighborhood=value;
    if (value) graphNeighborhoods.set(scopeState,value);
    else graphNeighborhoods.delete(scopeState);
  };
  const journalInspector = {}; // One selection inside this render's account, workspace and projection generation.
  const mount = (facets) => {
    if (!isCurrent()) return;
    currentFacets = facets;
    const focusedConnection = journalInspector.controls?.contains(document.activeElement) ? document.activeElement : null;
    const activeId = body.contains(document.activeElement) ? document.activeElement?.getAttribute('data-graph-id') : null;
    const shown = isDocumentGraph(view.mode) && neighborhood
      ? documentNeighborhood(projection, neighborhood.id, neighborhood.options) : projection;
    const focus = (id, options) => { if (!isCurrent()) return; changeNeighborhood({id,options}); mount(facets); };
    const clear = neighborhood ? () => { if (!isCurrent()) return; changeNeighborhood(null); mount(facets); } : null;
    // Link resolution and neighborhood changes replace the scene inside the
    // same graph. Its filter catalog belongs to the whole workspace view.
    body.querySelector('.copal-graph-wrap')?._copalDestroy?.(facetCatalog);
    mountedGraph = null;
    const graph = mountGraphProjection({
      nodes:shown.nodes, edges:shown.edges, onOpen:openNode, openInspector, view, facets, catalog:facetCatalog, isCurrent,
      documentProjection:isDocumentGraph(modeId) ? projection : null, onNeighborhood:focus, onFullGraph:clear,
      neighborhoodCoverage:neighborhood ? shown.coverage : null, journalInspector, request, projected:Array.isArray(verifiedSources), projectionCoverage,
      h, graphSourceEnvelope, persistGraphView, rerender, isScopeCurrent, workspace:scope.workspace,
      findDocument, openDocument, journalConnections, readEvidence, openEvidence,
    });
    sidebar.replaceChildren();
    if (neighborhood) sidebar.append(h('button',{class:'copal-btn',type:'button',text:'Return to full graph',onclick:()=>{if(isCurrent()){changeNeighborhood(null);mount(facets);}}}));
    if (detailContent) {
      const results = graph.querySelectorAll('.copal-graph-legend-disclosure');
      const picker = results[1];
      sidebar.append(graph.querySelector('.copal-graph-search'),picker);
      picker.open = true;
      picker.querySelector('select').size = 8;
      detailContent.replaceChildren(graph.querySelector('.copal-graph-inspector'),
        graph.querySelector('.copal-graph-toolbar'),results[0]);
    }
    body.replaceChildren(graph);
    mountedGraph = graph;
    setMountedGraph(graph);
    if (modeId !== 'guide' && isDocumentGraph(view.mode)) acknowledgeVisible(graph, 'graph.mode.presented', { mode:'linked', nodeCount:projection.nodes.length }, { accountId:scope.accountId, workspaceId:scope.workspace });
    if (focusedConnection?.isConnected) focusedConnection.focus({preventScroll:true});
    else if (activeId || focusedId) graph.querySelector(`[data-graph-id="${CSS.escape(activeId || focusedId)}"]`)?.focus({ preventScroll:true });
  };
  // Mount immediately with locally derived facets, then refine with the lazy
  // server snapshot so the graph stays responsive while values stream in.
  // Both sources describe the same corpus. Server counts are authoritative;
  // incomplete catalogs retain local vocabulary with unknown counts.
  // Galaxy's facet vocabulary comes from tracks/events, not document metadata,
  // so its kinds are never reconciled against document-derived facets.
  if (view.mode === 'galaxy') {
    const galaxyFacets = {
      generation:'local',
      officialRoot:null,
      totalDocuments:projection.nodes.length,
      kinds:[...new Set(projection.nodes.map((node) => node.kind || 'note'))].map((value) => ({ value, count:projection.nodes.filter((node) => (node.kind || 'note') === value).length })),
      folders:[],
      tags:[],
      properties:{},
    };
    mount(galaxyFacets);
    const toggle = h('input', {type:'checkbox'});
    toggle.checked = view.modes.galaxy.filters.showUnassigned;
    toggle.addEventListener('change', () => {
      if (!isCurrent()) return;
      view.modes.galaxy.filters.showUnassigned = toggle.checked;
      persistGraphView(view);
      rerender();
    });
    const {eligible, unassigned, unavailable, omitted} = projection.coverage;
    if (!planning.error && !planning.data.migrationRequired) setStatus( `${eligible} events in Timeline scope`);
    const {rangeStart, rangeEnd} = planning.feature.timelineState;
    const range = rangeStart && rangeEnd ? `${rangeStart.toLocaleDateString()} – ${rangeEnd.toLocaleDateString()}` : 'All dates';
    sidebar.append(h('label', {}, toggle, ' Include events without a loaded track'),
      h('p', {text:`${range} · ${unassigned} unassigned · ${unavailable} with unavailable tracks · ${omitted} omitted`}));

    return;
  }
  const localFacets = { ...deriveFacets(docs, { generation:'local', officialRoot:officialDocsRoot(docs) }), incomplete:modeId !== 'guide', status:modeId === 'guide' ? 'ready' : 'loading' };
  mount(localFacets);
  if (modeId === 'guide') return;
  if (isDocumentGraph(view.mode) && !Array.isArray(verifiedSources)) {
    void (async () => {
      const verified = new Map();
      const diskCache = resolveGraphSettings(scopeState.settings, scopeState.settings.presentation).journalDiskCache;
      let generation;
      for (const sources of documentLinkBatches(docs)) {
        if (!isCurrent()) return;
        const result = await request('/documents/link-resolutions', {
          method:'POST', readOnly:true, body:JSON.stringify({sources,diskCache}),
        }, scope.workspace);
        if (!isCurrent() || !result?.coverage?.complete || result?.sources?.length !== sources.length) return;
        if (generation !== undefined && generation !== result.coverage.generation) return;
        generation = result.coverage.generation;
        for (const [i, source] of sources.entries()) {
          const received = result.sources[i];
          if (received?.id !== source.id || received.head !== source.head ||
              !Array.isArray(received.targets) || received.targets.length !== source.targets.length) return;
          source.targets.forEach((target, index) => verified.set(JSON.stringify([source.id, source.head, target]), received.targets[index]));
        }
      }
      if (!isCurrent() || !verified.size) return;
      const current = new Map(visibleDocs(undefined, '').map(doc => [String(doc.id), String(doc.head)]));
      if (docs.some(doc => current.get(String(doc.id)) !== String(doc.head))) return;
      projection = documentGraph(docs, findByName, verified);
      mount(currentFacets || localFacets);
    })().catch(() => {}); // Local unresolved notices remain visible during an outage.
  }
  void (async () => {
    // An early picker can establish a newer generation while the canonical
    // walk is in flight. Retry only this still-live mount; never leave its
    // original "loading" label behind after a superseded response.
    for (let attempt = 0; attempt < 3 && isCurrent(); attempt += 1) {
      const snapshot = await facetCatalog.canonical({ isCurrent });
      if (!isCurrent()) return;
      if (snapshot) {
        currentFacets = mergeFacets(localFacets, snapshot, { sameCorpus:true });
        mountedGraph._updateGraphFacets(currentFacets);
        return;
      }
    }
    if (isCurrent()) mountedGraph._updateGraphFacets({ ...localFacets, status:'catalog changed; reopen Graph to refresh' });
  })().catch(() => {
    if (isCurrent()) mountedGraph._updateGraphFacets({ ...localFacets, status:'unavailable; loaded documents only' });
  });
}
