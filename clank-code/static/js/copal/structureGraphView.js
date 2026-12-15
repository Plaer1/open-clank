import { acknowledgeVisible } from '../achievementProducer.js';
import { mountDocumentMap } from './documentMapScene.js';
import { changeHeadingLevel, deleteHeadingSection, moveHeadingSection, renameHeading, reparentHeadingSection, structureEntries, structureTree } from './graphModel.js';
import { resolveGraphSettings } from './graphSettings.js';
import { cloneEnvelope, sameResourceKey } from './resourceModel.js';
import { structureProjection } from './structureMap.js';

export function createStructureGraphView({
  h, getContext, getGraphView, mindModeState, getScope, getVisibleDocuments, findDocument,
  graphSourceEnvelope, draftSnapshot, applyTransaction, refreshDocuments, openEditor,
  openDocument, selectDocument, setStatus, persistGraphView, renderGraph,
}) {
  function sourceText(doc) {
    return String(draftSnapshot(doc.id)?.envelope?.text ?? doc.text ?? '');
  }

  function mindOutlineEntries(text) {
    // Document structure covers headings and nested bullets. Heading mutations
    // still target heading lines; bullets are navigable structure nodes.
    return structureEntries(text);
  }

  function buildMindTree(entries) {
    return structureTree(entries);
  }

  function mindDragPayload(doc, node, entries) {
    const snapshot = draftSnapshot(doc.id);
    const index = (entries || []).findIndex((entry) => entry.line === node.line);
    const ancestors = [];
    for (const entry of (entries || []).slice(0, index + 1)) {
      while (ancestors.length && ancestors[ancestors.length - 1].level >= entry.level) ancestors.pop();
      ancestors.push({ line:entry.line, text:entry.text, level:entry.level });
    }
    return {
      version:1, type:'copal-heading-reparent', accountId:getScope().accountId,
      workspace:getScope().workspace, epoch:getScope().epoch,
      storageNamespace:getScope().storageNamespace, policyContext:'copal-graph-mind',
      docId:String(doc.id), path:ancestors,
      resourceKey:cloneEnvelope(doc.resource?.key || doc.resourceKey || null),
      revision:cloneEnvelope(snapshot?.expectedRevision || doc.resource?.revision || { kind:'copalHead', value:String(doc.head || '') }),
      line:node.line, text:node.text, localRevision:Number(snapshot?.localRevision || 0), generation:getScope().epoch,
    };
  }

  function parseMindDragPayload(event) {
    try {
      const value = event.dataTransfer?.getData('application/x-copal-heading');
      if (!value || value.length > 8192) return null;
      const payload = JSON.parse(value || 'null');
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
      const allowed = new Set(['version','type','accountId','workspace','epoch','storageNamespace','policyContext','docId','path','resourceKey','revision','line','text','localRevision','generation']);
      if (Object.keys(payload).some((key) => !allowed.has(key)) || Object.keys(payload).length !== allowed.size) return null;
      if (payload.version !== 1 || payload.type !== 'copal-heading-reparent' || !Number.isSafeInteger(payload.epoch) || !Number.isSafeInteger(payload.generation) || !Number.isSafeInteger(payload.line) || payload.line < 1 || !Number.isSafeInteger(payload.localRevision) || payload.localRevision < 0 || typeof payload.accountId !== 'string' || payload.accountId.length < 1 || payload.accountId.length > 256 || typeof payload.workspace !== 'string' || payload.workspace.length < 1 || payload.workspace.length > 256 || typeof payload.storageNamespace !== 'string' || payload.storageNamespace.length < 1 || payload.storageNamespace.length > 256 || payload.policyContext !== 'copal-graph-mind' || typeof payload.docId !== 'string' || payload.docId.length < 1 || payload.docId.length > 256 || typeof payload.text !== 'string' || payload.text.length > 512 || !Array.isArray(payload.path) || payload.path.length < 1 || payload.path.length > 64) return null;
      const key = payload.resourceKey;
      if (!key || typeof key !== 'object' || Array.isArray(key) || !['accountId','workspaceId','provider','resourceId'].every((field) => typeof key[field] === 'string' && key[field].length > 0 && key[field].length <= 512) || !['copal','host','treehouse'].includes(key.provider) || Object.keys(key).length !== 4) return null;
      const revision = payload.revision;
      if (!revision || typeof revision !== 'object' || Array.isArray(revision) || typeof revision.kind !== 'string' || !['copalHead','hostFingerprint','domain'].includes(revision.kind) || revision.kind.length > 64 || typeof revision.value !== 'string' || revision.value.length < 1 || revision.value.length > 512 || Object.keys(revision).length !== 2) return null;
      if (payload.path.some((entry) => !entry || typeof entry !== 'object' || Object.keys(entry).some((key) => !['line','text','level'].includes(key)) || !Number.isSafeInteger(entry.line) || entry.line < 1 || typeof entry.text !== 'string' || entry.text.length > 512 || !Number.isSafeInteger(entry.level) || entry.level < 1 || entry.level > 6)) return null;
      return payload;
    } catch (_) { return null; }
  }

  function validMindDrop(payload, doc, target, entries) {
    // Read-only sources must never advertise a move target.  Keep this pure so
    // dragover validation does not mutate status or trigger another render.
    if (doc?.readOnly === true || doc?.builtin === true || doc?.note_error || doc?.rawPreserved === true) return false;
    if (!payload || payload.accountId !== getScope().accountId || payload.workspace !== getScope().workspace || payload.storageNamespace !== getScope().storageNamespace || payload.policyContext !== 'copal-graph-mind' || payload.epoch !== getScope().epoch || payload.generation !== getScope().epoch || payload.docId !== String(doc.id)) return false;
    if (payload.resourceKey?.accountId !== getScope().accountId || payload.resourceKey?.workspaceId !== getScope().workspace) return false;
    const current = draftSnapshot(doc.id);
    const currentKey = doc.resource?.key || doc.resourceKey || null;
    if (!currentKey || !sameResourceKey(payload.resourceKey, currentKey)) return false;
    const currentRevision = current?.expectedRevision || { kind:'copalHead', value:String(current?.base ?? doc.resource?.revision?.value ?? doc.head ?? '') };
    if (JSON.stringify(payload.revision || null) !== JSON.stringify(currentRevision)) return false;
    if (Number(payload.localRevision) !== Number(current?.localRevision || 0)) return false;
    const from = entries.find((entry) => entry.line === Number(payload.line));
    if (!from || from.line === target.line) return false;
    const fromIndex = entries.indexOf(from);
    const path = [];
    for (const entry of entries.slice(0, fromIndex + 1)) {
      while (path.length && path[path.length - 1].level >= entry.level) path.pop();
      path.push({ line:entry.line, text:entry.text, level:entry.level });
    }
    if (Array.isArray(payload.path) && JSON.stringify(payload.path) !== JSON.stringify(path)) return false;
    // A branch cannot be inserted beneath itself or one of its descendants.
    const targetIndex = entries.findIndex((entry) => entry.line === target.line);
    if (targetIndex > fromIndex && entries.slice(fromIndex + 1, targetIndex + 1).some((entry) => entry.level <= from.level)) return true;
    return !(targetIndex > fromIndex && entries.slice(fromIndex + 1, targetIndex + 1).every((entry) => entry.level > from.level));
  }

  function renderMindTree(nodes, doc, entries, depth = 0, allNodes = nodes) {
    const list = h('ul', { class: 'copal-mind-tree-list' });
    for (const node of nodes) {
      const navigation = mindModeState();
      const isCollapsed = navigation.collapsed.has(node.line);
      const isSelected = navigation.selectedLine === node.line;
      const isEditing = navigation.editingLine === node.line;
      const hasChildren = node.children.length > 0;

      const label = h('span', { class: 'copal-mind-tree-label', text: node.text });
      if (isEditing) {
        const input = h('input', { class: 'copal-mind-tree-input', type: 'text', value: node.text });
        label.replaceChildren(input);
        requestAnimationFrame(() => { input.focus(); input.select(); });
        input.addEventListener('blur', () => {
          const next = input.value.trim();
          if (next && next !== node.text) {
            if (node.kind === 'bullet') {
              // Bullet text is rewritten in place, keeping its marker and indent.
              applyTransaction(doc, (source) => {
                const parts = String(source ?? '').split(/\r\n|\n|\r/);
                const index = node.line - 1;
                const line = parts[index] ?? '';
                const rewritten = line.replace(/^(\s*(?:[-*+]|\d{1,9}[.)])\s+)(.*)$/, (_match, prefix) => `${prefix}${next}`);
                if (rewritten !== line) parts[index] = rewritten;
                return parts.join(source.match(/\r\n|\n|\r/)?.[0] || '\n');
              }, { origin:'bullet-rename' });
            } else {
              applyTransaction(doc, (source) => renameHeading(source, node.line, next), { origin:'heading-rename' });
            }
          }
            navigation.editingLine = null;
          render();
        });
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
          if (e.key === 'Escape') { navigation.editingLine = null; render(); }
          e.stopPropagation();
        });
      }

      const toggle = h('button', { class: 'copal-mind-tree-toggle', text: hasChildren ? (isCollapsed ? '\u25B6' : '\u25BC') : '\u00A0' });
      toggle.addEventListener('click', (e) => { e.stopPropagation(); if (hasChildren) { if (navigation.collapsed.has(node.line)) navigation.collapsed.delete(node.line); else { navigation.collapsed.add(node.line); if (flattenMindTree(node.children).some((child) => child.line === navigation.selectedLine)) navigation.selectedLine = node.line; } persistGraphView(); render(); } });

      // Bullets are navigable structure nodes; heading transactions stay bound
      // to heading lines only so source semantics and revisions are preserved.
      const isHeading = node.kind !== 'bullet';
      const nodeEl = h('li', { class: `copal-mind-tree-node kind-${isHeading ? 'heading' : 'bullet'}${isSelected ? ' selected' : ''}`, tabindex: '0', 'data-line': String(node.line), 'data-structure-kind': isHeading ? 'heading' : 'bullet' }, toggle, label);

      nodeEl.addEventListener('click', (e) => { e.stopPropagation(); navigation.selectedLine = node.line; persistGraphView(); render(); });
      nodeEl.addEventListener('dblclick', (e) => { e.preventDefault(); e.stopPropagation(); navigation.editingLine = node.line; render(); });
      nodeEl.addEventListener('keydown', (e) => {
        if (isEditing) return;
        if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); navigation.editingLine = node.line; render(); return; }
        if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); if (isHeading) mindMindDeleteHeading(doc, node); return; }
        if (e.key === 'ArrowDown') { e.preventDefault(); mindSelectNext(node, entries); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); mindSelectPrev(node, entries); return; }
        if (e.key === 'ArrowRight') { e.preventDefault(); if (hasChildren && isCollapsed) { navigation.collapsed.delete(node.line); persistGraphView(); render(); } else if (hasChildren) { const next = node.children[0]; navigation.selectedLine = next.line; persistGraphView(); render(); } return; }
        if (e.key === 'ArrowLeft') { e.preventDefault(); if (hasChildren && !isCollapsed) { navigation.collapsed.add(node.line); if (flattenMindTree(node.children).some((child) => child.line === navigation.selectedLine)) navigation.selectedLine = node.line; persistGraphView(); render(); } else { const parent = findMindParent(node, allNodes); if (parent) { navigation.selectedLine = parent.line; persistGraphView(); render(); } } return; }
        if (e.key === 'Tab') { e.preventDefault(); if (!isHeading) return; const newLv = Math.max(1, Math.min(6, node.level + (e.shiftKey ? -1 : 1))); mindMindRenameHeading(doc, node, newLv); return; }
        if (e.key === ' ') { e.preventDefault(); if (hasChildren) { if (navigation.collapsed.has(node.line)) navigation.collapsed.delete(node.line); else navigation.collapsed.add(node.line); persistGraphView(); render(); } return; }
      });

      // Drag reparent
      // Read-only/recovery sources must not advertise a reparent affordance.
      // Keep the handlers installed for defensive synthetic events, while the
      // browser never offers a native drag from an unavailable source.
      nodeEl.draggable = isHeading && !(doc.readOnly === true || doc.builtin === true || doc.note_error || doc.rawPreserved === true);
      nodeEl.addEventListener('dragstart', (e) => {
        const payload = mindDragPayload(doc, node, entries);
        navigation.draggingPayload = payload;
        e.dataTransfer.setData('application/x-copal-heading', JSON.stringify(payload));
        e.dataTransfer.effectAllowed = mindMutationAllowed(doc) && payload.accountId === getScope().accountId && payload.workspace === getScope().workspace ? 'move' : 'none';
        nodeEl.classList.add('dragging');
      });
      nodeEl.addEventListener('dragend', () => { navigation.draggingLine = null; navigation.draggingPayload = null; nodeEl.classList.remove('dragging'); });
      nodeEl.addEventListener('dragover', (e) => {
        const payload = parseMindDragPayload(e);
        if (!validMindDrop(payload, doc, node, entries)) { e.preventDefault(); e.dataTransfer.dropEffect = 'none'; return; }
        e.preventDefault(); e.dataTransfer.dropEffect = 'move'; nodeEl.classList.add('drag-over');
      });
      nodeEl.addEventListener('dragleave', () => nodeEl.classList.remove('drag-over'));
      nodeEl.addEventListener('drop', (e) => {
        e.preventDefault(); nodeEl.classList.remove('drag-over');
        const payload = parseMindDragPayload(e);
        const valid = validMindDrop(payload, doc, node, entries);
        navigation.draggingLine = null;
        navigation.draggingPayload = null;
        if (valid) mindMindReparent(doc, payload, node.line);
        else setStatus( 'Heading drop rejected because its source, scope, or revision changed.', true);
      });

      if (!isCollapsed && hasChildren) nodeEl.append(renderMindTree(node.children, doc, entries, depth + 1, allNodes));
      list.append(nodeEl);
    }
    return list;
  }

  function flattenMindTree(nodes, output = []) {
    for (const node of nodes || []) { output.push(node); flattenMindTree(node.children, output); }
    return output;
  }

  function findMindParent(node, nodes) {
    for (const candidate of nodes || []) {
      if (candidate.children?.some((child) => child.line === node.line)) return candidate;
      const nested = findMindParent(node, candidate.children);
      if (nested) return nested;
    }
    return null;
  }


  function mindSelectNext(node, entries) {
    const visible = [...getContext().window.body.querySelectorAll('.copal-mind-tree-node')].map((item) => Number(item.dataset.line));
    const sequence = visible.length ? visible : entries.map((entry) => entry.line);
    const idx = sequence.indexOf(node.line);
    if (idx >= 0 && idx < sequence.length - 1) { mindModeState().selectedLine = sequence[idx + 1]; persistGraphView(); render(); }
  }

  function mindSelectPrev(node, entries) {
    const visible = [...getContext().window.body.querySelectorAll('.copal-mind-tree-node')].map((item) => Number(item.dataset.line));
    const sequence = visible.length ? visible : entries.map((entry) => entry.line);
    const idx = sequence.indexOf(node.line);
    if (idx > 0) { mindModeState().selectedLine = sequence[idx - 1]; persistGraphView(); render(); }
  }

  function mindMindDeleteHeading(doc, node) {
    if (!mindMutationAllowed(doc)) return;
    const result = applyTransaction(doc, (source) => deleteHeadingSection(source, node.line), { origin:'heading-delete' });
    if (result?.outcome === 'queued') { mindModeState().selectedLine = null; persistGraphView(); render(); }
  }

  function mindSectionFingerprint(source, entry) {
    const lines = String(source ?? '').split(/\r\n|\n|\r/);
    const entries = mindOutlineEntries(source);
    const index = entries.findIndex((item) => item.line === entry.line);
    if (index < 0) return '';
    let end = lines.length;
    for (let i = index + 1; i < entries.length; i += 1) {
      if (entries[i].level <= entry.level) { end = entries[i].line - 1; break; }
    }
    return lines.slice(entry.line - 1, end).map((line) => line.replace(/^[ \t]{0,3}#{1,6}(?=[ \t])/, '#')).join('\n');
  }

  function mindMutationAllowed(doc) {
    if (doc?.readOnly === true || doc?.builtin === true || doc?.note_error || doc?.rawPreserved === true) {
      setStatus( 'This source is read-only until it is recovered or converted.', true);
      return false;
    }
    return true;
  }

  function remapMindSelection(result, original, preferredLine = null) {
    if (result?.outcome !== 'queued' || !result.content) return;
    const resultEntries = mindOutlineEntries(result.content);
    const fingerprintMatches = original.fingerprint ? resultEntries.filter((entry) => mindSectionFingerprint(result.content, entry) === original.fingerprint) : [];
    const matches = (fingerprintMatches.length ? fingerprintMatches : resultEntries.filter((entry) => entry.text === original.text));
    const next = matches.sort((left, right) => Math.abs(left.line - Number(preferredLine || original.line)) - Math.abs(right.line - Number(preferredLine || original.line)))[0];
    if (next) mindModeState().selectedLine = next.line;
  }

  function mindMindRenameHeading(doc, node, newLevel) {
    if (!mindMutationAllowed(doc)) return;
    const result = applyTransaction(doc, (source) => changeHeadingLevel(source, node.line, newLevel), { origin:'heading-level' });
    remapMindSelection(result, node, node.line);
    if (result?.outcome === 'queued') render();
  }

  function mindMindReparent(doc, payload, toLine) {
    if (!mindMutationAllowed(doc)) return;
    const entries = mindOutlineEntries(sourceText(doc));
    if (!validMindDrop(payload, doc, { line:Number(toLine) }, entries)) return;
    const fromLine = Number(payload.line);
    const original = entries.find((entry) => entry.line === fromLine) || { text:'' };
    original.fingerprint = mindSectionFingerprint(sourceText(doc), original);
    const result = applyTransaction(doc, (source) => reparentHeadingSection(source, fromLine, toLine), { origin:'heading-reparent' });
    remapMindSelection(result, original, fromLine);
    if (result?.outcome === 'queued') render();
  }

  function render() {
    const context = getContext();
    if (!context?.window.visible || getGraphView().mode !== 'structure') return;
    const body = context.window.body;
    body.querySelector('.copal-graph-wrap')?._copalDestroy?.();
    context.sidebarContent.replaceChildren();
    const graphView = getGraphView();
    const allDocs = getVisibleDocuments(context.filter);
    const exact=graphView.source?.connection && findDocument(graphView.source.docId);
    if (exact && !allDocs.includes(exact)) allDocs.push(exact);
    const docs = allDocs.filter((doc) => ['wiki', 'note', 'markdown', 'text'].includes(String(doc.kind || '').toLowerCase()));
    const navigation = mindModeState();
    const requested = graphView.source?.docId || navigation.docId || context.selected;
    const doc = requested ? docs.find((d) => d.id === requested) : docs[0];
    const requestedAny = requested ? allDocs.find((item) => item.id === requested) : null;
    if (graphView.source?.docId && requestedAny && !doc) {
      body.replaceChildren(h('div', { class:'copal-mind-empty', role:'status' }, h('h2', { text:'Structure source unsupported' }), h('p', { text:`${requestedAny.name || requestedAny.id} is a ${requestedAny.kind || 'non-text'} resource and has no heading tree.` }), h('button', { class:'copal-btn', text:'Open source', onclick:() => openDocument(requestedAny.id, 'notes') }), h('button', { class:'copal-btn', text:'Choose another source', onclick:() => { graphView.source = null; navigation.docId = null; persistGraphView(); render(); } })));
      return;
    }
    // Keep an explicit source identity visible through deletion, revocation, or
    // an unavailable projection. Never silently substitute another document.
    if (graphView.source?.docId && !doc) {
      body.replaceChildren(h('div', { class:'copal-mind-empty', role:'status' },
        h('h2', { text:'Structure source unavailable' }),
        h('p', { text:`The selected source ${graphView.source.docId} is unavailable in this account or workspace.` }),
        h('p', { text:'Its ResourceKey and revision are retained so it can be retried or reauthorized safely.' }),
        h('button', { class:'copal-btn', text:'Retry source', 'aria-label':'Retry unavailable structure source', onclick:() => refreshDocuments() }),
        h('button', { class:'copal-btn', text:'Choose another source', onclick:() => { graphView.source = null; navigation.docId = null; persistGraphView(); render(); } }),
      ));
      return;
    }
    if (!doc) {
      body.replaceChildren(h('div', { class: 'copal-mind-empty' }, h('h2', { text: 'Structure' }), h('p', { text: 'No document source is available for headings.' }), h('button', { class:'copal-btn', text:'Open Editor', onclick:() => openEditor() })));
      return;
    }
    navigation.docId = doc.id;
    graphView.source ||= graphSourceEnvelope(doc);
    persistGraphView();
    context.selected = doc.id;
    selectDocument(doc.id);
    const source = sourceText(doc);
    if (graphView.source.connection && (graphView.source.connection.head!==doc.head || source!==doc.text)) {
      delete graphView.source.connection;
      navigation.selectedLine=null;
      persistGraphView();
      setStatus('The source changed. Reopen its link to locate the current section.',true);
    }
    if (doc.rawPreserved && doc.recoveryState !== 'legacy-import') {
      const parseFailed = doc.recoveryState === 'malformed-preserved';
      const sourceLabel = doc.recoveryState === 'unsupported-future' ? 'This source was written by a newer Wiki format.' : parseFailed ? 'This source could not be parsed as a native Wiki record.' : 'This source is preserved but unavailable to the headings parser.';
      body.replaceChildren(h('div', { class:'copal-mind-empty', role:'status' }, h('h2', { text:parseFailed ? 'Structure source parse failed' : 'Structure source unavailable' }), h('p', { text:sourceLabel }), h('p', { text:String(doc.note_error || 'Choose an explicit recovery action in the Editor.') }), h('button', { class:'copal-btn', text:'Open in Editor', onclick:() => openDocument(doc.id, 'notes') })));
      return;
    }
    const entries = mindOutlineEntries(source);
    const structureSettings=resolveGraphSettings(graphView.settings,graphView.settings.presentation),allTreeNodes=buildMindTree(entries);let remaining=structureSettings.structureItems;
    const boundedTree=(rows,depth=1)=>{const result=[];if(depth>structureSettings.structureDepth)return result;for(const node of rows){if(remaining<=0)break;remaining--;result.push({...node,children:boundedTree(node.children,depth+1)});}return result;};
    const treeNodes=boundedTree(allTreeNodes);
    // Document picker
    const picker = h('div', { class: 'copal-mind-picker' }, h('h3', { text: 'Documents' }));
    const pickerSearch = h('input', { class:'copal-mind-doc-search', type:'search', placeholder:'Search documents…', 'aria-label':'Search structure sources' });
    const docList = h('ul', { class: 'copal-mind-doc-list' });
    const pickerStatus = h('div', { class:'copal-mind-picker-status', role:'status' });
    const renderPicker = () => {
      const query = pickerSearch.value.trim().toLowerCase();
      const matches = docs.filter((item) => !query || String(item.name || '').toLowerCase().includes(query));
      const rows = matches.slice(0, 100);
      if (navigation.docId && !rows.some((item) => item.id === navigation.docId)) {
        const selected = matches.find((item) => item.id === navigation.docId);
        if (selected) rows.unshift(selected);
      }
      docList.replaceChildren(...rows.map((d) => h('li', { class: `copal-mind-doc-item${d.id === navigation.docId ? ' active' : ''}` },
        h('button', { class: 'copal-mind-doc-btn', text: d.name, 'aria-label':`Select ${d.name} as structure source`, onclick: () => { navigation.docId = d.id; graphView.source = graphSourceEnvelope(d); context.selected = d.id; selectDocument(d.id); navigation.collapsed.clear(); navigation.selectedLine = null; navigation.editingLine = null; persistGraphView(); render(); } }))));
      pickerStatus.textContent = matches.length > rows.length ? `${matches.length} sources · showing ${rows.length}; search to reach more` : `${matches.length} source${matches.length === 1 ? '' : 's'}`;
    };
    pickerSearch.addEventListener('input', renderPicker);
    picker.append(pickerSearch, pickerStatus, docList);
    renderPicker();

    // Tree
    const treePane = h('div', { class: 'copal-mind-tree' });
    if(entries.length>structureSettings.structureItems||structureSettings.structureDepth<64)treePane.append(h('p',{role:'status',text:`Structure display is bounded to ${structureSettings.structureItems} items / ${structureSettings.structureDepth} levels. Source remains complete in Editor.`}));
    if (!treeNodes.length) {
      treePane.append(h('div', { class: 'copal-mind-empty-tree' }, h('p', { text: 'No headings or bullets found in this source.' }), h('button', { class:'copal-btn', text:'Open source', onclick:() => openDocument(doc.id, doc.kind === 'wiki' ? 'wiki' : 'notes') })));
    } else {
      // Toolbar
      const toolbar = h('div', { class: 'copal-mind-toolbar' },
        h('button', { class: 'copal-btn', icon:'add', text:'Heading', onclick: () => mindMindAddHeading(doc) }),
        h('button', { class: 'copal-btn', text: 'Delete', onclick: () => { if (navigation.selectedLine) { const n = flattenMindTree(treeNodes).find((e) => e.line === navigation.selectedLine); if (n) mindMindDeleteHeading(doc, n); } } }),
        h('button', { class: 'copal-btn', text: '\u2191', title: 'Move up', 'aria-label':'Move heading up', onclick: () => { if (navigation.selectedLine && mindMutationAllowed(doc)) { const original = entries.find((entry) => entry.line === navigation.selectedLine) || { text:'' }; const result = applyTransaction(doc, (current) => moveHeadingSection(current, navigation.selectedLine, -1), { origin:'heading-move' }); remapMindSelection(result, original, navigation.selectedLine); if (result?.outcome === 'queued') render(); } } }),
        h('button', { class: 'copal-btn', text: '\u2193', title: 'Move down', 'aria-label':'Move heading down', onclick: () => { if (navigation.selectedLine && mindMutationAllowed(doc)) { const original = entries.find((entry) => entry.line === navigation.selectedLine) || { text:'' }; const result = applyTransaction(doc, (current) => moveHeadingSection(current, navigation.selectedLine, 1), { origin:'heading-move' }); remapMindSelection(result, original, navigation.selectedLine); if (result?.outcome === 'queued') render(); } } }),
        h('span', { class: 'copal-mind-doc-name', text: doc.name }),
        h('span', { class: 'copal-mind-headings-count', text: `${entries.filter((entry) => entry.kind !== 'bullet').length} headings · ${entries.filter((entry) => entry.kind === 'bullet').length} bullets` }),
      );
      treePane.append(toolbar);
      const treeList = renderMindTree(treeNodes, doc, entries);
      treePane.append(treeList);
    }

    const previousOutline = body.querySelector('[data-structure-outline]');
    const outline = h('details', {'data-structure-outline':'', class:'copal-structure-outline'},
      h('summary',{text:'Outline'}),treePane);
    outline.open = previousOutline?.open === true || navigation.editingLine != null;
    const controls = h('div',{class:'copal-graph-controls'});
    const viewport = h('div',{class:'copal-document-map code-map-viewport'});
    const selection = h('div',{class:'copal-graph-info',role:'status'});
    const wrap = h('div',{class:'copal-graph-wrap','data-graph-family':'structure'}, controls, viewport, selection, outline);
    context.sidebarContent.replaceChildren(picker);
    body.replaceChildren(wrap);
    const {nodes, edges} = structureProjection(doc.name,treeNodes);
    const selectedId = () => navigation.selectedLine ? 'line-' + navigation.selectedLine : 'source';
    const syncSelection = () => {
      const item = nodes.find(n=>n.id === selectedId());
      selection.textContent = !entries.length ? 'No headings or bullets found in this source.'
        : item?.line ? `${item.label} · Line ${item.line}` : doc.name;
      treePane.querySelector('.copal-mind-tree-node.selected')?.classList.remove('selected');
      if (navigation.selectedLine) treePane.querySelector(`[data-line="${navigation.selectedLine}"]`)?.classList.add('selected');
    };
    const select = item => {
      if (!wrap.isConnected) return;
      navigation.selectedLine = item?.line || null;
      persistGraphView();
      syncSelection();
    };
    const scene = mountDocumentMap(viewport,{
      nodes,settings:structureSettings,presentation:graphView.settings.presentation,controls,
      family:'structure',canvasLabel:'Structure graph',journalName:doc.name,select,viewState:navigation,
      open:item=>{
        select(item);
        if (!item?.line) return openDocument(doc.id, doc.kind==='wiki'?'wiki':'notes');
        // Reveal a nested line even when its ancestors were folded in the outline.
        for (let node=item; node?.parentId;) {
          node=nodes.find(parent=>parent.id===node.parentId);
          if (node?.line) navigation.collapsed.delete(node.line);
        }
        outline.open=true;
        persistGraphView();
        render();
      },
      onPresentation:value=>{
        graphView.settings.presentation=value;
        graphView.settings.presentationPreference='explicit';
        persistGraphView(graphView);
        renderGraph();
      },
    });
    wrap._copalDestroy = () => {wrap._copalDisposed=true;scene.dispose();};
    scene.update(nodes,edges,selectedId());
    syncSelection();
    acknowledgeVisible(wrap, 'graph.mode.presented', { mode:'structure', nodeCount:entries.length }, { accountId:getScope().accountId, workspaceId:getScope().workspace });
    if (outline.open && navigation.selectedLine && !navigation.editingLine) {
      treePane.querySelector(`[data-line="${navigation.selectedLine}"]`)?.focus();
    }
  }

  function mindMindAddHeading(doc) {
    if (!mindMutationAllowed(doc)) return;
    const navigation = mindModeState();
    const source = sourceText(doc);
    const entries = mindOutlineEntries(source);
    let insertionIndex = null, level = 1;
    if (navigation.selectedLine) {
      const sel = entries.find((e) => e.line === navigation.selectedLine);
      if (sel) {
        level = sel.level;
        // Find end of selected section
        const idx = entries.indexOf(sel);
        let endLine = null;
        for (let i = idx + 1; i < entries.length; i++) {
          if (entries[i].level <= sel.level) { endLine = entries[i].line; break; }
        }
        insertionIndex = endLine == null ? source.split(/\r\n|\n|\r/).length : endLine - 1;
      }
    }
    const selectionIndex = (() => { let index = insertionIndex == null ? source.split(/\r\n|\n|\r/).length : insertionIndex; while (index > 0 && source.split(/\r\n|\n|\r/)[index - 1] === '') index -= 1; return index; })();
    const result = applyTransaction(doc, (current) => {
      const parts = current.split(/\r\n|\n|\r/);
      let index = insertionIndex;
      if (index == null) index = parts.length;
      while (index > 0 && parts[index - 1] === '') index -= 1;
      parts.splice(index, 0, `${'#'.repeat(level)} New heading`);
      return parts.join(current.match(/\r\n|\n|\r/)?.[0] || '\n');
    }, { origin:'heading-add' });
    if (result?.outcome === 'queued') { const newLine = selectionIndex + 1; navigation.selectedLine = newLine; navigation.editingLine = newLine; persistGraphView(); render(); }
  }

  return { render };
}
