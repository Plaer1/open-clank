import { actorRunKey } from './clankshopModes.js';

export const workerStatus = Object.freeze({
  permission: 'Approval needed', question: 'Answer needed', failed: 'Failed',
  working: 'Working', starting: 'Waiting', done: 'Completed', idle: 'Resting',
  unavailable: 'Unavailable',
});

// Look up the actor at click time so newer requests replace stale ones.
export function workshopTarget(model, id, preview) {
  if (preview || !model.account) return null;
  const unit = model.units.find(item => item.id === id);
  if (!unit || unit.preview || (unit.live || unit.accountId) && unit.accountId !== model.account) return null;
  return model.chats.some(chat => chat.id === unit.chatId) ? unit : null;
}

// activityFor already deduplicates tool revisions. Only count receipts retained
// by the live observer, never presentation effects or a similarly named worker.
export function workshopCalls(activity) {
  const calls = new Map();
  for (const snapshot of activity.values()) {
    for (const event of snapshot.events.values()) {
      const key = actorRunKey(event);
      calls.set(key, (calls.get(key) ?? 0) + 1);
    }
  }
  return calls;
}

export function workshopContribution(unit, snapshot, calls) {
  if (!unit.live || unit.preview) return '';
  const seen = calls.get(actorRunKey(unit));
  const partial = snapshot?.state === 'partial';
  const count = seen ?? (snapshot && !partial ? 0 : null);
  const tokens = unit.reportedTokens;
  return [
    count === null ? 'Calls unavailable' : count.toLocaleString() + ' calls seen',
    Number.isSafeInteger(tokens) && tokens >= 0 ? tokens.toLocaleString() + ' reported tokens' : 'Tokens unavailable',
    partial ? 'Partial' : '',
  ].filter(Boolean).join(' · ');
}
