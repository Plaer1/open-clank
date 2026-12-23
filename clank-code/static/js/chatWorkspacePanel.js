import sessionModule from './sessions.js';
import { discoverChatMetaplan } from './chatMetaplan.js';
import { getWorkspace } from './workspace.js';
import { filesFacadeClient } from './filesFacadeClient.js';
import { captureContinuityScope, continuityScopeCurrent } from './chatContinuityPanel.js';
import { nativeWorkerPage, nativeWorkerConversation } from './workerChat.js';
import { openAgentRunInspector } from './agentRunInspector.js';
import { renderActorAccounting } from './chatRenderer.js';
import { folderChangeLabel, validFolderChanges } from './historyFolderModel.js';
import { mountWorkflowHomework } from './workflowHomework.js';
import { mountMainAgentStats } from './chatMainAgentStats.js';
import { mountChatChangeStats } from './chatChangeStats.js';
import { mountTaskWorkload } from './taskWorkload.js';
import { mountWorkflowResume } from './workflowResume.js';
import * as attachments from './fileHandler.js';

const button = document.getElementById('chat-workspace-button');
const panel = document.getElementById('chat-workspace-panel');
const CHAT_HISTORY = '#chat-history';
const knownStatuses = new Map([
  ['running','Running'], ['in_progress','In progress'], ['waiting','Waiting'], ['paused','Paused'],
  ['blocked','Blocked'], ['pending','Pending'], ['idle','Idle'],
  ['failed','Failed'], ['completed','Done'], ['done','Done']
]);
const activeStatuses = new Set(['pending','running','in_progress','waiting','blocked','queued','starting']);
const inactiveStatuses = new Set(['idle','paused','stopped','done','completed','failed','cancelled','canceled','aborted']);
const sameRevision = (a,b) => !!a?.kind && !!a?.value && a.kind === b?.kind && a.value === b?.value;

async function read(url, options = {}) {
  const response = await fetch(url, { credentials:'same-origin', cache:'no-store', ...options });
  if (!response.ok) throw new Error('Request unavailable');
  return response.json();
}

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function userText(el) {
  el.setAttribute('data-user-content', '');
  return el;
}

function headingCount(heading, label, count) {
  heading.replaceChildren(node('span', label));
  if (count) heading.append(' · ', node('span', count));
}

function action(text, run, className) {
  const el = node('button', text, className);
  el.type = 'button';
  el.addEventListener('click', run);
  return el;
}

function section(name) {
  const root = node('section');
  const heading = node('h3', name);
  const tools = node('div', null, 'chat-workspace-tools');
  const head = node('header');
  head.append(heading, tools);
  const body = node('div', null, 'chat-workspace-section-body');
  root.append(head, body);
  return {root,heading,tools,body};
}

const shellStates = new Map([
  ['reserved','Queued'], ['spawning','Starting'], ['running','Running'], ['reconciling','Checking status'],
  ['done','Completed'], ['failed','Failed'], ['unknown','Outcome unknown'],
]);
const waitStates = new Map([
  ['armed','Waiting for the job'], ['status_only','Status only'], ['cancelled','Wait cancelled'],
  ['expired','Wait expired'], ['complete','Wait complete'], ['unavailable','Wait unavailable'],
]);
const waitOutcomes = new Map([
  ['claimed','Preparing continuation'], ['publication_pending','Saving continuation'],
  ['dispatching','Saving continuation'], ['published','Continuation saved'], ['unknown','Continuation outcome unknown'],
]);
const waitReasons = new Map([
  ['chat_busy','Chat is busy'], ['source_authority_unavailable','Original authority unavailable'],
  ['account_unavailable','Current authority unavailable'], ['session_unavailable','Current authority unavailable'],
  ['engine_unavailable','Current authority unavailable'], ['continuation_unavailable','Current authority unavailable'],
  ['workspace_changed','Workspace changed'], ['engine_binding_changed','Chat binding changed'],
  ['provider_unavailable','Provider unavailable'], ['provider_scope_changed','Provider access changed'],
  ['stopped','Chat was stopped'],
  ['launch_failed','Job could not start'], ['claim_owner_unknown','Continuation owner unavailable'],
]);
const waitModes = new Map([['continue','Continue in this chat'], ['status_only','Status only']]);

function mountShellJobs(jobs, scope, {signal,current}) {
  const url = `/api/orchestration/${encodeURIComponent(scope.chat)}/background-jobs`;
  const feedback = node('p', null, 'chat-workspace-status');
  feedback.setAttribute('role','status');
  let reading = false;
  let readingAgain = false;
  let pending = false;
  let latest;
  let unsettled = false;

  async function control(row, payload, controls, focus) {
    if (!current() || pending || !focus.isConnected) return;
    pending = true;
    controls.disabled = true;
    feedback.textContent = '';
    try {
      const result = await read(`${url}/${encodeURIComponent(row.jobID)}/control`, {
        method:'POST', signal, headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...payload, workspaceID:scope.workspace}),
      });
      if (current() && payload.action === 'stop') {
        feedback.textContent = result.outcome === 'unknown' ? 'Stop outcome unknown' :
          result.outcome === 'not_needed' ? 'Job already finished' : 'Stop requested';
      }
    } catch {
      if (current()) feedback.textContent = 'Job action unavailable. Check the current status.';
    } finally {
      pending = false;
      if (current()) {
        controls.disabled = false;
        latest = undefined;
        await refresh();
        if (current() && document.activeElement === document.body) {
          const item = [...jobs.body.querySelectorAll('[data-job-id]')].find(item => item.dataset.jobId === row.jobID);
          (item?.querySelector('select, button') || jobs.tools.querySelector('button'))?.focus({preventScroll:true});
        }
      }
    }
  }

  function render(row) {
    const item = node('div', null, 'chat-workspace-job');
    item.dataset.jobId = row.jobID;
    const reference = userText(node('code', row.jobID));
    reference.id = `shell-job-${row.jobID}`;
    item.append(reference, node('small', shellStates.get(row.status) || 'Outcome unknown'));
    if (Number.isInteger(row.exitCode)) {
      const exit = node('small', 'Exit code:');
      exit.append(' ', userText(node('span', row.exitCode)));
      item.append(exit);
    }
    for (const text of [waitStates.get(row.watchState), waitReasons.get(row.blockedReason), waitOutcomes.get(row.followup)]) {
      if (text) item.append(node('small', text));
    }
    const tools = node('fieldset', null, 'chat-workspace-job-tools chat-workspace-tools');
    tools.setAttribute('aria-labelledby', reference.id);
    const waitPending = row.canContinue !== false && ['armed','status_only'].includes(row.watchState) &&
        !['publication_pending','dispatching','published','unknown'].includes(row.followup);
    if (waitModes.has(row.watchMode) && waitPending && row.followup !== 'claimed') {
      const label = node('label', 'On completion');
      const mode = node('select');
      for (const [value,text] of waitModes) {
        const option = node('option', text);
        option.value = value;
        mode.append(option);
      }
      mode.value = row.watchMode;
      mode.addEventListener('change', () => {
        void control(row,{action:'mode', mode:mode.value, expectedMode:row.watchMode},tools,mode);
      });
      label.append(' ', mode);
      tools.append(label);
    }
    if (waitPending && row.watchState === 'armed') {
      const cancel = action('Cancel wait', () => control(row,{action:'cancel',expectedMode:row.watchMode},tools,cancel));
      tools.append(cancel);
    }
    if (row.canStop === true) {
      const stop = action('Stop job', () => control(row,{action:'stop'},tools,stop));
      tools.append(stop);
    }
    if (tools.childElementCount) item.append(tools);
    return item;
  }

  async function refresh() {
    if (!current()) return;
    if (reading || pending) { readingAgain = true; return; }
    reading = true;
    try {
      const data = await read(url,{signal});
      if (!current() || pending) return;
      if (!Array.isArray(data.items)) throw new Error();
      const rows = data.items.filter(row => typeof row?.jobID === 'string');
      unsettled = rows.some(row => ['reserved','spawning','running','reconciling'].includes(row.status)
        || (row.watchState === 'armed' && (!row.blockedReason || row.blockedReason === 'chat_busy')));
      const next = JSON.stringify(rows);
      if (next === latest) return;
      latest = next;
      headingCount(jobs.heading,'Shell jobs',rows.length);
      jobs.body.replaceChildren(...(rows.length ? rows.map(render) : [node('small','No background jobs in this chat.')]), feedback);
    } catch {
      if (current() && !pending) {
        latest = undefined;
        jobs.body.replaceChildren(node('small','Background jobs unavailable'), feedback);
      }
    } finally {
      reading = false;
      if (current() && !pending && readingAgain) {
        readingAgain = false;
        void refresh();
      }
    }
  }
  jobs.body.append(feedback);
  jobs.tools.append(action('Refresh', refresh));
  window.addEventListener('odysseus:chat-busy-change', refresh, {signal});
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); }, {signal});
  void refresh();
  return () => { if (unsettled) void refresh(); };
}

function capture() {
  const scope = captureContinuityScope();
  const session = sessionModule.getSessions().find(row => row.id === scope.chat);
  if (!scope.account || sessionModule.isCurrentSessionIncognito()) return null;
  return {...scope, hasFolder:Boolean(scope.workspace && session?.workspace_id === scope.workspace),
    navigation:sessionModule.getSessionNavigationToken()};
}

function scopeCurrent(scope) {
  const now = capture();
  return !!now && continuityScopeCurrent(scope) && now.navigation === scope.navigation && now.hasFolder === scope.hasFolder;
}

function actorPage(value, chat) {
  const scope = value?.scope, page = value?.sources?.native_actor;
  if (scope?.hostChatId !== chat || typeof scope.rootSessionId !== 'string' || !scope.rootSessionId ||
      !Number.isSafeInteger(scope.mapRevision) || !['available','partial'].includes(page?.availability) ||
      !Array.isArray(page.items) || page.items.length > 20) throw new Error('Workers unavailable');
  const actors = new Map();
  let partial = page.availability === 'partial' || !!page.nextCursor;
  for (const row of page.items) {
    const ref = row?.sourceRef;
    if ((row?.hostChatId != null && row.hostChatId !== chat) || row?.displayCategory !== 'execution' ||
        ref?.kind !== 'native_actor' || ref.sessionId !== scope.rootSessionId ||
        typeof ref.nativeId !== 'string' || !ref.nativeId ||
        !Number.isSafeInteger(ref.executionRevision) || ref.executionRevision < 0) {
      partial = true;
      continue;
    }
    if (ref.nativeId === 'main') continue;
    const prior = actors.get(ref.nativeId);
    if (!prior || prior.sourceRef.executionRevision < ref.executionRevision) actors.set(ref.nativeId, row);
  }
  const rows = [...actors.values()];
  return { rows, scope, partial, cursor:page.nextCursor };
}

function sourceCards() {
  const cards = new Map();
  for (const card of document.querySelectorAll(
    CHAT_HISTORY + ' .attach-cards > :is(.attach-image-preview,.attach-card)[data-file-id]'
  )) {
    if (!card.isConnected || card.closest('[hidden]')) continue;
    const name = card.querySelector('.attach-image-name, .attach-card-name')?.textContent || card.dataset.name;
    cards.set(card.dataset.fileId, {name,card});
  }
  return [...cards.values()];
}

function mount() {
  let active = null;
  let policyEpoch = 0;
  const workerViews = new Map();
  const resumeDrafts = new Map();
  const pickedFiles = new WeakMap();
  const chat = button.closest('#chat-container');
  let wide = false;
  let floating = false;
  let preferenceKey = '';
  let workerAccount;
  let pinned = false;

  function toggle() {
    if (wide) {
      pinned = !pinned;
      if (capture()?.chat) {
        try {
          if (pinned) localStorage.setItem(preferenceKey, 'open');
          else localStorage.removeItem(preferenceKey);
        } catch {}
      }
    } else floating = !floating;
    sync();
    if (!active) button.focus();
    else if (!wide) panel.focus();
  }

  function close(returnFocus = true) {
    const state = active;
    if (!state) return;
    active = null;
    delete panel.dataset.workerChat;
    state.controller.abort();
    state.picker?.destroy();
    state.inspector?.dispose();
    state.observer?.disconnect();
    panel.close();
    panel.replaceChildren();
    button.setAttribute('aria-expanded','false');
    if (returnFocus && !button.hidden) button.focus();
  }

  function dismissOverlay() {
    if (wide) return;
    floating = false;
    close(false);
  }

  function sync() {
    const scope = capture();
    if (scope?.account !== workerAccount) {
      workerViews.clear();
      resumeDrafts.clear();
      workerAccount = scope?.account;
    }
    const key = scope ? 'openclank.chat-status.' + JSON.stringify([scope.account,scope.chat]) : '';
    if (active && !scopeCurrent(active.scope)) { close(false); floating = false; }
    if (key !== preferenceKey) {
      preferenceKey = key;
      pinned = false;
      floating = false;
      try { if (scope?.chat) pinned = localStorage.getItem(key) === 'open'; } catch {}
    }
    const roomy = chat.getBoundingClientRect().width >= 900;
    if (roomy !== wide) floating = false;
    wide = roomy;
    button.hidden = !scope;
    if (!scope || !(wide ? pinned : floating)) { close(false); return; }
    if (!active) open(scope);
  }

  function open(scope = capture()) {
    if (!scope || active) return;
    const state = active = { scope, controller:new AbortController(), files:null, picker:null, inspector:null, allSources:false };
    const current = () => active === state && scopeCurrent(scope) && panel.open;
    const signal = state.controller.signal;
    let readingChatState;
    function savedChatState() {
      return readingChatState ||= read('/api/session/' + encodeURIComponent(scope.chat) + '/mimo-state', {signal})
        .finally(() => { readingChatState = null; });
    }
    const openingPolicy = policyEpoch;
    const workspaceCurrent = () => scopeCurrent(scope) && policyEpoch === openingPolicy;
    const mainAgent = section('Main agent');
    const changes = section('Changes');
    const files = section('History');
    const tasks = section('Task list');
    const metaplan = section('Metaplan');
    const homework = section('Homework');
    const artifacts = section('Artifacts');
    const workers = section('Subagents');
    const jobs = section('Shell jobs');
    const sources = section('Sources');
    const detail = node('div', null, 'chat-workspace-detail');
    const status = node('p', null, 'chat-workspace-status');
    status.setAttribute('role','status');
    const panelName = scope.hasFolder ? getWorkspace().split(/[\\/]/).filter(Boolean).at(-1) || 'Workspace' : 'Chat status';
    const title = scope.hasFolder ? action(panelName, async () => {
      if (!current() || !state.files) return;
      try {
        const {revealResource} = await import('./files.js');
        if (!current()) return;
        if (!await revealResource(state.files.resource.ref, {isCurrent:current})) throw new Error();
        if (current()) dismissOverlay();
      } catch { if (current()) status.textContent = 'The workspace folder could not be opened.'; }
    }, 'chat-workspace-title') : node('strong', panelName, 'chat-workspace-title');
    if (scope.hasFolder) {
      title.title = 'Open workspace in Files';
      title.disabled = true;
    }
    files.body.textContent = 'Reading recorded changes…';
    workers.body.textContent = 'Reading worker observations…';
    const nav = node('div', null, 'chat-workspace-nav');
    const planning = node('small', 'Plan mode on');
    planning.dataset.i18nKey = 'ui.plan.mode.on';
    planning.setAttribute('role', 'status');
    const syncPlanning = () => {
      planning.hidden = window.__odysseusGetChatMode?.(scope.chat) !== 'plan';
    };
    syncPlanning();
    document.addEventListener('openclank:interaction-mode-changed', event => {
      if ((event.detail?.sessionId || null) === (scope.chat || null)) syncPlanning();
    }, {signal});
    nav.append(title, planning);
    panel.append(nav, tasks.root, metaplan.root, workers.root, artifacts.root, files.root, sources.root, status, detail);
    if (scope.chat) {
      workers.root.after(homework.root);
      mountWorkflowHomework(homework, scope, {signal, current, scopeCurrent:() => scopeCurrent(scope)});
    }
    detail.hidden = true;
    const priorFocus = document.activeElement;
    panel.show();
    if (wide && priorFocus instanceof HTMLElement && panel.contains(document.activeElement)) priorFocus.focus({preventScroll:true});
    button.setAttribute('aria-expanded','true');
    let refreshActiveJobs;
    if (scope.chat && scope.hasFolder) {
      workers.root.after(jobs.root);
      refreshActiveJobs = mountShellJobs(jobs,scope,{signal,current});
    }

    const openWork = action('Chat work', () => {
      if (!current()) return;
      state.inspector?.dispose();
      detail.replaceChildren();
      detail.hidden = false;
      state.inspector = mountTaskWorkload(detail);
      detail.scrollIntoView({block:'nearest'});
    });
    if (scope.chat) {
      nav.after(mainAgent.root, changes.root);
      mountMainAgentStats(mainAgent, scope, {signal,current});
      mountChatChangeStats(changes, scope, {signal,current,dismissOverlay});
      workers.tools.append(openWork);
    }
    const viewAll = action('View all', () => { state.allSources = !state.allSources; paintSources(); });
    const context = action('Model context', async () => {
      try {
        const {mountChatContextInspector} = await import('./chatContextInspector.js');
        if (!current()) return;
        state.inspector?.dispose();
        detail.hidden = false;
        detail.replaceChildren();
        state.inspector = mountChatContextInspector(detail, () => current() ? scope.chat : '');
        detail.scrollIntoView({block:'nearest'});
      } catch { if (current()) status.textContent = 'Model context is unavailable.'; }
    });
    const add = action('+', () => {
      void pickSource().catch(() => { if (current()) status.textContent = 'The Files picker is unavailable.'; });
    }, 'chat-workspace-add');
    add.setAttribute('aria-label', 'Add workspace file to chat draft');
    add.disabled = true;
    sources.tools.append(viewAll);
    if (scope.hasFolder) sources.tools.prepend(add);
    if (scope.chat) mainAgent.tools.append(context);

    function paintSources() {
      if (!current()) return;
      const shown = [];
      for (const file of attachments.getPendingRaw()) {
        const line = node('div', null, 'chat-workspace-row');
        line.append(file.name ? userText(node('span', file.name)) : node('span', 'Attachment'), node('small', 'Draft'));
        shown.push(line);
      }
      for (const {name,card} of sourceCards()) {
        const label = action(name || 'Chat attachment', () => { if (current() && card.isConnected) card.click(); }, 'chat-workspace-row chat-workspace-link');
        if (name) {
          label.title = name;
          userText(label);
        }
        shown.push(label);
      }
      sources.heading.textContent = `Sources · ${shown.length} shown in chat`;
      viewAll.hidden = shown.length <= 4;
      viewAll.textContent = state.allSources ? 'Show less' : 'View all';
      sources.body.replaceChildren(...shown.slice(0,state.allSources ? undefined : 4));
      if (!shown.length) sources.body.append(node('p','No sources in the draft or loaded messages.'));
    }

    async function pickSource() {
      if (!current() || !state.files || state.picker) return;
      const originalDraft = window.chatModule?.captureComposerDraftState?.();
      if (!originalDraft || originalDraft.sid !== scope.chat) return;
      const draftCurrent = () => {
        const draft = window.chatModule?.captureComposerDraftState?.();
        return current() && draft?.sid === originalDraft.sid && draft.epoch === originalDraft.epoch &&
          draft.version === originalDraft.version && draft.pending.length === originalDraft.pending.length &&
          draft.pending.every((file, index) => file === originalDraft.pending[index]);
      };
      const {createResourcePicker} = await import('./copal/resourcePicker.js');
      if (!draftCurrent() || state.picker) return;
      state.picker = createResourcePicker({client:filesFacadeClient,purpose:'snapshot-file',
        accountScope:scope.account,workspaceScope:scope.workspace,generation:state.files.generation,
        initialDirectory:state.files.resource,rootLabel:'Add workspace source',signal,isOriginCurrent:current,
        onClose:() => { state.picker = null; },
        onSelect:async selection => {
          if (!draftCurrent()) throw new Error('The chat draft changed. Reopen the picker.');
          if (!selection.revision) throw new Error('The file revision is unavailable.');
          const key = JSON.stringify([scope.workspace,selection.resourceId,selection.revision]);
          if (originalDraft.pending.some(file => pickedFiles.get(file) === key)) throw new Error('This revision is already attached.');
          const [root,revealed] = await Promise.all([
            filesFacadeClient.workspaceResource(scope.workspace,'',{signal}),
            filesFacadeClient.reveal(selection.ref,{signal})
          ]);
          if (!draftCurrent()) throw new Error('The chat draft changed. Reopen the picker.');
          if (root.workspace?.revision !== state.files.workspace.revision || root.generation !== state.files.generation ||
              root.resource?.id !== state.files.resource.id || revealed.resource?.id !== selection.resourceId ||
              !sameRevision(revealed.resource.revision,selection.revision) ||
              ![revealed.parent,...(revealed.ancestors || [])].some(dir => dir?.id === root.resource.id))
            throw new Error('Choose an unchanged file in the current workspace.');
          const response = await fetch(filesFacadeClient.contentUrl(selection.ref,{expectedRevision:selection.revision}),
            {credentials:'same-origin',cache:'no-store',signal});
          if (!response.ok) throw new Error('The selected file changed or is unavailable.');
          const blob = await response.blob();
          if (!draftCurrent()) throw new Error('The chat draft changed. Reopen the picker.');
          const file = new File([blob], selection.name, {type:blob.type});
          await attachments.addFiles([file],{skipCrop:true});
          if (!attachments.getPendingRaw().includes(file)) throw new Error('The draft attachment limit was reached.');
          pickedFiles.set(file,key);
          return true;
        }
      });
      const picker = state.picker;
      if (!await picker.open() && current()) {
        picker.destroy();
        status.textContent = 'The Files picker is unavailable.';
      }
    }

    const history = document.querySelector(CHAT_HISTORY);
    const draftStrip = document.getElementById('attach-strip');
    const planDock = document.getElementById('mimo-plan-dock');
    let nativeTasks = [], taskPartial = false, taskUnavailable = false;
    function paintTasks() {
      const rows = nativeTasks.map(row => [row.title, row.nativeStatus]);
      if (planDock && !planDock.hidden && planDock.dataset.chatId === scope.chat) {
        for (const item of planDock.querySelectorAll('[data-plan-todos] li')) {
          if (!rows.some(([title]) => title === item.textContent)) rows.push([item.textContent, item.dataset.status]);
        }
      }
      const done = rows.filter(([,status]) => ['done','completed'].includes(status)).length;
      headingCount(tasks.heading, 'Task list', rows.length ? `${done}/${rows.length}${taskPartial ? '+' : ''}` : '');
      tasks.body.replaceChildren(...rows.map(([title,status]) => {
        const line = node('div', null, 'chat-workspace-row');
        line.append(userText(node('span', title)), node('small', knownStatuses.get(status) || (status || 'pending').replaceAll('_',' ')));
        return line;
      }));
      if (!rows.length) tasks.body.append(node('p',taskUnavailable ? 'Task observations unavailable.' : 'No tasks yet.'));
    }
    const outputs = '[data-chat-artifact], .generated-image, .agent-tool-diff .diff-file';
    function paintArtifacts() {
      const rows = new Map();
      for (const item of history?.querySelectorAll(outputs) || []) {
        if (item.hidden || item.closest('.agent-thread-node.error')) continue;
        const diff = item.closest('.agent-thread-node')?.querySelector('.diff-file')?.textContent;
        const name = diff || item.dataset.chatArtifact || item.alt || item.textContent;
        const key = item.closest('.generated-image-wrap')?.dataset.imageKey || (diff ? 'file:' + diff : item);
        if (item.matches('.diff-file') && rows.has(key)) continue;
        rows.set(key, userText(action(name, () => {
          if (!current() || !item.isConnected) return;
          if (item.matches('.diff-file')) {
            item.closest('.agent-thread-node')?.classList.add('open');
            item.closest('details').open = true;
            item.scrollIntoView({block:'center'});
          } else item.click();
        }, 'chat-workspace-row chat-workspace-link')));
      }
      headingCount(artifacts.heading, 'Artifacts', rows.size ? String(rows.size) : '');
      artifacts.body.replaceChildren(...rows.values());
      if (!rows.size) artifacts.body.append(node('p','No outputs in the loaded messages.'));
    }
    paintArtifacts();
    paintTasks();
    state.observer = new MutationObserver(records => {
      if (!current()) return;
      if (records.some(record => planDock?.contains(record.target))) paintTasks();
      if (records.some(record => [...record.addedNodes,...record.removedNodes].some(el =>
        el.nodeType === 1 && (el.matches(outputs) || el.querySelector(outputs))))) paintArtifacts();
      const match = element => element.nodeType === Node.ELEMENT_NODE &&
        (element.matches('.attach-cards') || element.querySelector('.attach-cards'));
      if (records.some(record => draftStrip?.contains(record.target) || record.target.closest?.('.attach-cards') ||
        [...record.addedNodes, ...record.removedNodes].some(match))) paintSources();
    });
    for (const target of [history,draftStrip])
      if (target) state.observer.observe(target,{childList:true,subtree:true});
    if (planDock) state.observer.observe(planDock,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','data-chat-id']});
    paintSources();

    let workerPage;
    let workersVisible = false;
    async function loadWorkerPage(previous, saved) {
      const native = previous ? previous.native : !!saved?.native_text_v1?.binding;
      if (!current()) return;
      const query = new URLSearchParams({limit:'20'});
      if (previous?.cursor) {
        query.set('cursor',previous.cursor);
        if (!native) query.set('map_revision',previous.scope.mapRevision);
      }
      const page = native ? await nativeWorkerPage(scope.chat, previous?.cursor, signal)
        : actorPage(await read(`/api/orchestration/${encodeURIComponent(scope.chat)}/observations/native_actor?${query}`,{signal}),scope.chat);
      if (!current() || (previous && workerPage !== previous)) return;
      if (previous) {
        page.rows = [...previous.rows, ...page.rows];
        page.expandedPage = true;
      }
      if (!previous && native) {
        const host = saved.host_todos;
        const tasks = new Map();
        for (const list of [page.tasks, page.todos, host?.items]) {
          if (!Array.isArray(list)) continue;
          for (const item of list) {
            if (typeof item?.title === 'string' && typeof item.status === 'string')
              tasks.set(item.title, {title:item.title, nativeStatus:item.status});
          }
        }
        nativeTasks = Array.from(tasks.values());
        taskPartial = !!(page.tasksPartial || host?.partial);
        taskUnavailable = !Array.isArray(page.tasks) || !Array.isArray(page.todos) || !Array.isArray(host?.items);
        paintTasks();
      }
      workerPage = page;
      if (previous) showWorkers(page);
    }
    function assignment(row) {
      const ref = row.sourceRef;
      return row.assignment || nativeTasks.filter(task => task.links?.some(link => link.kind === 'assigned_to' &&
        link.target?.sessionId === ref.sessionId && link.target?.nativeId === ref.nativeId)).map(task => task.title).join(' · ');
    }
    function sliceLabel(row) {
      const label = node('small',row.slicePath ? null : 'Slice unassigned','worker-slice');
      if (row.slicePath) label.append(node('span','Slice'), ' · ', userText(node('bdi',row.slicePath)));
      return label;
    }
    function showWorkers(page) {
      workersVisible = true;
      const restoreKey = workers.body.contains(document.activeElement) && document.activeElement.dataset.workerFocus;
      function ancestors(row) {
        const trail = [];
        let child = row;
        while (child) {
          const target = child.links?.find(link => link.kind === 'actor_parent')?.target;
          const parent = target && page.rows.find(item => item.sourceRef.nativeId === target.nativeId && item.sourceRef.sessionId === target.sessionId);
          if (!parent || parent === row || trail.includes(parent)) break;
          trail.unshift(parent);
          child = parent;
        }
        return trail;
      }
      const groups = new Map([['Active', []], ['Inactive', []], ['Unknown', []]]);
      for (const row of page.rows) {
        const ref = row.sourceRef;
        const worker = action(null, () => inspect(row, ancestors(row)), 'chat-workspace-row chat-workspace-link');
        worker.dataset.workerFocus = JSON.stringify([ref.sessionId, ref.nativeId]);
        const name = node('span');
        name.append(userText(node('span',row.title || ref.nativeId)));
        name.title = `${ref.nativeId} · ${ref.sessionId}`;
        const summary = assignment(row);
        if (summary && summary !== row.title) name.append(userText(node('small', summary, 'worker-assignment')));
        name.append(sliceLabel(row));
        worker.append(name,node('span', knownStatuses.get(row.nativeStatus) || row.nativeStatus || 'Unknown'));
        const group = activeStatuses.has(row.nativeStatus) ? 'Active' : inactiveStatuses.has(row.nativeStatus) ? 'Inactive' : 'Unknown';
        groups.get(group).push(worker);
      }
      const rows = [];
      for (const [label, buttons] of groups) {
        if (!page.rows.length || (label === 'Unknown' && !buttons.length)) continue;
        const group = node('details', null, 'chat-worker-group');
        group.open = state.workerGroupState?.get(label) ?? (label === 'Active');
        const summary = node('summary');
        headingCount(summary, label, String(buttons.length));
        if (label !== 'Unknown') summary.firstChild.dataset.i18nKey = 'chat.stats.workers.' + label.toLowerCase();
        summary.dataset.workerFocus = label;
        group.append(summary, ...buttons);
        group.addEventListener('toggle', () => {
          if (!group.isConnected) return;
          (state.workerGroupState ??= new Map()).set(label, group.open);
        });
        rows.push(group);
      }
      headingCount(workers.heading, 'Subagents', page.rows.length ? `${page.rows.length}${page.partial ? '+' : ''}` : '');
      if (page.cursor) {
        const more = action('More workers',async () => {
          more.disabled = true;
          try { await loadWorkerPage(page); } catch { more.disabled = false; more.textContent = 'Retry loading workers'; }
        });
        more.dataset.workerFocus = 'more';
        rows.push(more);
      }
      workers.body.replaceChildren(...(rows.length ? rows : [node('p','No workers observed.')]));
      if (restoreKey) {
        const target = [...workers.body.querySelectorAll('[data-worker-focus]')].find(el => el.dataset.workerFocus === restoreKey);
        if (target?.getClientRects().length) target.focus({preventScroll:true});
      }
      function inspect(row, trail) {
        if (!current()) return;
        const ref = row.sourceRef;
        state.inspector?.dispose();
        const key = JSON.stringify([scope.account,scope.workspace,scope.chat,page.scope.mapRevision,ref.sessionId,ref.nativeId,ref.executionRevision]);
        if (!workerViews.has(key)) workerViews.set(key,{});
        const chatView = workerViews.get(key);
        const prior = trail.at(-1);
        function back() {
          if (prior) { inspect(prior,trail.slice(0,-1)); return; }
          state.inspector?.dispose();
          state.inspector = null;
          state.back = null;
          delete panel.dataset.workerChat;
          detail.hidden = true;
          detail.replaceChildren();
          panel.scrollTop = state.workerListScroll;
          dismissOverlay();
          document.getElementById('message')?.focus({preventScroll:true});
        }
        if (!panel.dataset.workerChat) state.workerListScroll = panel.scrollTop;
        panel.dataset.workerChat = 'true';
        state.back = back;
        detail.hidden = false;
        detail.replaceChildren();
        state.inspector = openAgentRunInspector({
          container:detail, scope:{chat:scope.chat,mapRevision:page.scope.mapRevision}, row, current,
          chatView, assignment:assignment(row), sliceLabel:sliceLabel(row), backLabel:prior ? `Back to ${prior.title || prior.sourceRef.nativeId}` : 'Back to parent chat',
          relations:{rootSessionId:page.scope.rootSessionId || ref.sessionId,tasks:nativeTasks,actors:page.rows.map(row=>({row,peer:false}))},
          renderAccounting:renderActorAccounting,
          sendFollowUp:async args=>(await import('./chat.js')).submitActorFollowUp(args),
          ...(page.native ? nativeWorkerConversation(scope.chat, ref, chatView, signal) : {}),
          onSelectActor:entry=>inspect(entry.row,[...trail,row]),
          onReturnToChat:back,
          onRefresh:()=>{ while (state.back) state.back(); if (current()) void refreshWorkers(); },
        });
        panel.scrollTop = 0;
        detail.querySelector('.ari-root-nav')?.focus({preventScroll:true});
      }
    }

    async function loadFiles() {
      try {
        const result = await filesFacadeClient.workspaceResource(scope.workspace,'',{signal});
        if (!current()) return;
        if (result.workspace?.id !== scope.workspace || result.resource?.provider !== 'host' ||
            result.resource?.kind !== 'folder' || !result.resource.ref || !result.resource.id) throw new Error();
        state.files = result;
        const folderRef = result.resource.ref;
        const name = result.resource.name || result.workspace.name || panelName;
        title.textContent = result.workspace.name || panelName;
        userText(title);
        title.disabled = false;
        add.disabled = false;
        files.tools.append(action('Folder History…', async () => {
          const { openFolderHistory } = await import('./historyView.js');
          if (current() && workspaceCurrent() && openFolderHistory({ folderRef, name, isContextCurrent: workspaceCurrent }, button)) dismissOverlay();
        }));
        nav.append(action('Git workbench…', async event => {
          if (!current()) return;
          const opener = event.currentTarget;
          opener.disabled = true;
          try {
            const { openGitWorkbenchWindow } = await import('./gitWorkbench.js');
            if (!current() || !workspaceCurrent()) return;
            const opened = await openGitWorkbenchWindow({
              rootRef: folderRef, name, chatID: scope.chat, account: scope.account,
              generation: result.generation, signal, trigger: button,
              isCurrent: workspaceCurrent, isStatusCurrent: () => scopeCurrent(scope),
              setStatus: message => { if (current()) status.textContent = message; },
            });
            if (opened && current()) dismissOverlay();
          } finally {
            if (current()) opener.disabled = false;
          }
        }));

        const query = new URLSearchParams({ limit:'10', cursor:'0', folder_ref:folderRef });
        const history = await read(`/api/history/resources/folder-changes?${query}`, { signal }).catch(() => null);
        if (!current() || !workspaceCurrent()) return;
        if (!validFolderChanges(history)) {
          files.body.textContent = 'Recorded changes are unavailable.';
          return;
        }
        const rows = history.items.map(item => action(folderChangeLabel(item), async () => {
          const { openResourceHistory } = await import('./historyView.js');
          if (current() && workspaceCurrent() && openResourceHistory({
            resourceId: item.resource_id, name: item.name, provider: 'host', isContextCurrent: workspaceCurrent,
          }, button)) dismissOverlay();
        }, 'chat-workspace-row chat-workspace-link'));
        files.body.replaceChildren(...(rows.length ? rows : [node('p','No recorded changes in this folder.')]));
      } catch { if (current()) files.body.textContent = 'Workspace Files are unavailable.'; }
    }

    if (scope.chat) {
      let revision = 0, reading = false;
      const refresh = async () => {
        const version = ++revision;
        if (reading) return;
        reading = true;
        const valid = () => current() && workspaceCurrent();
        try {
          // The Host records canonical plan diffs in the existing scoped chat state.
          // A read without refresh never negotiates a worker or starts a model.
          const saved = await savedChatState();
          if (!valid() || version !== revision) return;
          const plan = saved?.plan_state;
          const paths = plan && plan.status !== 'cleared' ? [plan.artifact_relpath, plan.path] : [];
          const result = await discoverChatMetaplan({workspaceId:scope.hasFolder ? scope.workspace : null, accountId:scope.account, plan,
            paths, signal, isCurrent:valid});
          if (!valid() || version !== revision) return;
          metaplan.body.replaceChildren();
          if (result.state === 'found') {
            const view = node('details');
            view.append(userText(node('summary',result.title)));
            const content = userText(node('pre',result.text));
            content.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:22rem;overflow:auto';
            if (result.path) view.append(userText(node('small',result.path)));
            view.append(content);
            for (const member of result.members || []) {
              const entry = node('details');
              entry.append(userText(node('summary',member.key.replace(':',' · '))));
              entry.addEventListener('toggle', async () => {
                if (!entry.open || entry.childElementCount > 1 || !valid()) return;
                const preview = node('p','Loading…');
                entry.append(preview);
                try {
                  const opened = await member.open();
                  if (!valid()) return;
                  if (opened.text != null) preview.replaceWith(userText(node('pre',opened.text)));
                  else preview.textContent = 'File exceeds the preview limit.';
                } catch { if (valid()) preview.textContent = 'File unavailable.'; }
              },{signal});
              view.append(entry);
            }
            metaplan.body.append(node('small', {personal:'Saved in this chat',bound:'Assigned to this chat',chat:'Referenced by this chat',index:'Named in the workspace plan index',
              workspace:'Only plan in this workspace'}[result.reason]), view);
            if (result.reason === 'bound') {
              const stillCurrent = () => valid() && version === revision;
              const showSection = section => {
                section.heading.tabIndex = -1;
                section.heading.focus();
              };
              mountWorkflowResume(metaplan.body, {scope, path:result.path, signal, isCurrent:stillCurrent,
                planDetails:view, drafts:resumeDrafts,
                openWorker:async (actor, session) => {
                  const key = JSON.stringify([session, actor]);
                  const find = () => Array.from(workers.body.querySelectorAll('button[data-worker-focus]')).find(el => el.dataset.workerFocus === key);
                  if (!find()) await refreshWorkers();
                  if (!stillCurrent()) return;
                  for (let page = 0; page < 2 && !find() && workerPage?.cursor; page++) {
                    try { await loadWorkerPage(workerPage); } catch { break; }
                    if (!stillCurrent()) return;
                  }
                  const target = find();
                  if (target) target.click();
                  else showSection(workers);
                },
                openTask:() => showSection(tasks), openHomework:() => showSection(homework),
                openFile:async resourceRef => {
                  try {
                    const {revealResource} = await import('./files.js');
                    if (stillCurrent() && await revealResource(resourceRef, {isCurrent:stillCurrent})) dismissOverlay();
                  } catch { if (stillCurrent()) status.textContent = 'The recorded file could not be opened.'; }
                }});
            }
          } else {
            metaplan.body.textContent = {none:'No current metaplan.', pending:'Plan files are incomplete. Refresh after the save finishes.', ambiguous:'Multiple plans found; no single current plan identified.',
              limit:'Plan discovery reached its read limit.', unavailable:'Workspace plan unavailable.'}[result.state];
          }
        } catch {
          if (valid() && version === revision) metaplan.body.textContent = 'Workspace plan unavailable.';
        } finally {
          reading = false;
          if (valid() && version !== revision) void refresh();
        }
      };
      metaplan.body.textContent = 'Reading workspace plan…';
      metaplan.tools.append(action('Refresh', refresh));
      window.addEventListener('odysseus:chat-busy-change', event => {
        if (event.detail?.active === false) void refresh();
      }, {signal});
      void refresh();
    } else metaplan.root.remove();
    if (scope.hasFolder) void loadFiles();
    else files.root.remove();
    if (!scope.chat) {
      workers.body.textContent = 'No subagents yet.';
      return;
    }
    async function refreshWorkers() {
      if (state.refreshing) { state.refreshAgain = true; return; }
      state.refreshing = true;
      const saved = savedChatState();
      const taskRead = saved.then(async state => {
        if (state?.native_text_v1?.binding || !current()) return;
        const result = await read(`/api/orchestration/${encodeURIComponent(scope.chat)}/observations/native_task?limit=50`,{signal});
        if (!current()) return;
        const page = result.sources?.native_task;
        if (result.scope?.hostChatId !== scope.chat || !Array.isArray(page?.items) || !['available','partial'].includes(page.availability)) throw new Error();
        nativeTasks = page.items.filter(row => row.hostChatId === scope.chat && row.sourceRef?.kind === 'native_task');
        taskPartial = !!page.nextCursor || page.availability === 'partial';
        taskUnavailable = false;
        paintTasks();
      }).catch(() => { if (current()) { taskUnavailable = true; paintTasks(); } });
      try { await Promise.all([taskRead, saved.then(state => loadWorkerPage(null,state))
        .catch(() => {
          if (!current()) return;
          if (!workerPage) { taskUnavailable = true; paintTasks(); }
          workerPage = null;
          workersVisible = false;
          workers.body.replaceChildren(action('Retry loading workers',refreshWorkers));
        })]);
        if (current() && workerPage) showWorkers(workerPage);
      } finally {
        state.refreshing = false;
        if (state.refreshAgain && current()) { state.refreshAgain = false; void refreshWorkers(); }
      }
    }
    workers.tools.append(action('Refresh', refreshWorkers));
    const rosterTimer = setInterval(() => {
      if (current() && !document.hidden) refreshActiveJobs?.();
      if (current() && workersVisible && !document.hidden && !state.back && !workerPage?.expandedPage)
        void refreshWorkers();
    }, 8000);
    signal.addEventListener('abort', () => clearInterval(rosterTimer), {once:true});
    window.addEventListener('odysseus:chat-busy-change', refreshWorkers, {signal});
    void refreshWorkers();
  }

  button.addEventListener('click', toggle);
  new ResizeObserver(sync).observe(chat, {box:'border-box'});
  panel.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); if (active?.back) active.back(); else toggle(); } });
  document.addEventListener('pointerdown', event => {
    if (!wide && active && !active.picker && !event.composedPath().some(node => node === panel || node === button)) { floating = false; close(false); }
  });
  for (const event of ['odysseus:session-selected','openclank:chat-status-scope','openclank:auth-context-changed','openclank:auth-user-ready','openclank:file-policy-changed']) {
    document.addEventListener(event,sync);
    window.addEventListener(event,sync);
  }
  window.addEventListener('workspace-change',sync);
  document.addEventListener('openclank:file-policy-changed', () => { policyEpoch += 1; resumeDrafts.clear(); close(false); sync(); });
  sync();
}

if (button && panel) mount();
