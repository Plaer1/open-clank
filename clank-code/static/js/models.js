// static/js/models.js

/**
 * Model and provider management
 */

import Storage from './storage.js';
import uiModule from './ui.js';
import sessionModule from './sessions.js';
import dragSortModule from './dragSort.js';
import spinnerModule from './spinner.js';
import { modelColor } from './chatRenderer.js';
import { modelDisplayName, providerLogo } from './providers.js';
import { sortModelIds } from './modelSort.js';
import {
  catalogEntries,
  modelChoiceKey,
  modelStateKey,
  resolveStoredModelChoices,
} from './modelCatalog.js';
import {
  providerDisplayName,
  sharedProviderLabel,
  sharedSecondaryLabel,
} from './modelLabels.js';

const desktopWelcomeTips = [
  ['welcome.tip.search', 'Tip: Press Ctrl+K to search across all your conversations.'],
  ['welcome.tip.sidebar', 'Tip: Press Ctrl+B to quickly toggle the sidebar.'],
  ['welcome.tip.swapSidebar', 'Tip: Shift-click the sidebar toggle to swap it to the other side.'],
  ['welcome.tip.dropFiles', 'Tip: Drag and drop files onto the chat to attach them.'],
  ['ui.tip.right.click.a.session.to.see.its.actions', 'Tip: Right-click a session to see its actions.'],
];
const mobileWelcomeTips = [
  ['ui.tip.long.press.a.session.to.see.its.actions', 'Tip: Long-press a session to see its actions.'],
  ['welcome.tip.nobody', 'Tip: Tap the eye icon for Nobody mode — no history saved.'],
  ['welcome.tip.agentTools', 'Tip: Switch to Agent mode when you want tools.'],
  ['welcome.tip.attach', 'Tip: Attach images or files using the + button next to the input.'],
];
let configuredWelcomeTip;

function updateWelcomeTip(hasModels) {
  const element = document.getElementById('welcome-tip');
  if (!element) return;
  let tip = ['ui.type.setup.to.add.a.subscription.account.api.provider.or', 'Type /setup to add a subscription account, API provider, or local model.'];
  if (hasModels) {
    if (!configuredWelcomeTip) {
      const tips = window.innerWidth <= 768 ? mobileWelcomeTips : desktopWelcomeTips;
      configuredWelcomeTip = tips[Math.floor(Math.random() * tips.length)];
    }
    tip = configuredWelcomeTip;
  }
  const [key, source] = tip;
  if (element.dataset.i18nKey === key) return;
  element.dataset.i18nKey = key;
  element.textContent = source;
}

let API_BASE = '';
let _cachedItems = []; // cached /api/models items for model-switch dropdown
let _lastFetchTime = 0;
let _fetchInflight = null;
let _fetchSeq = 0;
let _authListenerBound = false;
const _FETCH_CACHE_TTL = 30000; // 30s client-side cache for /api/models
const COLLAPSE_KEY = 'openclank-models-collapsed';
const FAVORITES_KEY = 'openclank-model-favorites';
const USAGE_KEY = 'openclank-model-usage';
const SORT_KEY = 'openclank-model-sort';

export function init(apiBase) {
  API_BASE = apiBase;
  if (!_authListenerBound) {
    _authListenerBound = true;
    document.addEventListener('openclank:auth-user-ready', () => {
      refreshModels(true).catch(() => {});
    });
    // The auth probe can finish before this module binds its listener on a
    // fast local load. bindModelStateOwner leaves this replayable marker.
    if (globalThis.__openClankAuthenticatedUser) {
      refreshModels(true).catch(() => {});
    }
  }
}

// ── Collapse state persistence ──
function _loadCollapsed() {
  return Storage.getJSON(modelStateKey(COLLAPSE_KEY), {});
}
function _saveCollapsed(state) {
  Storage.setJSON(modelStateKey(COLLAPSE_KEY), state);
}

// ── Favorites persistence ──
function _loadFavorites() {
  return Storage.getJSON(modelStateKey(FAVORITES_KEY), []);
}
function _saveFavorites(list) {
  Storage.setJSON(modelStateKey(FAVORITES_KEY), list);
}
function _isFavorite(mid, endpointId, url) {
  return _loadFavorites().includes(modelChoiceKey(mid, endpointId, url));
}
function _toggleFavorite(mid, endpointId, url) {
  const key = modelChoiceKey(mid, endpointId, url);
  const favs = _loadFavorites();
  const idx = favs.indexOf(key);
  if (idx >= 0) favs.splice(idx, 1);
  else {
    const legacy = favs.indexOf(mid);
    if (legacy >= 0) favs.splice(legacy, 1);
    favs.push(key);
  }
  _saveFavorites(favs);
  return idx < 0; // returns true if now favorited
}

// ── Usage tracking ──
function _loadUsage() {
  return Storage.getJSON(modelStateKey(USAGE_KEY), {});
}
function _trackUsage(mid) {
  const usage = _loadUsage();
  if (!usage[mid]) usage[mid] = { count: 0, last: 0 };
  usage[mid].count++;
  usage[mid].last = Date.now();
  Storage.setJSON(modelStateKey(USAGE_KEY), usage);
}
function _getSortMode() {
  return Storage.get(modelStateKey(SORT_KEY), '');
}
function _setSortMode(mode) {
  Storage.set(modelStateKey(SORT_KEY), mode);
}

/**
 * Build a single model row element.
 */
function _startChat(url, mid, endpointId) {
  // Block model switching while compare mode is active
  if (window.compareModule && window.compareModule.isActive()) return;
  _trackUsage(mid);
  if (sessionModule) {
    sessionModule.createDirectChat(url, mid, endpointId);
  } else if (uiModule) {
    uiModule.showError('Session module not loaded');
  }
}

function _buildModelRow(mid, url, displayName, endpointId, offline, modelType) {
  const choiceKey = modelChoiceKey(mid, endpointId, url);
  const row = document.createElement('div');
  row.className = 'models-row' + (offline ? ' models-row-offline' : '');
  row.setAttribute('data-model-id', choiceKey);
  row.setAttribute('data-model-mid', mid);
  if (modelType === 'image') row.setAttribute('data-model-type', 'image');

  const handle = document.createElement('span');
  handle.className = 'item-drag-handle';
  handle.textContent = '\u22EE\u22EE';
  handle.title = 'Drag to reorder';
  row.appendChild(handle);

  // Favorite indicator — provider logo or colored dot
  const fav = document.createElement('span');
  const _favColor = modelColor(mid);
  const _logo = providerLogo(mid);
  if (_logo) {
    fav.className = 'model-fav-btn provider-logo' + (_isFavorite(mid, endpointId, url) ? ' active' : '');
    fav.innerHTML = _logo;
    fav.style.opacity = '0.4';
  } else {
    fav.className = 'model-fav-btn' + (_isFavorite(mid, endpointId, url) ? ' active' : '');
  }
  fav.title = 'Toggle favorite';
  fav.addEventListener('click', (e) => {
    e.stopPropagation();
    const nowFav = _toggleFavorite(mid, endpointId, url);
    fav.classList.toggle('active', nowFav);
    uiModule.showToast(nowFav ? 'Favorited' : 'Unfavorited');
    refreshModels();
  });
  const span = document.createElement('span');
  span.className = 'grow';
  span.textContent = modelDisplayName(mid, displayName);
  if (modelType === 'image') {
    const badge = document.createElement('span');
    badge.className = 'model-type-badge';
    badge.textContent = 'IMG';
    badge.title = 'Image generation model';
    badge.style.cssText = 'font-size:0.65em;padding:1px 4px;border-radius:3px;background:var(--accent,#7c3aed);color:#fff;margin-left:6px;vertical-align:middle;';
    span.appendChild(badge);
  }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = offline ? 'Offline' : (modelType === 'image' ? '+ Image' : '+ Chat');
  btn.className = 'model-chat-btn';
  btn.style.transition = 'all 0.2s ease';
  if (offline) {
    btn.disabled = true;
    btn.style.opacity = '0.4';
    btn.style.cursor = 'not-allowed';
  } else {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      _startChat(url, mid, endpointId);
    });
  }

  // Clicking anywhere on the row (except drag handle and fav) starts a chat
  if (!offline) {
    let _touchMoved = false;
    row.addEventListener('touchstart', () => { _touchMoved = false; }, { passive: true });
    row.addEventListener('touchmove', () => { _touchMoved = true; }, { passive: true });
    row.addEventListener('click', (e) => {
      if (e.target.closest('.item-drag-handle') || e.target.closest('.model-fav-btn')) return;
      if (_touchMoved) { _touchMoved = false; return; }
      _startChat(url, mid, endpointId);
    });
  }

  row.appendChild(fav);
  row.appendChild(span);
  row.appendChild(btn);
  return row;
}

export async function refreshModels(force = false, opts = {}) {
  const box = document.getElementById('models');
  const cacheOnly = !!(opts && opts.cacheOnly);
  const hasCache = _cachedItems.length > 0;

  // Skip network fetch if cache is fresh and not forced — still re-render UI
  // Cache-only is used for cheap picker/settings opens, but it must not turn a
  // cold page load into an empty model list. If nothing has been fetched in this
  // tab yet, do one normal load.
  const now = Date.now();
  const needsFetch = !(cacheOnly && hasCache) && (force || _cachedItems.length === 0 || (now - _lastFetchTime) >= _FETCH_CACHE_TTL);

  const hadRenderedRows = !!(box && box.children && box.children.length);
  if (box && (!needsFetch || !hadRenderedRows)) box.innerHTML = '';
  if (needsFetch) {
    let _loadingSpinner = null;
    let request = _fetchInflight;
    let fetchError = null;
    if (box) {
      if (hadRenderedRows) {
        box.classList.add('models-refreshing');
      } else {
        _loadingSpinner = spinnerModule.create('', 'right', 'wave');
        box.appendChild(_loadingSpinner.createElement());
        _loadingSpinner.start();
      }
    }
    try {
      if (force) request = null;
      if (!request) {
        // UI invalidation reloads persisted routes. Only explicit discovery
        // should start a provider worker or contact connected accounts.
        const _seq = ++_fetchSeq;
        const _url = `${API_BASE}/api/models` + (opts.discover ? '?refresh=true' : '');
        request = {
          seq: _seq,
          promise: fetch(_url, { credentials: 'same-origin' }).then(async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json();
          }),
        };
        _fetchInflight = request;
      }
      const data = await request.promise;
      if (request.seq !== _fetchSeq) return;
      _lastFetchTime = Date.now();
      _cachedItems = data.items || [];
    } catch (e) {
      if (request && request.seq !== _fetchSeq) return;
      fetchError = e;
      console.error(e);
      if (!_cachedItems.length) {
        if (box) box.textContent = '(scan failed)';
        return;
      }
    } finally {
      if (_fetchInflight === request) _fetchInflight = null;
      try { _loadingSpinner && _loadingSpinner.stop && _loadingSpinner.stop(); } catch (_) {}
      if (box && request && request.seq === _fetchSeq && (!fetchError || _cachedItems.length)) {
        box.innerHTML = '';
      }
    }
  }
  try {
    document.dispatchEvent(new CustomEvent('openclank:model-catalog-updated', {
      detail: { items: _cachedItems },
    }));
  } catch (_) {}
  if (!box) return;
  try {

    const collapseState = _loadCollapsed();
    let groupIdx = 0; // unique ID counter for drag-sort containers

    // Collect models grouped by category → endpoint
    const categories = { local: 'Local', subscription: 'Subscriptions', api: 'API' };
    const categoryKeys = Object.keys(categories);
    const emptyGroups = () => Object.fromEntries(categoryKeys.map(key => [key, {}]));
    const groups = emptyGroups();
    // Also track extra (non-curated) models per endpoint
    const extraGroups = emptyGroups();
    if (_cachedItems && _cachedItems.length > 0) {
      _cachedItems.forEach(item => {
        const cat = categoryKeys.includes(item.category) ? item.category : 'api';
        const provider = providerDisplayName(item.provider_display_name || item.provider);
        const sharedSecondary = sharedSecondaryLabel({
          label: item.share_label,
          owner: item.shared_by,
        });
        const epName = item.shared === true
          ? [sharedProviderLabel(provider), sharedSecondary].filter(Boolean).join(' · ')
          : (item.endpoint_name || 'Unknown');
        const epGroup = `${item.endpoint_id || item.url || epName}\u001f${epName}`;
        const isOffline = !!item.offline;
        if (!groups[cat][epGroup]) groups[cat][epGroup] = [];
        if (!extraGroups[cat][epGroup]) extraGroups[cat][epGroup] = [];
        const epModelType = item.model_type || 'llm';
        catalogEntries(item).forEach(entry => {
          const target = entry.extra ? extraGroups : groups;
          target[cat][epGroup].push({
            mid: entry.mid, url: item.url,
            displayName: entry.displayName,
            endpointId: item.endpoint_id || null,
            offline: isOffline || entry.stale,
            modelType: epModelType,
          });
        });
      });
    }

    // ── Render Favorites section on top ──
    const allChoices = categoryKeys.flatMap(cat => Object.values(groups[cat]).flat());
    const favs = resolveStoredModelChoices(_loadFavorites(), allChoices);
    _saveFavorites(favs);
    if (favs.length > 0) {
      const favModels = [];
      // Collect favorited models from all groups (keep them in originals too)
      for (const cat of categoryKeys) {
        for (const epModels of Object.values(groups[cat])) {
          for (const m of epModels) {
            if (favs.includes(modelChoiceKey(m))) {
              favModels.push(m);
            }
          }
        }
      }
      // Sort favorites by active sort mode, or by favorited order as default
      const favSort = _getSortMode();
      if (favSort === 'alpha') {
        favModels.sort((a, b) => a.displayName.split('/').pop().localeCompare(b.displayName.split('/').pop()));
      } else if (favSort === 'last-used') {
        const usage = _loadUsage();
        favModels.sort((a, b) => ((usage[b.mid] || {}).last || 0) - ((usage[a.mid] || {}).last || 0));
      } else if (favSort === 'most-used') {
        const usage = _loadUsage();
        favModels.sort((a, b) => ((usage[b.mid] || {}).count || 0) - ((usage[a.mid] || {}).count || 0));
      } else {
        favModels.sort((a, b) => favs.indexOf(modelChoiceKey(a)) - favs.indexOf(modelChoiceKey(b)));
      }

      if (favModels.length > 0) {
        const favHeader = document.createElement('div');
        favHeader.className = 'models-category-header';
        const favToggle = document.createElement('span');
        favToggle.className = 'folder-toggle';
        const favCollapsed = collapseState['cat:favorites'] === true;
        favToggle.textContent = favCollapsed ? '\u25B6' : '\u25BC';
        favHeader.appendChild(favToggle);
        const favLabel = document.createElement('span');
        favLabel.textContent = 'Favorites';
        favHeader.appendChild(favLabel);
        const favCount = document.createElement('span');
        favCount.className = 'folder-count';
        favCount.textContent = '(' + favModels.length + ')';
        favHeader.appendChild(favCount);
        favHeader.addEventListener('click', () => {
          const s = _loadCollapsed();
          s['cat:favorites'] = !favCollapsed;
          _saveCollapsed(s);
          refreshModels();
        });
        box.appendChild(favHeader);

        if (!favCollapsed) {
          const favContainer = document.createElement('div');
          favContainer.className = 'models-group-content';
          favContainer.id = 'models-group-' + (groupIdx++);
          favModels.forEach(({ mid, url, displayName, endpointId, offline, modelType }) => {
            favContainer.appendChild(_buildModelRow(mid, url, displayName, endpointId, offline, modelType));
          });
          box.appendChild(favContainer);
        }
      }
    }

    const sourceGroups = emptyGroups();
    for (const cat of categoryKeys) {
      Object.entries(groups[cat]).forEach(([groupKey, models]) => {
        const remaining = models.filter(model => !favs.includes(modelChoiceKey(model)));
        if (remaining.length) sourceGroups[cat][groupKey] = remaining;
      });
    }
    const visibleCategories = categoryKeys.filter(key => Object.keys(sourceGroups[key]).length);
    const hasMultipleCategories = visibleCategories.length > 1;
    const needsGrouping = hasMultipleCategories || visibleCategories.some(key => Object.keys(sourceGroups[key]).length > 1);

    visibleCategories.forEach(key => {
      const label = categories[key];
      const endpoints = sourceGroups[key];
      const models = Object.values(endpoints).flat();
      if (models.length === 0) return;

      const multiEndpoints = Object.keys(endpoints).length > 1;

      // --- Category-level collapsible group ---
      if (hasMultipleCategories) {
        const catCollapsed = collapseState['cat:' + key] === true;

        const header = document.createElement('div');
        header.className = 'models-category-header';

        const toggle = document.createElement('span');
        toggle.className = 'folder-toggle';
        toggle.textContent = catCollapsed ? '\u25B6' : '\u25BC';
        header.appendChild(toggle);

        const labelSpan = document.createElement('span');
        labelSpan.textContent = label;
        header.appendChild(labelSpan);

        const count = document.createElement('span');
        count.className = 'folder-count';
        count.textContent = '(' + models.length + ')';
        header.appendChild(count);

        header.addEventListener('click', () => {
          const s = _loadCollapsed();
          s['cat:' + key] = !catCollapsed;
          _saveCollapsed(s);
          refreshModels();
        });

        box.appendChild(header);

        if (catCollapsed) return;
      }

      // --- Endpoint sub-groups ---
      const extraEndpoints = extraGroups[key];
      Object.entries(endpoints).forEach(([groupKey, epModels]) => {
        const splitAt = groupKey.indexOf('\u001f');
        const endpointKey = splitAt >= 0 ? groupKey.slice(0, splitAt) : groupKey;
        const epName = splitAt >= 0 ? groupKey.slice(splitAt + 1) : groupKey;
        const epExtra = extraEndpoints[groupKey] || [];
        const totalCount = epModels.length + epExtra.length;
        const isOfflineEndpoint = epModels.length > 0 && epModels[0].offline;

        if (multiEndpoints) {
          const epKey = 'ep:' + key + ':' + endpointKey;
          const epCollapsed = collapseState[epKey] === true;

          const sub = document.createElement('div');
          sub.className = 'models-endpoint-label';

          const epToggle = document.createElement('span');
          epToggle.className = 'folder-toggle';
          epToggle.textContent = epCollapsed ? '\u25B6' : '\u25BC';
          sub.appendChild(epToggle);

          const epLabel = document.createElement('span');
          epLabel.textContent = epName;
          sub.appendChild(epLabel);

          if (isOfflineEndpoint) {
            const badge = document.createElement('span');
            badge.className = 'endpoint-offline-badge';
            badge.textContent = '(offline)';
            sub.appendChild(badge);
          }

          const epCount = document.createElement('span');
          epCount.className = 'folder-count';
          epCount.textContent = '(' + totalCount + ')';
          sub.appendChild(epCount);

          sub.addEventListener('click', () => {
            const s = _loadCollapsed();
            s[epKey] = !epCollapsed;
            _saveCollapsed(s);
            refreshModels();
          });

          box.appendChild(sub);

          if (epCollapsed) return;
        }

        // Render model rows into a container
        let target;
        if (needsGrouping) {
          target = document.createElement('div');
          target.className = 'models-group-content';
          target.id = 'models-group-' + (groupIdx++);
          if (multiEndpoints) target.classList.add('indented');
        } else {
          target = box;
        }

        // Apply sort mode
        const sortMode = _getSortMode();
        if (sortMode === 'alpha') {
          epModels.sort((a, b) => a.displayName.split('/').pop().localeCompare(b.displayName.split('/').pop()));
        } else if (sortMode === 'last-used') {
          const usage = _loadUsage();
          epModels.sort((a, b) => ((usage[b.mid] || {}).last || 0) - ((usage[a.mid] || {}).last || 0));
        } else if (sortMode === 'most-used') {
          const usage = _loadUsage();
          epModels.sort((a, b) => ((usage[b.mid] || {}).count || 0) - ((usage[a.mid] || {}).count || 0));
        }

        // Show up to MAX_VISIBLE models, rest behind "show more"
        const MAX_VISIBLE = 5;
        const visible = epModels.slice(0, MAX_VISIBLE);
        const overflow = epModels.slice(MAX_VISIBLE);
        const allHidden = [...overflow, ...epExtra];

        visible.forEach(({ mid, url, displayName, endpointId, offline, modelType }) => {
          target.appendChild(_buildModelRow(mid, url, displayName, endpointId, offline, modelType));
        });

        if (allHidden.length > 0) {
          const showMoreBtn = document.createElement('div');
          showMoreBtn.className = 'models-show-all-btn';
          showMoreBtn.style.cssText = 'text-align:center;padding:6px;opacity:0.5;cursor:pointer;font-size:0.82em;';
          showMoreBtn.textContent = `Show ${allHidden.length} more model${allHidden.length === 1 ? '' : 's'}`;
          showMoreBtn._target = target;
          showMoreBtn.addEventListener('click', () => {
            showMoreBtn.remove();
            allHidden.forEach(({ mid, url, displayName, endpointId, offline, modelType }) => {
              target.appendChild(_buildModelRow(mid, url, displayName, endpointId, offline, modelType));
            });
          });
          target.appendChild(showMoreBtn);
        }

        if (needsGrouping) box.appendChild(target);
      });
    });

    // Restore saved drag order for flat list before enabling drag-sort
    if (!needsGrouping) {
      const savedModelOrder = Storage.getJSON(modelStateKey('models-order'), []);
      if (savedModelOrder.length) {
        const rowMap = new Map();
        const rows = Array.from(box.querySelectorAll('.models-row'));
        rows.forEach(r => {
          if (r.dataset.modelId) rowMap.set(r.dataset.modelId, r);
          if (r.dataset.modelMid && !rowMap.has(r.dataset.modelMid)) {
            rowMap.set(r.dataset.modelMid, r);
          }
        });
        const ordered = [];
        const used = new Set();
        savedModelOrder.forEach(key => {
          const row = rowMap.get(key);
          if (row && !used.has(row)) {
            ordered.push(row);
            used.add(row);
          }
        });
        rows.forEach(row => { if (!used.has(row)) ordered.push(row); });
        ordered.forEach(r => box.appendChild(r));
      }
    }

    // Enable drag sorting
    if (dragSortModule) {
      if (!needsGrouping) {
        // Flat list — sort the whole #models container
        dragSortModule.enable('models', '.models-row', {
          handleSelector: '.item-drag-handle',
          storageKey: modelStateKey('models-order'),
        });
      } else {
        // Grouped — enable sort within each group container
        box.querySelectorAll('.models-group-content').forEach(gc => {
          dragSortModule.enable(gc.id, '.models-row', {
            handleSelector: '.item-drag-handle',
          });
        });
      }
    }

    // ── Search box (shown when >= 5 total models, including hidden overflow) ──
    const totalModelCount = (_cachedItems || []).reduce((n, item) => {
      if (item.offline) return n;
      return n + catalogEntries(item).length;
    }, 0);
    if (totalModelCount >= 10) {
      const searchBox = document.createElement('input');
      searchBox.type = 'text';
      searchBox.placeholder = 'Search models...';
      searchBox.className = 'model-search-input';
      searchBox.addEventListener('click', (e) => e.stopPropagation());
      searchBox.addEventListener('touchstart', (e) => e.stopPropagation());
      // Container for flat search results (rendered from _cachedItems, ignores collapse)
      const searchResults = document.createElement('div');
      searchResults.className = 'models-search-results';
      searchResults.style.display = 'none';
      box.appendChild(searchResults);

      searchBox.addEventListener('input', () => {
        const q = searchBox.value.toLowerCase().trim();
        if (!q) {
          // Clear search: hide results, restore normal groups
          searchResults.style.display = 'none';
          searchResults.innerHTML = '';
          for (const ch of box.children) {
            if (ch !== searchBox && ch !== searchResults) ch.style.display = '';
          }
          return;
        }
        // Hide all normal groups/headers, show flat search results
        for (const ch of box.children) {
          if (ch !== searchBox && ch !== searchResults) ch.style.display = 'none';
        }
        searchResults.innerHTML = '';
        searchResults.style.display = '';
        // Build flat results from all cached models
        (_cachedItems || []).forEach(item => {
          if (item.offline) return;
          catalogEntries(item).forEach(entry => {
            const mid = entry.mid;
            const display = entry.displayName || mid;
            if (!mid.toLowerCase().includes(q) && !display.toLowerCase().includes(q)) return;
            searchResults.appendChild(
              _buildModelRow(mid, item.url, display, item.endpoint_id || null, false, item.model_type || 'llm')
            );
          });
        });
        if (searchResults.children.length === 0) {
          const empty = document.createElement('div');
          empty.style.cssText = 'text-align:center;padding:12px;opacity:0.4;';
          empty.textContent = 'No models match "' + searchBox.value.trim() + '"';
          searchResults.appendChild(empty);
        }
      });
      box.insertBefore(searchBox, box.firstChild);
    }

    if (!_cachedItems || _cachedItems.length === 0) {
      const noModels = document.createElement('div');
      noModels.className = 'models-empty-state';
      if (window._isAdmin) {
        noModels.innerHTML = '<span class="muted">No models found</span><br>'
          + '<a href="#" onclick="document.getElementById(\'user-bar-admin\')?.click();return false;" class="accent-link">Open Admin to add endpoints</a>'
          + '<br><span class="muted-sm">Type /setup for Local models or API setup.</span>';
      } else {
        noModels.innerHTML = '<span class="muted">No models available</span><br>'
          + '<span class="muted-sm">Ask an admin to configure model endpoints</span>';
      }
      box.appendChild(noModels);
      // No endpoints yet: keep the welcome screen focused on first setup.
      const welcomeSub = document.getElementById('welcome-sub');
      if (welcomeSub) welcomeSub.innerHTML = '<span class="setup-trigger-link" style="color:var(--accent,var(--red));font-weight:600;cursor:pointer;text-decoration:underline;" title="Click to launch setup">Type /setup to get started.</span>';
      updateWelcomeTip(false);
    } else {
      // Configured installs should feel ready, not stuck in onboarding.
      const welcomeSub = document.getElementById('welcome-sub');
      if (welcomeSub) welcomeSub.textContent = 'Yours for the clanking.';
      updateWelcomeTip(true);
    }
  } catch (e) {
    console.error(e);
    box.textContent = '(render failed: ' + e.message + ')';
  }
}

/** Refresh the optional OpenAI-family selector from the unified route catalog. */
export async function refreshProviders() {
  const sel = document.getElementById('openai-model');
  if (!sel) return; // Exit if element doesn't exist

  sel.innerHTML = '<option disabled>Loading providers…</option>';

  try {
    const [connectionsRes, modelsRes] = await Promise.all([
      fetch(`${API_BASE}/api/v1/providers/connections`, { credentials: 'same-origin' }),
      fetch(`${API_BASE}/api/v1/providers/models`, { credentials: 'same-origin' }),
    ]);
    if (!connectionsRes.ok || !modelsRes.ok) throw new Error('Provider catalog unavailable');
    const connections = (await connectionsRes.json()).connections || [];
    const routes = (await modelsRes.json()).models || [];
    const connectionIds = new Set(connections.filter(item => item.family_id === 'openai' && item.enabled !== false).map(item => item.id));
    const models = routes.filter(item => connectionIds.has(item.connection_id) && item.enabled !== false);

    sel.innerHTML = '';

    if (models.length) {
      models.sort((left, right) => String(left.display_name || left.model_id).localeCompare(String(right.display_name || right.model_id))).forEach(model => {
        const opt = document.createElement('option');
        opt.value = model.id;
        opt.textContent = model.display_name || model.model_id;
        sel.appendChild(opt);
      });
    } else {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(No enabled OpenAI model route)';
      sel.appendChild(opt);
    }
  } catch (e) {
    console.error(e);
  }
}

export function getCachedItems() { return _cachedItems; }

const modelsModule = {
  init,
  refreshModels,
  refreshProviders,
  getCachedItems,
};

export default modelsModule;
window.modelsModule = modelsModule;
