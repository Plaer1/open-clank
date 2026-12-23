import { responseError } from './util/httpError.js';

// The text extractor reads the first 15,000 characters per item. Keep each section
// within that window and keep the batch within the server's 20-file limit.
const SECTION_CHARS = 15000;
const MAX_SECTIONS = 20;
const sectionLimit = 'Choose a shorter note or split it into separate imports (up to 20 sections of 15,000 characters).';

function sections(text) {
  if (text.length > MAX_SECTIONS * SECTION_CHARS) throw new Error(sectionLimit);
  const result = [];
  while (text.length > SECTION_CHARS) {
    let boundary = text.lastIndexOf('\n', SECTION_CHARS - 1) + 1;
    if (boundary < SECTION_CHARS - 1000) boundary = SECTION_CHARS;
    // A JS string index counts UTF-16 units, not code points.
    if (/[\uD800-\uDBFF]/.test(text[boundary - 1])) boundary--;
    result.push(text.slice(0, boundary));
    text = text.slice(boundary);
  }
  result.push(text);
  if (result.length > MAX_SECTIONS) throw new Error(sectionLimit);
  return result;
}

function piSummary(text) {
  const entries = text.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
  const [header, ...rows] = entries;
  if (header?.type !== 'session' || !rows.length) throw new Error('Choose a Pi session containing a compaction summary.');
  const nodes = new Map();
  for (const entry of rows) {
    if (!entry || typeof entry.id !== 'string' || !entry.id || nodes.has(entry.id)
        || (entry.parentId !== null && !nodes.has(entry.parentId))) {
      throw new Error('The Pi session tree is incomplete or ambiguous.');
    }
    nodes.set(entry.id, entry);
  }
  let row = rows.at(-1);
  const seen = new Set();
  while (row && !seen.has(row.id)) {
    seen.add(row.id);
    if (row.type === 'context_edit') throw new Error('This Pi branch contains context edits. Select a reviewed memory note instead.');
    if (row.type === 'compaction' && typeof row.summary === 'string' && row.summary.trim()) return row.summary;
    row = nodes.get(row.parentId);
  }
  throw new Error('The final Pi session branch has no readable compaction summary.');
}

function empryoMemory(data) {
  if (!Array.isArray(data) || !data.length || !data.every(row =>
    row && typeof row.summary === 'string' && typeof row.details === 'string' &&
    [true, false, 0, 1].includes(row.hidden) &&
    (row.superseded_by === null || typeof row.superseded_by === 'string'))) {
    throw new Error('Choose a JSON array exported from the Empryo memories table, including hidden and superseded_by.');
  }
  const visible = data.filter(row => !row.hidden && row.superseded_by === null);
  if (!visible.length) throw new Error('No current, visible Empryo memories were found.');
  return visible.map(row => [row.summary, row.details].filter(Boolean).join('\n')).join('\n\n');
}

export function prepareHarnessMemory(harness, filename, source) {
  if (typeof filename !== 'string' || typeof source !== 'string' || source.length > 10 * 1024 * 1024)
    throw new Error('Choose one UTF-8 text memory file of 10 MiB or less.');
  let name = filename.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 160);
  let text = source.replace(/^\uFEFF/, '');
  if (/\.json$/i.test(name) && harness === 'Letta Code') {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('The Letta memory file contains invalid JSON.'); }
    const blocks = Array.isArray(data) ? data : data?.memory_blocks ?? (data?.label ? [data] : null);
    if (!Array.isArray(blocks) || !blocks.length || !blocks.every(block =>
      typeof block?.label === 'string' && block.label.trim() &&
      typeof block.value === 'string' && block.value.trim())) {
      throw new Error('Choose Letta memory blocks containing a label and a text value for every block.');
    }
    text = blocks.map(block => block.label + '\n' + block.value).join('\n\n');
    name = name.replace(/\.json$/i, '.txt');
  } else if (/\.json$/i.test(name) && harness === 'Empryo') {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('The Empryo memory file contains invalid JSON.'); }
    text = empryoMemory(data);
    name = name.replace(/\.json$/i, '.txt');
  } else if (/\.jsonl$/i.test(name) && harness === 'Pi') {
    try { text = piSummary(text); } catch (error) {
      if (error instanceof SyntaxError) throw new Error('The Pi session contains invalid JSON lines.');
      throw error;
    }
    name = name.replace(/\.jsonl$/i, '.txt');
  } else if (!/\.(txt|md|markdown)$/i.test(name)) {
    throw new Error('Choose a Markdown or plain-text note, Letta memory blocks, Empryo memory rows, or a Pi session with a summary.');
  }
  if (!text.trim() || /[\u0000-\u0008\u000E-\u001F\u007F]/.test(text))
    throw new Error('The selected memory file must contain readable UTF-8 text.');
  sections(text);
  return {name:name.replace(/\.markdown$/i, '.md'), text};
}

export async function submitHarnessMemory(prepared, {account, actionKey, signal}) {
  if (!account || document.body.dataset.accountId !== account) throw new Error('The active account changed.');
  if (!actionKey) throw new Error('A memory import selection is required.');
  const parts = sections(prepared.text);
  const form = new FormData();
  for (const [i, text] of parts.entries()) {
    const name = parts.length === 1 ? prepared.name : prepared.name + '.part-' + (i + 1) + '.txt';
    form.append('files', new Blob([text], {type: 'text/plain;charset=utf-8'}), name);
  }
  form.append('action_key', actionKey);
  const response = await fetch('/api/memory/import-batches', {method:'POST', body:form,
    credentials:'same-origin', redirect:'error', cache:'no-store', signal,
    headers: {'X-OpenClank-Account':account}});
  if (!response.ok) throw new Error((await responseError(response, 'Memory import failed')).message);
  const data = await response.json();
  if (document.body.dataset.accountId !== account) throw new Error('The active account changed.');
  if (!data?.batch_id || !Array.isArray(data.items)) throw new Error('The memory import could not be confirmed. Retry this selection.');
  const problems = data.items.filter(item => item.state === 'failed_terminal' && !item.superseded_by)
    .map(item => item.error?.message || 'Extraction failed for a memory section.');
  return {batchId:data.batch_id, state:data.state, pending:Number(data.review_counts?.pending || 0), problems};
}

export async function openHarnessMemoryReview(batchId, account, signal) {
  if (signal?.aborted || !account || document.body.dataset.accountId !== account ||
      !await window.memoryModule?.openImportedBatch?.(batchId, account, signal)) {
    throw new Error('Could not open the original Memery import review.');
  }
}
