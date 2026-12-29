// Self-contained force layout for the Brain graph canvas (memory-trust
// metaplan T4). Pure math, no DOM, no external libs — node-testable.
// Deterministic: seeded ring start + fixed iteration count, so the same
// graph always settles into the same picture.

export function forceLayout(nodes, edges, options = {}) {
  const width = options.width || 800;
  const height = options.height || 600;
  const iterations = options.iterations ?? 120;
  const count = nodes.length;
  const positions = new Map();
  if (!count) return positions;

  // Seed on a ring (deterministic — no randomness, stable pictures).
  const cx = width / 2;
  const cy = height / 2;
  const seedRadius = Math.min(width, height) * 0.35;
  nodes.forEach((node, index) => {
    const angle = (index / count) * Math.PI * 2;
    positions.set(node.id, {
      x: cx + seedRadius * Math.cos(angle),
      y: cy + seedRadius * Math.sin(angle),
    });
  });
  if (count === 1) {
    positions.set(nodes[0].id, { x: cx, y: cy });
    return positions;
  }

  const ids = nodes.map((n) => n.id);
  const springs = edges
    .filter((e) => positions.has(e.src_id) && positions.has(e.dst_id))
    .map((e) => [e.src_id, e.dst_id]);

  const area = width * height;
  const k = Math.sqrt(area / count) * 0.6; // ideal spacing
  let temperature = Math.min(width, height) * 0.1;
  const cool = temperature / (iterations + 1);

  for (let step = 0; step < iterations; step++) {
    const disp = new Map(ids.map((id) => [id, { x: 0, y: 0 }]));

    // Repulsion between every pair.
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        const a = positions.get(ids[i]);
        const b = positions.get(ids[j]);
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let dist = Math.hypot(dx, dy) || 0.01;
        const force = (k * k) / dist;
        dx /= dist; dy /= dist;
        const da = disp.get(ids[i]);
        const db = disp.get(ids[j]);
        da.x += dx * force; da.y += dy * force;
        db.x -= dx * force; db.y -= dy * force;
      }
    }

    // Spring attraction along edges.
    for (const [srcId, dstId] of springs) {
      const a = positions.get(srcId);
      const b = positions.get(dstId);
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      let dist = Math.hypot(dx, dy) || 0.01;
      const force = (dist * dist) / k;
      dx /= dist; dy /= dist;
      const da = disp.get(srcId);
      const db = disp.get(dstId);
      da.x -= dx * force; da.y -= dy * force;
      db.x += dx * force; db.y += dy * force;
    }

    // Gentle pull toward center keeps disconnected components on screen.
    for (const id of ids) {
      const p = positions.get(id);
      const d = disp.get(id);
      d.x += (cx - p.x) * 0.02;
      d.y += (cy - p.y) * 0.02;
    }

    for (const id of ids) {
      const p = positions.get(id);
      const d = disp.get(id);
      const len = Math.hypot(d.x, d.y) || 0.01;
      const clamped = Math.min(len, temperature);
      p.x += (d.x / len) * clamped;
      p.y += (d.y / len) * clamped;
      p.x = Math.max(20, Math.min(width - 20, p.x));
      p.y = Math.max(20, Math.min(height - 20, p.y));
    }
    temperature -= cool;
  }
  return positions;
}

// Hit test in GRAPH coordinates (caller converts screen → graph through
// its pan/zoom transform first). Nearest node within radius wins.
export function hitTest(positions, x, y, radius = 14) {
  let best = null;
  let bestDist = radius;
  for (const [id, p] of positions.entries()) {
    const dist = Math.hypot(p.x - x, p.y - y);
    if (dist <= bestDist) {
      best = id;
      bestDist = dist;
    }
  }
  return best;
}

// Tag histogram for the filter chips: [{tag, count}] sorted desc.
export function tagCounts(edges) {
  const counts = new Map();
  for (const edge of edges) {
    const tag = String(edge.tag || '');
    if (!tag) continue;
    counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

// Merge an expand() result into the working graph without duplicates.
export function mergeExpansion(graph, hits) {
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  const edgeIds = new Set(graph.edges.map((e) => e.id));
  for (const hit of hits || []) {
    if (hit.other && !nodeIds.has(hit.other.id)) {
      graph.nodes.push(hit.other);
      nodeIds.add(hit.other.id);
    }
    if (hit.edge && !edgeIds.has(hit.edge.id)) {
      graph.edges.push(hit.edge);
      edgeIds.add(hit.edge.id);
    }
  }
  return graph;
}

// Evidence remains attached to its authorized snapshot. Never infer inverse implications.
export function learningTrace(graph, id) {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const selected = nodes.get(id);
  if (!selected) return null;
  return {
    selected,
    incoming: graph.chains.filter(edge => edge.conclusion === id)
      .map(edge => edge.premises.map(key => nodes.get(key))),
    outgoing: graph.chains.filter(edge => edge.premises.includes(id))
      .map(edge => nodes.get(edge.conclusion)),
    conflicts: graph.conflicts.filter(pair => pair.includes(id))
      .map(pair => nodes.get(pair.find(key => key !== id))),
  };
}

export async function renderLearningTrace({panel, session, account, workspace, current, signal, element, control, files}) {
  const selectedFiles = new Map();
  let request = 0;
  const status = element('p', 'Loading saved learning evidence…');
  status.setAttribute('role', 'status');
  const search = element('input');
  search.type = 'search';
  search.placeholder = 'Find an excerpt or an answer';
  search.maxLength = 512;
  search.setAttribute('aria-label', search.placeholder);
  const source = element('select');
  source.setAttribute('aria-label', 'Evidence source');
  const content = element('div');
  const detail = element('div');
  detail.tabIndex = -1;

  const read = async () => {
    if (!current()) throw Error('Chat changed');
    const filter = source.value ? '&source=' + encodeURIComponent(source.value) : '';
    const response = await fetch('/api/codex/sessions/' + encodeURIComponent(session) + '/learning-evidence?view=graph&limit=250' + filter,
      {method:'POST', cache:'no-store', signal, headers:{'Content-Type':'application/json'},
       body:JSON.stringify([...selectedFiles.values()])});
    if (!response.ok || !current()) throw Error('Evidence unavailable');
    return response.json();
  };

  async function load() {
    const ticket = ++request;
    detail.replaceChildren();
    content.replaceChildren();
    const live = () => ticket === request && current() && panel.contains(content);
    try {
      const {graph, items} = await read();
      if (!live()) return;
      const observations = new Map(items.map(row => [row.id, row]));
      const all = element('option', 'All sources');
      all.value = '';
      if (!source.value) {
        source.replaceChildren(all);
        for (const label of new Set(items.map(row => row.source))) {
          const option = element('option', label);
          option.value = label;
          source.append(option);
        }
      }
      const missing = graph.coverage.filter(x => ['image_only', 'failed'].includes(x.status)).length;
      function trace(id) {
        if (!live()) return;
        const {selected, incoming, outgoing, conflicts} = learningTrace(graph, id);
        detail.replaceChildren(element('h4', selected.text));
        for (const [title, linked] of [...incoming.map(group => ['Requires all', group]),
             ['Used by', outgoing], ['Possible contradiction', conflicts]]) {
          if (linked.length) detail.append(element('p', title), ...linked.map(pick));
        }
        for (const key of selected.provenance) {
          const row = observations.get(key);
          if (row) detail.append(element('details', '', element('summary',
            [row.source, row.speaker, row.kind, row.timestamp ? new Date(row.timestamp).toLocaleString() : 'Undated'].join(' · ')),
            element('p', row.text), element('small', 'Revision ' + row.revision)));
        }
        const groups = incoming.length ? incoming : [[]];
        groups.forEach((group, index) => {
          const button = control(groups.length > 1 ? 'Practice chain ' + (index + 1) : 'Practice this claim', async () => {
            button.disabled = true;
            try {
              const fresh = await read();
              if (!live()) return;
              const now = learningTrace(fresh.graph, id);
              if (!now || JSON.stringify(now) !== JSON.stringify({selected,incoming,outgoing,conflicts})) {
                await load();
                return;
              }
              document.dispatchEvent(new CustomEvent('openclank:practice-target', {detail:{
                session_id:session, account_id:account, target:id, text:selected.text,
                premises:group.map(p => p.text), sources:selected.sources,
              }}));
            } catch {
              if (live()) { detail.replaceChildren(); content.replaceChildren(); status.textContent = 'Source changed. Refresh evidence.'; }
            } finally { button.disabled = false; }
          });
          const performance = graph.performance[id];
          if (performance && !index) detail.append(element('p',
            performance.independent + ' independent · ' + performance.assisted + ' assisted · ' +
            performance.incorrect + ' incorrect · ' + performance.ungraded + ' ungraded'));
          detail.append(button);
        });
        detail.focus();
      }
      function pick(node) { return control(node.text, () => trace(node.id)); }
      function filter() {
        if (!live()) return;
        detail.replaceChildren();
        const needle = search.value.toLowerCase();
        const rows = items.filter(row => (!source.value || row.source === source.value) &&
          (row.text + ' ' + (row.reasoning || '')).toLowerCase().includes(needle));
        const visible = new Set(rows.map(row => row.id));
        const nodes = graph.nodes.filter(n => n.provenance.some(id => visible.has(id)))
          .sort((a,b) => a.cluster.localeCompare(b.cluster));
        status.textContent = rows.length + ' records · ' + nodes.length + ' claims · ' + missing +
          ' unread spans. Explanations show exposure only. Up to 250 recent records.';
        const list = element('ol');
        for (const row of rows.slice().reverse()) {
          const grade = row.kind === 'attempt' ? (row.correct === true ? 'correct' : row.correct === false ? 'incorrect' : 'ungraded') : '';
          list.append(element('li', '', element('details', '', element('summary',
            [row.kind, row.speaker, grade, row.assistance, row.confidence != null ? 'Confidence ' + row.confidence : '',
             row.timestamp ? new Date(row.timestamp).toLocaleString() : 'Undated'].filter(Boolean).join(' · ')),
            element('p', row.text), element('p', row.reasoning || ''), element('small', row.source + ' · ' + row.target))));
        }
        content.replaceChildren(element('h4','Related claims'), ...nodes.map(pick), element('h4','History'), list);
      }
      search.oninput = filter;
      source.onchange = load;
      filter();
    } catch {
      if (live()) status.textContent = 'Evidence unavailable. Check saved chat, memory settings and source access.';
    }
  }
  const add = control('Add a note or file', async () => {
    if (!current() || selectedFiles.size >= 4) return;
    const {createResourcePicker} = await import('../copal/resourcePicker.js');
    if (!current()) return;
    const picker = createResourcePicker({client:files, purpose:'file', accountScope:account, workspaceScope:workspace,
      signal, isOriginCurrent:current, rootLabel:'Choose a text file or note',
      isCompatible: row => row.revision ? '' : 'Choose a revisioned file.',
      onSelect: row => {
        if (!current() || !row.revision || !row.ref) return false;
        source.value = '';
        selectedFiles.set(row.resourceId, {ref:row.ref, revision:row.revision});
        add.disabled = selectedFiles.size >= 4;
        void load();
        return true;
      }});
    await picker.open();
  });
  panel.replaceChildren(search, source, add, control('Clear files', () => {
    source.value = ''; selectedFiles.clear(); add.disabled = false; void load();
  }), control('Refresh', load), status, detail, content);
  await load();
}
