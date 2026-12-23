// Presentation only: this module never grants or executes an operation.
const shellEffects = {
  remove: 'Delete files or directories',
  'truncate-file': 'Truncate file contents',
  overwrite: 'Write or overwrite files',
  'filesystem-format': 'Format or erase a filesystem',
  'filesystem-metadata': 'Change file permissions or metadata',
  privilege: 'Run with elevated privileges',
  'archive-extract': 'Extract files from an archive',
  'remote-control': 'Connect to or affect another system',
  persistence: 'Change startup or scheduled tasks',
  network: 'Connect to the network',
  package: 'Change installed packages',
  service: 'Change a system service',
  credential: 'Access or change credentials',
  'git-reset-hard': 'Reset Git and discard working changes',
  'git-clean': 'Remove untracked files with Git',
  'git-force': 'Force-push Git changes to a remote',
  'git-branch': 'Delete a Git branch',
  'git-tag': 'Delete a Git tag',
  'git-worktree': 'Remove a Git worktree',
  'git-stash': 'Delete stashed Git changes',
  'git-checkout': 'Check out Git files or a Git revision',
  'git-restore': 'Restore Git files',
  'git-rebase': 'Rebase Git commits',
  'git-cherry-pick': 'Apply a Git commit',
  'git-revert': 'Revert Git changes',
  'git-switch-force': 'Switch Git branches and discard working changes',
  'git-commit-amend': 'Amend a Git commit',
  'indirect-command': 'Invoke another command indirectly',
  'dynamic-shell': 'Evaluate shell code at runtime',
  'dynamic-code': 'Run code whose effects depend on execution',
  'opaque-shell-syntax': 'Shell syntax could not be analyzed',
};

const shellRuleLabels = {
  'builtin-command-lookup': 'Look up an executable',
  'literal-shell-inspection': 'Inspect with a literal shell command',
  'git-local-change': 'Change the local Git repository',
  'git-remote-write': 'Write to a Git remote',
};

export function approvalReview(payload, { showMatches = false } = {}) {
  const type = payload.permission_type || 'unknown';
  const detail = payload.detail || {};
  const requestId = String(payload.request_id || '');
  const shell = requestId.startsWith('shell_perm_') ||
    /^(shell|bash(?:_delete|_destructive| command| destructive command)?)\b/.test(type);
  const shellInput = /^shell input\b/.test(type);
  const file = requestId.startsWith('file_perm_');
  const binding = detail.binding ?? (shellInput ? detail.input_sha256_binding : null);
  const exact = typeof binding === 'string' && /^[0-9a-f]{64}$/.test(binding)
    ? binding
    : / · exact ([0-9a-f]{12})$/.exec(type)?.[1];
  const effects = Array.isArray(detail.effects) ? detail.effects : [];
  const actions = new Set([
    ...effects.map(effect => effect?.action),
    ...(Array.isArray(detail.destructive_actions) ? detail.destructive_actions : []),
  ]);
  const elevated = actions.has('privilege');
  const indirect = ['dynamic-shell', 'dynamic-code', 'indirect-command'].some(action => actions.has(action));
  const uncertain = effects.some(effect => effect?.certainty === 'uncertain');
  let title = `Agent requests permission: ${type}`;
  if (shellInput) title = 'Send text to a running shell';
  else if (elevated) title = 'Approve elevated command';
  else if (shell && ['network', 'remote-control', 'git-force'].some(action => actions.has(action))) {
    title = 'Review command with a network action';
  } else if (shell && indirect) title = 'Review indirect command';
  else if (shell && uncertain) title = 'Review command with uncertain effects';
  else if (shell) title = 'Review shell command';
  else if (file && typeof detail.action === 'string') title = `Review file operation: ${detail.action}`;
  return {
    title,
    exact,
    elevated,
    inputBytes: shellInput && Number.isSafeInteger(detail.length) && detail.length > 0 ? detail.length : null,
    reason: typeof detail.review_reason === 'string' ? detail.review_reason.trim() : '',
    effects: effects.filter(effect => effect?.action || effect?.certainty === 'uncertain' ||
      (showMatches && effect && Object.hasOwn(shellRuleLabels, effect.reason))).map(effect => {
      const segment = Number.isSafeInteger(effect.stage) && effect.stage > 0 ? `Command segment ${effect.stage}` : 'Command';
      const description = Object.hasOwn(shellEffects, effect.action) ? shellEffects[effect.action] :
        Object.hasOwn(shellRuleLabels, effect.reason) ? shellRuleLabels[effect.reason] :
          effect.certainty === 'uncertain' ? 'Effects could not be established' : 'Review the exact operation';
      return {
        segment,
        actionLabel: description,
        target: typeof effect.target === 'string' ? effect.target : '',
        reasonCode: typeof effect.reason === 'string' ? effect.reason : '',
      };
    }),
  };
}

export function approvalChoices(payload, review, onceOrReject = false) {
  const entries = Array.isArray(payload.choices) ? payload.choices : payload.options;
  const rememberedSkill = typeof payload.remember_skill === 'string' &&
    payload.permission_type === 'skill' && typeof payload.approval_account === 'string';
  const legacyIds = rememberedSkill ? ['once', 'always', 'reject'] : ['once', 'reject'];
  const byId = new Map((Array.isArray(entries) ? entries : legacyIds).map(entry =>
    [typeof entry === 'string' ? entry : entry?.id ?? entry?.optionId, entry]));
  const pattern = typeof payload.always_pattern === 'string' && payload.always_pattern !== '*'
    ? payload.always_pattern : '';
  const scope = rememberedSkill
    ? `${payload.approval_account} · skill · ${payload.remember_skill}`
    : review.exact ? `Exact operation · ${review.exact.slice(0, 12)}`
      : pattern ? `${payload.permission_type} · ${pattern}/**` : '';
  return [
    { id: 'once', label: review.elevated ? 'Approve elevated command once' : 'Allow once', lifetime: '' },
    { id: 'chat', label: 'Allow in this chat', lifetime: 'Until this chat is reset or the grant is revoked' },
    { id: 'workspace', label: 'Allow in this workspace', lifetime: 'Across chats in this workspace until revoked' },
    { id: 'always', label: 'Always allow', lifetime: 'Across this account until revoked' },
    { id: 'reject', label: 'Reject', lifetime: '' },
  ].filter(({id, lifetime}) => byId.has(id) && (!lifetime ||
    (!onceOrReject && !review.elevated && (!payload.once_or_reject || (rememberedSkill && id === 'always')))))
    .flatMap(({id, label, lifetime}) => {
      const entryScope = byId.get(id)?.scope;
      const exactScope = typeof entryScope === 'string' && entryScope ? entryScope : scope;
    return !lifetime || exactScope ? [{ id, label, scope: exactScope, lifetime }] : [];
    });
}

export function exactOperationDetails(detail, formatLine = (label, value) => label + ': ' + value) {
  const source = detail && typeof detail === 'object' && !Array.isArray(detail) ? detail : {};
  const lines = [];
  const display = value => typeof value === 'string' ? value : JSON.stringify(value);
  if (Object.hasOwn(source,'command')) lines.push(formatLine('Command', display(source.command)));
  if (Object.hasOwn(source,'argv')) lines.push(formatLine('Argv', JSON.stringify(source.argv)));
  for (const [key, label] of [['filepath','File target'],['path','Path target'],['target','Target'],['resource','Resource'],['source','Source'],['destination','Destination'],['trash_target','Trash location'],['workdir','Working directory'],['cwd','Current directory']]) {
    if (Object.hasOwn(source,key)) lines.push(formatLine(label, display(source[key])));
  }
  return lines;
}

function canonicalMaterial(payload, sessionId) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.session_id !== sessionId ||
      !['request_id','session_id','turn_id','permission_type'].every(key => typeof payload[key] === 'string') ||
      !Number.isSafeInteger(payload.revision) || payload.revision < 0 || !payload.detail ||
      Object.getPrototypeOf(payload.detail) !== Object.prototype) return null;
  const material = [payload.request_id,payload.session_id,payload.turn_id,payload.revision,payload.permission_type,payload.detail];
  let entries=0, textBytes=0;
  const utf8 = new TextEncoder();
  const encode=(value,depth)=>{
    if (++entries>256 || depth>8) throw new Error('bound');
    if (value===null || typeof value==='boolean') return JSON.stringify(value);
    if (typeof value==='number' && Number.isSafeInteger(value)) return JSON.stringify(value);
    if (typeof value==='string') {
      if (value.length > 131072 || /[\uD800-\uDFFF]/u.test(value)) throw new Error('unicode or bound');
      let characters=0; for (const _ of value) if (++characters>65536) throw new Error('bound');
      textBytes+=utf8.encode(value).length; if (textBytes>65536) throw new Error('bound');
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) return '['+value.map(item=>encode(item,depth+1)).join(',')+']';
    if (value && Object.getPrototypeOf(value)===Object.prototype) {
      const keys=Object.keys(value).sort();
      if (keys.some(key=>key.length>256 || !/^[\x20-\x7e]+$/.test(key))) throw new Error('key');
      return '{'+keys.map(key=>{ textBytes+=key.length; if(textBytes>65536) throw new Error('bound'); return JSON.stringify(key)+':'+encode(value[key],depth+1); }).join(',')+'}';
    }
    throw new Error('type');
  };
  try { const value=encode(material,0);return utf8.encode(value).length<=65536?value:null; } catch (_) { return null; }
}

export async function verifiedOperationExplanation(payload, sessionId) {
  const proof=payload?.explanation;
  const keys=['version','request_id','session_id','turn_id','revision','action_sha256','intent','destructive','network','privilege','recovery','grant'];
  const expectedIntent=payload?.permission_type==='edit' && typeof payload?.detail?.filepath==='string' && payload.detail.filepath ? 'requested_file_edit':'unknown';
  const validProof=()=>proof && typeof proof==='object' && !Array.isArray(proof) && Object.keys(proof).length===keys.length && keys.every(key=>Object.hasOwn(proof,key)) &&
    proof.version===1 && ['request_id','session_id','turn_id','revision'].every(key=>proof[key]===payload[key]) &&
    typeof proof.action_sha256==='string' && /^[0-9a-f]{64}$/.test(proof.action_sha256) && proof.intent===expectedIntent &&
    ['destructive','network','privilege','recovery'].every(key=>proof[key]==='unknown') && proof.grant==='depends_on_choice';
  const material=canonicalMaterial(payload,sessionId);
  if (!validProof() || !material || !globalThis.crypto?.subtle) return null;
  try {
    const bytes=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(material));
    const digest=Array.from(new Uint8Array(bytes), byte=>byte.toString(16).padStart(2,'0')).join('');
    if (!validProof() || canonicalMaterial(payload,sessionId)!==material || digest!==proof.action_sha256) return null;
    return {intent:proof.intent};
  } catch (_) { return null; }
}

export function hasAdditionalOperationDetails(detail) {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return false;
  const displayed=new Set(['command','argv','filepath','path','target','resource','source','destination','trash_target','workdir','cwd']);
  return Object.keys(detail).some(key=>!displayed.has(key));
}
