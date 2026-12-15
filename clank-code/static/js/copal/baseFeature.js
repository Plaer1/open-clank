import { formatBaseCell, makeDefaultBase, serializeBase, updateViewSort, canonicalSourceProperty,
  setFrontmatterProperty, flattenFilterToLines, hasNestedFilterGroups, parseFilterLines, removeBaseView,
  reorderBaseView, makeViewFromTemplate, VIEW_TYPES, reorderBaseColumn } from './bases.js';
import { wireDialog } from './overlays.js';
import { sameSaveScope } from './documentSave.js';
import { sameResourceKey } from './resourceModel.js';
import { isReadOnlyColumn } from './sheetModel.js';
import { registerAdapter } from '../custom-context-menu.js';
import { styledConfirm, styledPrompt } from '../ui.js';

export function createBaseFeature({
  h, api, setStatus, getDocuments, saveScope, saveDocument, getNotesFeature,
  loadDocuments, openDocument, showHistory, showTrash, deleteDocument,
  getSelectedId, setSelectedId, getDefinition, setDefinition,
}) {
  const viewport = { baseView:null, basePage:1, basePageSize:100, baseQueryToken:0,
    baseSourceDocs:new Map(), baseFocusRow:-1, baseFocusCol:-1 };

  function suspend() {
    Object.assign(viewport, { baseView:null, basePage:1, baseSourceDocs:new Map(),
      baseFocusRow:-1, baseFocusCol:-1, baseQueryToken:viewport.baseQueryToken + 1 });
  }

  function baseField(label, control) {
    return h('label', { class: 'copal-base-field' }, h('span', { text: label }), control);
  }

  function parseBaseLiteral(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    try { return JSON.parse(text); } catch (_) { return text; }
  }

  async function createBaseDocument({ onComplete = null } = {}) {
    const dialog = h('dialog', { class: 'copal-dialog' }, h('h2', { text: 'Create a live Base' }));
    const name = h('input', { value: 'Projects.base', 'aria-label': 'Base name' });
    dialog.append(baseField('Name', name), h('p', { text: 'Starts as a live table over this workspace. Configure columns, filters, sorts, groups, formulas, and summaries after creation.' }));
    dialog.append(h('div', { class: 'copal-dialog-actions' },
      h('button', { class: 'copal-btn', text: 'Cancel', onclick: () => dialog.close() }),
      h('button', { class: 'copal-btn primary', text: 'Create', onclick: async () => {
        const safeName = name.value.trim().endsWith('.base') ? name.value.trim() : `${name.value.trim()}.base`;
        if (!safeName || safeName === '.base') return;
        try {
          const created = await api('/documents', { method: 'POST', body: JSON.stringify({ name: safeName, kind: 'base', content: serializeBase(makeDefaultBase(safeName.replace(/\.base$/i, ''))) }) });
          setSelectedId(created.doc?.id || null);
          dialog.close();
          await loadDocuments();
          onComplete?.();
        } catch (error) { setStatus(error.message, true); }
      } })));
    wireDialog(dialog); document.body.append(dialog); dialog.showModal(); name.focus(); name.select();
  }

  async function renameBaseDocument(base, onComplete = null) {
    const proposed = await styledPrompt('Choose a new Base name.', { title: 'Rename Base', defaultValue: base.name, confirmText: 'Rename', maxLength: 160 });
    if (!proposed?.trim()) return;
    const name = proposed.trim().endsWith('.base') ? proposed.trim() : `${proposed.trim()}.base`;
    try {
      await api(`/documents/${encodeURIComponent(base.id)}/rename`, { method: 'POST', body: JSON.stringify({ name }) });
      await loadDocuments(false); onComplete?.();
    } catch (error) { setStatus(error.message, true); }
  }

  async function duplicateBaseDocument(base, onComplete = null) {
    const stem = base.name.replace(/\.base$/i, '');
    const proposed = await styledPrompt('Choose a name for the duplicate Base.', { title: 'Duplicate Base', defaultValue: `${stem} copy.base`, confirmText: 'Duplicate', maxLength: 160 });
    if (!proposed?.trim()) return;
    const name = proposed.trim().endsWith('.base') ? proposed.trim() : `${proposed.trim()}.base`;
    try {
      const created = await api('/documents', { method: 'POST', body: JSON.stringify({ name, kind: 'base', content: base.text || serializeBase(getDefinition() || makeDefaultBase(stem)) }) });
      setSelectedId(created.doc?.id || null); viewport.baseView = null; viewport.basePage = 1;
      await loadDocuments(); onComplete?.();
    } catch (error) { setStatus(error.message, true); }
  }

  function parseDesignerLines(text, separator, mapper) {
    return String(text || '').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
      const index = line.indexOf(separator);
      const left = index < 0 ? line : line.slice(0, index).trim();
      const right = index < 0 ? '' : line.slice(index + separator.length).trim();
      return mapper(left, right);
    });
  }

  function configureBase(base, definition, viewId, onComplete = null) {
    const next = JSON.parse(JSON.stringify(definition));
    const view = next.views.find((item) => item.id === viewId) || next.views[0];
    const dialog = h('dialog', { class: 'copal-dialog copal-base-designer' }, h('h2', { text: `Configure ${view.name}` }));
    const name = h('input', { value: view.name });
    const columns = h('textarea', { rows: '4', placeholder: 'file.name | Name | 220' }); columns.value = view.columns.filter((column) => !column.formula).map((column) => `${column.property} | ${column.label || column.property}${column.width ? ` | ${column.width}` : ''}`).join('\n');
    const formulas = h('textarea', { rows: '3', placeholder: 'total = price * quantity' }); formulas.value = view.columns.filter((column) => column.formula).map((column) => `${column.property} = ${column.formula}`).join('\n');
    const filters = h('textarea', { rows: '3', placeholder: 'status | eq | active' });
    const hasNested = hasNestedFilterGroups(view.filters);
    const filterRawJson = h('textarea', { rows: '5', placeholder: '{"and": [...]}' });
    const filterMode = h('select'); for (const mode of ['and', 'or']) filterMode.append(h('option', { value: mode, text: mode.toUpperCase(), selected: !!view.filters?.[mode] }));
    filters.value = flattenFilterToLines(view.filters).join('\n');
    filterRawJson.value = JSON.stringify(view.filters, null, 2);
    if (hasNested) { filterRawJson.style.display = ''; filters.style.display = 'none'; } else { filterRawJson.style.display = 'none'; }
    const useRawJson = h('label', { class: 'copal-base-field' }, h('input', { type: 'checkbox', checked: hasNested }), ' Edit filter as raw JSON');
    useRawJson.querySelector('input').addEventListener('change', (e) => {
      filterRawJson.style.display = e.target.checked ? '' : 'none';
      filters.style.display = e.target.checked ? 'none' : '';
    });
    const sorts = h('textarea', { rows: '2', placeholder: 'file.name : asc' }); sorts.value = (view.sorts || []).map((sort) => `${sort.property} : ${sort.direction}`).join('\n');
    const groupBy = h('input', { value: view.groupBy || '', placeholder: 'category' });
    const summaries = h('textarea', { rows: '2', placeholder: 'price : avg' }); summaries.value = Object.entries(view.summaries || {}).map(([property, operation]) => `${property} : ${operation}`).join('\n');
    const limit = h('input', { type: 'number', min: '1', max: '5000', value: String(view.limit || 1000) });
    dialog.append(
      baseField('View name', name),
      baseField('Columns (one “property | label | width” per line)', columns),
      baseField('Formulas (one “property = expression” per line)', formulas),
      baseField('Filter mode', filterMode),
      baseField('Filters (one “property | operator | value” per line)', filters),
      useRawJson,
      baseField('Filter JSON (raw)', filterRawJson),
      baseField('Sorts (one “property : asc/desc” per line)', sorts),
      baseField('Group by property', groupBy),
      baseField('Summaries (one “property : count/sum/avg/min/max/distinct” per line)', summaries),
      baseField('Maximum rows', limit),
    );
    const feedback = h('p', { class: 'copal-base-feedback', role: 'status' });
    dialog.append(feedback, h('div', { class: 'copal-dialog-actions' },
      h('button', { class: 'copal-btn', text: 'Cancel', onclick: () => dialog.close() }),
      h('button', { class: 'copal-btn primary', text: 'Validate & save', onclick: async () => {
        try {
          view.name = name.value.trim() || 'Table';
          view.columns = columns.value.split(/\n|,(?![^|]*\|)/).map((line) => line.trim()).filter(Boolean).map((line) => {
            const [property, label, width] = line.split('|').map((part) => part.trim());
            return { property, label: label || property, ...(Number(width) > 0 ? { width: Math.round(Number(width)) } : {}) };
          });
          for (const formula of parseDesignerLines(formulas.value, '=', (property, expression) => ({ property, label: property, formula: expression }))) view.columns.push(formula);
          const useRaw = useRawJson.querySelector('input').checked;
          if (useRaw) {
            const rawText = filterRawJson.value.trim();
            if (!rawText) { view.filters = null; }
            else {
              let parsed;
              try { parsed = JSON.parse(rawText); } catch { throw new Error('Invalid JSON in filter editor'); }
              view.filters = parsed;
            }
          } else {
            view.filters = parseFilterLines(filters.value.split('\n'), filterMode.value);
          }
          view.sorts = parseDesignerLines(sorts.value, ':', (property, direction) => ({ property, direction: (direction || 'asc').toLowerCase() }));
          view.groupBy = groupBy.value.trim() || null;
          view.summaries = Object.fromEntries(parseDesignerLines(summaries.value, ':', (property, operation) => [property, (operation || 'count').toLowerCase()]));
          view.limit = Number(limit.value) || 1000;
          const validation = await api('/bases/validate', { method: 'POST', body: JSON.stringify({ content: serializeBase(next) }) });
          const saved = await saveDocument(base, validation.canonical, false);
          if (!saved) return;
          setDefinition(validation.definition);
          viewport.baseView = view.id;
          dialog.close(); onComplete?.();
        } catch (error) { feedback.textContent = error.message; feedback.classList.add('error'); }
      } })));
    wireDialog(dialog); document.body.append(dialog); dialog.showModal(); name.focus();
  }

  async function addBaseView(base, definition, onComplete = null) {
    const dialog = h('dialog', { class: 'copal-dialog' }, h('h2', { text: 'Add Base View' }));
    const viewName = h('input', { value: 'Table 2', 'aria-label': 'View name' });
    const viewType = h('select', { 'aria-label': 'View type' });
    for (const type of VIEW_TYPES) viewType.append(h('option', { value: type, text: type.charAt(0).toUpperCase() + type.slice(1), selected: type === 'table' }));
    dialog.append(baseField('View name', viewName), baseField('View type', viewType));
    dialog.append(h('div', { class: 'copal-dialog-actions' },
      h('button', { class: 'copal-btn', text: 'Cancel', onclick: () => dialog.close() }),
      h('button', { class: 'copal-btn primary', text: 'Create', onclick: async () => {
        const name = viewName.value.trim();
        if (!name) return;
        const next = JSON.parse(JSON.stringify(definition));
        const template = makeViewFromTemplate(next.views[0] || makeDefaultBase().views[0], name, viewType.value);
        next.views.push(template);
        const validation = await api('/bases/validate', { method: 'POST', body: JSON.stringify({ content: serializeBase(next) }) });
        if (await saveDocument(base, validation.canonical, false)) { viewport.baseView = template.id; setDefinition(validation.definition); dialog.close(); onComplete?.(); }
      } })));
    wireDialog(dialog); document.body.append(dialog); dialog.showModal(); viewName.focus();
  }

  function makeBaseColumnResizer(base, definition, viewId, property, cell, onComplete = null) {
    const handle = h('span', { class: 'copal-base-resize', role: 'separator', tabindex: '0', 'aria-label': `Resize ${property} column` });
    const persist = async (width) => {
      const next = JSON.parse(JSON.stringify(definition));
      const view = next.views.find((item) => item.id === viewId) || next.views[0];
      const column = view.columns.find((item) => item.property === property);
      if (!column) return;
      column.width = Math.max(80, Math.min(600, Math.round(width)));
      if (await saveDocument(base, serializeBase(next), false)) onComplete?.();
    };
    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault(); event.stopPropagation();
      const startX = event.clientX; const startWidth = cell.getBoundingClientRect().width;
      handle.setPointerCapture(event.pointerId);
      const move = (nextEvent) => { cell.style.width = `${Math.max(80, Math.min(600, startWidth + nextEvent.clientX - startX))}px`; };
      const end = async () => {
        handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', end); handle.removeEventListener('pointercancel', end);
        await persist(cell.getBoundingClientRect().width);
      };
      handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', end); handle.addEventListener('pointercancel', end);
    });
    handle.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault(); persist(cell.getBoundingClientRect().width + (event.key === 'ArrowRight' ? 16 : -16));
    });
    return handle;
  }

  function makeInlineCellEditor(base, row, column, td, onComplete = null) {
    const current = row.values?.[column.property];
    const prop = column.property;
    const isBoolean = current === true || current === false;
    const isNumber = typeof current === 'number';
    const isArray = Array.isArray(current);
    let input;
    if (isBoolean) {
      input = h('input', { type: 'checkbox', class: 'copal-base-inline-editor', 'aria-label': column.label });
      input.checked = !!current;
    } else if (isNumber) {
      input = h('input', { type: 'number', class: 'copal-base-inline-editor', value: current == null ? '' : String(current), 'aria-label': column.label });
    } else if (isArray) {
      input = h('input', { type: 'text', class: 'copal-base-inline-editor', value: (current || []).join(', '), 'aria-label': column.label, placeholder: 'tag1, tag2' });
    } else {
      input = h('input', { type: 'text', class: 'copal-base-inline-editor', value: current == null ? '' : String(current), 'aria-label': column.label });
    }
    const commit = async () => {
      let newValue;
      if (isBoolean) { newValue = input.checked; }
      else if (isNumber) { newValue = input.value.trim() === '' ? null : Number(input.value); }
      else if (isArray) { newValue = input.value.split(',').map((s) => s.trim()).filter(Boolean); }
      else { newValue = input.value; }
      try {
        await api(`/bases/${encodeURIComponent(base.id)}/rows/${encodeURIComponent(row.documentId)}`, {
          method: 'PATCH', body: JSON.stringify({ property: prop, value: newValue, base: row.head }),
        });
        await loadDocuments(false); onComplete?.();
      } catch (error) { setStatus(error.message, true); }
    };
    const cancel = () => { onComplete?.(); };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !isBoolean) { e.preventDefault(); commit(); }
      if (e.key === 'Escape') { e.preventDefault(); cancel(); }
      if (e.key === 'Tab') { e.preventDefault(); commit(); }
      e.stopPropagation();
    });
    input.addEventListener('blur', () => { setTimeout(cancel, 150); });
    td.replaceChildren(input);
    requestAnimationFrame(() => { input.focus(); if (input.select) input.select(); });
    return input;
  }

  async function renderBases(targetBody, embeddedDoc = null) {
    const mount = targetBody;
    const rerender = () => renderBases(mount, embeddedDoc);
    const token = ++viewport.baseQueryToken;
    const scope = saveScope();
    const bases = getDocuments().filter((doc) => doc.kind === 'base');
    if (!bases.length) {
      mount.replaceChildren(h('div', { class: 'copal-empty' }, h('h2', { text: 'No Bases yet' }), h('p', { text: 'Create a Base to query live Redb documents. No sample rows are fabricated.' }), h('button', { class: 'copal-btn primary', text: 'Create Base', onclick: () => createBaseDocument({ onComplete: rerender }) })));
      return;
    }
    let base = embeddedDoc && bases.some((doc) => doc.id === embeddedDoc.id) ? embeddedDoc : (bases.find((doc) => doc.id === getSelectedId()) || bases[0]); setSelectedId(base.id);
    const shell = h('div', { class: 'copal-bases-workspace copal-base-leaf' });
    const browser = h('aside', { class: 'copal-pane copal-base-browser' }, h('div', { class: 'copal-pane-header' }, h('span', { text: 'Bases' }), h('button', { class: 'copal-btn', text: 'Trash', title: 'Restore deleted Bases', onclick: () => showTrash('base') }), h('button', { class: 'copal-btn', icon:'add', title: 'Create Base', 'aria-label': 'Create Base', onclick: () => createBaseDocument({ onComplete: rerender }) })));
    const list = h('div', { class: 'copal-scroll' });
    for (const item of bases) list.append(h('button', { class: `copal-doc-row${item.id === base.id ? ' active' : ''}`, 'data-base-id': item.id, text: item.name, onclick: () => { setSelectedId(item.id); viewport.baseView = null; viewport.basePage = 1; rerender(); } }));
    browser.append(list);
    const main = h('section', { class: 'copal-pane copal-base-main' }, h('div', { class: 'copal-empty', text: 'Querying live Redb documents…' }));
    shell.append(browser, main); mount.replaceChildren(shell);
    try {
      const viewParam = viewport.baseView ? `&view=${encodeURIComponent(viewport.baseView)}` : '';
      const pageSize = viewport.basePageSize || 100;
      const result = await api(`/bases/${encodeURIComponent(base.id)}/query?page=${viewport.basePage}&page_size=${pageSize}${viewParam}`);
      if (token !== viewport.baseQueryToken) return;
      setDefinition(result.definition);
      // D1: Track source documents for scoped invalidation
      const sourceDocs = new Set();
      for (const row of result.rows) sourceDocs.add(row.documentId);
      viewport.baseSourceDocs.set(base.id, sourceDocs);
      const view = result.view; viewport.baseView = view.id;
      const toolbar = h('div', { class: 'copal-base-toolbar' }, h('strong', { text: base.name }));
      const viewSelect = h('select', { 'aria-label': 'Base view' });
      for (const item of result.definition.views) viewSelect.append(h('option', { value: item.id, text: item.name, selected: item.id === view.id }));
      viewSelect.value = view.id;
      viewSelect.addEventListener('change', () => { viewport.baseView = viewSelect.value; viewport.basePage = 1; rerender(); });
      toolbar.append(viewSelect,
        h('span', { class:'copal-base-count', text:`${result.sourceTruncated ? 'Partial results: ' : ''}${result.total} result${result.total === 1 ? '' : 's'} from ${result.sourceCount} documents${result.resultLimited ? ` · view limited to ${result.resultLimit}` : ''}` }),
        h('button', { class: 'copal-btn', text: 'Configure', onclick: () => configureBase(base, result.definition, view.id, rerender) }),
        h('button', { class: 'copal-btn', icon:'add', text:'View', onclick: () => addBaseView(base, result.definition, rerender) }),
        h('button', { class: 'copal-btn', text: 'Rename', onclick: () => renameBaseDocument(base, rerender) }),
        h('button', { class: 'copal-btn', text: 'Duplicate', onclick: () => duplicateBaseDocument(base, rerender) }),
        h('button', { class: 'copal-btn', text: 'History', onclick: () => showHistory(base) }),
        h('button', { class: 'copal-btn', text: '↑', title: 'Move view left', disabled: result.definition.views.findIndex((v) => v.id === view.id) <= 0, onclick: async () => {
          const reordered = reorderBaseView(result.definition, view.id, 'up');
          if (reordered && await saveDocument(base, serializeBase(reordered), false)) { setDefinition(reordered); rerender(); }
        } }),
        h('button', { class: 'copal-btn', text: '↓', title: 'Move view right', disabled: result.definition.views.findIndex((v) => v.id === view.id) >= result.definition.views.length - 1, onclick: async () => {
          const reordered = reorderBaseView(result.definition, view.id, 'down');
          if (reordered && await saveDocument(base, serializeBase(reordered), false)) { setDefinition(reordered); rerender(); }
        } }),
        h('button', { class: 'copal-btn danger', icon:'close', text:'View', title: 'Delete this view', disabled: result.definition.views.length <= 1, onclick: async () => {
          if (!await styledConfirm(`Delete view "${view.name}"?`, { title: 'Delete Base view', confirmText: 'Delete view', danger: true })) return;
          const removed = removeBaseView(result.definition, view.id);
          if (removed && await saveDocument(base, serializeBase(removed), false)) { setDefinition(removed); viewport.baseView = null; rerender(); }
        } }),
        h('button', { class: 'copal-btn danger', text: 'Trash', onclick: () => deleteDocument(base) }));
      const messages = h('div');
      for (const diagnostic of result.diagnostics || []) messages.append(h('p', { class: 'copal-base-diagnostic', text: diagnostic.message }));
      if (result.sourceTruncated) messages.append(h('p', { class:'copal-base-diagnostic error', text:`Only the first ${result.sourceCount} documents were scanned. Sorting and summaries cover this partial result; additional matches may exist.` }));
      if (result.resultLimited) messages.append(h('p', { class:'copal-base-diagnostic', text:`This view shows the first ${result.resultLimit} sorted matches. Summaries include those results across all pages.` }));
      if (!result.rows.length) {
        main.replaceChildren(toolbar, messages, h('div', { class: 'copal-empty', text: 'This live query returned no rows. Adjust its filters or add matching document properties.' }));
        return;
      }
      const readOnlySourceIds = new Set(getDocuments().filter(doc => doc.readOnly).map(doc => String(doc.id)));
      const canEditCell = (row, column) => Boolean(row.documentId) && !row.readOnly
        && !readOnlySourceIds.has(String(row.documentId)) && !isReadOnlyColumn(column)
        && !column.property.startsWith('file.') && !['tags', 'links', 'kind', 'name'].includes(column.property);
      const registerBaseCell = (cell, row, column, value, edit) => {
        const documentId = row.documentId;
        if (!documentId) return;
        const commands = () => [
          ...(edit && !getDocuments().find(doc => String(doc.id) === String(documentId))?.readOnly ? [{ id:'edit-sheet-cell', label:'Edit cell', run:edit }] : []),
          ...(navigator.clipboard?.writeText ? [{ id:'copy-sheet-cell', label:'Copy cell', run:() => navigator.clipboard.writeText(value) }] : []),
          { id:'open-base-document', label:'Open source note', run:() => openDocument(documentId, 'notes') },
        ];
        const current = () => cell.isConnected && mount.contains(cell) && sameSaveScope(scope, saveScope());
        registerAdapter(cell, {
          editingCommands:false,
          hitTest:target => target.closest('input, textarea, select, [contenteditable="true"]') ? 'native' : true,
          capture:() => current() ? { documentId, column } : null,
          isCurrent:request => current() && request.adapterContext?.documentId === documentId && request.adapterContext?.column === column,
          commands:() => commands().map(({ run, ...item }) => item),
          execute:id => {
            const command = current() && commands().find(item => item.id === id);
            return command ? command.run() : false;
          },
        });
      };
      const renderTableRow = (row) => {
        const tr = h('tr', { 'data-document-id':row.documentId });
        for (const column of view.columns) {
          const value = formatBaseCell(row.values?.[column.property]);
          const editable = canEditCell(row, column);
          const td = h('td');
          const edit = () => makeInlineCellEditor(base, row, column, td, rerender);
          td.append(h('button', {
            class:'copal-base-cell', type:'button', text:value,
            title:editable ? `Edit ${column.property}` : `Open ${row.name}`,
            'aria-label':editable ? `Edit ${column.label} for ${row.name}: ${value}` : `Open ${row.name}: ${value}`,
            onclick:editable ? edit : () => openDocument(row.documentId, 'notes'),
          }));
          registerBaseCell(td, row, column, value, editable ? edit : null);
          tr.append(td);
        }
        return tr;
      };
      let contentWrap;
      if (view.type === 'card') {
        contentWrap = h('div', { class: 'copal-base-card-view' });
        const allRows = result.groups?.length ? result.groups.flatMap((g) => g.rows) : result.rows;
        for (const row of allRows) {
          const card = h('div', { class: 'copal-base-card', 'data-document-id': row.documentId });
          for (const column of view.columns) {
            const value = formatBaseCell(row.values?.[column.property]);
            const editable = canEditCell(row, column);
            const field = h('div', { class: 'copal-base-card-field' }, h('span', { class: 'copal-base-card-label', text: column.label }));
            const valueEl = h('span', { class: 'copal-base-card-value', text: value });
            const edit = () => makeInlineCellEditor(base, row, column, valueEl, rerender);
            if (editable) valueEl.style.cursor = 'pointer';
            valueEl.addEventListener('click', event => {
              if (event.target !== valueEl) return;
              if (editable) edit(); else openDocument(row.documentId, 'notes');
            });
            registerBaseCell(valueEl, row, column, value, editable ? edit : null);
            field.append(valueEl);
            card.append(field);
          }
          contentWrap.append(card);
        }
      } else if (view.type === 'list') {
        contentWrap = h('div', { class: 'copal-base-list-view' });
        const allRows = result.groups?.length ? result.groups.flatMap((g) => g.rows) : result.rows;
        for (const row of allRows) {
          const item = h('div', { class: 'copal-base-list-item', 'data-document-id': row.documentId });
          const mainCol = view.columns[0];
          const title = h('span', { class: 'copal-base-list-title', text: mainCol ? formatBaseCell(row.values?.[mainCol.property]) : row.name });
          title.addEventListener('click', () => openDocument(row.documentId, 'notes'));
          registerBaseCell(title, row, mainCol, title.textContent, null);
          item.append(title);
          for (const column of view.columns.slice(1)) {
            const value = formatBaseCell(row.values?.[column.property]);
            const editable = canEditCell(row, column);
            const meta = h('span', { class:'copal-base-list-meta', text:`${column.label}: ${value}` });
            const edit = () => makeInlineCellEditor(base, row, column, meta, rerender);
            if (editable) {
              meta.style.cursor = 'pointer';
              meta.addEventListener('click', event => { if (event.target === meta) edit(); });
            }
            registerBaseCell(meta, row, column, value, editable ? edit : null);
            item.append(meta);
          }
          contentWrap.append(item);
        }
      } else {
        const tableWrap = h('div', { class: 'copal-base-table-wrap' });
        const table = h('table', { class: 'copal-table copal-base-table' });
        const headRow = h('tr');
        for (let colIdx = 0; colIdx < view.columns.length; colIdx++) {
          const column = view.columns[colIdx];
          const sortIndex = (view.sorts || []).findIndex((sort) => sort.property === column.property);
          const sort = sortIndex >= 0 ? view.sorts[sortIndex] : null;
          const cell = h('th', { style: column.width ? `width:${column.width}px` : '' }, h('button', {
            class: 'copal-base-sort', type: 'button',
            'aria-label': `Sort by ${column.label}${sort ? `, ${sort.direction}, priority ${sortIndex + 1}` : ''}`,
            icon: sort ? (sort.direction === 'asc' ? 'chevron-up' : 'chevron-down') : '',
            text: `${column.label}${sort && view.sorts.length > 1 ? ` ${sortIndex + 1}` : ''}`,
            onclick: async (event) => {
              const next = updateViewSort(result.definition, view.id, column.property, event.shiftKey);
              if (await saveDocument(base, serializeBase(next), false)) { setDefinition(next); viewport.basePage = 1; rerender(); }
            },
          }));
          // D4: Column drag-reorder
          cell.draggable = true;
          cell.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', String(colIdx)); e.dataTransfer.effectAllowed = 'move'; cell.classList.add('copal-base-col-dragging'); });
          cell.addEventListener('dragend', () => { cell.classList.remove('copal-base-col-dragging'); });
          cell.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; cell.classList.add('copal-base-col-drop'); });
          cell.addEventListener('dragleave', () => { cell.classList.remove('copal-base-col-drop'); });
          cell.addEventListener('drop', async (e) => {
            e.preventDefault(); cell.classList.remove('copal-base-col-drop');
            const fromIdx = Number(e.dataTransfer.getData('text/plain'));
            if (Number.isNaN(fromIdx) || fromIdx === colIdx) return;
            const reordered = reorderBaseColumn(result.definition, view.id, fromIdx, colIdx);
            if (reordered && await saveDocument(base, serializeBase(reordered), false)) { setDefinition(reordered); rerender(); }
          });
          cell.append(makeBaseColumnResizer(base, result.definition, view.id, column.property, cell, rerender));
          headRow.append(cell);
        }
        table.append(h('thead', {}, headRow));
        const body = h('tbody');
        const appendRows = (rows, group = null) => {
          if (group != null) body.append(h('tr', { class: 'copal-base-group' }, h('th', { colspan: String(view.columns.length), text: `${view.groupBy}: ${group}` })));
          for (const row of rows) body.append(renderTableRow(row));
        };
        if (result.groups?.length) for (const group of result.groups) appendRows(group.rows, group.key); else appendRows(result.rows);
        table.append(body);
        if (Object.keys(result.summaries || {}).length) {
          const footer = h('tr');
          for (const column of view.columns) footer.append(h('td', { text: result.summaries[column.property] == null ? '' : `${view.summaries[column.property]}: ${formatBaseCell(result.summaries[column.property])}` }));
          table.append(h('tfoot', {}, footer));
        }
        tableWrap.append(table);
        contentWrap = tableWrap;

        // D3: Keyboard grid navigation
        const totalRows = body.querySelectorAll('tr[data-document-id]').length;
        const totalCols = view.columns.length;
        const setActiveCell = (row, col) => {
          table.querySelectorAll('.copal-base-active-cell').forEach((el) => el.classList.remove('copal-base-active-cell'));
          if (row < 0 || row >= totalRows || col < 0 || col >= totalCols) return;
          const tr = body.querySelectorAll('tr[data-document-id]')[row];
          if (!tr) return;
          const td = tr.querySelectorAll('td')[col];
          if (td) { td.classList.add('copal-base-active-cell'); td.scrollIntoView({ block: 'nearest' }); }
          viewport.baseFocusRow = row; viewport.baseFocusCol = col;
        };
        table.addEventListener('click', (e) => {
          const td = e.target.closest('td');
          if (!td) return;
          const tr = td.closest('tr[data-document-id]');
          if (!tr) return;
          const rowIdx = [...body.querySelectorAll('tr[data-document-id]')].indexOf(tr);
          const colIdx = [...tr.querySelectorAll('td')].indexOf(td);
          if (rowIdx >= 0 && colIdx >= 0) setActiveCell(rowIdx, colIdx);
        });
        table.addEventListener('keydown', (e) => {
          const key = e.key;
          if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'Tab'].includes(key)) return;
          const r = viewport.baseFocusRow, c = viewport.baseFocusCol;
          if (key === 'ArrowUp') { e.preventDefault(); setActiveCell(Math.max(0, r - 1), c); }
          else if (key === 'ArrowDown') { e.preventDefault(); setActiveCell(Math.min(totalRows - 1, r + 1), c); }
          else if (key === 'ArrowLeft') { e.preventDefault(); setActiveCell(r, Math.max(0, c - 1)); }
          else if (key === 'ArrowRight') { e.preventDefault(); setActiveCell(r, Math.min(totalCols - 1, c + 1)); }
          else if (key === 'Tab') { e.preventDefault(); const next = e.shiftKey ? c - 1 : c + 1; if (next >= 0 && next < totalCols) setActiveCell(r, next); }
          else if (key === 'Enter') {
            e.preventDefault();
            const tr = body.querySelectorAll('tr[data-document-id]')[r];
            if (!tr) return;
            const td = tr.querySelectorAll('td')[c];
            if (!td) return;
            const btn = td.querySelector('.copal-base-cell');
            if (btn) btn.click();
          }
          else if (key === 'Escape') { e.preventDefault(); setActiveCell(-1, -1); }
        });
      }
      const pageSizeSelect = h('select', { 'aria-label': 'Page size', class: 'copal-base-page-size' });
      for (const size of [25, 50, 100, 200, 500]) pageSizeSelect.append(h('option', { value: String(size), text: `${size}/page`, selected: size === pageSize }));
      pageSizeSelect.addEventListener('change', () => { viewport.basePageSize = Number(pageSizeSelect.value); viewport.basePage = 1; rerender(); });
      const pagination = h('nav', { class: 'copal-base-pagination', 'aria-label': 'Base result pages' },
        h('button', { class: 'copal-btn', text: 'Previous', disabled: result.page <= 1, onclick: () => { viewport.basePage = Math.max(1, result.page - 1); rerender(); } }),
        h('span', { text: `Page ${result.page} of ${result.pages}` }),
        h('button', { class: 'copal-btn', text: 'Next', disabled: result.page >= result.pages, onclick: () => { viewport.basePage = Math.min(result.pages, result.page + 1); rerender(); } }),
        pageSizeSelect);
      main.replaceChildren(toolbar, messages, contentWrap, pagination);
    } catch (error) {
      if (token !== viewport.baseQueryToken) return;
      main.replaceChildren(h('div', { class: 'copal-empty' }, h('h2', { text: 'Base query failed' }), h('p', { text: error.message }), h('button', { class: 'copal-btn', text: 'Edit Base definition', onclick: () => openDocument(base.id, 'notes') })));
    }
  }


  function resourceIdentityToken(resourceKey) {
    if (!resourceKey || typeof resourceKey !== 'object') return null;
    return ['provider', 'accountId', 'workspaceId', 'resourceId']
      .map((field) => String(resourceKey[field] ?? '')).join('\u001f');
  }

  function cellResourceIdentity(cell = {}) {
    const resourceKey = cell.resourceKey || cell.resource?.key || null;
    const resourceToken = resourceIdentityToken(resourceKey);
    if (resourceToken) return `resource:${resourceToken}`;
    if (cell.documentId != null) return `document:${String(cell.documentId)}`;
    return `row:${String(cell.rowKey ?? '')}`;
  }

  function commandRowKey(row = {}) {
    const key = row.resourceKey || row.resource?.key || row.documentId || row.id || '';
    return typeof key === 'string' ? key : JSON.stringify(key);
  }

  function baseSourceForRow(row = {}) {
    const documentId = row.documentId ?? null;
    const resourceKey = row.resourceKey || row.resource?.key || null;
    const hasResourceKey = resourceKey != null;
    let source = hasResourceKey
      ? getDocuments().find((doc) => sameResourceKey(doc.resource?.key || doc.resourceKey, resourceKey))
      : null;
    if (hasResourceKey && !source) {
      return { source:null, snapshot:null, reason:'The row ResourceKey no longer identifies an authorized source.' };
    }
    if (source && documentId != null && String(source.id) !== String(documentId)) {
      return { source:null, snapshot:null, reason:'The row identity no longer matches its source.' };
    }
    if (!source && documentId != null) source = getDocuments().find((doc) => String(doc.id) === String(documentId));
    const snapshot = source ? getNotesFeature()?.getDraftSnapshot?.(source.id) : null;
    return { source, snapshot };
  }

  async function transformBaseCommand(base, request, command) {
    const isCurrent = request?.payload?.isCurrent;
    if (isCurrent && !isCurrent()) return { outcome:'conflict', message:'The saved view changed. Reopen its menu and retry.' };
    // A successful buffered Base write updates the authoritative document in
    // getDocuments() and discards its clean draft. The leaf cache can still hold
    // the pre-write object, so never reuse its old CAS head for the next
    // command.
    const currentBase = getDocuments().find((item) => String(item.id) === String(base.id)) || base;
    // A clean resource buffer still carries the last acknowledged provider head;
    // use it as the next command's CAS source while retaining dirty-draft
    // precedence for source composition.
    let draftSnapshot = getNotesFeature()?.getDraftSnapshot?.(currentBase.id) || null;
    let authoritativeSnapshot = getNotesFeature()?.getAuthoritativeSnapshot?.(currentBase.id) || null;
    let snapshot = draftSnapshot || authoritativeSnapshot || null;
    let source = String(snapshot?.envelope?.text ?? currentBase.text ?? '');
    let localRevision = snapshot?.localRevision ?? null;
    let transformed = null;
    // The server transform is intentionally a preview.  If typing or another
    // command advances this draft while the request is in flight, recompute on
    // that newest source rather than applying an old full-document result.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const revision = snapshot?.expectedRevision?.value ?? currentBase.head ?? null;
      transformed = await api(`/bases/${encodeURIComponent(currentBase.id)}/transform`, {
        method:'POST', body:JSON.stringify({ command, source, base:revision }),
      }, request?.scope?.workspace || saveScope().workspace);
      if (isCurrent && !isCurrent()) return { outcome:'conflict', message:'The saved view changed. Reopen its menu and retry.' };
      const newest = getNotesFeature()?.getDraftSnapshot?.(base.id) || null;
      const advanced = newest && (
        (localRevision != null && newest.localRevision !== localRevision)
        || (localRevision == null && String(newest.envelope?.text ?? '') !== source)
      );
      if (!advanced) break;
      if (isCurrent) return { outcome:'conflict', message:'The saved view changed. Reopen its menu and retry.' };
      draftSnapshot = newest;
      authoritativeSnapshot = getNotesFeature()?.getAuthoritativeSnapshot?.(base.id) || null;
      snapshot = draftSnapshot || authoritativeSnapshot || null;
      source = String(snapshot.envelope?.text ?? currentBase.text ?? '');
      localRevision = snapshot.localRevision ?? null;
      transformed = null;
    }
    if (!transformed) return { outcome:'conflict', message:'The Base changed while this command was being prepared. Retry it on the newest draft.' };
    if (request?.payload?.expectedViewOrder && JSON.stringify(transformed.definition?.views?.map(view => view.id)) !== JSON.stringify(request.payload.expectedViewOrder)) {
      return { outcome:'conflict', message:'The saved view changed. Reopen its menu and retry.' };
    }
    const latest = getNotesFeature()?.getDraftSnapshot?.(base.id) || null;
    if (latest && localRevision != null && latest.localRevision !== localRevision) {
      return { outcome:'conflict', message:'The Base changed while this command was being prepared. Retry it on the newest draft.' };
    }
    const revision = snapshot?.expectedRevision?.value ?? currentBase.head ?? null;
    const definitionRevision = transformed.definitionRevision ?? localRevision ?? request?.definitionRevision ?? null;
    if (!transformed.changed) return { outcome:'unchanged', definition:transformed.definition, definitionRevision, revision:transformed.revision, source:transformed.source, baseLocalRevision:localRevision };
    const receipt = await saveDocument({ ...currentBase, head:revision }, transformed.source, false, 'notes', {
      returnReceipt:true,
      // A clean authoritative snapshot supplies the CAS head but must not be
      // treated as an explicit conflict rebase. Dirty snapshots retain their
      // local composition/rebase semantics.
      snapshot:draftSnapshot,
      baseRevision:revision,
      scope:request?.scope || null,
    });
    return { ...receipt, definition:transformed.definition, definitionRevision:receipt?.localRevision ?? receipt?.acknowledgedLocalRevision ?? definitionRevision, baseLocalRevision:localRevision, source:transformed.source };
  }

  function applyBaseCellsToEnvelope(source, rowCells, envelope = {}) {
    const properties = { ...(envelope.properties || {}) };
    let content = String(envelope.text ?? source.text ?? '');
    const markdownSource = source.kind === 'markdown' && source.format !== 'copal-note-v1';
    let skipped = 0;
    for (const cell of rowCells) {
      if (cell.readOnly === true || cell.editorKind === 'readonly' || String(cell.columnKey || '').startsWith('file.')) { skipped += 1; continue; }
      let value = cell.value;
      if (cell.editorKind === 'checkbox') value = value === true || value === 'true';
      else if (cell.editorKind === 'number') value = String(value).trim() === '' ? null : Number(value);
      else if (cell.editorKind === 'list') value = String(value).split(',').map((item) => item.trim()).filter(Boolean);
      const property = canonicalSourceProperty(cell.columnKey);
      if (String(property).startsWith('formula.')) { skipped += 1; continue; }
      if (markdownSource) content = setFrontmatterProperty(content, property, value, { clear:cell.clear === true });
      else if (cell.clear === true) delete properties[property];
      else properties[property] = value;
    }
    return { envelope:{ text:content, properties, relations:envelope.relations || [], extensions:envelope.extensions }, skipped };
  }

  function pasteFailureKind(receipt, retryState = null) {
    if (receipt?.outcome === 'conflict' || receipt?.status === 409) return 'conflict';
    return retryState?.replayable === true ? 'replay' : 'none';
  }

  function pasteReceipt(value) {
    if (value === true) return { outcome:'applied' };
    return value && typeof value === 'object' ? value : { outcome:'failed', message:'The source did not return a save receipt.' };
  }

  function pastePartialResult(base, receipts, failures, skipped) {
    if (!failures.length) return skipped ? { ...(receipts.at(-1)?.receipt || { outcome:'unchanged' }), receipts, skipped } : { ...(receipts.at(-1)?.receipt || { outcome:'unchanged' }), receipts };
    const replayable = failures.filter((failure) => failure.retryKind === 'replay');
    const conflicts = failures.filter((failure) => failure.retryKind === 'conflict');
    const result = { outcome:'partial', receipts, failures, skipped };
    if (replayable.length) result.retry = () => retryBaseCellFailures(base, replayable, 'replay');
    if (conflicts.length) result.reviewConflict = () => retryBaseCellFailures(base, conflicts, 'rebase');
    return result;
  }

  async function retryBaseCellFailures(base, failedRows, mode) {
    const receipts = []; const failures = []; let skipped = 0;
    for (const failure of failedRows) {
      const cells = failure.cells || [];
      const { source, snapshot, reason } = baseSourceForRow(failure);
      let receipt;
      if (!source) receipt = { outcome:'failed', message:reason || 'The source row is no longer available.' };
      else if (mode === 'replay') {
        // ResourceBuffer.flush() reuses the immutable pending action and base;
        // do not queue the cell envelope again after an uncertain response.
        receipt = pasteReceipt(await getNotesFeature()?.retryDocumentSave?.(source.id));
      } else {
        const remote = failure.remote;
        const remoteHead = String(remote?.head || '');
        if (!remoteHead) receipt = { outcome:'conflict', message:'The latest source head is unavailable; compare it again.', remote };
        else {
          const remoteEnvelope = { text:remote.text ?? source.text ?? '', properties:remote.properties || {}, relations:remote.relations || [], extensions:remote.extensions };
          const transformed = applyBaseCellsToEnvelope(source, cells, remoteEnvelope);
          skipped += transformed.skipped;
          receipt = pasteReceipt(await getNotesFeature()?.rebaseDocumentAtRevision?.(source.id, { kind:'copalHead', value:remoteHead }, transformed.envelope, { sheet:true }));
        }
      }
      const entry = { rowKey:failure.rowKey, documentId:failure.documentId, resourceKey:failure.resourceKey, sourceId:source?.id || failure.sourceId, cells, receipt };
      receipts.push(entry);
      if (!['applied', 'unchanged', 'queued'].includes(receipt.outcome)) failures.push({ ...entry, ...receipt, retryKind:pasteFailureKind(receipt, getNotesFeature()?.documentRetryState?.(source?.id)), cells });
    }
    return pastePartialResult(base, receipts, failures, skipped);
  }

  async function applyBaseCells(base, cells = []) {
    const grouped = new Map();
    let skipped = 0;
    for (const cell of cells) {
      const identity = cellResourceIdentity(cell);
      if (!grouped.has(identity)) grouped.set(identity, []);
      grouped.get(identity).push(cell);
    }
    const receipts = []; const failures = [];
    for (const [, rowCells] of grouped) {
      const row = rowCells[0]; const { source, snapshot, reason } = baseSourceForRow(row);
      if (!source) { failures.push({ rowKey:row.rowKey, documentId:row.documentId, resourceKey:row.resourceKey, cells:rowCells, retryKind:'none', outcome:'failed', message:reason || 'The source row is no longer available.' }); continue; }
      const transformed = applyBaseCellsToEnvelope(source, rowCells, snapshot?.envelope || { text:source.text || '', properties:source.properties || {}, relations:source.relations || [] });
      skipped += transformed.skipped;
      let receipt;
      try {
        getNotesFeature()?.queueSave?.({ ...source, properties:transformed.envelope.properties, relations:transformed.envelope.relations, extensions:transformed.envelope.extensions }, transformed.envelope.text, { baseRevision:snapshot?.expectedRevision?.value, origin:'sheet-cell', history:true, sheet:true });
        receipt = { outcome:'queued', localRevision:getNotesFeature()?.getDraftSnapshot?.(source.id)?.localRevision };
      } catch (error) { receipt = { outcome:'failed', message:error.message }; }
      const entry = { rowKey:row.rowKey, documentId:row.documentId, resourceKey:row.resourceKey, sourceId:source.id, cells:rowCells, receipt };
      receipts.push(entry);
      if (!['applied', 'unchanged', 'queued'].includes(receipt.outcome)) failures.push({ ...entry, ...receipt, retryKind:pasteFailureKind(receipt, getNotesFeature()?.documentRetryState?.(source.id)) });
    }
    return pastePartialResult(base, receipts, failures, skipped);
  }

  function createBaseSheetAdapter() {
    return {
        query:async (doc, request) => {
        const viewParam = request.viewId ? `&view=${encodeURIComponent(request.viewId)}` : '';
        const queryParam = request.query?.text ? `&query=${encodeURIComponent(request.query.text)}` : '';
        const draft = getNotesFeature()?.getDraftSnapshot?.(doc.id);
        if (draft?.envelope?.text != null) {
          return api(`/bases/${encodeURIComponent(doc.id)}/query/preview?view=${encodeURIComponent(request.viewId || '')}&query=${encodeURIComponent(request.query?.text || '')}&page=1&page_size=100`, {
            method:'POST', body:JSON.stringify({ source:String(draft.envelope.text), base:draft.expectedRevision?.value || null, definitionRevision:draft.localRevision == null ? request.definitionRevision == null ? null : Number(request.definitionRevision) : Number(draft.localRevision) }), signal:request.signal,
          }, request.scope?.workspace || saveScope().workspace);
        }
        return api(`/bases/${encodeURIComponent(doc.id)}/query?page=1&page_size=100${viewParam}${queryParam}`, { signal:request.signal }, request.scope?.workspace || saveScope().workspace);
      },
      canWriteCell:(row) => {
        const { source } = baseSourceForRow(row);
        return !!source && !source.readOnly && !row.readOnly;
      },
      cellEdit:(doc, request) => applyBaseCells(doc, [{ rowKey:commandRowKey(request.row), documentId:request.row?.documentId ?? request.row?.id, resourceKey:request.row?.resourceKey || request.row?.resource?.key || null, columnKey:request.column.property, value:request.value, editorKind:request.column.type }]),
      clear:(doc, cells) => applyBaseCells(doc, cells),
      paste:(doc, preview) => applyBaseCells(doc, preview.cells),
      command:async (doc, request) => {
        const property = canonicalSourceProperty(request.payload?.property || request.view?.columns?.[0]?.property);
        if (request.command === 'add-view' || request.command === 'duplicate-view' || request.command === 'rename-view' || request.command === 'remove-view' || request.command === 'reorder-view') {
          return transformBaseCommand(doc, request, { action:request.command, view_id:request.payload?.viewId || request.viewId, name:request.payload?.name, view_type:request.payload?.viewType, new_view_id:request.payload?.newViewId, from_index:request.payload?.fromIndex, to_index:request.payload?.toIndex });
        }
        if (!property && !['set-filter'].includes(request.command)) return { outcome:'failed', message:'The selected column is unavailable.' };
        if (request.command === 'filter') return transformBaseCommand(doc, request, { action:'set-filter', view_id:request.viewId, scope:'view', filter:request.payload?.filter || null });
        if (request.command === 'group') return transformBaseCommand(doc, request, { action:'set-grouping', view_id:request.viewId, property:request.payload?.groupBy || property });
        if (request.command === 'columns') return transformBaseCommand(doc, request, { action:'set-column-visibility', view_id:request.viewId, property, visible:request.payload?.visible !== false });
        if (request.command === 'column-label') return transformBaseCommand(doc, request, { action:'label-column', view_id:request.viewId, property, label:request.payload?.label });
        if (request.command === 'column-summary') return transformBaseCommand(doc, request, { action:'set-summary', view_id:request.viewId, property, operation:request.payload?.operation || 'count' });
        if (request.command === 'column-width') return transformBaseCommand(doc, request, { action:'resize-column', view_id:request.viewId, property, width:Math.max(80, Math.min(600, Math.round(Number(request.payload?.width) || 120))) });
        if (request.command === 'reorder-column') {
          const columns = request.view?.columns || [];
          const fromIndex = columns.findIndex((item) => item.property === request.payload?.fromProperty);
          const toIndex = columns.findIndex((item) => item.property === request.payload?.toProperty);
          if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return { outcome:'failed', message:'The column changed before reorder was committed.' };
          return transformBaseCommand(doc, request, { action:'reorder-column', view_id:request.viewId, from_index:fromIndex, to_index:toIndex });
        }
        if (request.command === 'reorder-sort') return transformBaseCommand(doc, request, { action:'reorder-sort', view_id:request.viewId, from_index:request.payload?.fromIndex, to_index:request.payload?.toIndex });
        if (request.command !== 'sort') return { outcome:'unavailable', message:'This typed sheet command is unavailable.' };
        const currentSort = (request.view?.sorts || []).find((item) => item.property === property);
        const direction = currentSort?.direction === 'asc' ? 'desc' : currentSort?.direction === 'desc' ? 'none' : 'asc';
        return transformBaseCommand(doc, request, {
          action:'set-sort', view_id:request.viewId, property, direction,
          replace:request.payload?.additive !== true,
        });
      },
        columnMenu:async (doc, column, controller) => {
        const menu = h('dialog', { class:'copal-dialog copal-sheet-column-menu-dialog' }, h('h2', { text:`${column.label} column` }));
        const run = (command, payload = {}) => { menu.close(); void controller.command(command, { property:column.property, ...payload }); };
        const currentView = controller.getState().definition.views.find((item) => item.id === controller.getState().viewId);
        const sortIndex = (currentView?.sorts || []).findIndex((item) => item.property === column.property);
        const sortCount = currentView?.sorts?.length || 0;
        const columnIndex = (currentView?.columns || []).findIndex((item) => item.property === column.property);
        const columnCount = currentView?.columns?.length || 0;
        menu.append(h('div', { class:'copal-dialog-actions' },
          h('button', { class:'copal-btn', text:'Sort', onclick:() => run('sort') }),
          h('button', { class:'copal-btn', text:'Add sort priority', onclick:() => run('sort', { additive:true }) }),
          h('button', { class:'copal-btn', text:'Move sort priority up', disabled:sortIndex <= 0, onclick:() => run('reorder-sort', { fromIndex:sortIndex, toIndex:Math.max(0, sortIndex - 1) }) }),
          h('button', { class:'copal-btn', text:'Move sort priority down', disabled:sortIndex < 0 || sortIndex >= sortCount - 1, onclick:() => run('reorder-sort', { fromIndex:sortIndex, toIndex:Math.min(sortCount - 1, sortIndex + 1) }) }),
          h('button', { class:'copal-btn', text:'Move column left', 'aria-label':`Move ${column.label} column left`, disabled:columnIndex <= 0, onclick:() => run('reorder-column', { fromProperty:column.property, toProperty:currentView?.columns?.[columnIndex - 1]?.property }) }),
          h('button', { class:'copal-btn', text:'Move column right', 'aria-label':`Move ${column.label} column right`, disabled:columnIndex < 0 || columnIndex >= columnCount - 1, onclick:() => run('reorder-column', { fromProperty:column.property, toProperty:currentView?.columns?.[columnIndex + 1]?.property }) }),
          h('button', { class:'copal-btn', text:column.visible === false ? 'Show column' : 'Hide column', onclick:() => run('columns', { visible:column.visible === false }) }),
          h('button', { class:'copal-btn', text:'Group by this', onclick:() => run('group', { groupBy:column.property }) }),
          h('button', { class:'copal-btn', text:'Count summary', onclick:() => run('column-summary', { operation:'count' }) }),
          h('button', { class:'copal-btn', text:'Rename label', onclick:async () => { const label = await styledPrompt('Column label', { title:'Rename column', defaultValue:column.label, confirmText:'Save', maxLength:128 }); if (label?.trim()) run('column-label', { label:label.trim() }); } }),
        ));
        wireDialog(menu); document.body.append(menu); menu.showModal(); menu.querySelector('button:not([disabled])')?.focus({ preventScroll:true });
        },
      columnResize:(doc, column, width, controller, sheetState) => {
        const view = sheetState.definition?.views?.find((item) => item.id === sheetState.viewId);
        if (!view?.columns?.some((item) => item.property === column.property) || !Number.isFinite(Number(width))) return { outcome:'failed', message:'The column changed before resize was committed.' };
        return controller.command('column-width', { property:column.property, width });
      },
      columnReorder:(doc, fromProperty, toProperty, controller, sheetState, payloadScope) => {
        if (JSON.stringify(payloadScope) !== JSON.stringify(sheetState.scope)) return { outcome:'failed', message:'The column drag came from a different scope.' };
        const view = sheetState.definition?.views?.find((item) => item.id === sheetState.viewId);
        if (!view?.columns?.some((item) => item.property === fromProperty) || !view.columns.some((item) => item.property === toProperty) || fromProperty === toProperty) return { outcome:'failed', message:'The column changed before reorder was committed.' };
        return controller.command('reorder-column', { fromProperty, toProperty });
      },
      viewCommand:async (doc, action, view, controller) => {
        const scope = saveScope();
        const definition = controller.getState().definition;
        const views = definition?.views || [];
        const viewIndex = views.findIndex((item) => item.id === view?.id);
        const capturedView = views[viewIndex];
        const isCurrent = () => sameSaveScope(scope, saveScope()) && controller.getState().definition === definition
          && !doc.readOnly && !getDocuments().find(item => String(item.id) === String(doc.id))?.readOnly;
        const run = async (command, payload) => {
          const result = await controller.command(command, { ...payload, isCurrent });
          if (result?.message && ['conflict', 'failed'].includes(result.outcome) && sameSaveScope(scope, saveScope())) setStatus(result.message, true);
          return result;
        };
        if (action === 'rename-view' && capturedView && isCurrent()) {
          const name = await styledPrompt('Rename view', { title:'Rename saved view', defaultValue:capturedView.name, confirmText:'Save', maxLength:128 });
          if (!name?.trim() || !isCurrent()) return;
          return run(action, { viewId:capturedView.id, name:name.trim() });
        }
        if (action === 'add-view') {
          const menu = h('dialog', { class:'copal-dialog copal-sheet-view-create-menu' }, h('h2', { text:'Add saved view' }));
          const name = h('input', { value:'Table 2', 'aria-label':'View name', maxlength:'128' });
          const type = h('select', { 'aria-label':'View type' });
          for (const value of VIEW_TYPES) type.append(h('option', { value, text:value.charAt(0).toUpperCase() + value.slice(1) }));
          const create = () => { const value = name.value.trim(); if (!value) return; menu.close(); void controller.command(action, { name:value, viewType:type.value }); };
          menu.append(h('label', { text:'View name' }), name, h('label', { text:'View type' }), type, h('div', { class:'copal-dialog-actions' }, h('button', { class:'copal-btn', text:'Cancel', onclick:() => menu.close() }), h('button', { class:'copal-btn primary', text:'Create', onclick:create })));
          wireDialog(menu); document.body.append(menu); menu.showModal(); name.focus(); return;
        }
        if (!capturedView || !isCurrent()) return false;
        const viewId = capturedView.id;
        if (action === 'duplicate-view') return run(action, { viewId, name:`${capturedView.name} copy` });
        if (action === 'move-view-left' || action === 'move-view-right') {
          const toIndex = viewIndex + (action === 'move-view-left' ? -1 : 1);
          if (toIndex < 0 || toIndex >= views.length) return false;
          const expectedViewOrder = views.map(item => item.id);
          expectedViewOrder.splice(toIndex, 0, expectedViewOrder.splice(viewIndex, 1)[0]);
          return run('reorder-view', { viewId, fromIndex:viewIndex, toIndex, expectedViewOrder });
        }
        if (action === 'remove-view' && views.length > 1) {
          if (!await styledConfirm(`Delete view "${capturedView.name}"?`, { title:'Delete Base view', confirmText:'Delete view', danger:true }) || !isCurrent()) return false;
          return run(action, { viewId });
        }
        return false;
      },
      toolbar:async (doc, action, controller) => {
        const selectedState = controller.getState();
        const activeView = selectedState.definition?.views?.find((item) => item.id === selectedState.viewId) || selectedState.definition?.views?.[0];
        const columns = activeView?.columns || [];
        if (!columns.length) return { outcome:'unavailable', message:'This view has no columns to configure.' };
        const selected = selectedState.selected?.focus?.columnKey;
        const picker = h('select', { 'aria-label':'Column' }, ...columns.map((column) => h('option', { value:column.property, text:column.label, selected:column.property === selected })));
        const menu = h('dialog', { class:'copal-dialog copal-sheet-toolbar-menu' }, h('h2', { text:`Configure ${action}` }));
        const run = (command, payload = {}) => { menu.close(); void controller.command(command, payload); };
        if (action === 'filter') {
          const operator = h('select', { 'aria-label':'Filter operator' }, ...['exists', 'equals', 'contains'].map((value) => h('option', { value, text:value }))); const value = h('input', { 'aria-label':'Filter value', placeholder:'Value (optional)' });
          menu.append(h('label', { text:'Column' }), picker, h('label', { text:'Operator' }), operator, h('label', { text:'Value' }), value, h('div', { class:'copal-dialog-actions' }, h('button', { class:'copal-btn', text:'Cancel', onclick:() => menu.close() }), h('button', { class:'copal-btn primary', text:'Apply', onclick:() => run('filter', { filter:{ property:picker.value, operator:operator.value, ...(operator.value === 'exists' ? {} : { value:value.value }) } }) })));
        } else if (action === 'sort') {
          menu.append(h('label', { text:'Column' }), picker, h('p', { class:'copal-dialog-hint', text:'Apply cycles ascending, descending, and unsorted.' }), h('div', { class:'copal-dialog-actions' }, h('button', { class:'copal-btn', text:'Cancel', onclick:() => menu.close() }), h('button', { class:'copal-btn primary', text:'Apply', onclick:() => run('sort', { property:picker.value }) })));
        } else if (action === 'group') {
          menu.append(h('label', { text:'Group rows by' }), picker, h('div', { class:'copal-dialog-actions' }, h('button', { class:'copal-btn', text:'Cancel', onclick:() => menu.close() }), h('button', { class:'copal-btn primary', text:'Apply', onclick:() => run('group', { groupBy:picker.value }) })));
        } else if (action === 'columns') {
          menu.append(h('label', { text:'Column to show or hide' }), picker, h('div', { class:'copal-dialog-actions' }, h('button', { class:'copal-btn', text:'Cancel', onclick:() => menu.close() }), h('button', { class:'copal-btn primary', text:'Apply', onclick:() => { const column = columns.find((item) => item.property === picker.value); run('columns', { property:picker.value, visible:column?.visible === false }); } })));
        } else return { outcome:'unavailable', message:'This typed sheet command is unavailable.' };
        wireDialog(menu); document.body.append(menu); menu.showModal(); return { outcome:'menu' };
      },
      overflow:(doc, controller, sheetState, leafId) => {
        const dialog = h('dialog', { class:'copal-dialog copal-sheet-overflow', 'data-sheet-leaf-id':leafId || '' }, h('h2', { text:`${doc.name} sheet` }));
        const actions = [
          ['Rename', () => renameBaseDocument(doc, () => getNotesFeature()?.render?.())],
          ['Duplicate', () => duplicateBaseDocument(doc, () => getNotesFeature()?.render?.())],
          ['History', () => showHistory(doc)],
          ['Open raw source', () => getNotesFeature()?.open?.(doc.id, { mode:'source', leafId })],
          ['Move to trash', () => deleteDocument(doc)],
        ];
        dialog.append(h('div', { class:'copal-dialog-actions' }, ...actions.map(([label, run], index) => h('button', { class:`copal-btn${index === actions.length - 1 ? ' danger' : ''}`, text:label, onclick:() => { dialog.close(); void run(); } }))));
        wireDialog(dialog); document.body.append(dialog); dialog.showModal();
      },
    };
  }

  return { renderBases, sheetAdapter:createBaseSheetAdapter(), suspend };
}
