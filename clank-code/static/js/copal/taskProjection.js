import { sameSaveScope } from './documentSave.js';
import { styledPrompt } from '../ui.js';

export function createTaskProjection({
  api, getDocuments, getSelectedNoteId, getNotesFeature, getView, getBody, visibleDocs,
  saveScope, setStatus, saveDocument, loadDocuments, openDocument, usePlanningFeature,
}) {
  const emptyQuery = () => ({ query:'', completed:null, source:'all', sourceFilter:'all', statusFilter:'all', hideDone:false });
  const state = { taskQueryToken:0, taskQuery:emptyQuery(), taskSelectedId:null };
  resetTaskProjection();

  function suspend() {
    resetTaskProjection();
    state.taskQuery = emptyQuery();
    state.taskSelectedId = null;
  }

  function resetTaskProjection(refreshVisible = false) {
    state.taskProjection = [];
    state.taskProjectionLoaded = false;
    state.taskLoading = false;
    state.taskCursor = null;
    state.taskSnapshotRevision = null;
    state.taskProjectionTotal = null;
    state.taskIndexedTotal = null;
    state.taskMatchedTotal = null;
    state.taskTotalExact = false;
    state.taskQueryToken += 1;
    if (refreshVisible && getBody()) void loadTaskProjection();
  }

  function taskTextHash(value) {
    let hash = 2166136261;
    for (const character of String(value || '')) { hash ^= character.codePointAt(0); hash = Math.imul(hash, 16777619); }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function taskItems() {
    if (state.taskProjectionLoaded) {
      const docsById = new Map(getDocuments().map((doc) => [String(doc.id), doc]));
      return state.taskProjection.map((item) => {
        const metadata = item.document || {};
        const doc = docsById.get(String(metadata.id)) || { ...metadata, resourceKey:item.resourceKey, resource:{ key:item.resourceKey } };
        return { ...item, doc, task:{ id:item.id, blockId:item.anchor?.blockId, line:item.line, text:String(item.text || ''), done:!!item.checked } };
      });
    }
    const items = [];
    for (const doc of visibleDocs()) for (const task of doc.tasks || []) {
      const block = (doc.blocks || []).find((candidate) => candidate?.id === task.blockId);
      const lines = String(doc.text || '').split('\n');
      const lineIndex = block ? (doc.blocks || []).indexOf(block) : Math.max(0, Number(task.line || 1) - 1);
      const from = lines.slice(0, lineIndex).reduce((offset, line) => offset + line.length + 1, 0);
      const raw = lines[lineIndex] || '';
      items.push({
        type:'markdown', source:'vault', id:String(task.id || `${doc.id}:line:${lineIndex}`),
        resourceKey:doc.resource?.key || doc.resourceKey || null, sourceRevision:doc.head || null,
        anchor:{ blockId:task.blockId || null, sourceRange:{ from, to:from + raw.length }, expectedTextHash:taskTextHash(raw), expectedText:raw },
        text:String(task.text || ''), checked:!!task.done,
        doc, task:{ ...task, text:String(task.text || ''), done:!!task.done, line:lineIndex + 1 }, label:doc.name,
      });
    }
    return items;
  }


  async function toggleTask(item, checked) {
    const scope = saveScope();
    const openDoc = item?.doc && getDocuments().find((value) => value.id === item.doc.id);
    const draft = openDoc ? getNotesFeature()?.getDraftSnapshot?.(openDoc.id) : null;
    if (openDoc && draft && !['notes', 'wiki'].includes(getView())) {
      if (!await getNotesFeature()?.resolveDirtyDocuments?.([openDoc.id], { force:true, title:'Update task in document' }) || !sameSaveScope(scope, saveScope())) return;
      item = { ...item, sourceRevision:{ kind:'copalHead', value:openDoc.head } };
    }
    if (openDoc && ['notes', 'wiki'].includes(getView())) {
      const source = String(draft?.envelope?.text ?? openDoc.text ?? '');
      const expected = String(item.anchor?.expectedText || '');
      const first = expected ? source.indexOf(expected) : -1;
      const second = first >= 0 ? source.indexOf(expected, first + expected.length) : -1;
      if (!expected || first < 0 || second >= 0) { setStatus('Task source changed in the open draft; reload before updating it.', true); return; }
      const replacement = expected.replace(/(\[[ xX]\])/, checked ? '[x]' : '[ ]');
      const next = `${source.slice(0, first)}${replacement}${source.slice(first + expected.length)}`;
      getNotesFeature().queueSave(openDoc, next);
      if (!['notes', 'wiki'].includes(getView())) setStatus('Task change is in the open Editor draft. Save the document to commit it.');
      return;
    }
    if (item.resourceKey && item.anchor && item.sourceRevision) {
      await api(`/tasks/${encodeURIComponent(item.id)}`, { method:'PATCH', body:JSON.stringify({
        actionId:`editor-task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
        taskId:item.id, resourceKey:item.resourceKey,
        expectedRevision:{ kind:'copalHead', value:String(item.sourceRevision) }, anchor:item.anchor, checked:!!checked,
      })});
      await loadDocuments(true);
      return;
    }
    const doc = getDocuments().find((value) => value.id === item.doc.id); if (!doc || doc.readOnly) return;
    const lines = String(doc.text || '').split('\n');
    let lineIndex = Number(item.task.line || 1) - 1;
    const blockIndex = (doc.blocks || []).findIndex((block) => block?.id === item.task.blockId);
    if (blockIndex >= 0) lineIndex = blockIndex;
    const current = lines[lineIndex] || '';
    if (!/^\s*[-*+]\s+\[[ xX]\]\s+/.test(current)) { setStatus('Task source changed; reload the task before updating it.', true); return; }
    lines[lineIndex] = current.replace(/(\[[ xX]\])/, checked ? '[x]' : '[ ]');
    await saveDocument(doc, lines.join('\n'), true);
  }

  async function createMarkdownTask() {
    const selectedId = getSelectedNoteId();
    const doc = selectedId ? getDocuments().find((item) => String(item.id) === String(selectedId)) : null;
    if (doc && (doc.readOnly || !['note', 'markdown', 'text'].includes(doc.kind))) {
      setStatus('Select an editable note before creating a task.', true);
      return;
    }
    if (!doc) { setStatus('Open an editable note before creating a task.', true); return; }
    const title = await styledPrompt('Task title', { title: 'New task', defaultValue: 'New task', confirmText: 'Create task', maxLength: 240 });
    if (!title?.trim()) return;
    if (['notes', 'wiki'].includes(getView())) {
      getNotesFeature()?.applyDocumentTransaction?.(doc, source => `${source}${source && !source.endsWith('\n') ? '\n' : ''}- [ ] ${title.trim()}`, { origin:'task-create' });
      openDocument(doc.id, 'notes'); return;
    }
    if (doc.resource?.key) {
      void api('/tasks/create', { method:'POST', body:JSON.stringify({
        actionId:`editor-task-create-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
        resourceKey:doc.resource.key, expectedRevision:{ kind:'copalHead', value:String(doc.head || '') }, text:title.trim(),
      })}).then(async() => { await loadDocuments(true); openDocument(doc.id, 'notes'); }).catch((error) => setStatus(error.message, true));
      return;
    }
    const current = String(doc.text || '');
    getNotesFeature()?.queueSave(doc, `${current}${current && !current.endsWith('\n') ? '\n' : ''}- [ ] ${title.trim()}`);
    setStatus('Task added to the Editor draft. Save to commit it.');
    openDocument(doc.id, 'notes');
  }

  function renderTodo() {
    const body = getBody();
    if (!body) return;
    if (!state.taskProjectionLoaded && !state.taskLoading) void loadTaskProjection(true);
    return usePlanningFeature(body, feature => getBody() === body && feature.renderTodo(body, taskItems(), {
      total:state.taskProjectionTotal,
      indexedTotal:state.taskIndexedTotal,
      matchedTotal:state.taskMatchedTotal,
      totalExact:state.taskTotalExact,
      query:state.taskQuery,
      selectedTaskId:state.taskSelectedId,
      onSelect:(id) => { state.taskSelectedId = id; },
    }));
  }
  async function loadTaskProjection(reset = false, queryOptions = null) {
    const scope = saveScope();
    if (state.taskLoading && !reset) return;
    if (reset) {
      state.taskQueryToken += 1;
      state.taskProjection = [];
      state.taskProjectionLoaded = false;
      state.taskCursor = null;
      state.taskSnapshotRevision = null;
      if (queryOptions) state.taskQuery = { ...state.taskQuery, ...queryOptions };
      state.taskProjectionTotal = null;
    }
    const token = state.taskQueryToken;
    state.taskLoading = true;
    try {
      const params = new URLSearchParams({ pageSize:'100' });
      if (state.taskQuery.query) params.set('query', state.taskQuery.query);
      if (state.taskQuery.completed != null) params.set('completed', String(state.taskQuery.completed));
      if (state.taskQuery.source && state.taskQuery.source !== 'all') params.set('source', state.taskQuery.source);
      if (state.taskCursor) params.set('cursor', state.taskCursor);
      const result = await api(`/tasks/query?${params}`, {}, scope.workspace);
      if (!sameSaveScope(scope, saveScope()) || token !== state.taskQueryToken) return;
      const seen = new Set(state.taskProjection.map((item) => item.id));
      state.taskProjection.push(...(result.items || []).filter((item) => !seen.has(item.id)));
      state.taskCursor = result.nextCursor || null;
      state.taskSnapshotRevision = result.snapshotRevision || result.queryRevision || null;
      state.taskProjectionTotal = result.matchedTotal ?? result.total ?? null;
      state.taskIndexedTotal = result.indexedTotal ?? null;
      state.taskMatchedTotal = result.matchedTotal ?? result.total ?? null;
      state.taskTotalExact = result.totalExact !== false;
      state.taskProjectionLoaded = true;
      state.taskLoading = false;
      renderTodo();
    } catch (error) {
      if (sameSaveScope(scope, saveScope()) && token === state.taskQueryToken) {
        state.taskProjectionLoaded = false;
        renderTodo();
      }
    } finally {
      if (token === state.taskQueryToken) state.taskLoading = false;
    }
  }

  async function openMarkdownTask(item) {
    const id = item?.doc?.id || item?.document?.id;
    if (!id) return;
    const scope = saveScope();
    if (!getDocuments().some((doc) => String(doc.id) === String(id))) {
      try {
        const doc = await api(`/documents/${encodeURIComponent(id)}`, {}, scope.workspace);
        if (!sameSaveScope(scope, saveScope())) return;
        if (!getDocuments().some(item => String(item.id) === String(id))) getDocuments().push(doc);
      } catch (error) {
        if (sameSaveScope(scope, saveScope())) setStatus(error.message, true);
        return;
      }
    }
    openDocument(id, 'notes');
  }

  return {
    renderTodo, loadTaskProjection, openMarkdownTask, createMarkdownTask, toggleTask, resetTaskProjection, suspend,
    canLoadMore:() => Boolean(state.taskCursor) && !state.taskLoading,
  };
}
