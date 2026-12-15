import { subscriptions as defaultSubscriptions, eventSourceConnect } from './util/subscriptions.js';

/** Process-local invalidations are hints. Only readCurrent supplies content. */
export function openSharedTextStream({publicationID, isCurrent, readCurrent, onSnapshot, onStatus, eventSourceFactory, subscriptions = defaultSubscriptions}) {
  if (typeof publicationID !== 'string' || !publicationID || publicationID.length > 128 ||
      typeof isCurrent !== 'function' || typeof readCurrent !== 'function' || typeof onSnapshot !== 'function')
    throw new TypeError('Shared text stream unavailable');
  const notify = typeof onStatus === 'function' ? onStatus : () => {};
  let closed = false, serial = 0, running = false, pending = false, subscription = null;
  const close = () => { if (closed) return; closed = true; serial++; pending = false; subscription?.close(); };
  const current = () => {
    if (closed) return false;
    try { if (isCurrent() === true) return true; } catch (_) {}
    close(); return false;
  };
  const refresh = () => {
    if (!current()) return;
    serial++; pending = true;
    if (running) return;
    running = true;
    void (async () => {
      try {
        while (pending && current()) {
          pending = false;
          const original = serial;
          try {
            const value = await readCurrent();
            if (current() && serial === original) { onSnapshot(value); notify('current'); }
          } catch (_) { if (current() && serial === original) notify('unavailable'); }
        }
      } finally { running = false; }
    })();
  };
  // One connection per publication, however many windows show it. Not
  // displayOnly: a hidden editor must still learn that its text went stale.
  // After a disconnect the reconnect is the subscription layer's bounded
  // backoff, and every reopen re-reads the current text.
  const url = '/api/files-v1/shared-text/events?publication_id=' + encodeURIComponent(publicationID);
  subscription = subscriptions.stream({
    key: 'shared-text:' + publicationID,
    connect: eventSourceConnect(url, {events:['invalidate','gap'], ...(eventSourceFactory ? {factory:eventSourceFactory} : {})}),
    onStatus: (status) => {
      if (!current()) return;
      if (status === 'open') { notify('refreshing'); refresh(); }
      else if (status === 'disconnected') { serial++; pending=false; notify('disconnected'); }
    },
    onEvent: ({type, data}) => {
      if (!current()) return;
      try { const value=JSON.parse(data); if (value?.version !== 1 || value.kind !== type) throw Error(); }
      catch (_) { notify('stale'); refresh(); return; }
      notify('stale'); refresh();
    },
  });
  if (closed) subscription.close();
  return Object.freeze({close});
}
