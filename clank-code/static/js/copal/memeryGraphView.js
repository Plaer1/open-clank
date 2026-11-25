import { mountDocumentMap } from './documentMapScene.js';
import { resolveGraphSettings } from './graphSettings.js';
import { mountEditorMemoryGraph } from '../memory.js?v=20260722memoryloading1';

export function mountMemeryGraphView(root, preferences, onPresentation, viewState) {
  const settings = resolveGraphSettings(preferences, preferences.presentation);
  const controls = document.createElement('div');
  controls.className = 'copal-graph-controls';
  const status = document.createElement('span');
  status.setAttribute('role','status');
  controls.append(status);
  const viewport = document.createElement('div');
  viewport.className = 'copal-document-map code-map-viewport';
  const evidence = document.createElement('details');
  const heading = document.createElement('summary');
  heading.textContent = 'Claims & support';
  const content = document.createElement('div');
  evidence.append(heading,content);
  root.append(controls,viewport,evidence);
  let binding;
  const scene = mountDocumentMap(viewport, {
    nodes:[], settings, presentation:preferences.presentation, controls, viewState,
    family:'memery', canvasLabel:'Memery graph', journalName:'Memery', onPresentation,
    select(node) { binding?.select(node?.id ?? null); },
    open(node) { binding?.expand(node.id); },
  });
  try {
    binding = mountEditorMemoryGraph(content, (nodes,edges,selected,state) => {
      const visible = nodes.slice(0,settings.documentItems).map(node => ({
        id:node.id, label:node.label || node.name || node.id, kind:node.kind || 'memory',
      }));
      const ids = new Set(visible.map(node => node.id));
      const counts = new Map();
      const links = [];
      for (const edge of edges) {
        if (links.length >= settings.documentEdges) break;
        if (!ids.has(edge.src_id) || !ids.has(edge.dst_id)) continue;
        if ((counts.get(edge.src_id) || 0) >= settings.documentConnections || (counts.get(edge.dst_id) || 0) >= settings.documentConnections) continue;
        for (const id of new Set([edge.src_id,edge.dst_id])) counts.set(id,(counts.get(id) || 0)+1);
        links.push({from:edge.src_id,to:edge.dst_id,type:edge.tag || 'related'});
      }
      status.textContent = state === 'ready' ? (visible.length ? `${visible.length} ${visible.length === 1 ? 'item' : 'items'} · ${links.length} ${links.length === 1 ? 'connection' : 'connections'}` : 'No saved memories here yet')
        : state === 'loading' ? 'Loading Memery…' : 'Memery graph unavailable';
      scene.update(visible,links,selected);
    });
  } catch (error) { scene.dispose(); throw error; }
  return {dispose() { binding.dispose(); scene.dispose(); }};
}
