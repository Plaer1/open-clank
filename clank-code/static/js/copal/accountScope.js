import { resolveAppletLocation } from '../appletRoutes.js';
import { configureCopalStorage, copalStorageKey } from './storage.js';
import { createSpellingService } from './spelling.js';

export function isCopalAuthorityFailure(error) {
  return error?.status === 401 || error?.status === 403 || error?.detail?.outcome === 'stale_session';
}

export function createCopalAccountScope({
  state, api, suspendCopalScope, bindSidebar, navigationTicket, handleContextObjectCommand,
  loadTreeHouseState, connectEvents, openResolvedRoute,
}) {
  let copalInitialization = null;
  let expectedCopalAccount = null;

  function retireCopalScope() {
    state.contextEpoch += 1;
    copalInitialization = null;
    suspendCopalScope();
    bindSidebar();
  }

  function handleCopalAccountChange(event) {
    const account = event.detail?.accountId || null;
    if (account && account === state.accountId) return;
    const previous = expectedCopalAccount;
    expectedCopalAccount = account;
    if (!state.storageNamespace && previous === null) return;
    retireCopalScope();
    if (account) void init(state.api || window.location.origin);
  }

  function listen() {
    document.addEventListener('openclank:auth-context-changed', handleCopalAccountChange);
    window.addEventListener('openclank:auth-context-changed', handleCopalAccountChange);
    window.addEventListener('online', () => {
      if (!state.storageNamespace && state.api) void init(state.api);
    });
  }

  function init(apiBase = window.location.origin) {
    if (copalInitialization) return copalInitialization;
    if (state.storageNamespace && state.api === apiBase) return Promise.resolve();
    const pending = initializeCopal(apiBase).finally(() => {
      if (copalInitialization === pending) copalInitialization = null;
    });
    copalInitialization = pending;
    return pending;
  }

  async function initializeCopal(apiBase) {
    suspendCopalScope();
    const epoch = ++state.contextEpoch;
    bindSidebar();
    const initialNavigationTicket=navigationTicket();
    // Context-menu object actions resolve against the same production command
    // owners as visible buttons and keyboard actions. The menu captures a
    // target before focus moves, then calls this owner directly.
    window.__openClankCopalContextCommand = handleContextObjectCommand;
    state.api = apiBase;
    let status = null;
    for (let attempt = 0; attempt < 3 && !status; attempt += 1) {
      try {
        status = await api('/status');
      } catch (error) {
        if (epoch !== state.contextEpoch) return;
        const retryable = !error.status || error.status >= 500;
        if (!retryable || attempt === 2) {
          console.error('[copal] could not load the authenticated storage scope', error);
          if (initialNavigationTicket === navigationTicket() && resolveAppletLocation(location.pathname, location.search)?.target === 'editor') {
            window.uiModule?.showError?.('Could not open this applet. Open it again to retry.');
          }
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
        if (epoch !== state.contextEpoch) return;
      }
    }
    if (epoch !== state.contextEpoch || (expectedCopalAccount && status?.account_id !== expectedCopalAccount)) return;
    if (typeof status?.storage_namespace !== 'string' || !status.storage_namespace.trim()) return;
    configureCopalStorage(status.storage_namespace);
    state.storageNamespace = status.storage_namespace;
    state.accountId = status.account_id || null;
    state.workspace = localStorage.getItem(copalStorageKey('openclank-copal-workspace')) || 'default';
    // Standalone Copal surfaces (Files, deep links, future providers) can
    // follow the active logical workspace without reading Copal's private
    // storage namespace or treating it as host filesystem authority.
    window.__openClankCopalContext = () => ({
      workspace: state.workspace || 'default',
      storageNamespace: state.storageNamespace || null,
    });
    if (typeof Worker !== 'undefined') {
      const spellingScope = { accountId:state.accountId, workspace:state.workspace, storageNamespace:state.storageNamespace };
      const locale = navigator.language;
      const requestedLocale = String(locale || 'en-US').trim().toLowerCase() || 'en-us';
      const spellingLocale = requestedLocale === 'en' || requestedLocale === 'en-gb' ? requestedLocale : 'en-us';
      const expectedScopeKey = `openclank-copal-personal-words-v2:${encodeURIComponent(String(spellingScope.accountId || spellingScope.storageNamespace || 'anonymous'))}:${encodeURIComponent(String(spellingScope.workspace || 'default'))}:${encodeURIComponent(spellingLocale)}`;
      if (window.openClankSpelling && window.openClankSpelling.scopeKey?.() !== expectedScopeKey) window.openClankSpelling.destroy();
      if (!window.openClankSpelling) createSpellingService(undefined, { scope:spellingScope, locale });
    }
    loadTreeHouseState();
    connectEvents();
    // A launcher queued during scoped initialization owns the next open.
    if (initialNavigationTicket === navigationTicket()) {
      void openResolvedRoute(resolveAppletLocation(location.pathname, location.search));
    }
  }

  return { init, retire:retireCopalScope, listen };
}
