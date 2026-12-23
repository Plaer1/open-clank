import { normalizeGraphSettings } from './graphSettings.js';
import { cloneEnvelope, resourceKeyId } from './resourceModel.js';
import { buildReferenceIndex, resolveReference } from './markdownResources.js';

// Graph, Galaxy and structure are presentations of one scoped window.  The
// structure projection keeps its own local tree selection/camera state while
// sharing this mode envelope.  `mind` is a legacy saved-state alias that
// normalizes to `structure`; it is not a separate product identity.
export const GRAPH_MODES = ['guide', 'journal', 'wiki', 'structure', 'galaxy', 'code', 'memery'];
export const LEGACY_MODE_ALIAS = { mind:'structure', documents:'journal' };
const DEFAULT_MODE = 'guide';
export const isDocumentGraph = mode => mode === 'guide' || mode === 'journal' || mode === 'wiki';
export function graphCorpus(doc) {
  if (doc.kind === 'wiki' || doc.recordKind === 'wikiArticle') return 'wiki';
  return ['note','markdown'].includes(doc.kind) ? 'journal' : null;
}
const CAMERA = { x:0, y:0, w:1000, h:650 };

// Numbers use their IEEE-754 identity, not language-specific decimal printing.
// A selection is a predicate, never a display label or an inferred YAML type.
export function normalizePropertySelection(selection) {
  if (typeof selection === 'string') return { type:'legacy-string', value:selection };
  if (!selection || typeof selection !== 'object') return null;
  const { type, value } = selection;
  if (type === 'legacy-string' && typeof value === 'string') return { type, value };
  if (type === 'string' && typeof value === 'string' && value !== '') return { type, value };
  if (type === 'boolean' && typeof value === 'boolean') return { type, value };
  if (type === 'number' && typeof value === 'number' && Number.isFinite(value)) return { type, value:value || 0 };
  return null;
}

export function facetSelectionId(selection) {
  const normalized = normalizePropertySelection(selection);
  if (!normalized) return null;
  if (normalized.type === 'number') {
    const bytes = new DataView(new ArrayBuffer(8));
    bytes.setFloat64(0, normalized.value, false);
    return 'number:' + [...new Uint8Array(bytes.buffer)].map((value) => value.toString(16).padStart(2, '0')).join('');
  }
  return `${normalized.type}:${JSON.stringify(normalized.value)}`;
}

export function propertyFacetOption(value) {
  const selection = normalizePropertySelection({ type:typeof value, value });
  if (!selection || selection.type === 'legacy-string') return null;
  return { ...selection, id:facetSelectionId(selection), label:JSON.stringify(selection.value) };
}

export function facetSelectionLabel(selection) {
  const normalized = normalizePropertySelection(selection);
  if (!normalized) return 'Unavailable value';
  return normalized.type === 'legacy-string' ? `${JSON.stringify(normalized.value)} (legacy string match)` : JSON.stringify(normalized.value);
}

function propertySelections(values) {
  const selections = (Array.isArray(values) ? values : []).map(normalizePropertySelection).filter(Boolean);
  return [...new Map(selections.map((selection) => [facetSelectionId(selection), selection])).values()];
}

function markdownLineMap(source) {
  const text = String(source ?? '');
  const newline = text.match(/\r\n|\n|\r/)?.[0] || '\n';
  const lines = text.split(/\r\n|\n|\r/);
  const blocked = new Set();
  let frontmatter = false;
  let fence = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    const indent = (line.match(/^[ \t]*/) || [''])[0];
    if (index === 0 && /^\uFEFF?\s*---\s*$/.test(line)) { frontmatter = true; blocked.add(index); continue; }
    if (frontmatter) { blocked.add(index); if (/^\s*(---|\.\.\.)\s*$/.test(line)) frontmatter = false; continue; }
    if (fence) {
      blocked.add(index);
      const close = new RegExp(`^[ \\t]{0,3}${fence.char}{${fence.length},}[ \\t]*$`);
      if (close.test(line)) fence = null;
      continue;
    }
    if (/^[ \t]{4}/.test(line) || /^\t/.test(line)) { blocked.add(index); continue; }
    const opening = /^[ \t]{0,3}(`{3,}|~{3,})(?:[^`~]*)?$/.exec(line);
    if (opening) { fence = { char:opening[1][0], length:opening[1].length }; blocked.add(index); continue; }
    if (/^\s*>/.test(line)) blocked.add(index);
  }
  const entries = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (blocked.has(index)) continue;
    const atx = /^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*?)[ \t]*)?$/.exec(lines[index]);
    if (atx) {
      entries.push({ line:index + 1, level:atx[1].length, text:String(atx[2] || '').replace(/[ \t]+#+[ \t]*$/, '').trim(), kind:'atx' });
      continue;
    }
    if (index + 1 < lines.length && !blocked.has(index + 1) && lines[index].trim() && /^[ \t]*(=+|-+)[ \t]*$/.test(lines[index + 1])) {
      entries.push({ line:index + 1, level:lines[index + 1].trimStart().startsWith('=') ? 1 : 2, text:lines[index].trim(), kind:'setext' });
      blocked.add(index + 1);
    }
  }
  return { text, lines, newline, entries, blocked };
}

export function headingEntries(text) {
  return markdownLineMap(text).entries.map(({ line, level, text:headingText }) => ({ line, level, text:headingText }));
}

/**
 * Source-mapped document structure: headings plus ordinary list items.
 *
 * Bullets nest by their leading-indent depth so a document's branching map can
 * show nested bullet structure beside headings.  Ordered and unordered markers
 * are accepted.  Code fences, frontmatter/properties and literal code are
 * excluded; inside an open list a deeper indent is list nesting, not an
 * indented code block (CommonMark list continuation).
 */
export function structureEntries(text) {
  const map = markdownLineMap(text);
  const structure = [];
  // Fence/frontmatter bands are tracked here rather than taken from the shared
  // line map: that map also blocks indented code, which would wrongly drop
  // legitimately nested list items.
  const openList = [];
  const indentWidth = (line) => (line.match(/^[ \t]*/) || [''])[0].replace(/\t/g, '    ').length;
  // Bullets nest beneath the enclosing heading in one tree: a bullet's tree
  // level is the heading's level plus its indent depth, so structureTree can
  // stack headings and bullets through a single level comparison.
  let headingLevel = 0;
  let frontmatter = false;
  let fence = null;
  for (let index = 0; index < map.lines.length; index += 1) {
    const line = map.lines[index];
    if (index === 0 && /^\uFEFF?\s*---\s*$/.test(line)) { frontmatter = true; openList.length = 0; continue; }
    if (frontmatter) { if (/^\s*(---|\.\.\.)\s*$/.test(line)) frontmatter = false; continue; }
    if (fence) {
      const close = new RegExp(`^[ \\t]{0,3}${fence.char}{${fence.length},}[ \\t]*$`);
      if (close.test(line)) { fence = null; openList.length = 0; }
      continue;
    }
    const opening = /^[ \t]{0,3}(`{3,}|~{3,})(?:[^`~]*)?$/.exec(line);
    if (opening) { fence = { char:opening[1][0], length:opening[1].length }; openList.length = 0; continue; }
    if (/^\s*>/.test(line)) continue;
    const trimmed = line.trim();
    if (!trimmed) continue;
    const indent = indentWidth(line);
    const atx = /^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*?)[ \t]*)?$/.exec(line);
    if (atx) {
      openList.length = 0;
      headingLevel = atx[1].length;
      structure.push({ line:index + 1, level:headingLevel, text:String(atx[2] || '').replace(/[ \t]+#+[ \t]*$/, '').trim(), kind:'heading', marker:'atx' });
      continue;
    }
    const bullet = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(.*)$/.exec(line);
    if (bullet) {
      // Inside an open list a deeper indent nests.  Outside one, 4+ spaces is
      // literal code and must not become a fake bullet.
      const inList = openList.length > 0 && indent > openList[openList.length - 1];
      if (indent >= 4 && !inList) continue;
      while (openList.length && openList[openList.length - 1] >= indent) openList.pop();
      openList.push(indent);
      structure.push({
        line:index + 1,
        level:headingLevel + 1 + Math.floor(indent / 2),
        text:String(bullet[4] || '').trim(),
        kind:'bullet',
        ordered:/^\d/.test(bullet[2]),
        indent,
      });
      continue;
    }
    if (indent >= 4 && openList.length === 0) continue;
    openList.length = 0;
    if (index + 1 < map.lines.length && /^[ \t]*(=+|-+)[ \t]*$/.test(map.lines[index + 1]) && indent < 4) {
      const underline = map.lines[index + 1].trimStart();
      headingLevel = underline.startsWith('=') ? 1 : 2;
      structure.push({ line:index + 1, level:headingLevel, text:trimmed, kind:'heading', marker:'setext' });
    }
  }
  const seen = new Set();
  return structure.filter((entry) => (seen.has(entry.line) ? false : (seen.add(entry.line), true))).sort((left, right) => left.line - right.line);
}

export function structureTree(entries) {
  const roots = [];
  const stack = [];
  for (const entry of entries || []) {
    const node = { ...entry, children:[] };
    // Headings nest by heading level; bullets nest by indent depth under the
    // nearest enclosing node so one tree can hold both without a second parse.
    const level = entry.level;
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    if (stack.length) stack[stack.length - 1].children.push(node);
    else roots.push(node);
    stack.push(node);
  }
  return roots;
}

export function headingTree(entries) {
  const roots = [];
  const stack = [];
  for (const entry of entries || []) {
    const node = { ...entry, children:[] };
    while (stack.length && stack[stack.length - 1].level >= node.level) stack.pop();
    if (stack.length) stack[stack.length - 1].children.push(node);
    else roots.push(node);
    stack.push(node);
  }
  return roots;
}

// Heading mutations operate on the source text itself so newline style,
// Unicode, and Setext markers remain part of one atomic buffer transaction.
function sourceLines(source) {
  const text = String(source ?? '');
  const newline = text.match(/\r\n|\n|\r/)?.[0] || '\n';
  return { lines:text.split(/\r\n|\n|\r/), newline };
}

function headingAt(lines, line) {
  const mapped = markdownLineMap(lines.join('\n')).entries.find((entry) => entry.line === Number(line));
  if (!mapped) return null;
  const index = mapped.line - 1;
  if (mapped.kind === 'setext') return { ...mapped, index, underline:index + 1 };
  const atx = /^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*?)[ \t]*)?$/.exec(lines[index]);
  return atx ? { ...mapped, index, prefix:(lines[index].match(/^[ \t]{0,3}/) || [''])[0] } : null;
}

function sectionEnd(entries, index, lineCount) {
  const entry = entries[index];
  for (let next = index + 1; next < entries.length; next += 1) {
    if (entries[next].level <= entry.level) return entries[next].line - 1;
  }
  return lineCount;
}

function renderHeading(lines, heading, text, level) {
  const nextLevel = Math.max(1, Math.min(6, Number(level) || heading.level));
  if (heading.kind === 'setext' && nextLevel <= 2) {
    lines[heading.index] = String(text).trim();
    lines[heading.underline] = '='.repeat(nextLevel === 1 ? Math.max(3, lines[heading.underline].trim().length) : Math.max(3, lines[heading.underline].trim().length)).replace(/./g, nextLevel === 1 ? '=' : '-');
    return;
  }
  // A Setext level change beyond level 2 becomes ATX and removes its marker
  // in the same source rewrite; this prevents a stale underline becoming a
  // paragraph rule after a toolbar or keyboard level change.
  if (heading.kind === 'setext') {
    lines.splice(heading.index, 2, `${'#'.repeat(nextLevel)} ${String(text).trim()}`);
  } else {
    lines[heading.index] = `${heading.prefix || ''}${'#'.repeat(nextLevel)} ${String(text).trim()}`;
  }
}

export function renameHeading(source, line, text) {
  const { lines, newline } = sourceLines(source);
  const heading = headingAt(lines, line);
  if (!heading) return String(source ?? '');
  renderHeading(lines, heading, text, heading.level);
  return lines.join(newline);
}

export function changeHeadingLevel(source, line, level) {
  const { lines, newline } = sourceLines(source);
  const heading = headingAt(lines, line);
  if (!heading) return String(source ?? '');
  renderHeading(lines, heading, heading.text, level);
  return lines.join(newline);
}

export function deleteHeadingSection(source, line) {
  const { lines, newline } = sourceLines(source);
  const entries = headingEntries(lines.join('\n'));
  const index = entries.findIndex((entry) => entry.line === Number(line));
  if (index < 0) return String(source ?? '');
  const heading = headingAt(lines, line);
  const start = heading?.index ?? Number(line) - 1;
  const end = sectionEnd(entries, index, lines.length);
  lines.splice(start, Math.max(1, end - start));
  return lines.join(newline);
}

function shiftSectionLevels(lines, start, end, delta) {
  const text = lines.slice(start, end);
  const entries = headingEntries(text.join('\n'));
  for (const entry of [...entries].reverse()) {
    const local = headingAt(text, entry.line);
    if (!local) continue;
    renderHeading(text, local, local.text, Math.max(1, Math.min(6, local.level + delta)));
  }
  lines.splice(start, end - start, ...text);
}

/** Move a complete heading branch below a target, rejecting descendant cycles. */
export function reparentHeadingSection(source, fromLine, toLine) {
  const { lines, newline } = sourceLines(source);
  const entries = headingEntries(lines.join('\n'));
  const fromIndex = entries.findIndex((entry) => entry.line === Number(fromLine));
  const toIndex = entries.findIndex((entry) => entry.line === Number(toLine));
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return String(source ?? '');
  const fromStart = headingAt(lines, fromLine)?.index ?? Number(fromLine) - 1;
  const fromEnd = sectionEnd(entries, fromIndex, lines.length);
  const targetStart = headingAt(lines, toLine)?.index ?? Number(toLine) - 1;
  if (targetStart >= fromStart && targetStart < fromEnd) return String(source ?? '');
  const branch = lines.slice(fromStart, fromEnd);
  const target = headingAt(lines, toLine);
  const delta = Math.max(1, Math.min(6, (target?.level || entries[toIndex].level) + 1)) - entries[fromIndex].level;
  shiftSectionLevels(branch, 0, branch.length, delta);
  lines.splice(fromStart, fromEnd - fromStart);
  // The target may be the heading immediately following the moved branch;
  // account for the removed range at its start boundary as well as later.
  const adjustedTarget = targetStart >= fromStart ? targetStart - (fromEnd - fromStart) : targetStart;
  const targetEntries = headingEntries(lines.join('\n'));
  const adjustedTargetIndex = targetEntries.findIndex((entry) => entry.line === adjustedTarget + 1);
  const contentEnd = (() => { let end = lines.length; while (end > 0 && lines[end - 1] === '') end -= 1; return end; })();
  const insertion = adjustedTargetIndex >= 0 ? Math.min(sectionEnd(targetEntries, adjustedTargetIndex, lines.length), contentEnd) : Math.min(adjustedTarget, contentEnd);
  lines.splice(insertion, 0, ...branch);
  return lines.join(newline);
}

export function moveHeadingSection(source, line, direction) {
  const { lines, newline } = sourceLines(source);
  const entries = headingEntries(lines.join('\n'));
  const index = entries.findIndex((entry) => entry.line === Number(line));
  if (index < 0) return String(source ?? '');
  const start = headingAt(lines, line)?.index ?? Number(line) - 1;
  const end = sectionEnd(entries, index, lines.length);
  const siblingLevel = entries[index].level;
  let targetIndex = index + (Number(direction) < 0 ? -1 : 1);
  while (targetIndex >= 0 && targetIndex < entries.length && entries[targetIndex].level > siblingLevel) targetIndex += Number(direction) < 0 ? -1 : 1;
  if (targetIndex < 0 || targetIndex >= entries.length || entries[targetIndex].level !== siblingLevel) return String(source ?? '');
  const targetStart = headingAt(lines, entries[targetIndex].line)?.index ?? entries[targetIndex].line - 1;
  const targetEnd = sectionEnd(entries, targetIndex, lines.length);
  const branch = lines.splice(start, end - start);
  const adjusted = targetStart > start ? targetStart - (end - start) : targetStart;
  const insertion = Number(direction) < 0 ? adjusted : (targetEnd - (targetStart > start ? end - start : 0));
  lines.splice(Math.max(0, insertion), 0, ...branch);
  return lines.join(newline);
}

export function normalizeGraphState(source = {}) {
  const modes = {};
  // Legacy `mind` saved state projects onto structure mode so older entry
  // points keep their camera/selection instead of losing the workspace.
  const savedModes = source?.modes || {};
  const journalDefault = ![4, 5, 6].includes(source?.version);
  const oldDocuments = savedModes.documents;
  const legacyGraph = oldDocuments?.filters?.kinds?.length === 1 && oldDocuments.filters.kinds[0] === 'wiki' ? 'wiki' : 'journal';
  const legacyMind = savedModes.mind || null;
  for (const mode of GRAPH_MODES) {
    const saved = savedModes[mode] || (mode === legacyGraph ? oldDocuments : mode === 'structure' ? legacyMind : null) || {};
    const camera = Object.fromEntries(Object.entries(CAMERA).map(([key, fallback]) => {
      const value = Number(saved.camera?.[key]);
      return [key, Number.isFinite(value) && (!['w', 'h'].includes(key) || value >= 10 && value <= 100000) ? value : fallback];
    }));
    modes[mode] = {
      camera,
      ...(isDocumentGraph(mode) ? {settings:normalizeGraphSettings(saved.settings || source.settings), documentSearch:String(saved.documentSearch || '')} : {}),
      networkCameras:Object.fromEntries(['gravity','web','map'].flatMap(layout=>{
        const v=saved.networkCameras?.[layout];
        return v && [v.cx,v.cy,v.scale].every(Number.isFinite) && v.scale>0 ? [[layout,{cx:v.cx,cy:v.cy,scale:v.scale}]] : [];
      })),
      selection: saved.selection && typeof saved.selection === 'object' ? cloneEnvelope(saved.selection) : null,
      navigation: mode === 'structure' ? {
        docId: saved.navigation?.docId ? String(saved.navigation.docId) : null,
        collapsed: Array.isArray(saved.navigation?.collapsed) ? [...new Set(saved.navigation.collapsed.map(Number).filter(Number.isSafeInteger))] : [],
        selectedLine: Number.isSafeInteger(Number(saved.navigation?.selectedLine)) && Number(saved.navigation.selectedLine) > 0 ? Number(saved.navigation.selectedLine) : null,
        editingLine: Number.isSafeInteger(Number(saved.navigation?.editingLine)) && Number(saved.navigation.editingLine) > 0 ? Number(saved.navigation.editingLine) : null,
        draggingLine: null,
        draggingPayload: null,
      } : null,
      filters:{
        search:String(saved.filters?.search || '').slice(0, 512),
        // Kinds are validated against the live facet snapshot when it loads;
        // unknown values are kept here and reconciled by `reconcileFilters`
        // so a renamed/removed value degrades instead of hard-failing.
        kinds:isDocumentGraph(mode) ? (saved.filters?.kinds?.length === 0 ? [] : [mode === 'wiki' ? 'wiki' : 'note']) : Array.isArray(saved.filters?.kinds) ? [...new Set(saved.filters.kinds.map(String))] : mode === 'galaxy' ? ['track', 'event'] : ['note', 'wiki', 'base', 'event'],
        folders:Array.isArray(saved.filters?.folders) ? [...new Set(saved.filters.folders.map(String))] : [],
        tags:Array.isArray(saved.filters?.tags) ? [...new Set(saved.filters.tags.map(String))] : [],
        properties:saved.filters?.properties && typeof saved.filters.properties === 'object' && !Array.isArray(saved.filters.properties)
          ? Object.fromEntries(Object.entries(saved.filters.properties).map(([key, values]) => [String(key), propertySelections(values)]))
          : {},
        ...(mode === 'galaxy' ? {showUnassigned:saved.filters?.showUnassigned === true} : {}),
        includeOfficial:saved.filters?.includeOfficial ?? isDocumentGraph(mode),
      },
    };
  }
  // One source envelope belongs to the scoped Graph family.  Mode-specific
  // selection remains in `modes`, while this identity survives a Documents →
  // structure projection switch and can explicitly describe an unavailable source.
  const sharedSource = source?.source && typeof source.source === 'object' ? cloneEnvelope(source.source) : null;
  const requestedMode = journalDefault ? DEFAULT_MODE : source.mode === 'documents' ? legacyGraph : LEGACY_MODE_ALIAS[source?.mode] || source?.mode;
  return { version:6, settings:normalizeGraphSettings(source?.settings), mode:GRAPH_MODES.includes(requestedMode) ? requestedMode : DEFAULT_MODE, source:sharedSource, modes };
}

/**
 * Reconcile a saved filter set against a freshly derived facet snapshot.
 *
 * Values that no longer exist in the scoped corpus are dropped so a renamed or
 * deleted folder/tag/property cannot silently hide the whole graph.  Absent or
 * truncated facet categories leave their saved values untouched (still
 * recoverable) so a partial page or an in-flight snapshot does not discard
 * user intent — a value outside the loaded page is not a deleted value.
 */
export function reconcileFilters(filters = {}, facets = null) {
  const next = {
    search: String(filters.search || '').slice(0, 512),
    kinds: Array.isArray(filters.kinds) ? [...new Set(filters.kinds.map(String))] : [],
    folders: Array.isArray(filters.folders) ? [...new Set(filters.folders.map(String))] : [],
    tags: Array.isArray(filters.tags) ? [...new Set(filters.tags.map(String))] : [],
    properties: filters.properties && typeof filters.properties === 'object' && !Array.isArray(filters.properties)
      ? Object.fromEntries(Object.entries(filters.properties).map(([key, values]) => [String(key), propertySelections(values)]))
      : {},
    includeOfficial: filters.includeOfficial === true,
  };
  if (!facets || typeof facets !== 'object') return next;
  // A capped or mid-pagination snapshot must never look like deletions.
  if (facets.incomplete === true || facets.catalog?.kind === 'query') return next;
  const valuesOf = (entry) => {
    if (Array.isArray(entry)) return entry.map((item) => (item && item.value !== undefined ? item.value : item));
    if (entry && typeof entry === 'object' && Array.isArray(entry.values)) return entry.values.map((item) => (item && item.value !== undefined ? item.value : item));
    return null;
  };
  const truncated = (entry) => Boolean(entry && typeof entry === 'object' && !Array.isArray(entry) && entry.hasMore === true);
  const prune = (values, known) => {
    if (!Array.isArray(known)) return values;
    const allowed = new Set(known.map(String));
    return values.filter((value) => allowed.has(String(value)));
  };
  const kinds = valuesOf(facets.kinds);
  if (kinds && !truncated(facets.kinds)) next.kinds = prune(next.kinds, kinds);
  const folders = valuesOf(facets.folders);
  if (folders && !truncated(facets.folders)) next.folders = prune(next.folders, folders);
  const tags = valuesOf(facets.tags);
  if (tags && !truncated(facets.tags)) next.tags = prune(next.tags, tags);
  if (facets.properties && typeof facets.properties === 'object') {
    const allowedByKey = new Map();
    for (const [key, entry] of Object.entries(facets.properties)) {
      if (truncated(entry)) continue;
      const values = Array.isArray(entry) ? entry : entry?.values;
      if (values) allowedByKey.set(String(key), values);
    }
    next.properties = Object.fromEntries(Object.entries(next.properties)
      // A truncated key is unknown, not deleted. Absent keys can be removed
      // only from a complete, canonical key catalog.
      .filter(([key, values]) => values.some((selection) => selection.type === 'legacy-string') || Object.hasOwn(facets.properties, key) || facets.propertyKeys?.includes(key))
      .map(([key, values]) => [key, !allowedByKey.has(key) ? values : values.filter((selection) =>
        selection.type === 'legacy-string' || allowedByKey.get(key).some((item) => facetSelectionId(item) === facetSelectionId(selection)))]));
  }
  return next;
}

/**
 * Pages enumerate aggregate values from one corpus, not disjoint documents.
 * Repeated values replace counts; they must never add overlapping totals.
 * Same-corpus refinement uses authoritative server counts. A complete catalog
 * replaces local values; incomplete catalogs retain local-only vocabulary with
 * unknown counts because the server does not supply resource identities.
 */
export function mergeFacets(base = null, extra = null, { sameCorpus = false } = {}) {
  if (extra?.catalog?.kind === 'query') return { ...(base || {}), incomplete:base?.incomplete === true };
  if (sameCorpus && extra?.incomplete !== true) return { ...extra };
  const pickList = (entry) => {
    if (!entry) return [];
    if (Array.isArray(entry)) return entry;
    if (Array.isArray(entry.values)) return entry.values;
    return [];
  };
  const mergeList = (left, right) => {
    const map = new Map();
    for (const [items, local] of [[pickList(left), true], [pickList(right), false]]) for (const item of items) {
      const value = item && item.value !== undefined ? item.value : item;
      const key = item?.type ? facetSelectionId(item) : String(value ?? '');
      if (!key && value !== '') continue;
      const count = sameCorpus && local ? null : item && typeof item === 'object' && Number.isFinite(item.count) ? item.count : null;
      map.set(key, { ...(item && typeof item === 'object' ? item : { value }), count });
    }
    return [...map.values()];
  };
  const left = base && typeof base === 'object' ? base : {};
  const right = extra && typeof extra === 'object' ? extra : {};
  const properties = Object.fromEntries([...new Set([...Object.keys(left.properties || {}), ...Object.keys(right.properties || {})])]
    .map((key) => [key, mergeList(Object.hasOwn(left.properties || {}, key) ? left.properties[key] : null,
      Object.hasOwn(right.properties || {}, key) ? right.properties[key] : null)]));
  return {
    version:Math.max(left.version || 1, right.version || 1),
    generation:String(right.generation ?? left.generation ?? '0'),
    officialRoot: Object.hasOwn(right, 'officialRoot') ? right.officialRoot : left.officialRoot ?? null,
    totalDocuments: right.totalDocuments ?? left.totalDocuments ?? null,
    kinds: mergeList(left.kinds, right.kinds),
    folders: mergeList(left.folders, right.folders),
    tags: mergeList(left.tags, right.tags),
    properties,
    propertyKeys:[...new Set([...Object.keys(properties), ...(left.propertyKeys || []), ...(right.propertyKeys || [])])],
    catalog:right.catalog || left.catalog,
    incomplete: left.incomplete === true || right.incomplete === true,
    status: right.status ?? left.status,
    continuation: right.continuation ?? null,
  };
}

export function graphStorageKey(accountId, workspace) {
  if (!accountId || !workspace) return null;
  return `copal-graph:v1:${encodeURIComponent(accountId)}:${encodeURIComponent(workspace)}`;
}

/** Cache identity for a derived facet snapshot. */
export function facetCacheKey(accountId, workspace, generation) {
  if (!accountId || !workspace) return null;
  return `copal-graph-facets:v1:${encodeURIComponent(accountId)}:${encodeURIComponent(workspace)}:${encodeURIComponent(String(generation ?? '0'))}`;
}

/** Top-level folder path of a document name, or '' for root-level names. */
export function documentFolder(name) {
  const raw = String(name || '');
  const index = raw.lastIndexOf('/');
  return index > 0 ? raw.slice(0, index) : '';
}

/**
 * Official / provisioned documentation is recognized by its real identity
 * metadata — the builtin flag and the shipped `product: open-clank` marker —
 * never by an English name, a dot prefix, or read-only status.
 */
export function isOfficialDocument(doc) {
  if (!doc || typeof doc !== 'object') return false;
  if (doc.builtin === true) return true;
  const properties = doc.properties && typeof doc.properties === 'object' ? doc.properties : {};
  const product = String(properties.product ?? doc.product ?? '').trim().toLowerCase();
  return product === 'open-clank' || properties.builtin === true;
}

/**
 * The provisioned official-docs root folder, derived from the real identities
 * of the shipped documents rather than a hardcoded folder name.  A root exists
 * only when one top folder contains every provisioned document and nothing
 * else, so a folder shared with personal notes is never claimed (and never
 * hidden wholesale) and a builtin moved outside the root cannot invent one.
 * Returns null when provisioned docs are mixed or scattered — identity remains
 * the hiding mechanism in that case.
 */
export function officialDocsRoot(documents) {
  const docs = Array.isArray(documents) ? documents : [];
  const totals = new Map();
  const official = new Map();
  let officialTotal = 0;
  for (const doc of docs) {
    const folder = documentFolder(doc.name).split('/')[0] || '';
    if (!folder) continue;
    totals.set(folder, (totals.get(folder) || 0) + 1);
    if (isOfficialDocument(doc)) {
      officialTotal += 1;
      official.set(folder, (official.get(folder) || 0) + 1);
    }
  }
  const roots = [];
  for (const [folder, count] of official) {
    // All-official folder that covers every provisioned document.
    if ((totals.get(folder) || 0) !== count) continue;
    if (count !== officialTotal) continue;
    roots.push([folder, count]);
  }
  if (!roots.length) return null;
  // Ties resolve lexicographically so the choice is deterministic across refreshes.
  return roots.sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0][0];
}

function facetValue(value) {
  return String(value ?? '').trim();
}

function addFacet(map, value, doc) {
  const key = facetValue(value);
  if (!key) return;
  const entry = map.get(key) || { value:key, count:0, documents:[] };
  entry.count += 1;
  entry.documents.push(doc.id ?? doc.name ?? null);
  map.set(key, entry);
}

/**
 * Derive scoped filter facets from real metadata, folders and supported values.
 *
 * Kinds, folders, tags and free-form property values are all discovered from
 * the corpus itself — nothing is forced into a fixed category allowlist.  The
 * result is a plain serializable snapshot so it can be cached by
 * `facetCacheKey` and invalidated when the index generation changes.
 */
export function deriveFacets(documents, { generation = 0, officialRoot = undefined } = {}) {
  const docs = Array.isArray(documents) ? documents : [];
  const kinds = new Map();
  const folders = new Map();
  const tags = new Map();
  const properties = new Map();
  const root = officialRoot === undefined ? officialDocsRoot(docs) : officialRoot;
  for (const doc of docs) {
    const kind = documentKind(doc);
    addFacet(kinds, kind, doc);
    addFacet(folders, documentFolder(doc.name), doc);
    const docTags = Array.isArray(doc.tags) ? doc.tags : [];
    for (const tag of new Set(docTags.map(facetValue))) addFacet(tags, tag, doc);
    const props = doc.properties && typeof doc.properties === 'object' ? doc.properties : {};
    for (const [key, value] of Object.entries(props)) {
      const propertyKey = String(key);
      if (!propertyKey) continue;
      const bucket = properties.get(propertyKey) || new Map();
      const values = Array.isArray(value) ? value : [value];
      const seen = new Set();
      for (const item of values) {
        const option = propertyFacetOption(item);
        if (!option || seen.has(option.id)) continue;
        seen.add(option.id);
        const entry = bucket.get(option.id) || { ...option, count:0 };
        entry.count += 1;
        bucket.set(option.id, entry);
      }
      properties.set(propertyKey, bucket);
    }
  }
  const sorted = (map) => [...map.values()].sort((left, right) => right.count - left.count || String(left.id ?? left.value).localeCompare(String(right.id ?? right.value)));
  return {
    version:2,
    generation:String(generation ?? '0'),
    officialRoot:root,
    totalDocuments:docs.length,
    kinds:sorted(kinds),
    folders:sorted(folders),
    tags:sorted(tags),
    properties:Object.fromEntries([...properties.entries()].map(([key, bucket]) => [key, sorted(bucket)])),
    propertyKeys:[...properties.keys()].sort(),
    catalog:{ kind:'canonical' },
    countUnit:'documents',
  };
}

/**
 * Real filter predicate over a document and its derived facets.  All filter
 * dimensions are AND-ed; within a dimension any selected value matches so the
 * user can widen a facet without adding a separate control.
 *
 * Official documentation is excluded by its real identity metadata — never by
 * a folder guess — so a top folder shared with personal notes keeps those
 * notes visible and a provisioned document outside any derived root is still
 * hidden.  An empty `kinds` selection narrows to nothing (consistent with the
 * non-document branch of the graph), while an absent kind filter stays open.
 * Dot-folders are never treated as official/system provenance, so personal
 * `.events/` or `.memes/` content stays governed by the ordinary filters.
 */
export function matchesFilters(doc, filters = {}, facets = null) {
  const search = String(filters.search || '').trim().toLowerCase();
  if (search) {
    const haystack = [doc.name, doc.text, ...(Array.isArray(doc.tags) ? doc.tags : [])].map((value) => String(value ?? '').toLowerCase());
    if (!haystack.some((value) => value.includes(search))) return false;
  }
  const kind = documentKind(doc);
  if (filters.kinds !== undefined && filters.kinds !== null) {
    const kinds = Array.isArray(filters.kinds) ? filters.kinds.map(String) : [];
    if (!kinds.includes(kind)) return false;
  }
  const folder = documentFolder(doc.name);
  const folders = Array.isArray(filters.folders) ? filters.folders : [];
  if (folders.length && !folders.includes(folder)) return false;
  const docTags = new Set((Array.isArray(doc.tags) ? doc.tags : []).map(String));
  const tags = Array.isArray(filters.tags) ? filters.tags : [];
  if (tags.length && !tags.some((tag) => docTags.has(String(tag)))) return false;
  const properties = filters.properties && typeof filters.properties === 'object' && !Array.isArray(filters.properties) ? filters.properties : {};
  const docProps = doc.properties && typeof doc.properties === 'object' ? doc.properties : {};
  for (const [key, values] of Object.entries(properties)) {
    const wanted = propertySelections(values);
    if (!wanted.length) continue;
    const raw = docProps[key];
    const actual = Array.isArray(raw) ? raw : [raw];
    if (!wanted.some((selection) => actual.some((value) => selection.type === 'legacy-string'
      ? String(value ?? '') === selection.value
      : facetSelectionId(propertyFacetOption(value)) === facetSelectionId(selection)))) return false;
  }
  if (filters.includeOfficial !== true && isOfficialDocument(doc)) {
    // Selecting the document's folder through the ordinary folder filter is an
    // explicit opt-in, so the official folder chip is not inert without the toggle.
    const folderOptIn = folders.includes(folder) || folders.includes(folder.split('/')[0] || '');
    if (!folderOptIn) return false;
  }
  return true;
}

function documentKind(doc) {
  return graphCorpus(doc) === 'wiki' ? 'wiki' : doc.kind === 'base' ? 'base' : doc.kind === 'copal-event' ? 'event' : 'note';
}

/** Apply real facet filters to a scoped document list. */
export function filterDocuments(documents, filters = {}, facets = null) {
  return (Array.isArray(documents) ? documents : []).filter((doc) => matchesFilters(doc, filters, facets));
}

// Match the public resolution endpoint's per-request bounds. An empty or
// directly linked document needs no lookup, regardless of workspace size.
export function* documentLinkBatches(docs) {
  const direct = new Set(docs.flatMap(doc => [String(doc.id), doc.resource?.key?.resourceId].filter(Boolean)));
  let batch = [], count = 0;
  for (const doc of docs) {
    const targets = new Set((doc.links || []).map(String).filter(target => !direct.has(target)));
    for (const relation of doc.relations || []) {
      if (relation.origin === 'explicit' || !relation.target) continue;
      const fragment = relation.fragment ? '#' + relation.fragment : '';
      targets.add(relation.target === '#' ? fragment || '#' : String(relation.target) + fragment);
    }
    const locators = [...targets].filter(target => target.length && target.length <= 2048);
    for (let i = 0; i < locators.length; i += 256) {
      const chunk = locators.slice(i, i + 256);
      if (batch.length === 200 || count + chunk.length > 4000) {
        yield batch;
        batch = []; count = 0;
      }
      batch.push({ id:String(doc.id), head:String(doc.head), targets:chunk });
      count += chunk.length;
    }
  }
  if (batch.length) yield batch;
}

export function documentGraph(documents, resolveLink, verified = null) {
  const nodes = documents.map((doc) => ({
    id:`document:${doc.resource?.key ? resourceKeyId(doc.resource.key) : doc.id}`,
    label:doc.name, kind:documentKind(doc), doc,
    selection:{ kind:'document', id:doc.id, ...(doc.resource?.key ? { resourceKey:doc.resource.key } : {}) },
  }));
  const byId = new Map(nodes.map((node) => [String(node.doc.id), node]));
  const byResourceId = new Map(nodes.flatMap((node) => node.doc.resource?.key?.resourceId
    ? [[String(node.doc.resource.key.resourceId), node]] : []));
  const referenceIndex = buildReferenceIndex(documents);
  const edgeMap = new Map(), notices = []; let omittedNotices=0, omittedEdges=0;
  const add = (doc, relation) => {
    const source = byId.get(String(doc.id)); if (!source) return;
    const targetText = String(relation.target || '');
    const safeLocator = targetText && !/^(?:[a-z][a-z0-9+.-]*:|[\\/]|[a-z]:)/i.test(targetText) ? targetText.slice(0,256) : null;
    let target = null, reason = null, fragment = String(relation.fragment || '').slice(0,256);
    if ((relation.origin === 'explicit' || (targetText === '#' && relation.targetDocumentId === doc.id)) && relation.targetDocumentId) {
      target = byId.get(String(relation.targetDocumentId)) || byResourceId.get(String(relation.targetDocumentId));
      if (!target) reason = 'not_loaded';
    } else if (targetText) {
      const locator = targetText === '#' ? '#'+fragment : targetText + (fragment ? '#'+fragment : '');
      const proof = verified?.get(JSON.stringify([String(doc.id), String(doc.head), locator]));
      const candidate = proof?.status === 'resolved' ? byId.get(String(proof.targetDocumentId)) : null;
      if (candidate && String(candidate.doc.head) === String(proof.targetRevisionId)) target = candidate;
      else if (proof) reason = proof.status === 'missing' ? 'unresolved' : proof.status === 'resolved' ? (candidate ? 'stale' : 'not_loaded') : proof.status;
      else {
        const result = resolveReference({target:locator}, {documents,origin:doc,index:referenceIndex});
        if (result.status === 'resolved') reason = 'unverified';
        else reason = result.status === 'ambiguous' ? 'ambiguous' : result.status === 'missing' ? 'unresolved' : 'unsupported';
      }
    } else if (relation.targetDocumentId) {
      target = byId.get(String(relation.targetDocumentId)) || byResourceId.get(String(relation.targetDocumentId));
      if (!target) reason = 'not_loaded';
    }
    if (!target) {
      if (notices.length < 400) notices.push({sourceNodeId:source.id,kind:relation.kind || 'link',reason:reason || 'unresolved',locator:safeLocator,fragment,sourceLine:Number.isSafeInteger(relation.sourceLine) && relation.sourceLine > 0 ? relation.sourceLine : null});
      else omittedNotices++;
      return;
    }
    const type = relation.kind || 'link', id = JSON.stringify([source.id,target.id,type,fragment]);
    if (!edgeMap.has(id)) {
      if (edgeMap.size < 5000) edgeMap.set(id,{id,from:source.id,to:target.id,type,fragment,sourceLine:Number.isSafeInteger(relation.sourceLine) && relation.sourceLine > 0 ? relation.sourceLine : null});
      else omittedEdges++;
    }
  };
  for (const doc of documents) {
    for (const link of doc.links || []) {
      const direct = byId.get(String(link)) || byResourceId.get(String(link));
      add(doc,direct ? {kind:'link',origin:'explicit',targetDocumentId:direct.doc.id} : {kind:'link',target:String(link)});
    }
    for (const relation of doc.relations || []) add(doc,relation);
  }
  return {version:1,datasetRevision:JSON.stringify(documents.map(doc=>[doc.id,doc.head])),nodes,edges:[...edgeMap.values()],
          notices,coverage:{scope:'loaded',complete:false,loadedDocuments:documents.length,omittedNotices,omittedEdges}};
}

export function galaxyGraph(tracks, events, { showUnassigned = false, registryHead, cache = {} } = {}) {
  const trackIds = new Set(tracks.map(track => track.id));
  const byId = new Map(events.filter(event => event?.id).map(event => [event.id, event]));
  const nodes = [], edges = [];
  const nextTracks = new Map(), nextEvents = new Map();
  let changed = false, unassigned = 0, unavailable = 0;
  for (const track of tracks) {
    const prior = cache.tracks?.get(track.id);
    const same = prior && prior.label === track.name && (registryHead ? registryHead === cache.registryHead : prior.track === track);
    const node = same ? prior : { id:`track:${track.id}`, label:track.name, kind:'track', track, selection:{kind:'track', id:track.id} };
    nodes.push(node);
    nextTracks.set(track.id, node);
    changed ||= !same;
  }
  // Only current memberships can create an edge. A repeated task in a shared
  // lane has one canonical identity, including after it is rescheduled.
  for (const [eventId, event] of byId) {
    const primary = event.trackId ?? event.primaryTrackId;
    const memberships = new Set([primary, ...(event.sharedTrackIds || [])].filter(Boolean));
    const present = [...memberships].filter(id => trackIds.has(id));
    if (!present.length) {
      if (memberships.size) unavailable++; else unassigned++;
      if (!showUnassigned) continue;
    }
    const prior = cache.events?.get(eventId);
    const sameSource = prior && (event.head ? prior.node.task.head === event.head : prior.node.task === event);
    const node = sameSource ? prior.node : {id:`event:${eventId}`, label:event.title, kind:'event', hub:true, task:event, selection:{kind:'event', id:eventId}};
    const sameMembership = prior && prior.primary === primary && prior.present.length === present.length && present.every((id,i) => prior.present[i] === id);
    const membershipEdges = sameMembership ? prior.edges : present.map(id => {
      const type = id === primary ? 'primary' : 'shared', from = `track:${id}`;
      return {id:JSON.stringify([from, node.id, type]), from, to:node.id, type};
    });
    nodes.push(node);
    edges.push(...membershipEdges);
    nextEvents.set(eventId, {node, primary, present, edges:membershipEdges});
    changed ||= !sameSource || !sameMembership;
  }
  for (const {node} of nextEvents.values()) {
    const target = nextEvents.get(node.task.linkId)?.node;
    if (target && target !== node) edges.push({id:JSON.stringify([node.id,target.id,'linked-event']), from:node.id,to:target.id,type:'linked-event'});
  }
  changed ||= cache.tracks?.size !== nextTracks.size || cache.events?.size !== nextEvents.size;
  cache.tracks = nextTracks;
  cache.events = nextEvents;
  cache.registryHead = registryHead;
  if (changed) cache.revision = (cache.revision || 0) + 1;
  return {version:1, datasetRevision:`galaxy:${cache.revision || 0}`, nodes, edges,
    coverage:{scope:'timeline', eligible:byId.size, unassigned, unavailable, omitted:showUnassigned ? 0 : unassigned + unavailable}};
}
