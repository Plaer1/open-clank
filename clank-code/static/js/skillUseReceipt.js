// Historical tool metadata identifies the body loaded then; it does not read or
// substitute a file that may since have changed or disappeared.
export function skillUseReceipt(event, {live = false} = {}) {
  if (!event || event.exit_code !== 0) return null;
  const receipt = (live ? event.data : event.structured)?.rawOutput?.metadata?.skillUse;
  if (!receipt || receipt.version !== 1 || typeof receipt.name !== 'string' || receipt.name.length > 1024 ||
      typeof receipt.bodySHA256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.bodySHA256)) return null;
  if (live && (event.status !== 'completed' || !event.id || receipt.callID !== event.id)) return null;
  if (!live && event.id && receipt.callID && event.id !== receipt.callID) return null;
  const text = value => typeof value === 'string' && value.length <= 1024 ? value : null;
  const fileList = value => Array.isArray(value) ? value.slice(0, 10).map(text).filter(Boolean) : [];
  return {name: receipt.name, skillID: text(receipt.skillID), revision: Number.isSafeInteger(receipt.revision) ? receipt.revision : null,
    source: text(receipt.source), origin: text(receipt.origin), bodySHA256: receipt.bodySHA256,
    matchingDescription: text(receipt.matchingDescription),
    loadedFiles: fileList(receipt.loadedFiles), referenceSamples: fileList(receipt.referenceSamples),
    observationRef: /^[a-f0-9]{48}$/.test(receipt.observationRef || "") ? receipt.observationRef : null,
    chatID: text(receipt.chatID), loadedAt: text(receipt.loadedAt), sessionID: text(receipt.sessionID), messageID: text(receipt.messageID),
    callID: text(receipt.callID), actorID: text(receipt.actorID), turnID: text(receipt.turnID), invocation: text(receipt.invocation),
    domain: receipt.domain && text(receipt.domain.block_id) && Number.isSafeInteger(receipt.domain.revision) && receipt.domain.revision > 0 ? {block_id:receipt.domain.block_id,revision:receipt.domain.revision} : null};
}

export function renderSkillUseReceipt(event, esc, options) {
  const skill = skillUseReceipt(event, options);
  if (!skill) return '';
  const lines = [
    skill.matchingDescription && `Matching description · ${skill.matchingDescription}`,
    ...skill.loadedFiles.map(file => `Loaded file · ${file}`),
    ...skill.referenceSamples.map(file => `Sampled reference · ${file}`),
    `Body SHA-256: ${skill.bodySHA256}`,
    skill.skillID && `Skill ID: ${skill.skillID}`,
    skill.revision != null && `Revision: ${skill.revision}`,
    skill.source && `Source at load: ${skill.source}`,
    skill.origin && `Origin: ${skill.origin}`,
    skill.loadedAt && `Loaded: ${skill.loadedAt}`,
    skill.actorID && `Actor: ${skill.actorID}`,
    skill.turnID && `Turn: ${skill.turnID}`,
    skill.callID && `Call: ${skill.callID}`,
    skill.domain && `Requested domain: ${skill.domain.block_id} · revision ${skill.domain.revision} (qualified at load)`,
    'Current source availability is not checked; this receipt refers to the loaded body.',
    !skill.observationRef && 'Rating unavailable for this receipt.',
  ].filter(Boolean).join('\n');
  return `<details class="agent-tool-output"><summary>Skill used: ${esc(skill.name)}</summary><pre>${esc(lines)}</pre></details>`;
}

/** Explicit current lifecycle read; the historical receipt never supplies a path. */
export function currentSkillSourceButton(event, options) {
  const receipt=skillUseReceipt(event,options);
  if (!receipt?.skillID || receipt.skillID.length>512 || !Number.isSafeInteger(receipt.revision) || receipt.revision<1) return null;
  const box=document.createElement('div'), button=document.createElement('button'), result=document.createElement('pre');
  button.type='button';button.textContent='Inspect current skill source';box.append(button,result);
  button.addEventListener('click',async event=>{
    event.stopPropagation();
    const original=window.chatModule?.ratingAccountScope?.(), account=document.body?.dataset?.accountId;
    const current=()=>{const now=window.chatModule?.ratingAccountScope?.();return !!account && original?.owner===account && document.body?.dataset?.accountId===account && now?.owner===account && now.sid===original.sid && now.authEpoch===original.authEpoch && button.isConnected;};
    if (!current() || button.disabled)return;
    result.textContent='';button.disabled=true;
    try {
      const response=await fetch(`/api/skills/${encodeURIComponent(receipt.skillID)}/current-source`,{credentials:'same-origin',cache:'no-store'});
      if(!current())return;
      if(!response.ok)throw new Error('unavailable');
      const value=await response.json();if(!current())return;
      if(value?.state!=='ready' || value.skill_id!==receipt.skillID || !Number.isSafeInteger(value.revision) || value.revision<1 || typeof value.source!=='string' || new TextEncoder().encode(value.source).length>262144 || value.comparison!=='unavailable')throw new Error('unavailable');
      result.textContent=`Current published skill · revision ${value.revision}\nBody comparison unavailable; historical output is unchanged.\n\n${value.source}`;
    } catch { if(current())result.textContent='Current skill source unavailable.'; }
    finally {if(button.isConnected)button.disabled=false;}
  });
  const rating = observedFeedback(receipt);
  if (rating) box.append(rating);
  return box;
}

function observedFeedback(receipt) {
  if (!receipt.observationRef || !receipt.chatID || !receipt.callID) return null;
  const wrapper = document.createElement('div');
  const open = document.createElement('button');
  const form = document.createElement('form');
  const choices = document.createElement('select');
  const save = document.createElement('button');
  const status = document.createElement('span');
  open.type = 'button';
  open.textContent = 'Rate this skill use';
  save.type = 'submit';
  save.textContent = 'Save rating';
  choices.setAttribute('aria-label', 'Skill use outcome');
  status.setAttribute('role', 'status');
  form.hidden = true;
  for (const [value, label] of [
    ['', 'Choose outcome'], ['success', 'Success'], ['failure', 'Failure'],
    ['correction', 'Correction'], ['mismatch', 'Mismatch'], ['inconclusive', 'Inconclusive'],
  ]) {
    const item = document.createElement('option');
    item.value = value;
    item.textContent = label;
    choices.append(item);
  }
  form.append(choices, save);
  wrapper.append(open, form, status);
  let ratingRevision = 0;
  let scope;
  const capture = () => window.chatModule?.ratingAccountScope?.();
  const current = () => {
    const now = capture();
    return wrapper.isConnected && scope?.owner && document.body?.dataset?.accountId === scope.owner &&
      now?.owner === scope.owner && now.authEpoch === scope.authEpoch &&
      now.sid === receipt.chatID && scope.sid === receipt.chatID;
  };
  const send = async signal => {
    if (!current()) return;
    open.disabled = save.disabled = true;
    try {
      const response = await fetch(`/api/skills/${encodeURIComponent(receipt.skillID)}/observed-feedback`, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          chat_id: receipt.chatID, call_id: receipt.callID, observation_ref: receipt.observationRef,
          signal, rating_revision: ratingRevision,
        }),
      });
      if (!current()) return;
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (!current()) return;
      if (result.revision !== receipt.revision || !Number.isSafeInteger(result.rating_revision)) throw new Error();
      ratingRevision = result.rating_revision;
      choices.value = result.signal || '';
      form.hidden = false;
      status.textContent = signal ? `Rating saved for revision ${result.revision}.` : '';
      if (result.paused) {
        const restore = document.createElement('button');
        restore.type = 'button';
        restore.textContent = 'Restore revision';
        status.textContent = `Revision ${result.revision} paused after ${result.paused.failures} failures in ${result.paused.graded} graded uses. `;
        status.append(restore);
        restore.onclick = async event => {
          event.stopPropagation();
          if (!current() || restore.disabled) return;
          restore.disabled = true;
          try {
            const response = await fetch(`/api/skills/${encodeURIComponent(receipt.skillID)}/pause-policy`, {
              method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'},
              body: JSON.stringify({revision: result.revision, content_hash: result.paused.content_hash, action: 'restore'}),
            });
            if (!response.ok) throw new Error();
            if (current()) status.textContent = `Revision ${result.revision} restored.`;
          } catch {
            if (current()) status.prepend('Restore unavailable. ');
          } finally { restore.disabled = false; }
        };
      }
    } catch {
      if (current()) {
        form.hidden = true;
        status.textContent = 'Observed use unavailable. Reopen the rating after the turn completes.';
      }
    } finally {
      open.disabled = save.disabled = false;
    }
  };
  open.addEventListener('click', event => {
    event.stopPropagation();
    scope = capture();
    void send(null);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    event.stopPropagation();
    if (choices.value) void send(choices.value);
  });
  return wrapper;
}
