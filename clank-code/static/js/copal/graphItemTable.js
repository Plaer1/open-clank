// Keep the source's original nodes for inspection and navigation. Only a page of
// buttons is mounted, even when the map exposes thousands of connections.
export function mountGraphItemTable({mount, nodes = [], edges = [], select, open, rowsPerPage = () => 50, state = {}}) {
  const doc = mount.ownerDocument;
  const make = (tag, text) => {
    const element = doc.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (label, action) => {
    const control = make('button', label);
    control.type = 'button';
    control.className = 'copal-btn';
    control.addEventListener('click', action);
    return control;
  };
  const panel = make('section');
  if (!mount.classList.contains('code-map-table-panel')) panel.className = 'code-map-table-panel';
  const kinds = make('select');
  kinds.setAttribute('aria-label', 'Table contents');
  for (const [id, label] of [['items','Items'],['edges','Connections']]) {
    const option = make('option', label);
    option.value = id;
    kinds.append(option);
  }
  const search = make('input');
  search.type = 'search';
  search.placeholder = 'Search this table';
  search.setAttribute('aria-label', search.placeholder);
  const table = make('table');
  table.className = 'code-map-table';
  const head = table.createTHead();
  const body = table.createTBody();
  const status = make('span');
  status.setAttribute('role','status');
  kinds.value = state.kind === 'edges' ? 'edges' : 'items';
  search.value = state.query || '';
  let page = Number.isInteger(state.page) ? state.page : 0, selectedId = null;
  let byId = new Map();
  let degrees = new Map();
  const previous = button('Previous', () => { page--; render(); });
  const next = button('Next', () => { page++; render(); });
  const controls = make('div');
  controls.className = 'copal-graph-controls';
  controls.append(kinds, search, previous, status, next);
  panel.append(controls, table);
  mount.append(panel);

  function itemButton(node) {
    const pick = button(node.label, () => select(node));
    pick.dataset.graphItemId = node.id;
    pick.setAttribute('aria-pressed', String(node.id === selectedId));
    return pick;
  }
  function render() {
    const focus = body.contains(doc.activeElement) ? doc.activeElement?.dataset.graphItemId : null;
    const pageSize = Math.max(1, Math.floor(rowsPerPage()));
    const connections = kinds.value === 'edges';
    const query = search.value.trim().toLocaleLowerCase();
    const rows = connections ? edges : nodes;
    const label = id => byId.get(id)?.label ?? id;
    const matches = query ? rows.filter(row => {
      const values = connections ? [label(row.from),row.type ?? row.relation,label(row.to)] : [row.label,row.symbol_kind ?? row.kind];
      return values.some(value => String(value ?? '').toLocaleLowerCase().includes(query));
    }) : rows;
    page = Math.max(0, Math.min(page, Math.ceil(matches.length / pageSize)-1));
    Object.assign(state, {kind:kinds.value, query:search.value, page});
    const start = page * pageSize;
    const end = Math.min(start + pageSize, matches.length);
    previous.disabled = !page;
    next.disabled = end === matches.length;
    status.textContent = matches.length ? `${start+1}–${end} / ${matches.length}` : 'No items match the active graph filters.';
    head.replaceChildren();
    const header = head.insertRow();
    for (const title of connections ? ['Source','Relationship','Target'] : ['Name','Kind','Loaded relationships',...(open ? ['Actions'] : [])]) {
      const th = make('th',title);
      th.scope = 'col';
      header.append(th);
    }
    body.replaceChildren();
    for (const row of matches.slice(start,end)) {
      const tr = body.insertRow();
      if (connections) {
        const endpoint = id => byId.has(id) ? itemButton(byId.get(id)) : doc.createTextNode(label(id));
        tr.insertCell().append(endpoint(row.from));
        tr.insertCell().textContent = row.type ?? row.relation;
        tr.insertCell().append(endpoint(row.to));
      } else {
        tr.insertCell().append(itemButton(row));
        tr.insertCell().textContent = row.symbol_kind ?? row.kind;
        tr.insertCell().textContent = degrees.get(row.id) || 0;
        if (open) tr.insertCell().append(button('Open', () => open(row)));
      }
    }
    if (focus) [...body.querySelectorAll('[data-graph-item-id]')].find(el => el.dataset.graphItemId === focus)?.focus({preventScroll:true});
  }
  const reset = () => { page = 0; render(); };
  kinds.addEventListener('change',reset);
  search.addEventListener('input',reset);
  function update(visibleNodes, visibleEdges, selected) {
    nodes = visibleNodes;
    edges = visibleEdges;
    selectedId = selected;
    degrees = new Map();
    for (const edge of edges) {
      degrees.set(edge.from,(degrees.get(edge.from) || 0) + 1);
      if (edge.to !== edge.from) degrees.set(edge.to,(degrees.get(edge.to) || 0) + 1);
    }
    byId = new Map(nodes.map(node => [node.id,node]));
    render();
  }
  update(nodes,edges,null);
  return { update, reset() { page = 0; search.value = ''; kinds.value = 'items'; update([],[],null); }, dispose:() => panel.remove() };
}
