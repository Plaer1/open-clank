import { createRequestID } from './chatInputDelivery.js';

async function actorInput(chat, actor, operation, args, signal) {
  const path = '/api/session/' + encodeURIComponent(chat) + '/actor-input/' + encodeURIComponent(actor) + '/' + operation;
  const response = await fetch(path, {
    method:'POST', credentials:'same-origin', cache:'no-store', signal,
    headers:{'Content-Type':'application/json'}, body:JSON.stringify(args),
  });
  if (!response.ok) {
    const error = new Error('Worker request failed (' + response.status + ').');
    if ([403,404,409].includes(response.status)) error.reason = 'The selected worker is unavailable or has changed.';
    throw error;
  }
  return response.json();
}

export async function nativeWorkerPage(chat, before, signal) {
  const page = await actorInput(chat, 'main', 'workers', {limit:20, before}, signal);
  if (!Array.isArray(page.items) || page.items.length > 20) throw new Error('Invalid worker page.');
  const rows = page.items.filter(row => row.actorID && row.actorID !== 'main' && row.sessionID &&
    Number.isSafeInteger(row.executionRevision) && row.executionRevision >= 0).map(row => ({
    sourceRef:{kind:'native_actor', sessionId:row.sessionID, nativeId:row.actorID, executionRevision:row.executionRevision},
    slicePath:row.slicePath,
    title:row.label || row.actorID, assignment:row.tasks?.map(task => task.summary).filter(Boolean).join(' · ') || row.description, nativeStatus:row.status, nativeOutcome:row.outcome,
    links:row.parentActorID ? [{kind:'actor_parent', target:{kind:'native_actor',sessionId:row.sessionID,nativeId:row.parentActorID}}] : [],
  }));
  return {native:true,rows,scope:{hostChatId:chat},cursor:page.nextCursor,partial:!!page.nextCursor, tasks:page.tasks, todos:page.todos, tasksPartial:page.tasksPartial};
}

export function nativeWorkerConversation(chat, ref, viewState, signal) {
  const execution = {sessionID:ref.sessionId, executionRevision:ref.executionRevision};
  return {
    readWorker:({message_cursor:before}) => actorInput(chat, ref.nativeId, 'inspect', {...execution,before}, signal),
    async sendFollowUp({text}) {
      if (viewState.pending?.text !== text) viewState.pending = {text,requestID:createRequestID()};
      const pending = viewState.pending;
      const receipt = await actorInput(chat, ref.nativeId, 'steer', {...execution,...pending}, signal);
      if (receipt.requestID !== pending.requestID) throw new Error('Worker receipt did not match.');
      if (viewState.pending === pending && ['persisted','pending-boundary','consumed'].includes(receipt.state)) {
        if (viewState.draft?.trim() === text) viewState.draft = '';
        delete viewState.pending;
      }
      return receipt;
    },
    receiptState:receipt => ({consumed:'queued', persisted:'persisted', 'pending-boundary':'pending-boundary'})[receipt.state] || 'unknown',
  };
}

// Selection text stays in memory until the user sends a side question.
export function sideAnchor(selection, history) {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const element = range.commonAncestorContainer.nodeType === 1
    ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  if (!element?.closest('.body') || !history?.contains(element) || element.closest('pre,code,.thinking,.permission-card,.tool-event')) return null;
  const message = element.closest('[data-db-id]');
  const excerpt = selection.toString().trim();
  return message && excerpt && excerpt.length <= 4096 ? {message_id: message.dataset.dbId, excerpt} : null;
}

export function sideRequest(chat, account, signal) {
  const base = '/api/session/' + encodeURIComponent(chat) + '/side-chat';
  return async (operation, data = {}) => {
    const params = new URLSearchParams({account_id: account, ...(operation === 'stop' ? data : {})});
    const url = operation === 'ask' ? base : base + (operation === 'stop' ? '/stop' : '') + '?' + params;
    const response = await fetch(url, {credentials:'same-origin', cache:'no-store', signal,
      method: operation === 'read' ? 'GET' : 'POST',
      ...(operation === 'ask' ? { headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...data, account_id:account}) } : {}),
    });
    if (!response.ok) throw new Error(response.status === 409
      ? 'The passage or reply changed. Reopen the side conversation.'
      : 'Side conversation unavailable. Check your connection and saved chat.');
    return response.json();
  };
}

export async function waitForQuestion(identity, read, current) {
  for (const delay of [0, 80, 200, 500]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (!current()) return false;
    const live = await read();
    if (!current()) return false;
    if (live) return ['session_id', 'request_id', 'turn_id', 'revision', 'question_revision']
      .every(key => live[key] === identity[key]);
  }
  return false;
}

// JSON decoding can turn TeX prefixes into control characters. Leave code alone.
export function questionMath(text) {
  const escaped = {'\f':'\\f', '\t':'\\t', '\b':'\\b', '\r':'\\r', '\n':'\\n'};
  return text.replace(/```[\s\S]*?```|`[^`]*`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/g,
    part => part.startsWith('`') ? part : part.replace(/\f(?=rac\b)|\t(?=imes\b|ext\b|heta\b)|\x08(?=eta\b|egin\b)|\r(?=ight\b)|\n(?=eq\b)/g,
      match => escaped[match]));
}
