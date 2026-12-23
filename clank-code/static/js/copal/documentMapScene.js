// Visual projection of the already-filtered journal. Document identity, links and
// all editing/navigation actions stay with Copal, independently of code indexing.
import { mountSourceGraphExport } from './graphExportMenu.js';
import { mountGraphItemTable } from './graphItemTable.js';
import { registerAdapter } from '../custom-context-menu.js';
import { createCodeMapScene, mountGraphRendererControl } from './codeMapScene.js';
import { codeMapThemePalette } from './codeMapWorkbench.js';

const colors=['#62C7E8','#A8DE53','#F6BE48','#FF776E','#ED6AB0','#B7A7E8'];
export const guideColors={Overview:colors[0],Editor:colors[1],Chat:colors[2],Timeline:colors[3],Settings:colors[4],Tools:colors[5]};
export const kindColors={event:colors[3],track:colors[5],base:colors[1]};
function groupColor(group) {
  let key=0;
  for (const ch of group) key=(key*31+ch.charCodeAt(0))>>>0;
  return colors[key%colors.length];
}
const surfaces=new WeakMap();

export function mountDocumentMap(viewport, {nodes, settings, presentation, select, open, journalName, family='journal', controls, onPresentation, canvasLabel='Journal graph', savedCamera, onCamera, viewState}) {
  // Resource keys and folder paths can exceed the physics worker's ID limit.
  const ids = new Map(nodes.map((node,index)=>[node.id,'d'+index]));
  const documents = new Map(nodes.map(node=>[ids.get(node.id),node]));
  const scope = family+':'+crypto.randomUUID();
  const paths = new Map();
  let surface=viewState && surfaces.get(viewState);
  if(!surface){
    surface={table:false,tableState:{},pins:new Map()};
    if(viewState)surfaces.set(viewState,surface);
  }
  const pins=surface.pins;
  const visiblePins=()=>Array.from(pins,([id,p])=>({...p,id:ids.get(id)})).filter(p=>p.id);
let exportsMenu, pinButton, updateRenderer;
const allowWasm=family==='guide'||family==='journal'||family==='wiki';
  const updatePin = () => {if(pinButton){pinButton.disabled=!ids.has(selectedId);pinButton.textContent=pins.has(selectedId)?'Unpin item':'Pin item';}};
  let rows = [], connections = [], selectedId = null, table = null;
  const selectItem = item => {
    selectedId = item?.id ?? null;
    scene.select(ids.get(selectedId) ?? null);
    updatePin();
    select(item);
    table?.update(rows,connections,selectedId);
  };
  const scene = createCodeMapScene({
id:scope, mount:viewport, canvasLabel, zoomFamily:'documents', onCameraGesture:onCamera, allowWasm,
    onSelect:hit=>selectItem(documents.get(hit?.id) || null),
onChange:snapshot=>{
  updateRenderer?.(snapshot.renderer);
  if(savedCamera && snapshot.status==='ready' && snapshot.drawn.nodes){scene.restoreCamera(savedCamera);savedCamera=null;}
},
  });
  scene.setSettings(settings,presentation);
  const theme = () => scene.setPalette(codeMapThemePalette(getComputedStyle(viewport)));
  const themeObserver = new MutationObserver(theme);
  themeObserver.observe(document.body,{attributes:true,attributeFilter:['class','data-theme']});
  queueMicrotask(theme);
  viewport.addEventListener('dblclick',event=>{
    const node = documents.get(scene.pickClient(event)?.id);
    if (node) open(node);
  });
  const tableHost = document.createElement('div');
  tableHost.className='document-graph-table';
  tableHost.hidden=true;
  viewport.append(tableHost);
  let toolbar;
  if (controls) {
    toolbar=document.createElement('div');
    toolbar.className='copal-graph-controls document-graph-tools';
    controls.prepend(toolbar);
    const button=(text,fn)=>{
      const el=document.createElement('button');
      el.type='button';el.className='copal-graph-ctrl';el.textContent=text;
      el.addEventListener('click',fn);toolbar.append(el);
      return el;
    };
    const showTable = yes => {
      surface.table=yes;
      tableHost.hidden=!yes;
      graphButton.setAttribute('aria-pressed',String(!yes));
      tableButton.setAttribute('aria-pressed',String(yes));
      scene.canvas.hidden=yes;
      if (yes) {
        scene.suspend();
        table ||= mountGraphItemTable({mount:tableHost,select:selectItem,open,state:surface.tableState});
        table.update(rows,connections,selectedId);
      } else scene.resume();
    };
    const graphButton=button('Graph',()=>showTable(false));
    const tableButton=button('Table',()=>showTable(true));
    graphButton.setAttribute('aria-pressed','true');
    tableButton.setAttribute('aria-pressed','false');
    if(surface.table)showTable(true);
    const layout=document.createElement('select');
    layout.setAttribute('aria-label','Graph presentation');
    for (const name of ['Gravity','Web','Map']) layout.add(new Option(name,name.toLowerCase()));
    layout.value=presentation;
    layout.addEventListener('change',()=>onPresentation(layout.value));
    const label=document.createElement('label');label.append('Layout ',layout);toolbar.append(label);
    button('Zoom in',()=>scene.zoom(1.25));
    button('Zoom out',()=>scene.zoom(.8));
    button('Fit',()=>{scene.fit();onCamera?.(null,null);}).setAttribute('aria-label','Fit graph to view');
    const options=document.createElement('details'),summary=document.createElement('summary');
    summary.textContent='View options';options.append(summary);toolbar.append(options);
    if(allowWasm)updateRenderer=mountGraphRendererControl(options,scene,toolbar);
    pinButton=button('Pin item',()=>{
      if(pins.has(selectedId)) pins.delete(selectedId);
      else {
        const point=scene.positions().find(p=>p.id===ids.get(selectedId));
        if(point)pins.set(selectedId,point);
      }
      scene.setPins(visiblePins());updatePin();
    });
    options.append(pinButton);updatePin();
    let paused=false;
    const pause=button('Pause layout',()=>{
      paused=!paused;scene.setLayoutPaused(paused);
      pause.textContent=paused?'Resume layout':'Pause layout';
    });
    button('Center selection',()=>scene.revealSelected());
    button('Reset layout',()=>scene.relayout());
    button('Export',()=>{options.open=true;exportsMenu.show();});
    exportsMenu=mountSourceGraphExport(options,()=>({
      family,presentation,nodes:rows,edges:connections,
      positions:(scene.settledPositions()||[]).flatMap(p=>documents.has(p.id)?[{...p,id:documents.get(p.id).id}]:[]),
    }));
    viewport.addEventListener('openclank:export-graph',()=>{
      options.open=true;exportsMenu.show();
    });
  }
  const releaseMenu=registerAdapter(viewport,{
    editingCommands:false,
    capture:(target,event)=>({node:event && documents.get(scene.pickClient(event)?.id)}),
    isCurrent:request=>viewport.isConnected && tableHost.hidden && rows.includes(request.adapterContext?.node),
    commands:request=>request.adapterContext?.node ? [{id:'open-graph-node',label:'Open'}] : [],
    execute:(id,request)=>{if(id==='open-graph-node')open(request.adapterContext.node);},
  });
  let lastProjection = '', previousItems=new Set();
  return {
    update(visible,links,selected) {
      for(const node of visible){
        if(!ids.has(node.id))ids.set(node.id,'d'+ids.size);
        documents.set(ids.get(node.id),node);
      }
      rows=visible;connections=links;selectedId=selected;updatePin();
      if (!tableHost.hidden) table?.update(rows,connections,selectedId);
      const geometry = new Map(), edges = [];
      const visibleIds = new Set(visible.map(n=>n.id));
      const primaryTracks = new Map(links.filter(e=>e.type==='primary').map(e=>[e.to,e.from]));
      const parents = new Set(visible.map(n=>n.parentId));

      const grouped = settings.grouping !== 'free' || presentation === 'map';
      const group = (id,label,parent,kind) => {
        if (!geometry.has(id)) geometry.set(id,{id,label,parent,kind});
        return id;
      };
      for (const node of visible) {
        const id = ids.get(node.id), parts = String(node.label).split('/').filter(Boolean);
        const topic = family==='guide' && node.doc?.tags?.[0];
        const label = (family==='guide'||family==='journal'||family==='wiki') ? parts.pop() || node.label : String(node.label);
        if (topic) parts.splice(0,parts.length,topic);
        if (family!=='guide'&&family!=='journal'&&family!=='wiki') {
          const parentId=node.parentId ?? primaryTracks.get(node.id);
          const parent=visibleIds.has(parentId) ? ids.get(parentId) : null;
          const kind=node.kind==='track' || parents.has(node.id) ? 'folder' : 'file';
          geometry.set(id,{id,label,parent,kind,color:kindColors[node.kind]});
          continue;
        }
        let parent = grouped ? group('root',journalName,null,'repository') : null;
        if (grouped && (settings.grouping === 'folders' || presentation === 'map')) {
          let path = '';
          for (const part of parts.slice(0,settings.groupDepth)) {
            path += '/'+part;
            if (!paths.has(path)) paths.set(path,'f'+paths.size);
            parent = group(paths.get(path),part,parent,'folder');
          }
        }
        geometry.set(id,{id,label,kind:'file',parent,color:guideColors[topic] || kindColors[node.kind] || groupColor(parts[0] || label[0] || '')});
      }
      for (const node of geometry.values()) if (node.parent && (family==='guide'||family==='journal'||family==='wiki')) {
        edges.push({from:node.parent,to:node.id,relation:'containment',state:'structure'});
      }
      for (const link of links) edges.push({from:ids.get(link.from),to:ids.get(link.to),relation:link.type==='contains' || link.type==='primary' ? 'containment' : link.type,state:'exact'});
      const signature = JSON.stringify([[...geometry.values()],edges]);
      if (signature !== lastProjection) {
        const discovered=previousItems.size ? visible.filter(n=>!previousItems.has(n.id)).map(n=>ids.get(n.id)) : [];
        scene.updateGeometry(scope,geometry,edges,{pinned:visiblePins(),discovered});
        previousItems=visibleIds;
        lastProjection = signature;
      }
      scene.select(ids.get(selected) ?? null);
    },
    focus(node) {
      scene.select(ids.get(node.id));
      scene.revealSelected();
    },
    fit:()=>scene.fit(), zoom:factor=>scene.zoom(factor),
    suspend:()=>scene.suspend(), resume:()=>scene.resume(),
    dispose(){exportsMenu?.dispose();releaseMenu();table?.dispose();tableHost.remove();toolbar?.remove();themeObserver.disconnect();scene.dispose();},
  };
}
