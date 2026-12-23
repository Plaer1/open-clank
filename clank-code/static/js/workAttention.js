const refs = value => typeof value === 'string' && value.length > 0 && value.length <= 512;
const actionNames = {
  question: 'Show question',
  approval: 'Show approval',
  plan_review: 'Open plan review',
  task_question: 'Open task question',
  task_approval: 'Open task approval',
  memory_review: 'Open Memery Inspect',
  channel: 'Open Channels settings',
};
const priority = Object.keys(actionNames);

export function attentionGroups(pages, chat) {
  const groups = new Map();
  function add(key, title, kind, label, source, id, target = {}) {
    if (!groups.has(key)) groups.set(key, {key, title, reasons: []});
    const row = groups.get(key);
    if (!row.reasons.some(item => item.source === source && item.id === id && item.kind === kind)) {
      row.reasons.push({kind, label, source, id, ...target});
    }
  }
  for (const request of pages.get('chat_attention')?.items || []) {
    if (chat && refs(request.id) && ['question', 'approval', 'plan_review'].includes(request.kind)) {
      const labels = {question: 'Open question', approval: 'Approval requested', plan_review: 'Plan draft ready for review'};
      add('chat:' + chat, 'Current chat', request.kind, labels[request.kind], 'chat_attention', request.id,
        {cardId: refs(request.cardId) ? request.cardId : request.id, revision: request.revision});
    }
  }
  for (const row of pages.get('scheduler_wait')?.items || []) {
    const {nativeId, taskId, runId} = row.sourceRef || {};
    if (row.nativeStatus !== 'waiting' || !refs(runId) || !refs(taskId) || !refs(nativeId) || !refs(row.attention?.sessionId)) continue;
    const kind = row.attention.kind;
    if (kind !== 'question' && kind !== 'approval') continue;
    add('run:' + runId, row.title || 'Routine execution', 'task_' + kind,
      kind === 'question' ? 'Open task question' : 'Task approval requested', 'scheduler_wait', nativeId,
      {taskId, sessionId: row.attention.sessionId});
  }
  for (const row of pages.get('memory_job')?.items || []) {
    const id = row.sourceRef?.nativeId;
    if (row.nativeStatus === 'awaiting_review' && refs(id)) {
      add('memory:' + id, row.title || 'Memory review', 'memory_review', 'Memery review requested',
        'memory_job', id, {cursor: row.attentionCursor});
    }
  }
  const channel = pages.get('channel_attention')?.value;
  const review = Array.isArray(channel?.review) ? channel.review.slice(0, 25).filter(item => refs(item?.root)) : [];
  for (const item of review) {
    const sameChat = chat && item.session_id === chat;
    add(sameChat ? 'chat:' + chat : 'channel:' + item.root, sameChat ? 'Current chat' : 'Channel reply',
      'channel', 'Reply delivery needs review', 'channel_attention', item.root);
  }
  const validCount = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
  for (const [id, count, label] of [
    ['unresolved', validCount(channel?.receipts?.unresolved), 'Channel admissions unresolved'],
    ['failed', validCount(channel?.reply_parts?.failed), 'Channel reply parts failed'],
    ['uncertain', review.length ? 0 : validCount(channel?.reply_parts?.uncertain), 'Channel reply parts uncertain across this account'],
  ]) {
    if (count > 0) add('account:channels', 'Channel delivery · account', 'channel', `${count} ${label.toLowerCase()}`,
      'channel_attention', id);
  }
  return [...groups.values()].map(row => {
    const next = row.reasons.reduce((first, value) => priority.indexOf(value.kind) < priority.indexOf(first.kind) ? value : first);
    return {...row, next, action: actionNames[next.kind]};
  });
}
