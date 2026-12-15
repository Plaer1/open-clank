import { sameSaveScope } from './documentSave.js';

export function createDocumentSources({ api, binders, currentScope, onAuthorityFailure }) {
  const pending = new Map();

  function load(scope, source, path, read) {
    if (!sameSaveScope(scope, currentScope())) return Promise.reject(staleScope());
    const key = JSON.stringify([scope.accountId, scope.workspace, scope.storageNamespace, scope.epoch, source, path]);
    if (pending.has(key)) return pending.get(key).promise;
    const controller = new AbortController();
    const request = { controller, source };
    pending.set(key, request);
    const current = () => !controller.signal.aborted && sameSaveScope(scope, currentScope());
    const options = { signal:controller.signal };
    request.promise = Promise.resolve().then(() => {
      if (!current()) throw staleScope();
      return read ? read(options) : api(path, options, scope.workspace);
    }).then(value => {
      if (!current()) throw staleScope();
      return value;
    }, error => {
      if (!current()) throw staleScope();
      if (error?.status === 401 || error?.detail?.outcome === 'stale_session' || error?.status === 403 && source !== 'binders') {
        onAuthorityFailure?.(error);
      }
      throw error;
    }).finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
    return request.promise;
  }

  function staleScope() {
    return Object.assign(new Error('The document source changed.'), { code:'stale_scope' });
  }

  function invalidate(source = null) {
    for (const [key, request] of pending) {
      if (source && source !== request.source) continue;
      pending.delete(key);
      request.controller.abort();
    }
  }

  return {
    refresh(scope, callbacks, { includeDocuments = true } = {}) {
      const settle = (source, promise) => promise.then(
        value => callbacks[source]?.({ status:'fulfilled', value }),
        reason => callbacks[source]?.({ status:'rejected', reason }),
      );
      return {
        documents:includeDocuments ? settle('documents', load(scope, 'index', '/documents?hidden=include')) : null,
        planning:settle('planning', load(scope, 'planning', '/planning')),
        binders:settle('binders', load(scope, 'binders', null, binders)),
      };
    },
    binders:scope => load(scope, 'binders', null, binders),
    async body(scope, id, head = null) {
      const revision = head ? `?expected_head=${encodeURIComponent(head)}` : '';
      const document = await load(scope, 'body', `/documents/${encodeURIComponent(id)}${revision}`);
      if (document?.id !== id || !document.head || head && document.head !== head) {
        throw new Error('The captured document revision changed. Refresh and try again.');
      }
      return document;
    },
    async selected(scope, ids) {
      const body = JSON.stringify({ ids });
      const path = '/documents/read-selected';
      const selected = await load(scope, 'body', `${path}:${body}`, ({ signal }) =>
        api(path, { signal, method:'POST', readOnly:true, body }, scope.workspace));
      const docs = selected?.docs;
      const missing = selected?.missing;
      const observed = Array.isArray(docs) && Array.isArray(missing) && [
        ...docs.map(doc => doc?.head ? doc.id : null), ...missing,
      ];
      if (!observed || observed.length !== ids.length || new Set(observed).size !== ids.length || !ids.every(id => observed.includes(id))) {
        throw new Error('Saved Editor tabs could not be verified. Reopen Journal to retry.');
      }
      return docs;
    },
    journalPage(scope, binder, { cursor, snapshot, hidden, sort }) {
      const { descriptor } = binder;
      if (binder.accountId !== scope.accountId || binder.workspace !== scope.workspace || descriptor.source.workspaceId !== scope.workspace) {
        return Promise.reject(staleScope());
      }
      const params = new URLSearchParams({
        projection:'metadata', catalog:'journal', directory:descriptor.source.root.join('/'), corpus:descriptor.source.corpus,
        hidden:hidden ? 'include' : 'exclude', sort:sort === 'modified' ? 'modified' : 'name',
      });
      if (cursor) { params.set('cursor', cursor); params.set('snapshot', snapshot); }
      return load(scope, 'journal', `/documents?${params}`);
    },
    invalidate,
    invalidateJournal:() => invalidate('journal'),
  };
}
