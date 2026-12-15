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
