// Discover plans from the same workspace/app Files grants as the chat's Files view.
import { filesFacadeClient } from './filesFacadeClient.js';

const directory = '.clanker/futures';
const maxBytes = 128 * 1024;
const maxPages = 4;
const pageSize = 100;
const segment = /^[\p{L}\p{N}_][\p{L}\p{N} _.()-]{0,127}$/u;
const reserved = /^(?:index|readme|agents|changelog)\.md$/i;

function markdownName(name) {
  return typeof name === 'string' && /\.md$/i.test(name) && segment.test(name.slice(0,-3)) && !reserved.test(name);
}

function reference(path) {
  if (typeof path !== 'string' || path.length > 768) return null;
  const normalized = path.replaceAll('\\','/').replace(/^\.\//,'');
  if (!normalized.startsWith(directory + '/')) return null;
  const parts = normalized.slice(directory.length + 1).split('/');
  if (parts.length > 6 || !markdownName(parts.at(-1)) ||
      !parts.slice(0,-1).every(part => segment.test(part))) return null;
  const name = parts.length === 1 ? parts[0] : parts[0] + '.md';
  return markdownName(name) ? {name,path:normalized} : null;
}

// A group is one observed action: simultaneous different topics cannot establish precedence.
function chatEvidence(paths) {
  for (const event of paths.slice(0,128)) {
    const group = Array.isArray(event) ? event : [event];
    if (group.length > 128) return {state:'limit'};
    const plans = new Map();
    for (const path of group) {
      const item = reference(path);
      if (item) plans.set(item.name, item);
    }
    if (plans.size > 1) return {state:'ambiguous', count:plans.size};
    if (plans.size) return [...plans.values()][0];
  }
  return null;
}

function indexCandidates(text) {
  const names = new Set();
  let fence;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    // Match explicit declarations, not mentions or nearby links in prose.
    const link = /^ {0,3}(?:[-*+] )?(?:\*{0,2}(?:current|active) (?:meta)?plan\*{0,2}\s*:\s*\*{0,2}\[[^\]]+\]\(([^)]+)\)|\[[^\]]+\]\(([^)]+)\) is the (?:current|active) (?:meta)?plan\b)/i.exec(line);
    const name = (link?.[1] || link?.[2] || '').replace(/^\.\//,'');
    if (markdownName(name)) names.add(name);
  }
  return names;
}

function sameRevision(a, b) {
  return !!a?.value && !!a.kind && a.kind === b?.kind && a.value === b?.value;
}

/** paths: newest-first chat file observations, grouped by action when simultaneous. */
export async function discoverChatMetaplan({
  workspaceId, accountId, plan, paths = [], signal, isCurrent = () => true, client = filesFacadeClient,
}) {
  if (plan?.status === 'cleared') return {state:'none'};
  if (plan?.plan_files_pending) return {state:'pending'};
  const binding = plan?.artifact_association;
  if (!workspaceId) {
    if (binding || plan?.artifact_set) return {state:'unavailable'};
    if (!plan?.plan?.trim()) return {state:'none'};
    return {state:'found', reason:'personal', title:'Chat plan', text:plan.plan};
  }
  const current = () => {
    if (signal?.aborted || !isCurrent()) throw new DOMException('Chat scope changed','AbortError');
  };
  let directoryResult;
  async function resolve(path) {
    current();
    const result = await client.workspaceResource(workspaceId,path,{signal});
    current();
    if (result?.workspace?.id !== workspaceId || !Number.isSafeInteger(result.generation) ||
        !Number.isSafeInteger(result.workspace.revision) || result.resource?.provider !== 'host' ||
        !result.resource.ref || !result.resource.id || result.resource.name !== path.split('/').at(-1) ||
        (directoryResult && (result.generation !== directoryResult.generation ||
          result.workspace.revision !== directoryResult.workspace.revision))) throw Error('Workspace changed');
    return result;
  }
  async function read(name, member) {
    const found = await resolve(member ? member.relative_path : directory + '/' + name);
    const file = found.resource;
    if (file.kind !== 'file' || (member ? file.id !== member.resource_id : found.parent?.id !== directoryResult.resource.id) || !file.revision?.value ||
        !Number.isSafeInteger(file.size) || file.size < 0) throw Error('Plan unavailable');
    if (file.size > maxBytes) return {state:'limit'};
    const opened = await client.openResource(file.ref,{expectedRevision:file.revision,signal});
    current();
    const payload = opened?.payload, handle = payload?.resource;
    if (opened?.resource?.id !== file.id || !sameRevision(file.revision,opened.resource.revision) ||
        handle?.key?.resourceId !== file.id || (accountId && handle.key.accountId !== accountId) ||
        !sameRevision(file.revision,handle.revision) || payload.kind !== 'text' || typeof payload.text !== 'string')
      throw Error('Plan revision unavailable');
    if (payload.text.length > maxBytes || new TextEncoder().encode(payload.text).length > maxBytes) return {state:'limit'};
    return {resource:opened.resource, text:payload.text};
  }
  async function display(name,reason) {
    const result = await read(name);
    if (result.state) return result;
    const heading = /^ {0,3}#\s+(.+)$/m.exec(result.text)?.[1]?.trim().slice(0,240);
    return {...result, state:'found', path:directory + '/' + name, title:heading || name, reason};
  }

  try {
    if (binding || plan?.artifact_set) {
      const meta = binding?.members?.metaplan;
      const match = /^\.clanker\/futures\/([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/.exec(meta?.relative_path || '');
      if (!match || !accountId || binding.account_id !== accountId || binding.workspace_id !== workspaceId ||
          binding.plan_revision !== plan.revision || binding.plan_digest !== plan.digest ||
          binding.metaplan_resource_id !== meta.resource_id || meta.pending_write) return {state:'unavailable'};
      const topic = match[1];
      const notes = '.clanker/robonotes/' + topic + '/';
      const members = [];
      for (const [key, item] of Object.entries(binding.members)) {
        if (!item?.resource_id || item.pending_write || key === 'metaplan') continue;
        let path;
        if (key === 'ledger') path = notes + '00-index.md';
        else if (key === 'checkpoint') path = notes + 'checkpoint.md';
        else if (/^(slice|concern):[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key)) {
          const [role, slug] = key.split(':');
          path = (role === 'slice' ? directory + '/' + topic + '/' : notes) + slug + '.md';
        } else continue;
        if (item.relative_path === path) members.push({key, path, open:() => read(null,item)});
      }
      const result = await read(null,meta);
      if (result.state) return result;
      return {...result, state:'found', reason:'bound', path:meta.relative_path, members,
        title:/^ {0,3}#\s+(.+)$/m.exec(result.text)?.[1]?.trim().slice(0,240) || topic};
    }
    try { directoryResult = await resolve(directory); }
    catch (error) { if (error.status === 404) return {state:'none'}; throw error; }
    if (directoryResult.resource.kind !== 'folder') return {state:'unavailable'};
    const evidence = chatEvidence(paths);
    if (evidence?.state) return evidence;
    if (evidence) {
      if (evidence.path !== directory + '/' + evidence.name) {
        const slice = await resolve(evidence.path);
        if (slice.resource.kind !== 'file' || !slice.resource.revision?.value) return {state:'unavailable'};
      }
      return await display(evidence.name,'chat');
    }
    const names = new Set();
    let cursor = null, hasIndex = false;
    for (let i = 0; i < maxPages; i++) {
      current();
      const page = await client.children(directoryResult.resource.ref,{cursor,limit:pageSize,signal});
      current();
      if (page?.parent_id !== directoryResult.resource.id || !Array.isArray(page.entries) || page.entries.length > pageSize)
        return {state:'unavailable'};
      for (const entry of page.entries) {
        if (entry.provider !== 'host' || entry.kind !== 'file') continue;
        if (entry.name === 'INDEX.md') hasIndex = true;
        if (markdownName(entry.name)) names.add(entry.name);
      }
      cursor = page.next_cursor;
      if (!cursor) break;
    }
    if (hasIndex) {
      const index = await read('INDEX.md');
      if (index.state) return index;
      const named = indexCandidates(index.text);
      if (named.size > 1) return {state:'ambiguous',count:named.size};
      if (named.size === 1) return await display([...named][0],'index');
    }
    if (cursor) return {state:'limit'};
    if (names.size > 1) return {state:'ambiguous',count:names.size};
    if (!names.size) return {state:'none'};
    return await display([...names][0],'workspace');
  } catch (error) {
    current();
    if (error?.name === 'AbortError') throw error;
    return {state:'unavailable'};
  }
}
