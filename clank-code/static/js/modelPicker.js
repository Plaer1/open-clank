import { uiIcon } from './uiIcons.js';
// Model Picker — chatbox model selector dropdown
// Extracted from sessions.js

import { modelDisplayName, providerLogo } from './providers.js';
import uiModule from './ui.js';
import settingsModule from './settings.js';
import { sortModelObjects } from './modelSort.js';
import {
  providerDisplayName,
  sharedProviderLabel,
  sharedSecondaryLabel,
} from './modelLabels.js';
// Shared secondary attribution remains available to callers as `Shared by ${sharedBy}`.
import {
  catalogHasModelChoice,
  catalogEntries,
  modelChoiceKey,
  modelStateKey,
  resolveStoredModelChoices,
} from './modelCatalog.js';

const API_BASE = window.location.origin;

// ── Recent + Favorites persistence ──
// Recent is auto-tracked (last 5 picks, most-recent-first) and lives in its
// own key. Favorites is the SAME key the sidebar Models section uses, so a
// favorite toggled here shows up there and vice-versa.
const RECENT_KEY = 'openclank-model-recent';
const FAVORITES_KEY = 'openclank-model-favorites';
const RECENT_MAX = 5;
// Catalogs at or below this size are small enough that hiding everything
// behind search would be a regression — keep listing them in browse mode.
const BROWSE_ALL_LIMIT = 12;
const PRESET_LABELS = Object.freeze({
  standard: 'Standard',
  fast: 'Fast preset',
  pro: 'Pro preset',
});
const PRESET_ORDER = Object.freeze({ standard: 0, fast: 1, pro: 2 });
const THINKING_LABELS = Object.freeze({
  default: 'Default',
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Maximum',
  ultra: 'Ultra',
});
const THINKING_ORDER = Object.freeze({
  default: 0, none: 1, minimal: 2, low: 3, medium: 4,
  high: 5, xhigh: 6, max: 7, ultra: 8,
});

function _loadList(key) {
  try {
    const a = JSON.parse(localStorage.getItem(modelStateKey(key)) || '[]');
    return Array.isArray(a) ? a : [];
  } catch { return []; }
}
function _saveList(key, list) {
  try { localStorage.setItem(modelStateKey(key), JSON.stringify(list)); } catch { /* quota / private mode */ }
}
function _loadRecent() { return _loadList(RECENT_KEY); }
function _pushRecent(model) {
  if (!model?.mid) return;
  const key = modelChoiceKey(model);
  const next = _loadRecent().filter(x => x !== key && x !== model.mid);
  next.unshift(key);
  _saveList(RECENT_KEY, next.slice(0, RECENT_MAX));
}
function _loadFavorites() { return _loadList(FAVORITES_KEY); }
function _toggleFavorite(model) {
  const key = modelChoiceKey(model);
  const favs = _loadFavorites();
  const i = favs.indexOf(key);
  const legacy = favs.indexOf(model.mid);
  if (i >= 0) favs.splice(i, 1);
  else {
    if (legacy >= 0) favs.splice(legacy, 1);
    favs.push(key);
  }
  _saveList(FAVORITES_KEY, favs);
  // Keep the sidebar Models section (same key) in sync if it's mounted.
  try {
    if (window.modelsModule && typeof window.modelsModule.refreshModels === 'function') {
      window.modelsModule.refreshModels();
    }
  } catch { /* sidebar not present */ }
  return i < 0; // true when now favorited
}

function _pickerModelKey(m) {
  if (!m) return '';
  return `${m.endpointId || m.url || m.epName || 'model'}::${m.mid || ''}`;
}

function _modelFamilyKey(m) {
  const baseModelId = m?.baseModelId || m?.mid || '';
  return `${m?.endpointId || m?.url || 'model'}::${baseModelId}`;
}

function _groupModelChoices(models) {
  const groups = new Map();
  (models || []).forEach(model => {
    const key = _modelFamilyKey(model);
    let group = groups.get(key);
    if (!group) {
      group = { key, baseModelId: model.baseModelId || model.mid, choices: [] };
      groups.set(key, group);
    }
    group.choices.push(model);
  });
  return [...groups.values()].map(group => {
    const base = group.choices.find(choice => (
      choice.mid === group.baseModelId && !choice.preset && !choice.variant
    )) || group.choices.find(choice => !choice.preset && !choice.variant)
      || group.choices[0];
    return { ...base, ...group, display: base.display, choices: group.choices };
  });
}

function _uniqueChoice(choices) {
  const unique = new Map();
  for (const choice of choices) {
    const key = JSON.stringify([modelChoiceKey(choice), choice.providerModelId || null, choice.optionRouteId || null]);
    unique.set(key, choice);
  }
  return unique.size === 1 ? unique.values().next().value : null;
}

function _presetKey(choice) {
  return String(choice?.preset || 'standard').toLowerCase();
}

function _variantKey(choice) {
  return String(choice?.variant || 'default').toLowerCase();
}

function _presetLabel(value) {
  const key = String(value || 'standard').toLowerCase();
  return PRESET_LABELS[key] || key.replace(/[-_]+/g, ' ').replace(/^./, letter => letter.toUpperCase());
}

function _thinkingLabel(value) {
  const key = String(value || 'default').toLowerCase();
  return THINKING_LABELS[key] || key.replace(/[-_]+/g, ' ').replace(/^./, letter => letter.toUpperCase());
}

// ── Shared keyboard nav for model pickers ──
function _handlePickerKeydown(e, listEl, itemSelector, closeFn) {
  if (e.key === 'Escape') { closeFn(); return; }
  if (e.key === 'Enter') {
    e.preventDefault();
    const active = listEl.querySelector(itemSelector + '.kb-active') || listEl.querySelector(itemSelector);
    if (active) active.click();
    return;
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const items = [...listEl.querySelectorAll(itemSelector)].filter(el => (
      el.style.display !== 'none' && !el.hidden && !el.closest('[hidden]')
    ));
    if (!items.length) return;
    const cur = items.findIndex(el => el.classList.contains('kb-active'));
    items.forEach(el => el.classList.remove('kb-active'));
    let next;
    if (e.key === 'ArrowDown') next = cur < items.length - 1 ? cur + 1 : 0;
    else next = cur > 0 ? cur - 1 : items.length - 1;
    items[next].classList.add('kb-active');
    items[next].scrollIntoView({ block: 'nearest' });
  }
}

// Dependencies injected via initModelPicker()
let _deps = null;
let _defaultChatPickInFlight = false;
let _defaultChatRefreshQueued = false;
let _defaultPendingSeq = 0;

export function selectedCatalogEntry(modelId, url, endpointId) {
  const items = window.modelsModule?.getCachedItems?.() || [];
  if (!catalogHasModelChoice(items, modelId, endpointId, url)) return null;
  let selected = null;
  for (const item of items) {
    if (!catalogHasModelChoice([item], modelId, endpointId, url)) continue;
    const entry = catalogEntries(item).find(entry => entry.mid === modelId);
    // An automatic endpoint may match several authorized routes. Keep its
    // display name, but never attach one route's options to another.
    if (selected && selected.optionRouteId !== entry.optionRouteId) {
      return { ...selected, optionRouteId: null };
    }
    selected = entry;
  }
  return selected;
}

async function _ensureDefaultPendingChat(force = false) {
  if (!_deps) return;
  if (_defaultChatPickInFlight) {
    if (force) _defaultChatRefreshQueued = true;
    return;
  }
  if (_deps.getCurrentSessionId && _deps.getCurrentSessionId()) return;
  let pending = _deps.getPendingChat && _deps.getPendingChat();
  if (pending && pending.modelId) return;
  const capturedPending = pending;
  const navToken = _deps.getSessionNavigationToken?.();
  const owner = window.__openClankAuthenticatedUser;
  const account = document.body?.dataset?.accountId;
  _defaultChatPickInFlight = true;
  const seq = ++_defaultPendingSeq;
  try {
    let dc = null, fetched = false;
    try {
      const response = await fetch(`${API_BASE}/api/default-chat`, { credentials: 'same-origin' });
      if (response.ok) { dc = await response.json(); fetched = true; }
    } catch (_) {}
    // Cache/default fetches yield. Never let their stale snapshot replace a
    // model the user picked while they were in flight.
    if (seq !== _defaultPendingSeq || window.__openClankAuthenticatedUser !== owner || document.body?.dataset?.accountId !== account
        || (navToken !== undefined && _deps.getSessionNavigationToken?.() !== navToken)) return;
    if (_deps.getCurrentSessionId && _deps.getCurrentSessionId()) return;
    pending = _deps.getPendingChat && _deps.getPendingChat();
    if (pending !== capturedPending || (pending && pending.modelId)) return;
    if (fetched && dc && dc.endpoint_url && dc.model) {
      try { window.__odysseusDefaultChat = dc; localStorage.setItem('openclank-default-chat-cache', JSON.stringify(dc)); } catch (_) {}
    }
    if (dc && dc.endpoint_url && dc.model) {
      const latest = _deps.getPendingChat && _deps.getPendingChat();
      const pendingUrl = String((pending && pending.url) || '').replace(/\/+$/, '');
      const defaultUrl = String(dc.endpoint_url || '').replace(/\/+$/, '');
      _deps.setPendingChat({
        ...(pending || {}),
        url: dc.endpoint_url,
        modelId: dc.model,
        endpointId: dc.endpoint_id || '',
        source: 'default',
      });
      if (!latest || latest.modelId !== dc.model || pendingUrl !== defaultUrl || latest.source !== 'default') {
        updateModelPicker();
      }
      return;
    }

  } finally {
    _defaultChatPickInFlight = false;
    if (_defaultChatRefreshQueued) {
      _defaultChatRefreshQueued = false;
      _ensureDefaultPendingChat();
    }
  }
}

/**
 * Initialize the model picker dropdown.
 * @param {Object} deps
 * @param {function} deps.getCurrentSessionId - returns current session ID
 * @param {function} deps.getSessions - returns sessions array
 * @param {function} deps.getPendingChat - returns _pendingChat object
 * @param {function} deps.setPendingChat - sets _pendingChat object
 * @param {function} deps.createDirectChat - creates a new direct chat session
 */
export function initModelPicker(deps) {
  _deps = deps;
  _initModelPickerDropdown();
}

function _initModelPickerDropdown() {
  const wrap = document.getElementById('model-picker-wrap');
  const btn = document.getElementById('model-picker-btn');
  const menu = document.getElementById('model-picker-menu');
  const search = document.getElementById('model-picker-search');
  const listEl = document.getElementById('model-picker-list');
  const searchRow = menu ? menu.querySelector('.model-picker-search-row') : null;
  const refreshBtn = document.getElementById('model-picker-refresh-btn');
  if (!wrap || !btn || !menu || !search || !listEl) return;
  if (wrap.dataset.modelPickerBound === '1') return;
  wrap.dataset.modelPickerBound = '1';

  function _close() {
    if (menu.classList.contains('hidden')) return;
    document.getElementById('chat-thinking-toggle')?.setAttribute('aria-expanded', 'false');
    const effortChoices = document.getElementById('chat-thinking-choices');
    if (effortChoices) effortChoices.hidden = true;
    // Restore scroll button
    const _scrollBtn = document.getElementById('scroll-bottom-btn');
    if (_scrollBtn) _scrollBtn.style.display = '';
    menu.classList.add('closing');
    menu.addEventListener('animationend', function _onDone() {
      menu.removeEventListener('animationend', _onDone);
      menu.classList.remove('closing');
      menu.classList.add('hidden');
      search.value = '';
    }, { once: true });
    // Fallback if animationend doesn't fire
    setTimeout(() => {
      if (!menu.classList.contains('hidden')) {
        menu.classList.remove('closing');
        menu.classList.add('hidden');
        search.value = '';
      }
    }, 200);
  }

  function _openPickerShortcut(kind) {
    _close();
    try {
      if (kind === 'cookbook') {
        if (window.cookbookModule && typeof window.cookbookModule.open === 'function') {
          window.cookbookModule.open();
        } else {
          const btn = document.getElementById('tool-cookbook-btn') || document.getElementById('rail-cookbook');
          if (btn) btn.click();
          else location.hash = '#cookbook';
        }
      } else if (kind === 'settings') {
        if (settingsModule && typeof settingsModule.open === 'function') settingsModule.open();
      } else if (window.adminModule && typeof window.adminModule.open === 'function') {
        window.adminModule.open('services');
      } else if (settingsModule && typeof settingsModule.open === 'function') {
        settingsModule.open('services');
      }
    } catch (_) {}
  }

  let _pickerLoading = false;
  let _pickerLoadSeq = 0;

  function _getAllModels() {
    const items = (window.modelsModule && window.modelsModule.getCachedItems) ? window.modelsModule.getCachedItems() : [];
    const result = [];
    const seen = new Set();
    items.forEach(item => {
      // Previously: offline endpoints were skipped entirely, so a server
      // that briefly went down disappeared from the picker — confusing
      // when the user can still see it (offline-tagged) in Settings.
      // Now: include offline-endpoint models too but flag them
      // `stale: true` so the row renderer dims them + shows the offline
      // pill. The user can still click and try anyway (matches the
      // existing "local server appears offline" path on line 301).
      const epOffline = !!item.offline;
      const entries = catalogEntries(item);
      entries.forEach(entry => {
        const mid = entry.mid;
        const choiceKey = modelChoiceKey(mid, item.endpoint_id, item.url);
        // Deduplicate by model ID — prefer ONLINE endpoint entries over
        // offline duplicates so the user gets a working endpoint first
        // when the same model is exposed by both.
        const exactKey = JSON.stringify([choiceKey, entry.providerModelId || null, entry.optionRouteId || null]);
        if (seen.has(exactKey)) return;
        seen.add(exactKey);
        // Catalog-boundary rows (entry.family set) carry their own public
        // identity: the transport/endpoint behind them is invisible to users.
        const shared = item.shared === true;
        const boundary = !!entry.family || !!entry.providerDisplayName || !!item.provider_display_name;
        const providerName = providerDisplayName(
          entry.providerDisplayName || item.provider_display_name || entry.family,
        );
        const sharedBy = shared ? String(item.shared_by || '').trim() : '';
        const sharedLabel = shared
          ? sharedSecondaryLabel({ label: item.share_label, owner: sharedBy })
          : '';
        result.push({
          key: choiceKey,
          mid,
          display: modelDisplayName(mid, entry.displayName),
          baseModelId: entry.baseModelId || null,
          preset: entry.preset || null,
          variant: entry.variant || null,
          family: boundary ? providerName : null,
          providerFamilyId: entry.providerFamilyId || item.provider_family_id || null,
          providerName,
          shared,
          sharedBy,
          shareLabel: item.share_label || null,
          extra: !!entry.extra,
          url: item.url,
          endpointId: item.endpoint_id,
          category: item.category || '',
          capabilities: entry.capabilities || {},
          providerModelId: entry.providerModelId || null,
          optionRouteId: entry.optionRouteId || null,
          catalogRevision: entry.catalogRevision ?? null,
          epName: sharedLabel || (boundary ? '' : (item.endpoint_name || '')),
          providerText: boundary ? [shared ? sharedProviderLabel(providerName) : providerName, sharedLabel].filter(Boolean).join(' ') : [
            item.endpoint_name || '',
            sharedLabel,
            item.category || '',
            item.host || '',
            item.url || '',
          ].filter(Boolean).join(' '),
          stale: entry.stale || epOffline,
          staleReason: entry.stale
            ? 'catalog entry is stale'
            : (epOffline ? (item.ping_error || 'provider route offline') : ''),
          offline: epOffline,
        });
      });
    });
    return sortModelObjects(result);
  }

  function _hasModelCache() {
    try {
      return !!(window.modelsModule && window.modelsModule.getCachedItems && (window.modelsModule.getCachedItems() || []).length);
    } catch (_) {
      return false;
    }
  }

  function _renderLoading(text = 'Loading models…') {
    listEl.innerHTML = '';
    listEl.classList.remove('is-empty');
    listEl.classList.add('is-loading');
    menu.classList.remove('no-models');
    if (search) search.placeholder = text;
    let row = null;
    try {
      row = spinnerModule.createLoadingRow(text, 15);
    } catch (_) {
      row = document.createElement('div');
      row.className = 'model-switch-empty';
      row.textContent = text;
    }
    row.classList.add('model-picker-loading-row');
    listEl.appendChild(row);
  }

  async function _refreshPickerModels({ force = false, showLoading = false, discover = false } = {}) {
    if (!window.modelsModule || typeof window.modelsModule.refreshModels !== 'function') return;
    const seq = ++_pickerLoadSeq;
    _pickerLoading = true;
    if (showLoading) _renderLoading(force ? 'Refreshing models…' : 'Loading models…');
    try {
      await window.modelsModule.refreshModels(force, { discover });
    } finally {
      if (seq === _pickerLoadSeq) {
        _pickerLoading = false;
        listEl.classList.remove('is-loading');
      }
    }
  }

  // ── Provider display names and grouping ──
  const _PROVIDER_NAMES = {
    '01-ai': 'Yi', 'abacusai': 'Abacus AI', 'adept': 'Adept',
    'ai21': 'AI21 Labs', 'ai21labs': 'AI21 Labs', 'aion-labs': 'Aion Labs',
    'aisingapore': 'AI Singapore', 'allenai': 'Allen AI', 'amazon': 'Amazon',
    'anthracite-org': 'Anthracite', 'anthropic': 'Anthropic', 'arcee-ai': 'Arcee AI',
    'baai': 'BAAI', 'baidu': 'Baidu', 'bigcode': 'BigCode',
    'black-forest-labs': 'Black Forest Labs', 'bytedance': 'ByteDance',
    'bytedance-seed': 'ByteDance', 'cognitivecomputations': 'Cognitive Computations',
    'cohere': 'Cohere', 'databricks': 'Databricks', 'deepcogito': 'DeepCogito',
    'deepseek': 'DeepSeek', 'deepseek-ai': 'DeepSeek', 'essentialai': 'Essential AI',
    'google': 'Google', 'gryphe': 'Gryphe', 'ibm': 'IBM',
    'ibm-granite': 'IBM Granite', 'inception': 'Inception',
    'inclusionai': 'Inclusion AI', 'inflection': 'Inflection',
    'kwaipilot': 'KwaiPilot', 'liquid': 'Liquid AI', 'mancer': 'Mancer',
    'meta': 'Llama', 'meta-llama': 'Llama', 'microsoft': 'Microsoft',
    'minimax': 'MiniMax', 'minimaxai': 'MiniMax', 'mistralai': 'Mistral',
    'moonshotai': 'Moonshot', 'morph': 'Morph', 'nex-agi': 'Nex AGI',
    'nousresearch': 'Nous Research', 'nv-mistralai': 'NVIDIA x Mistral',
    'nvidia': 'NVIDIA', 'openai': 'OpenAI', 'openrouter': 'OpenRouter',
    'perceptron': 'Perceptron', 'perplexity': 'Perplexity', 'poolside': 'Poolside',
    'prime-intellect': 'Prime Intellect', 'qwen': 'Qwen', 'rekaai': 'Reka',
    'relace': 'Relace', 'sao10k': 'Sao10k', 'sarvamai': 'Sarvam AI',
    'snowflake': 'Snowflake', 'stepfun': 'StepFun', 'stepfun-ai': 'StepFun',
    'stockmark': 'Stockmark', 'switchpoint': 'SwitchPoint', 'tencent': 'Tencent',
    'thedrummer': 'TheDrummer', 'undi95': 'Undi95', 'upstage': 'Upstage',
    'writer': 'Writer', 'x-ai': 'xAI', 'xiaomi': 'Xiaomi',
    'z-ai': 'Zhipu', 'zyphra': 'Zyphra',
    '~anthropic': 'Anthropic', '~google': 'Google',
    '~moonshotai': 'Moonshot', '~openai': 'OpenAI',
  };
  const _PROVIDER_ALIAS = {
    'meta-llama': 'meta', 'deepseek': 'deepseek-ai', 'minimaxai': 'minimax',
    'stepfun-ai': 'stepfun', 'ai21labs': 'ai21', 'ibm-granite': 'ibm',
    'bytedance-seed': 'bytedance', '~anthropic': 'anthropic',
    '~google': 'google', '~moonshotai': 'moonshotai', '~openai': 'openai',
  };
  function _providerDisplayName(slug) {
    return _PROVIDER_NAMES[slug] || slug.charAt(0).toUpperCase() + slug.slice(1).replace(/-/g, ' ');
  }
  function _providerGroupKey(m) {
    if (m.family) return `~endpoint:${_groupLabel(m)}`;
    if (m && m.category && m.category !== 'local' && m.epName) {
      return `~endpoint:${m.epName}`;
    }
    return _providerSlug((m && m.mid) || '');
  }
  function _providerGroupName(key) {
    if (String(key || '').startsWith('~endpoint:')) return String(key).slice('~endpoint:'.length);
    return _providerDisplayName(key);
  }
  function _providerSlug(mid) {
    const slash = mid.indexOf('/');
    let slug = slash > 0 ? mid.substring(0, slash) : 'other';
    return _PROVIDER_ALIAS[slug] || slug;
  }
  // Group label: catalog-boundary rows carry a display-ready `family` from
  // the backend; prefixed ids ("provider/model") use the provider name; bare
  // ids (direct endpoints, local servers) group under their endpoint's name
  // instead of all piling into "Other".
  function _groupLabel(m) {
    if (m.shared) return sharedProviderLabel(m.providerName);
    if (m.family) return m.family;
    if (m.mid.indexOf('/') > 0) return _providerDisplayName(_providerSlug(m.mid));
    return m.epName || 'Other';
  }
  const _collapsedProviders = new Set(_loadList('openclank-model-collapsed'));
  let _justExpandedProvider = null;

  document.addEventListener('openclank:auth-user-ready', () => {
    _collapsedProviders.clear();
    _loadList('openclank-model-collapsed').forEach(provider => _collapsedProviders.add(provider));
    if (!menu.classList.contains('hidden')) _populate(search.value);
  });
  document.addEventListener('openclank:model-catalog-updated', () => {
    updateModelPicker();
    if (!menu.classList.contains('hidden')) _populate(search.value || '');
  });
  window.addEventListener('openclank:default-chat-changed', () => {
    if (!_deps || (_deps.getCurrentSessionId && _deps.getCurrentSessionId())) return;
    const pending = _deps.getPendingChat && _deps.getPendingChat();
    if (pending && pending.modelId && pending.source === 'manual') return;
    _defaultPendingSeq++;
    _deps.setPendingChat(null);
    _ensureDefaultPendingChat(true);
    updateModelPicker();
  });

  function _populate(filter) {
    listEl.innerHTML = '';
    listEl.classList.remove('is-loading');
    const allChoices = _getAllModels();
    const all = _groupModelChoices(allChoices);
    const q = (filter || '').trim().toLowerCase();
    const hasAnyModel = all.length > 0;
    listEl.classList.toggle('is-empty', !hasAnyModel);
    menu.classList.toggle('no-models', !hasAnyModel);
    if (search) {
      search.placeholder = hasAnyModel ? 'Search models…' : 'No models connected';
    }
    if (searchRow) {
      searchRow.classList.toggle('searching', !!q);
    }

    if (!hasAnyModel) return; // collapsed empty list — nothing to render

    // Unique lookup so Recent/Favorites (stored as bare model IDs) can be
    // resolved back to full model objects; drops anything no longer offered.
    const byId = new Map();
    allChoices.forEach(m => {
      byId.set(modelChoiceKey(m), m);
      if (!byId.has(m.mid)) byId.set(m.mid, m);
    });

    const groupByChoice = new Map();
    all.forEach(group => group.choices.forEach(choice => {
      groupByChoice.set(modelChoiceKey(choice), group);
    }));
    const favs = resolveStoredModelChoices(_loadFavorites(), allChoices);
    const recent = resolveStoredModelChoices(_loadRecent(), allChoices);
    _saveList(FAVORITES_KEY, favs);
    _saveList(RECENT_KEY, recent);

    function _addSection(label) {
      const el = document.createElement('div');
      el.className = 'mp-section-label';
      el.textContent = label;
      listEl.appendChild(el);
    }
    function _addEmpty(text) {
      const empty = document.createElement('div');
      empty.className = 'model-switch-empty';
      empty.textContent = text;
      listEl.appendChild(empty);
    }
    function _activeChoice(group) {
      let modelId = '';
      let endpointId = '';
      try {
        const currentSessionId = _deps.getCurrentSessionId();
        const session = _deps.getSessions().find(item => item.id === currentSessionId);
        const pending = _deps.getPendingChat();
        modelId = session?.model || pending?.modelId || '';
        endpointId = session?.endpoint_id || pending?.endpointId || '';
      } catch (_) {}
      return _uniqueChoice(group.choices.filter(choice => {
        if (choice.mid !== modelId) return false;
        if (endpointId === 'mimo:auto') return String(choice.endpointId || '').startsWith('mimo:');
        return !endpointId || String(choice.endpointId || '') === String(endpointId);
      }));
    }

    function _addRow(m, preferredChoice = null) {
      const family = document.createElement('div');
      family.className = 'mp-model-family';
      family.dataset.modelFamily = m.baseModelId || m.mid;
      const row = document.createElement('div');
      row.className = 'model-switch-item';
      if (m.stale) {
        row.classList.add('model-switch-stale');
        row.style.opacity = '0.45';
        row.title = `Local server appears offline: ${m.staleReason}. Click to try anyway, or relaunch in Cookbook.`;
      }
      const _mlogo = providerLogo(m.mid, m.providerFamilyId);
      if (_mlogo) {
        const logoSpan = document.createElement('span');
        logoSpan.className = 'provider-logo';
        logoSpan.style.opacity = '0.6';
        logoSpan.innerHTML = _mlogo;
        row.appendChild(logoSpan);
      }
      const nameSpan = document.createElement('span');
      nameSpan.className = 'mp-model-name';
      const modelName = document.createElement('span');
      modelName.dataset.i18nSkip = '';
      modelName.textContent = m.display;
      nameSpan.appendChild(modelName);
      // Long model names are clipped with ellipsis — expose the full name on
      // hover so the suffix/variant tag is still discoverable (#1982).
      const modalities = m.capabilities?.modalities;
      const displayModalities = kind => Array.isArray(modalities?.[kind])
        ? modalities[kind].filter(value => typeof value === 'string' && /^[a-z_-]{1,24}$/i.test(value)).join(', ')
        : '';
      const input = displayModalities('input');
      const output = displayModalities('output');
      const effort = m.capabilities?.request_options?.find?.(option => option.id === 'reasoning_effort');
      const thinking = effort?.source === 'account-discovery' ? 'Thinking from account discovery'
        : effort ? 'Thinking from the engine catalog'
        : m.capabilities?.request_options_state === 'undeclared' ? 'Thinking values undeclared' : '';
      nameSpan.title = [m.display, m.providerName, input && `Input ${input}`,
        output && `Output ${output}`, thinking].filter(Boolean).join(' · ');
      row.appendChild(nameSpan);
      // Offline state is already conveyed by the row's reduced opacity —
      // a redundant "offline" pill on top of that just added clutter.
      // (Class kept on `row` so the opacity rule still applies; the text
      // badge is gone.)
      const epSpan = document.createElement('span');
      epSpan.className = 'model-switch-ep';
      // Don't show endpoint name if it matches the model name (local self-hosted)
      const _epDisplay = m.epName && !m.display.toLowerCase().includes(m.epName.toLowerCase().split('/').pop()) ? m.epName : '';
      epSpan.dataset.i18nSkip = '';
      epSpan.textContent = _epDisplay;
      row.appendChild(epSpan);

      const choices = m.choices?.length ? m.choices : [m];
      const baseChoice = _uniqueChoice(choices.filter(choice => (
        choice.mid === (m.baseModelId || m.mid) && !choice.preset && !choice.variant
      )));
      const initialChoice = (preferredChoice && choices.includes(preferredChoice) ? preferredChoice : null)
        || _activeChoice(m)
        || baseChoice;

      const presetGroups = new Map();
      choices.forEach(choice => {
        const preset = _presetKey(choice);
        if (!presetGroups.has(preset)) presetGroups.set(preset, []);
        presetGroups.get(preset).push(choice);
      });
      const hasOptions = choices.length > 1 || !baseChoice;
      if (hasOptions) {
        const optionsButton = document.createElement('button');
        optionsButton.type = 'button';
        optionsButton.className = 'mp-model-options-button';
        optionsButton.textContent = 'Options';
        optionsButton.setAttribute('aria-expanded', 'false');
        optionsButton.setAttribute('aria-label', `Choose mode and thinking for ${m.display}`);
        row.appendChild(optionsButton);

        const panel = document.createElement('div');
        panel.className = 'mp-model-options';
        panel.hidden = true;
        const controls = document.createElement('div');
        controls.className = 'mp-model-option-controls';

        const modeWrap = document.createElement('label');
        modeWrap.className = 'mp-model-option-field';
        modeWrap.appendChild(document.createTextNode('Mode'));
        const modeSelect = document.createElement('select');
        modeSelect.setAttribute('aria-label', `${m.display} mode`);
        [...presetGroups.keys()].sort((a, b) => (
          (PRESET_ORDER[a] ?? 99) - (PRESET_ORDER[b] ?? 99)
          || a.localeCompare(b)
        )).forEach(preset => {
          const option = document.createElement('option');
          option.value = preset;
          option.textContent = _presetLabel(preset);
          modeSelect.appendChild(option);
        });
        if (!initialChoice) { const placeholder=document.createElement('option'); placeholder.value=''; placeholder.textContent='Select mode'; placeholder.disabled=true; modeSelect.prepend(placeholder); }
        modeSelect.value = initialChoice ? _presetKey(initialChoice) : '';
        modeWrap.appendChild(modeSelect);
        modeWrap.hidden = presetGroups.size < 2 && !!initialChoice;

        const thinkingWrap = document.createElement('label');
        thinkingWrap.className = 'mp-model-option-field';
        thinkingWrap.appendChild(document.createTextNode('Thinking'));
        const thinkingSelect = document.createElement('select');
        thinkingSelect.setAttribute('aria-label', `${m.display} thinking`);
        thinkingWrap.appendChild(thinkingSelect);

        const useButton = document.createElement('button');
        useButton.type = 'button';
        useButton.className = 'mp-model-use-button';
        useButton.textContent = 'Use';

        const choicesForMode = () => presetGroups.get(modeSelect.value) || [];
        const renderThinking = (wanted = '') => {
          const modeChoices = [...choicesForMode()].sort((a, b) => {
            const left = _variantKey(a);
            const right = _variantKey(b);
            return (THINKING_ORDER[left] ?? 99) - (THINKING_ORDER[right] ?? 99)
              || left.localeCompare(right);
          });
          const prior = wanted || '';
          thinkingSelect.replaceChildren();
          const placeholder=document.createElement('option'); placeholder.value=''; placeholder.textContent='Select thinking'; placeholder.disabled=true; thinkingSelect.appendChild(placeholder);
          modeChoices.forEach(choice => {
            const option = document.createElement('option');
            option.value = _variantKey(choice);
            option.textContent = _thinkingLabel(option.value);
            thinkingSelect.appendChild(option);
          });
          thinkingSelect.value = modeChoices.some(choice => _variantKey(choice) === prior)
            ? prior
            : '';
          thinkingWrap.hidden = false;
        };
        renderThinking(initialChoice ? _variantKey(initialChoice) : '');
        modeSelect.addEventListener('change', event => {
          event.stopPropagation();
          renderThinking('');
        });
        thinkingSelect.addEventListener('change', event => event.stopPropagation());
        useButton.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          const selected = _uniqueChoice(choicesForMode().filter(choice => (
            _variantKey(choice) === thinkingSelect.value
          )));
          if (selected) _pick(selected);
        });
        optionsButton.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          panel.hidden = !panel.hidden;
          optionsButton.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
          if (!panel.hidden) (modeWrap.hidden ? thinkingSelect : modeSelect).focus();
        });
        panel.addEventListener('click', event => event.stopPropagation());
        controls.append(modeWrap, thinkingWrap, useButton);
        panel.appendChild(controls);
        family.append(row, panel);
      } else {
        family.appendChild(row);
      }

      // Inline favorite dot — toggles the logical model family, never picks it.
      const favDot = document.createElement('button');
      favDot.type = 'button';
      const familyChoiceKeys = choices.map(modelChoiceKey);
      let isFavorite = familyChoiceKeys.some(key => favs.includes(key));
      favDot.className = 'mp-fav-dot' + (isFavorite ? ' active' : '');
      favDot.textContent = '●';
      const _setFavState = (on) => {
        favDot.classList.toggle('active', on);
        favDot.title = on ? 'Remove from favorites' : 'Add to favorites';
        favDot.setAttribute('aria-label', on ? 'Remove from favorites' : 'Add to favorites');
        favDot.setAttribute('aria-pressed', on ? 'true' : 'false');
      };
      _setFavState(isFavorite);
      favDot.addEventListener('click', (e) => {
        e.stopPropagation();
        const nowFav = !isFavorite;
        familyChoiceKeys.forEach(key => {
          const index = favs.indexOf(key);
          if (index >= 0) favs.splice(index, 1);
        });
        if (nowFav && initialChoice) favs.push(modelChoiceKey(initialChoice));
        _saveList(FAVORITES_KEY, favs);
        isFavorite = nowFav;
        _setFavState(nowFav);
        favDot.classList.remove('pulse');
        void favDot.offsetWidth;
        favDot.classList.add('pulse');
        if (uiModule && uiModule.showToast) uiModule.showToast(nowFav ? 'Favorited' : 'Unfavorited');
        // In browse mode the Favorites section membership changed — rebuild
        // (cheap: Recent + Favorites). In search mode the row stays put, so
        // the in-place favorite update above is enough.
        if (!q) {
          const st = listEl.scrollTop;
          _populate('');
          listEl.scrollTop = st;
        }
      });
      row.appendChild(favDot);

      row.addEventListener('click', () => {
        if (baseChoice) _pick(baseChoice);
        else family.querySelector('.mp-model-options-button')?.click();
      });
      listEl.appendChild(family);
      return family;
    }

    // ── Search mode: flat, filtered results across the whole catalog ──
    if (q) {
      const matches = all.filter(m => {
        const choiceText = m.choices.flatMap(choice => [
          choice.mid,
          choice.display,
          _presetLabel(_presetKey(choice)),
          _thinkingLabel(_variantKey(choice)),
        ]);
        return [m.baseModelId, m.display, m.epName, m.providerText, _groupLabel(m), ...choiceText]
          .filter(Boolean).join(' ').toLowerCase().includes(q);
      });
      if (matches.length === 0) _addEmpty('No matching models');
      else matches.forEach(_addRow);
      return;
    }

    // ── Browse mode: Favorites (manual) + Recent (auto), with dedupe. ──
    // Rules:
    //   1. Never list the same model twice in the dropdown. Favorites
    //      win over Recent (if you favorited it, that's where it
    //      belongs — Recent shouldn't show it again as duplicate).
    //   2. Small catalogs (≤ BROWSE_ALL_LIMIT total) skip the Recent
    //      section entirely — when there's only ~10 models, the whole
    //      list fits below as "All models" and a separate Recent
    //      section just duplicates rows.
    // Transport variants remain exact selectable routes, but browse as one
    // logical model with compact Mode/Thinking controls.
    const browsable = all;

    const shown = new Set();
    const groupedStoredChoices = stored => {
      const seen = new Set();
      return stored.map(id => {
        const choice = byId.get(id);
        const group = choice ? groupByChoice.get(modelChoiceKey(choice)) : null;
        if (!group || seen.has(group.key)) return null;
        seen.add(group.key);
        return { group, choice };
      }).filter(Boolean);
    };
    const favModels = groupedStoredChoices(favs);
    if (favModels.length) {
      _addSection('Favorites');
      favModels.forEach(({ group, choice }) => { shown.add(group.key); _addRow(group, choice); });
    }
    // Recent: only render when the catalog is big enough that surfacing
    // a recency shortlist is actually useful, AND only models that
    // aren't already in Favorites (dedupe).
    if (browsable.length > BROWSE_ALL_LIMIT) {
      const recentModels = groupedStoredChoices(recent)
        .filter(({ group }) => !shown.has(group.key))
        .slice(0, RECENT_MAX);
      if (recentModels.length) {
        _addSection('Recent');
        recentModels.forEach(({ group, choice }) => { shown.add(group.key); _addRow(group, choice); });
      }
    }

    // Small catalogs: still list everything so users aren't forced to search.
    if (browsable.length <= BROWSE_ALL_LIMIT) {
      const rest = browsable.filter(m => !shown.has(m.key));
      if (rest.length) {
        if (shown.size) _addSection('All models');
        rest.forEach(_addRow);
      }
    } else {
      // Large catalog: collapsible family/provider groups.
      const rest = browsable.filter(m => !shown.has(m.key));
      const groups = new Map();
      rest.forEach(m => {
        const provider = _providerGroupKey(m);
        if (!groups.has(provider)) groups.set(provider, []);
        groups.get(provider).push(m);
      });
      const sorted = [...groups.keys()].sort((a, b) =>
        _providerGroupName(a).localeCompare(_providerGroupName(b)));

      sorted.forEach(provider => {
        const models = groups.get(provider);
        const isCollapsed = _collapsedProviders.has(provider);
        const header = document.createElement('div');
        header.className = 'mp-provider-header';
        header.innerHTML =
          uiIcon('chevron-down', 10, { className: `mp-provider-chevron${isCollapsed ? ' collapsed' : ''}` })
          + `<span class="mp-provider-name"></span><span class="mp-provider-count">${models.length}</span>`;
        const name = header.querySelector('.mp-provider-name');
        name.textContent = _providerGroupName(provider);
        const logo = providerLogo(models[0].mid, models[0].providerFamilyId);
        if (logo) {
          const icon = document.createElement('span');
          icon.className = 'provider-logo';
          icon.setAttribute('aria-hidden', 'true');
          icon.innerHTML = logo;
          header.insertBefore(icon, name);
        }
        header.addEventListener('click', (e) => {
          e.stopPropagation();
          if (_collapsedProviders.has(provider)) {
            _collapsedProviders.delete(provider);
            _justExpandedProvider = provider;
          } else {
            _collapsedProviders.add(provider);
            _justExpandedProvider = null;
          }
          _saveList('openclank-model-collapsed', [..._collapsedProviders]);
          const st = listEl.scrollTop;
          _populate('');
          listEl.scrollTop = st;
        });
        listEl.appendChild(header);
        if (!isCollapsed) {
          const group = document.createElement('div');
          group.className = 'mp-provider-group' + (_justExpandedProvider === provider ? ' mp-just-expanded' : '');
          models.forEach(m => {
            _addRow(m);
            // Move the just-appended row into the group container
            group.appendChild(listEl.lastElementChild);
          });
          listEl.appendChild(group);
          if (_justExpandedProvider === provider) _justExpandedProvider = null;
        }
      });
    }
  }

async function _pick(m) {
    _defaultPendingSeq++;
    const previousSwitch = window.__odysseusModelSwitchPromise;
    let switchDone = null;
    const switchPromise = new Promise(resolve => { switchDone = resolve; });
    try { window.__odysseusModelSwitchPromise = switchPromise; } catch (_) {}
    const finishSwitch = () => {
      try {
        if (switchDone) switchDone();
        if (window.__odysseusModelSwitchPromise === switchPromise) delete window.__odysseusModelSwitchPromise;
      } catch (_) {}
    };
    try {
      const cached = window.modelsModule?.getCachedItems?.() || [];
      if (cached.length && !catalogHasModelChoice(cached, m.mid, m.endpointId, m.url)) { uiModule.showToast('Model unavailable or ambiguous'); return; }
      const currentSessionId = _deps.getCurrentSessionId();
      const navToken = _deps.getSessionNavigationToken?.();
      const stillCurrent = () => _deps.getCurrentSessionId() === currentSessionId &&
        (navToken === undefined || _deps.getSessionNavigationToken?.() === navToken);
      // Serialize persistence: the latest fence includes every earlier PATCH.
      if (previousSwitch) {
        await previousSwitch;
        if (!stillCurrent()) return;
      }
      const _pendingChat = _deps.getPendingChat();
      const _completePick = () => {
        if (m && m.mid) _pushRecent(m);
        try { document.dispatchEvent(new CustomEvent('odysseus:model-picked', { detail: m })); } catch {}
        updateModelPicker();
        uiModule.showToast(`Using ${m.display}`);
      };

    // Blur search input before closing to dismiss keyboard on mobile
    if (document.activeElement) document.activeElement.blur();
    _close();
    // Refocus main textarea — skip on mobile to avoid keyboard bounce
    if (window.innerWidth >= 768) {
      const _ta = document.getElementById('message');
      if (_ta) setTimeout(() => _ta.focus(), 50);
    }
    if (!currentSessionId && _pendingChat) {
      // Already have a deferred session — just update the model
      _deps.setPendingChat({ ..._pendingChat, url: m.url, modelId: m.mid, endpointId: m.endpointId, source: 'manual' });
      // Header stays as session name — model switch only updates picker
      _completePick();
      return;
    } else if (!currentSessionId) {
      // No session yet — create one with this model
      try {
        await _deps.createDirectChat(m.url, m.mid, m.endpointId);
      } catch (e) {
        uiModule.showError('Failed to start chat: ' + e);
        finishSwitch();
        return;
      }
    } else {
      // Publish the route only after the host acknowledges persistence.
      const fd = new FormData();
      fd.append('model', m.mid);
      fd.append('endpoint_url', m.url);
      if (m.endpointId) fd.append('endpoint_id', m.endpointId);
      try {
        const res = await fetch(`${API_BASE}/api/session/${currentSessionId}`, { method: 'PATCH', body: fd });
        let payload = {};
        try { payload = await res.json(); } catch (_) {}
        if (!res.ok) {
          const detail = payload.detail;
          uiModule.showError((typeof detail === 'string' ? detail : detail?.message) || 'Failed to set model');
          return;
        }
        const route = {
          model: payload.model || m.mid,
          endpoint_url: payload.endpoint_url || m.url,
          endpoint_id: payload.endpoint_id || m.endpointId || '',
          provider_model_route_id: payload.provider_model_route_id || '',
        };
        if (_deps.acknowledgeSessionRoute) _deps.acknowledgeSessionRoute(currentSessionId, route);
        else {
          const session = _deps.getSessions().find(item => item.id === currentSessionId);
          if (session) Object.assign(session, route);
        }
        // Header stays as session name — model info shown in picker only
      } catch (e) {
        uiModule.showError('Failed to set model: ' + e);
        finishSwitch();
        return;
      }
    }
      // Persist and broadcast only after the selection actually succeeded.
      if (stillCurrent() || !currentSessionId) _completePick();
    } finally {
      // Chat waits for this fence before POSTing. Every success and failure
      // path must release it or the composer deadlocks before the request.
      finishSwitch();
    }
  }

  document.addEventListener('odysseus:auto-select-model', async (e) => {
    const detail = (e && e.detail) || {};
    const currentSessionId = _deps.getCurrentSessionId();
    const navToken = _deps.getSessionNavigationToken?.();
    const owner = window.__openClankAuthenticatedUser, account = document.body?.dataset?.accountId;
    const sessions = _deps.getSessions();
    const current = sessions.find(x => x.id === currentSessionId);
    const pending = _deps.getPendingChat();
    if (!detail.modelId || (current && current.model) || (pending && pending.modelId)) return;

    if (window.modelsModule && window.modelsModule.refreshModels) {
      try { await window.modelsModule.refreshModels(false); } catch (_) {}
    }
    if (_deps.getCurrentSessionId() !== currentSessionId || _deps.getPendingChat() !== pending || window.__openClankAuthenticatedUser !== owner
        || document.body?.dataset?.accountId !== account || (navToken !== undefined && _deps.getSessionNavigationToken?.() !== navToken)) return;
    const items = window.modelsModule && window.modelsModule.getCachedItems ? window.modelsModule.getCachedItems() : [];
    const targetEndpointId = detail.endpointId ? String(detail.endpointId) : '';
    const targetModel = detail.modelId || '';
    const matches = new Map();
    for (const item of items) {
      if (item.offline) continue;
      if (targetEndpointId && String(item.endpoint_id || '') !== targetEndpointId) continue;
      const entries = catalogEntries(item);
      if (!targetEndpointId && detail.url && String(item.url || '').replace(/\/+$/, '') !== String(detail.url).replace(/\/+$/, '')) continue;
      const idx = entries.findIndex(entry => entry.mid === targetModel);
      if (idx >= 0) {
        const match = {
          mid: entries[idx].mid,
          display: modelDisplayName(entries[idx].mid, entries[idx].displayName),
          url: item.url || detail.url || '',
          endpointId: item.endpoint_id || detail.endpointId || '',
          epName: item.shared
            ? sharedSecondaryLabel({ label: item.share_label, owner: item.shared_by })
            : (item.endpoint_name || detail.endpointName || ''),
          providerName: providerDisplayName(
            entries[idx].providerDisplayName || item.provider_display_name || entries[idx].family,
          ),
          shared: item.shared === true,
          providerText: [
            item.shared
              ? sharedProviderLabel(item.provider_display_name || entries[idx].providerDisplayName || entries[idx].family)
              : (item.endpoint_name || detail.endpointName || ''),
            item.url || detail.url || '',
          ].filter(Boolean).join(' '),
        };
        match.providerModelId = entries[idx].providerModelId || null;
        match.optionRouteId = entries[idx].optionRouteId || null;
        matches.set(JSON.stringify([modelChoiceKey(match),match.providerModelId,match.optionRouteId]), match);
      }
    }
    if (matches.size === 1) await _pick(matches.values().next().value);
  });

  btn.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
  });
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (menu.classList.contains('hidden') || menu.classList.contains('closing')) {
      // Force-clear any in-progress close animation
      menu.classList.remove('closing', 'hidden');
      const hasCache = _hasModelCache();
      if (hasCache) {
        _populate('');
      } else {
        _renderLoading('Loading models…');
      }
      if (window.modelsModule && window.modelsModule.refreshModels) {
        _refreshPickerModels({ force: hasCache, showLoading: !hasCache }).then(() => {
          if (!menu.classList.contains('hidden')) _populate(search.value || '');
          updateModelPicker();
        }).catch(() => {});
      }
      if (window.innerWidth >= 768) search.focus();
      // Hide scroll button so it doesn't overlap
      const _scrollBtn = document.getElementById('scroll-bottom-btn');
      if (_scrollBtn) _scrollBtn.style.display = 'none';
    } else {
      _close();
    }
  });

  search.addEventListener('input', () => {
    if (_pickerLoading) return;
    _populate(search.value);
  });
  search.addEventListener('click', (e) => e.stopPropagation());
  if (refreshBtn) {
    refreshBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      refreshBtn.disabled = true;
      refreshBtn.classList.add('spinning');
      try {
        await _refreshPickerModels({ force: true, showLoading: true, discover: true });
        if (!menu.classList.contains('hidden')) _populate(search.value || '');
        updateModelPicker();
      } catch (_) {
        uiModule.showToast('Model refresh failed');
      } finally {
        refreshBtn.disabled = false;
        refreshBtn.classList.remove('spinning');
      }
    });
  }
  search.addEventListener('keydown', (e) => {
    _handlePickerKeydown(e, listEl, '.model-switch-item', _close);
  });
  const addModelsBtn = document.getElementById('model-picker-add-models-btn');
  if (addModelsBtn) {
    addModelsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      _openPickerShortcut('models');
    });
  }
  document.addEventListener('click', (e) => {
    if (!menu.classList.contains('hidden') && !wrap.contains(e.target)) {
      _close();
    }
  });
}

/**
 * Update the model picker label to show the current model.
 * Always visible — shows current model name or "Select model" if none.
 * Called after selectSession, createDirectChat, and model switch.
 */
export function updateModelPicker() {
  if (!_deps) return;
  const label = document.getElementById('model-picker-label');
  if (!label) return;
  // Hide model picker when group chat is active
  const wrap = document.getElementById('model-picker-wrap');
  const group = !!window.groupModule?.isActive();
  if (group) {
    if (wrap) { wrap.style.display = 'none'; }
    return;
  }
  // Reset inline visibility (may have been hidden by typing in previous session)
  if (wrap) {
    wrap.style.display = '';
    wrap.style.opacity = '';
    wrap.style.pointerEvents = '';
  }
  const currentSessionId = _deps.getCurrentSessionId();
  const sessions = _deps.getSessions();
  const _pendingChat = _deps.getPendingChat();
  const s = sessions.find(x => x.id === currentSessionId);
  const selection = s?.model
    ? selectedCatalogEntry(s.model, s.endpoint_url, s.endpoint_id)
    : selectedCatalogEntry(_pendingChat?.modelId, _pendingChat?.url, _pendingChat?.endpointId);
  if (!currentSessionId) document.dispatchEvent(new Event('openclank:draft-model-updated'));
  const modelId = selection?.mid || s?.model || _pendingChat?.modelId;
  // Deliberately do not turn the first account-scoped favorite into a default.
  // Favorites are picker organization, not an authoritative route for a new
  // server session. With no session model or pending pick, keep the explicit
  // "Select model" placeholder below.
  //
  const latestPending = _deps.getPendingChat && _deps.getPendingChat();
  if (
    !currentSessionId &&
    window.modelsModule &&
    window.modelsModule.getCachedItems &&
    !latestPending?.modelId
  ) {
    _ensureDefaultPendingChat();
  }

  const displayName = modelId ? modelDisplayName(modelId, selection?.displayName) : 'Select model';
  // The header indicator clips long names with ellipsis; show the full model
  // identifier on hover (#1982). No tooltip on the "Select model" placeholder.
  label.toggleAttribute('data-i18n-skip', Boolean(modelId));
  label.title = modelId || '';
  const logo = modelId ? providerLogo(modelId, selection?.providerFamilyId) : null;
  if (logo) {
    const icon = document.createElement('span');
    icon.className = 'model-picker-logo';
    icon.innerHTML = logo;
    label.replaceChildren(icon, document.createTextNode(' ' + displayName));
  } else {
    label.textContent = displayName;
  }
}
