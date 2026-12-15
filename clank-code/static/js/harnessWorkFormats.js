// Local, inert projection of human-visible text. Importers never invoke tools, follow
// paths, fetch attachments, or interpret code from the selected export.
import { harnessNames } from './harnessModelSettings.js';

const maxFileBytes = 8 * 1024 * 1024;
const maxRows = 20000;
const maxChats = 100;
const utf8 = new TextEncoder();

function textBlocks(body, types = ['text']) {
  if (typeof body === 'string') return body;
  if (!Array.isArray(body)) return '';
  return body.filter(part => part && types.includes(part.type) && typeof part.text === 'string'
    && !part.synthetic && !part.ignored).map(part => part.text).join('\n');
}

function message(role, content) {
  if (role !== 'user' && role !== 'assistant') return null;
  return typeof content === 'string' && content.trim() ? {role, content} : null;
}

function project(harness, row) {
  if (!row || typeof row !== 'object') return null;
  switch (harness) {
    case 'Pi':
    case 'OpenClaw':
      if (harness === 'OpenClaw' && row.message?.role === 'assistant' && !row.message.openclawAbort?.aborted
          && (row.message.openclawDeliveryMirror || row.message.openclawMessageToolMirror
              || (row.message.provider === 'openclaw' && ['delivery-mirror', 'gateway-injected'].includes(row.message.model)))) return null;
      return row.type === 'message' ? message(row.message?.role, textBlocks(row.message?.content)) : null;
    case 'Codex': {
      const item = row.payload;
      if (row.type !== 'response_item' || item?.type !== 'message') return null;
      return message(item.role, textBlocks(item.content, item.role === 'user' ? ['input_text'] : ['output_text']));
    }
    case 'GitHub Copilot':
      if (row.agentId || row.data?.parentToolCallId) return null;
      if (row.type === 'user.message') return message('user', row.data?.content);
      if (row.type === 'assistant.message') return message('assistant', row.data?.content);
      return null;
    case 'Claude Code': {
      if (row.isSidechain || row.isMeta || row.isCompactSummary || row.type !== row.message?.role) return null;
      const body = textBlocks(row.message?.content);
      if (row.type === 'user' && /^\s*<(?:local-command-|command-name>|command-message>|bash-input>|bash-stdout>|bash-stderr>)/.test(body)) return null;
      return message(row.type, body);
    }
    case 'Letta Code':
      if (row.type === 'user') return message('user', textBlocks(row.message?.content));
      if (row.message_type === 'assistant_message') return message('assistant', textBlocks(row.content));
      if (row.message_type === 'user_message') return message('user', textBlocks(row.content));
      return null;
    case 'OpenCode':
    case 'MiMo Code':
      return message(row.info?.role, textBlocks(row.parts));
    case 'Empryo':
      if (row.role === 'assistant' && Array.isArray(row.segments) && row.segments.length) {
        return message('assistant', row.segments.filter(part => part?.type === 'text'
          && typeof part.content === 'string').map(part => part.content).join('\n'));
      }
      return message(row.role, textBlocks(row.content));
    case 'Hermes':
      // CLI archives can retain inactive rows after undo or edit. Compaction keeps historical chat visible.
      if ((row.active === false || row.active === 0) && ![true, 1].includes(row.compacted)) return null;
      return message(row.role, textBlocks(row.content));
    default:
      return null;
  }
}

// Codex records both UI events and their model-facing mirrors. Prefer the UI stream
// independently for each role, so injected environment/context never becomes a user turn.
function codexMessages(rows) {
  const roleFor = row => row.payload?.type === 'user_message' ? 'user'
    : row.payload?.type === 'agent_message' ? 'assistant' : null;
  const eventRoles = new Set(rows.filter(row => row.type === 'event_msg'
    && typeof row.payload?.message === 'string').map(roleFor).filter(Boolean));
  const messages = [], turns = [];
  if (rows.filter(row => row.type === 'session_meta').length > 1) throw new Error('Choose one Codex rollout per file.');
  for (const row of rows) {
    if (row.type === 'event_msg' && row.payload?.type === 'thread_rolled_back') {
      const n = row.payload.num_turns;
      if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid Codex rollback count.');
      if (n > turns.length) throw new Error('The rollback needs earlier turns. Choose a complete Codex export.');
      if (n) {
        messages.length = turns[turns.length - n];
        turns.length -= n;
      }
      continue;
    }
    const item = row.type === 'event_msg' ? message(roleFor(row), row.payload?.message)
      : eventRoles.has(row.payload?.role) ? null : project('Codex', row);
    if (item) {
      if (item.role === 'user') turns.push(messages.length);
      messages.push(item);
    }
  }
  return messages;
}

function parseRows(text, filename) {
  if (!/\.(?:jsonl|ndjson)$/i.test(filename)) {
    try {
      const value = JSON.parse(text);
      return Array.isArray(value) ? value : [value];
    } catch {
      if (!text.includes('\n')) throw new Error('Invalid JSON transcript.');
    }
  }
  const lines = text.trim().split(/\r?\n/).filter(line => line.trim());
  if (lines.length > maxRows) throw new Error('Export exceeds 20,000 records.');
  return lines.map((line, index) => {
    try { return JSON.parse(line); }
    catch { throw new Error('Invalid transcript JSON on record ' + (index + 1) + '.'); }
  });
}

function cleanTitle(value, fallback) {
  const title = typeof value === 'string' && value.trim() ? value : fallback;
  return Array.from(title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).slice(0, 80).join('') || 'Imported chat';
}

// Pi-family entries form a tree. Export each leaf separately instead of appending
// alternative replies to an unrelated timeline. Non-message entries also link branches.
function branchChats(rows, harness, title) {
  const nodes = new Map();
  const leaves = new Set();
  for (const row of rows) {
    if (row.type === 'session' || !Object.hasOwn(row, 'parentId')) continue;
    // OpenClaw leaf markers navigate to targetId. Later messages can name the marker as their parent.
    const leafControl = harness === 'OpenClaw' && row.type === 'leaf';
    const parent = leafControl ? row.targetId : row.parentId;
    if (typeof row.id !== 'string' || !row.id || nodes.has(row.id)
        || (parent !== null && !nodes.has(parent))) {
      throw new Error('The session tree is incomplete or contains duplicate entries.');
    }
    const previous = nodes.get(parent);
    const resolved = previous?.leafControl ? previous.parent : parent;
    nodes.set(row.id, {parent: resolved, leafControl, entry: project(harness, row)});
    if (!leafControl) {
      leaves.delete(resolved);
      leaves.add(row.id);
    }
  }
  if (!nodes.size) return null;
  if (rows.some(row => row.type === 'message' && !nodes.has(row.id))) throw new Error('Mixed session tree formats.');
  if (leaves.size > maxChats) throw new Error('Export exceeds 100 branches.');
  const chats = [];
  let traversed = 0;
  for (const leaf of leaves) {
    const messages = [];
    for (let node = nodes.get(leaf); node; node = nodes.get(node.parent)) {
      if (++traversed > maxRows * 2) throw new Error('Session branches exceed the import limit.');
      // Pi context edits affect model replay only. They are never authored transcript messages.
      if (node.entry) messages.push(node.entry);
    }
    if (messages.length) chats.push({title: leaves.size === 1 ? title : title + ' · branch ' + (chats.length + 1),
      messages: messages.reverse()});
  }
  return chats;
}

// OpenClaw's HTML export contains a single base64 UTF-8 transcript. Read only that data block as text.
function openClawExport(text) {
  const pattern = /<script\s+id="session-data"\s+type="application\/json"\s*>([A-Za-z0-9+/=\s]+)<\/script>/gi;
  const block = pattern.exec(text);
  if (!block || pattern.test(text)) throw new Error('Choose an OpenClaw session HTML export with one transcript.');
  try {
    const bytes = Uint8Array.from(atob(block[1]), char => char.charCodeAt(0));
    const data = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
    if (Array.isArray(data.entries)) return data.entries;
  } catch { /* malformed export */ }
  throw new Error('Invalid OpenClaw transcript data.');
}

function plainTranscript(text, title) {
  const messages = [];
  let role, lines = [], fence = '';
  const flush = () => {
    const item = message(role, lines.join('\n').trim());
    if (item) messages.push(item);
    lines = [];
  };
  for (const line of text.split(/\r?\n/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (marker && !fence) {
      fence = marker[1];
    } else if (fence && line.trim().startsWith(fence) && /^(`+|~+)$/.test(line.trim())) {
      fence = '';
    } else if (!fence) {
      const match = line.match(/^(?:#{1,6}\s+(user|human|assistant|tool|system|developer|reasoning)(?:\s*[-:].*)?\s*$|(user|human|assistant|tool|system|developer|reasoning):\s*(.*)$)/i);
      if (match) {
        flush();
        role = (match[1] || match[2]).toLowerCase();
        if (role === 'human') role = 'user';
        if (match[3]) lines.push(match[3]);
        continue;
      }
      if (/^#{1,3} Session\s+/i.test(line)) throw new Error('Use the JSONL export for multi-session Markdown.');
    }
    if (role === 'user' || role === 'assistant') lines.push(line);
  }
  flush();
  return [{title, messages}];
}

export function parseHarnessWork(harness, filename, input) {
  if (!harnessNames.includes(harness)) throw new Error('Choose a supported harness.');
  if (typeof input !== 'string' || input.length > maxFileBytes || utf8.encode(input).length > maxFileBytes) {
    throw new Error('Select a transcript of 8 MiB or less.');
  }
  const text = input.replace(/^\uFEFF/, '');
  const title = cleanTitle(String(filename || '').split(/[\\/]/).pop()?.replace(/\.[^.]*$/, ''), harness);
  let chats;
  if (/\.(?:txt|md|markdown)$/i.test(filename)) {
    chats = plainTranscript(text, title);
  } else {
    const rows = harness === 'OpenClaw' && /\.html?$/i.test(filename) ? openClawExport(text) : parseRows(text, filename);
    if (rows.length > maxRows || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error('Invalid or oversized transcript record list.');
    }
    const wrapped = rows.some(row => Array.isArray(row.messages));
    if (wrapped) {
      if (rows.length > maxChats || rows.some(row => !Array.isArray(row.messages))) {
        throw new Error('Mixed or oversized session export.');
      }
      if (rows.reduce((count, row) => count + row.messages.length, 0) > maxRows) {
        throw new Error('Export exceeds 20,000 records.');
      }
      chats = rows.map(row => ({title: cleanTitle(row.info?.title || row.title, title),
        messages: row.messages.map(item => project(harness, item)).filter(Boolean)}));
    } else {
      if (harness === 'Pi' || harness === 'OpenClaw') chats = branchChats(rows, harness, title);
      if (!chats && harness === 'Codex') chats = [{title, messages: codexMessages(rows)}];
      if (!chats && (harness === 'Claude Code' || harness === 'Letta Code')) {
        const sessions = new Map();
        const lastAnswer = new Set();
        const conversations = new Map();
        for (const row of rows) {
          if (harness === 'Letta Code' && row.type === 'system' && row.subtype === 'init') {
            // An agent ID can be reused by multiple conversations. A new init supersedes the old binding.
            conversations.delete(row.session_id);
            if (row.conversation_id) conversations.set(row.session_id, row.conversation_id);
          }
          const key = harness === 'Claude Code' ? row.sessionId : row.conversation_id || conversations.get(row.session_id) || row.session_id;
          let item = project(harness, row);
          if (harness === 'Letta Code') {
            // Partial-mode emits chunks and one completed result. Full mode also emits the complete messages.
            if (row.type === 'result') {
              if (!lastAnswer.has(key) && row.subtype === 'success' && !row.is_error) item = message('assistant', row.result);
              lastAnswer.delete(key);
            } else if (item?.role === 'assistant') lastAnswer.add(key);
            else if (item?.role === 'user') lastAnswer.delete(key);
          }
          if (!item) continue;
          if (!sessions.has(key)) sessions.set(key, []);
          if (sessions.size > maxChats) throw new Error('Export exceeds 100 sessions.');
          sessions.get(key).push(item);
        }
        chats = Array.from(sessions.values(), (messages, index) => ({
          title: sessions.size === 1 ? title : title + ' · ' + (index + 1), messages
        }));
      }
      if (!chats) chats = [{title, messages: rows.map(row => project(harness, row)).filter(Boolean)}];
    }
  }
  const visible = chats.filter(chat => chat.messages.length);
  if (!visible.length) throw new Error('No user or assistant text found. Use a supported conversation export or a transcript with User: and Assistant: labels.');
  if (visible.reduce((n, chat) => n + chat.messages.length, 0) > maxRows) throw new Error('Export exceeds 20,000 messages.');
  const sizes = new Map();
  for (const chat of visible) {
    if (chat.messages.length > 5000) throw new Error('One chat exceeds 5,000 visible messages.');
    let total = 0;
    for (const item of chat.messages) {
      if (!sizes.has(item)) sizes.set(item, utf8.encode(item.content).length);
      const bytes = sizes.get(item);
      if (bytes > 1024 * 1024) throw new Error('One message exceeds 1 MiB.');
      total += bytes;
    }
    if (total > maxFileBytes) throw new Error('One chat exceeds 8 MiB.');
  }
  return visible;
}
