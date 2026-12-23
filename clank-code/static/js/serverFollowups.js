// The browser submits and observes; the Host owns scheduling and execution.
const states = new Set(['queued','running','completed','failed','cancelled']);
export function isServerFollowup(row) {
  return typeof row?.requestID === 'string' && states.has(row.state);
}

export async function serverFollowups(base, chat, method = 'GET', value) {
  const path = base + '/api/session/' + encodeURIComponent(chat) + '/follow-ups'
    + (method === 'DELETE' ? '/' + encodeURIComponent(value) : '');
  const body = method === 'POST' ? JSON.stringify(value) : undefined;
  const response = await fetch(path, {method, credentials:'same-origin', cache:'no-store',
    ...(body && {headers:{'Content-Type':'application/json'},body,
      keepalive:new TextEncoder().encode(body).byteLength < 60000})});
  const result = await response.json().catch(() => ({}));
  if (response.status === 409 && result.detail?.code === 'LEGACY_ACTOR_INPUT') return null;
  if (!response.ok) {
    const message = result.detail?.message || (typeof result.detail === 'string' && result.detail);
    throw Object.assign(new Error(message || 'Follow-up request failed (' + response.status + ').'),
      {definiteInputPolicyRefusal:response.status >= 400 && response.status < 500});
  }
  if (method === 'GET' ? !Array.isArray(result.receipts) || !result.receipts.every(isServerFollowup)
      : !isServerFollowup(result.receipt) || result.receipt.requestID !== (body ? value.requestID : value)) {
    throw new Error('The server returned an invalid queue receipt.');
  }
  return result;
}

export function hostReceipt(row, prior, scope) {
  return {...prior, owner:scope.account, chatID:scope.chat, requestID:row.requestID, mode:'after-turn',
    text:row.text ?? prior?.text ?? '', uploadIDs:row.attachmentUploadIDs ?? prior?.uploadIDs ?? [],
    transport:'host', retryable:row.retryable === true, turnPolicy:row.turnPolicy ?? prior?.turnPolicy,
    reviewRevision:row.reviewRevision ?? prior?.reviewRevision, routeId:row.routeId ?? prior?.routeId, workspaceId:row.workspaceId ?? prior?.workspaceId,
    modelOptions:row.modelOptions ?? prior?.modelOptions, state:row.state, deliveryState:'host-' + row.state,
    deliveryReason:row.failureReason || '', createdAt:Number(row.createdAt || prior?.createdAt || Date.now())};
}
