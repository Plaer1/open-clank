// Theme emoji asset pool shared by the emoji backgrounds (emoji drift, emoji
// rain, matrix rain's rare emoji mix): catalogue state, per-scene pools,
// preloading and the cached alpha glow.
import { backgroundRandom, shuffleBackground } from './shared.js';
import { getThemeEmojiAsset, getThemeEmojiCatalog, preloadThemeEmojiAssets, invalidateThemeEmojiAssets } from '../../themeEmojiAssets.js';
import { invalidateBackground } from '../background-canvas.js';
import { getBackgroundEffectControlValue } from './controls.js';

export let themeEmojiCatalogPromise = null;
export let themeEmojiCatalogueEpoch = 0;
export let themeEmojiCatalogueFailed = false;
// pattern id -> canvas id of each background that draws theme emoji; filled by the registry.
export const THEME_EMOJI_CANVAS_IDS = {};
// The account-hydration generation that a pool was selected for; set by theme.js.
let themeEmojiAuthority = 0;
export function setThemeEmojiAuthority(value) { themeEmojiAuthority = value; }

export const THEME_EMOJI_SCENE_POOL_SIZE = 64;
export const THEME_EMOJI_GLOW_CACHE_MAX_ENTRIES = THEME_EMOJI_SCENE_POOL_SIZE * 6;
export const THEME_EMOJI_GLOW_CACHE_PIXEL_BUDGET = 4_194_304;
export const THEME_EMOJI_GLOW_SOURCE_MAX_DIMENSION = 64;
export const THEME_EMOJI_GLOW_BLUR = 4;
export const THEME_EMOJI_GLOW_PADDING = 12;
export function invalidateThemeEmojiCatalogue() {
  themeEmojiCatalogPromise = null;
  themeEmojiCatalogueFailed = false;
  themeEmojiCatalogueEpoch += 1;
  invalidateThemeEmojiAssets();
}

export function canRenderThemeEmoji() {
  return !themeEmojiCatalogueFailed;
}

export function prepareThemeEmojiCatalog() {
  if (!canRenderThemeEmoji()) return null;
  if (!themeEmojiCatalogPromise) {
    const request = getThemeEmojiCatalog().catch(() => {
      if (themeEmojiCatalogPromise !== request) return [];
      themeEmojiCatalogPromise = null;
      themeEmojiCatalogueFailed = true;
      return [];
    });
    themeEmojiCatalogPromise = request;
  }
  return themeEmojiCatalogPromise;
}

export function sampleThemeEmojiCatalogueIds(catalogue, kind, requested) {
  const count = Math.max(0, Math.floor(requested));
  if (!count) return [];
  // Floyd's sample uses one draw per requested slot, not one per catalogue
  // entry. Only collect indices when a kind filter needs them.
  let indices;
  if (kind) {
    indices = [];
    for (let i = 0; i < catalogue.length; i++) {
      if (catalogue[i]?.kind === kind) indices.push(i);
    }
  }
  const size = indices ? indices.length : catalogue.length;
  const selected = [];
  const slots = new Set();
  for (let i = Math.max(0, size - count); i < size; i++) {
    const candidate = Math.floor(backgroundRandom() * (i + 1));
    const slot = slots.has(candidate) ? i : candidate;
    slots.add(slot);
    const id = catalogue[indices ? indices[slot] : slot]?.id;
    if (typeof id !== 'string' || !id) {
      // Malformed catalogues are rare. Resample from valid entries only.
      return sampleThemeEmojiCatalogueIds(catalogue.filter(e => typeof e?.id === 'string' && e.id), kind, count);
    }
    selected.push(id);
  }
  return selected;
}

export function themeEmojiPoolSignature(pattern) {
  return `${themeEmojiCatalogueEpoch}:${themeEmojiPoolSettings(pattern)}`;
}

export function themeEmojiPoolSettings(pattern) {
  const settings = getBackgroundEffectControlValue(pattern, 'useOneEmojiPool', true) ? 'unified'
    : `split:${getBackgroundEffectControlValue(pattern, 'emojiKitchenLikelihood', 50)}`;
  return winterEmojiDrift(pattern) ? `${settings}:winter` : settings;
}

export function winterEmojiDrift(pattern) {
  return pattern === 'clanker-emoji-drift' && document.documentElement.hasAttribute('data-buddy-winter');
}

export const SANTA_HAT_ID = /^k:(?:1f385_|[^_]+_1f385$)/;
export const santaDriftSlot = index => index % 3 === 1;

export function createThemeEmojiAssetPool(pattern, capacity = THEME_EMOJI_SCENE_POOL_SIZE, retainedPool = null) {
  const signature = themeEmojiPoolSignature(pattern);
  const settings = themeEmojiPoolSettings(pattern);
  const winter = winterEmojiDrift(pattern);
  const cataloguePromise = themeEmojiCatalogPromise || Promise.resolve([]);
  return cataloguePromise.then(allEntries => {
    const drift = pattern === 'clanker-emoji-drift';
    const santa = winter ? allEntries.filter(entry => SANTA_HAT_ID.test(entry.id)).map(entry => entry.id) : [];
    const catalogue = santa.length ? allEntries.filter(entry => !SANTA_HAT_ID.test(entry.id)) : allEntries;
    const unified = getBackgroundEffectControlValue(pattern, 'useOneEmojiPool', true);
    const likelihood = getBackgroundEffectControlValue(pattern, 'emojiKitchenLikelihood', 50) / 100;
    const pool = unified ? {
      type: 'unified', signature, settings,
      entries: sampleThemeEmojiCatalogueIds(catalogue, null, capacity),
    } : {
      type: 'split', signature, settings, likelihood,
      google: sampleThemeEmojiCatalogueIds(catalogue, 'google', likelihood >= 1 && (!drift || catalogue.some(entry => entry.kind === 'kitchen')) ? 0 : drift || likelihood <= 0 ? capacity : capacity / 2),
      kitchen: sampleThemeEmojiCatalogueIds(catalogue, 'kitchen', likelihood <= 0 ? 0 : drift || likelihood >= 1 ? capacity : capacity / 2),
    };
    if (!drift) {
      if (!retainedPool) return pool;
      const targets = new Set(themeEmojiPoolIds(retainedPool));
      const available = new Set();
      for (const entry of catalogue) {
        if (targets.has(entry.id)) available.add(entry.id);
        if (available.size === targets.size) break;
      }
      const keepAvailable = (previous, sampled) => [...new Set([
        ...previous.filter(id => available.has(id)), ...sampled,
      ])].slice(0, sampled.length);
      if (pool.type === 'unified') pool.entries = keepAvailable(retainedPool.entries, pool.entries);
      else {
        pool.google = keepAvailable(retainedPool.google, pool.google);
        pool.kitchen = keepAvailable(retainedPool.kitchen, pool.kitchen);
      }
      return pool;
    }
    // Metadata decks are bounded by particle capacity. Draw without replacement
    // while preserving the split pool's probability until a kind is exhausted.
    const shuffle = ids => shuffleBackground([...new Set(ids)]);
    const google = shuffle(unified ? pool.entries : pool.google);
    const kitchen = shuffle(unified ? [] : pool.kitchen);
    const entries = [];
    while (entries.length < capacity && (google.length || kitchen.length)) {
      const deck = kitchen.length && (!google.length || backgroundRandom() < likelihood) ? kitchen : google;
      entries.push(deck.pop());
    }
    const refreshPool = unified ? {
      type: 'unified', entries: catalogue.map(entry => entry.id),
    } : {
      type: 'split', likelihood,
      google: catalogue.filter(entry => entry.kind === 'google').map(entry => entry.id),
      kitchen: catalogue.filter(entry => entry.kind === 'kitchen').map(entry => entry.id),
    };
    // Reserve every third visible slot at any density. Reuse only after the
    // shuffled family deck runs out at the largest particle counts.
    const santaDeck = shuffle(santa);
    let regularIndex = 0, santaIndex = 0;
    const mixed = santaDeck.length ? Array.from({ length: capacity }, (_, index) =>
      santaDriftSlot(index) ? santaDeck[santaIndex++ % santaDeck.length] : entries[regularIndex++]) : entries;
    return { type: 'unified', signature, settings, entries: mixed, refreshPool, santa };
  });
}

export function themeEmojiPoolIds(pool) {
  if (!pool) return [];
  return pool.type === 'unified' ? pool.entries : [...pool.google, ...pool.kitchen];
}

// Draw each preloaded ID once before cycling. Keep source order intact for
// retained assignments. Large drift catalogues already exclude visible IDs.
const decks = new WeakMap();
function choose(ids) {
  const n = ids.length;
  if (n < 2) return ids[0] ?? null;
  if (n > THEME_EMOJI_SCENE_POOL_SIZE) return ids[Math.floor(backgroundRandom() * n)];
  let deck = decks.get(ids);
  if (!deck) {
    deck = { items: shuffleBackground(ids.slice()), next: 0 };
    decks.set(ids, deck);
  }
  if (deck.next === n) {
    const last = deck.items[n - 1];
    shuffleBackground(deck.items);
    if (deck.items[0] === last) {
      const j = 1 + Math.floor(backgroundRandom() * (n - 1));
      deck.items[0] = deck.items[j];
      deck.items[j] = last;
    }
    deck.next = 0;
  }
  return deck.items[deck.next++];
}

export function pickThemeEmojiAssetId(pool) {
  if (!pool) return null;
  if (pool.type === 'unified') return choose(pool.entries);
  if (pool.kitchen.length && backgroundRandom() < pool.likelihood) return choose(pool.kitchen);
  if (pool.google.length) return choose(pool.google);
  return choose(pool.kitchen);
}

export function queueThemeEmojiAssetPreload(scene, pattern, ids) {
  if (!scene || !Array.isArray(ids)) return;
  const canvasId = THEME_EMOJI_CANVAS_IDS[pattern];
  if (!canvasId) return;
  const selectedIds = new Set(ids.filter(id => typeof id === 'string' && id));
  const retained = new Map();
  const previous = scene.themeEmojiAssets instanceof Map ? scene.themeEmojiAssets : new Map();
  const toLoad = [];
  for (const id of selectedIds) {
    const dimension = scene.themeEmojiRasterDimension || 0;
    const existing = previous.get(id);
    const asset = existing && (existing.rasterMaxDimension || 0) === dimension
      ? existing : getThemeEmojiAsset(id, { maxDimension: dimension });
    if (asset) retained.set(id, asset);
    else {
      // Keep the existing sprite visible while a new quality tier loads.
      if (existing) retained.set(id, existing);
      toLoad.push(id);
    }
  }
  scene.themeEmojiAssets = retained;
  scene.themeEmojiLoadController?.abort();
  const loadController = new AbortController();
  scene.themeEmojiLoadController = loadController;
  if (!(scene.themeEmojiArrivals instanceof Map)) scene.themeEmojiArrivals = new Map();
  for (const id of scene.themeEmojiArrivals.keys()) if (!selectedIds.has(id)) scene.themeEmojiArrivals.delete(id);
  const sceneIsActive = () => {
    const canvas = document.getElementById(canvasId);
    return document.body.classList.contains(`bg-pattern-${pattern}`)
      && canvas?.isConnected && canvas.__backgroundScene === scene;
  };
  // Defer requests until after the current paint callback. Only selected
  // per-scene ids are fetched; the full catalogue is never preloaded.
  if (!toLoad.length) {
    if (sceneIsActive()) invalidateBackground();
    return;
  }
  Promise.resolve().then(() => sceneIsActive()
    ? preloadThemeEmojiAssets(toLoad, { concurrency: pattern === 'clanker-emoji-drift' ? 3 : 6, maxDimension: scene.themeEmojiRasterDimension || 0,
      signal: loadController.signal,
      onAsset: (asset, id) => {
        if (!asset || !sceneIsActive() || scene.themeEmojiLoadController !== loadController || !selectedIds.has(id)) return;
        retained.set(id, asset);
        if (!scene.themeEmojiArrivals.has(id)) scene.themeEmojiArrivals.set(id, performance.now());
        invalidateBackground();
      },
    }) : null)
    .then(assets => {
      if (!Array.isArray(assets) || !sceneIsActive()) return;
      const activeIds = new Set(themeEmojiPoolIds(scene.themeEmojiAssetPool));
      for (let index = 0; index < toLoad.length; index += 1) {
        const asset = assets[index];
        const id = toLoad[index];
        if (asset && activeIds.has(id) && asset.id === id) retained.set(id, asset);
      }
    }).catch(() => {}).finally(() => {
    if (sceneIsActive()) invalidateBackground();
  });
}

export function getThemeEmojiAssetForScene(scene, id) {
  if (!id) return null;
  if (scene.themeEmojiAssets instanceof Map && scene.themeEmojiAssets.has(id)) {
    return scene.themeEmojiAssets.get(id);
  }
  const asset = getThemeEmojiAsset(id, { maxDimension: scene.themeEmojiRasterDimension || 0 });
  if (!asset) return null;
  if (!(scene.themeEmojiAssets instanceof Map)) scene.themeEmojiAssets = new Map();
  if (scene.themeEmojiAssets.size >= (scene.shards?.length || THEME_EMOJI_SCENE_POOL_SIZE)) {
    scene.themeEmojiAssets.delete(scene.themeEmojiAssets.keys().next().value);
  }
  scene.themeEmojiAssets.set(id, asset);
  return asset;
}

export function disposeThemeEmojiGlowEntry(entry) {
  if (!entry?.canvas) return;
  try { entry.canvas.width = 0; entry.canvas.height = 0; } catch (_) { /* detached */ }
}

export function clearThemeEmojiGlowCache(scene) {
  const cache = scene.themeEmojiGlowCache;
  if (cache instanceof Map) {
    for (const entry of cache.values()) disposeThemeEmojiGlowEntry(entry);
    cache.clear();
  }
  const handle = scene.themeEmojiGlowIdleHandle;
  if (handle != null) {
    if (scene.themeEmojiGlowIdleType === 'idle' && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(handle);
    } else {
      window.clearTimeout(handle);
    }
  }
  scene.themeEmojiGlowCache = new Map();
  scene.themeEmojiGlowPixels = 0;
  scene.themeEmojiGlowPending = new Set();
  scene.themeEmojiGlowQueue = [];
  scene.themeEmojiGlowIdleHandle = null;
  scene.themeEmojiGlowIdleType = null;
}

export function rememberThemeEmojiGlow(scene, key, entry) {
  const cache = scene.themeEmojiGlowCache instanceof Map
    ? scene.themeEmojiGlowCache : (scene.themeEmojiGlowCache = new Map());
  if (cache.has(key)) {
    const previous = cache.get(key);
    cache.delete(key);
    scene.themeEmojiGlowPixels = Math.max(0, (scene.themeEmojiGlowPixels || 0) - (previous?.pixels || 0));
    if (previous !== entry) disposeThemeEmojiGlowEntry(previous);
  }
  cache.set(key, entry);
  scene.themeEmojiGlowPixels = (scene.themeEmojiGlowPixels || 0) + (entry?.pixels || 0);
  while (cache.size > THEME_EMOJI_GLOW_CACHE_MAX_ENTRIES
      || scene.themeEmojiGlowPixels > THEME_EMOJI_GLOW_CACHE_PIXEL_BUDGET) {
    const oldest = cache.entries().next().value;
    if (!oldest) break;
    cache.delete(oldest[0]);
    scene.themeEmojiGlowPixels = Math.max(0, scene.themeEmojiGlowPixels - (oldest[1]?.pixels || 0));
    disposeThemeEmojiGlowEntry(oldest[1]);
  }
}

export function buildThemeEmojiAlphaGlow(asset, color) {
  if (!asset?.image || !(asset.width > 0) || !(asset.height > 0)) return null;
  const scale = Math.min(
    1,
    THEME_EMOJI_GLOW_SOURCE_MAX_DIMENSION / Math.max(asset.width, asset.height),
  );
  const sourceWidth = Math.max(1, Math.round(asset.width * scale));
  const sourceHeight = Math.max(1, Math.round(asset.height * scale));
  const width = sourceWidth + THEME_EMOJI_GLOW_PADDING * 2;
  const height = sourceHeight + THEME_EMOJI_GLOW_PADDING * 2;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;
  try {
    if ('filter' in context) {
      context.filter = `blur(${THEME_EMOJI_GLOW_BLUR}px)`;
      context.drawImage(asset.image, THEME_EMOJI_GLOW_PADDING, THEME_EMOJI_GLOW_PADDING, sourceWidth, sourceHeight);
      context.filter = 'none';
    } else {
      context.shadowColor = '#fff';
      context.shadowBlur = THEME_EMOJI_GLOW_BLUR * 2;
      context.drawImage(asset.image, THEME_EMOJI_GLOW_PADDING, THEME_EMOJI_GLOW_PADDING, sourceWidth, sourceHeight);
      context.shadowBlur = 0;
      context.shadowColor = 'transparent';
    }
    context.globalCompositeOperation = 'source-in';
    context.fillStyle = color || '#62c7e8';
    context.fillRect(0, 0, width, height);
    context.globalCompositeOperation = 'source-over';
    return { canvas, sourceWidth, sourceHeight, pixels: width * height };
  } catch (_) {
    disposeThemeEmojiGlowEntry({ canvas });
    return null;
  }
}

export function scheduleThemeEmojiGlow(scene, asset, color, key) {
  const pending = scene.themeEmojiGlowPending instanceof Set
    ? scene.themeEmojiGlowPending : (scene.themeEmojiGlowPending = new Set());
  if (pending.has(key) || pending.size >= THEME_EMOJI_GLOW_CACHE_MAX_ENTRIES) return;
  pending.add(key);
  const queue = Array.isArray(scene.themeEmojiGlowQueue)
    ? scene.themeEmojiGlowQueue : (scene.themeEmojiGlowQueue = []);
  queue.push({ asset, color, key });

  const scheduleNext = () => {
    if (scene.themeEmojiGlowIdleHandle != null || !queue.length) return;
    const buildOne = () => {
      scene.themeEmojiGlowIdleHandle = null;
      scene.themeEmojiGlowIdleType = null;
      if (document.hidden) {
        // A later visible paint will request any glows it still needs.
        queue.length = 0;
        pending.clear();
        return;
      }
      const task = queue.shift();
      if (task) {
        pending.delete(task.key);
        const activeIds = themeEmojiPoolIds(scene.themeEmojiAssetPool);
        if (themeEmojiPoolSceneIsActive(scene, 'clanker-emoji-drift') && activeIds.includes(task.asset.id)) {
          const entry = buildThemeEmojiAlphaGlow(task.asset, task.color);
          rememberThemeEmojiGlow(scene, task.key, entry);
          if (entry) invalidateBackground();
        }
      }
      scheduleNext();
    };
    if (typeof window.requestIdleCallback === 'function') {
      scene.themeEmojiGlowIdleType = 'idle';
      scene.themeEmojiGlowIdleHandle = window.requestIdleCallback(buildOne, { timeout: 250 });
    } else {
      scene.themeEmojiGlowIdleType = 'timeout';
      scene.themeEmojiGlowIdleHandle = window.setTimeout(buildOne, 0);
    }
  };
  scheduleNext();
}

export function getThemeEmojiAlphaGlow(scene, asset, color) {
  if (!asset?.id) return null;
  const tint = String(color || '#62c7e8').trim().toLowerCase();
  const key = `${asset.id}\u0000${tint}`;
  const cache = scene.themeEmojiGlowCache instanceof Map
    ? scene.themeEmojiGlowCache : (scene.themeEmojiGlowCache = new Map());
  if (cache.has(key)) {
    const entry = cache.get(key);
    cache.delete(key);
    cache.set(key, entry);
    return entry;
  }
  scheduleThemeEmojiGlow(scene, asset, tint, key);
  return null;
}

export function themeEmojiPoolSceneIsActive(scene, pattern) {
  const canvasId = THEME_EMOJI_CANVAS_IDS[pattern];
  const canvas = canvasId && document.getElementById(canvasId);
  return document.body.classList.contains(`bg-pattern-${pattern}`)
    && canvas?.isConnected && canvas.__backgroundScene === scene;
}

export function clearThemeEmojiAssetAssignments(scene) {
  for (const shard of scene.shards || []) {
    shard.emojiAssetId = null;
    shard.emojiAsset = null;
    shard.driftReplacement = null;
    shard.driftDeparted = false;
    shard.driftArrivedAt = null;
  }
  for (const drop of scene.drops || []) {
    drop.trail.length = 0;
    drop.paintedAsset = null;
    drop.emojiAssetId = null;
    drop.themeEmojiAssetAssigned = false;
  }
}

export function assignThemeEmojiAssetIds(scene, pattern) {
  const pool = scene.themeEmojiAssetPool;
  if (pattern === 'clanker-emoji-drift') {
    const available = new Set(themeEmojiPoolIds(pool.refreshPool));
    for (const id of pool.santa) available.add(id);
    const retained = new Set();
    for (const shard of scene.shards) {
      if (available.has(shard.emojiAssetId)) retained.add(shard.emojiAssetId);
      else {
        shard.emojiAssetId = null;
        shard.emojiAsset = null;
        shard.driftDeparted = false;
        shard.driftArrivedAt = null;
      }
      if (!available.has(shard.driftReplacement?.id)) shard.driftReplacement = null;
    }
    const additions = pool.entries.filter(id => !retained.has(id));
    let cursor = 0;
    for (const shard of scene.shards) if (!shard.emojiAssetId) shard.emojiAssetId = additions[cursor++] ?? null;
    pool.entries = scene.shards.map(shard => shard.emojiAssetId);
    return;
  }
  const available = new Set(themeEmojiPoolIds(pool));
  for (const drop of scene.drops || []) {
    if (!drop.emoji) {
      drop.emojiAssetId = null;
      drop.themeEmojiAssetAssigned = false;
    } else if (!available.has(drop.emojiAssetId)) {
      drop.emojiAssetId = pickThemeEmojiAssetId(pool);
      drop.themeEmojiAssetAssigned = true;
    }
  }
}

export function requestThemeEmojiAssetPool(scene, pattern) {
  if (!scene || !canRenderThemeEmoji()) return;
  const drift = pattern === 'clanker-emoji-drift';
  const sameSettings = scene.themeEmojiAssetPool?.settings === themeEmojiPoolSettings(pattern);
  const authority = themeEmojiAuthority;
  const retainedRainPool = !drift && sameSettings && scene.themeEmojiPoolAuthority === authority
    ? scene.themeEmojiAssetPool : null;
  const retainPool = retainedRainPool || (drift && sameSettings);
  const signature = themeEmojiPoolSignature(pattern);
  if (scene.themeEmojiAssetPool?.signature === signature) return;
  if (scene.themeEmojiPoolRequestSignature === signature && scene.themeEmojiPoolLoading) return;
  prepareThemeEmojiCatalog();
  const requestId = (scene.themeEmojiPoolRequestId || 0) + 1;
  if (!retainPool) scene.themeEmojiLoadController?.abort();
  scene.themeEmojiPoolRequestId = requestId;
  scene.themeEmojiPoolRequestSignature = signature;
  scene.themeEmojiPoolLoading = true;
  if (!retainPool) {
    scene.themeEmojiAssetPool = null;
    clearThemeEmojiAssetAssignments(scene);
    if (drift) clearThemeEmojiGlowCache(scene);
  }
  createThemeEmojiAssetPool(pattern, drift ? scene.shards.length : THEME_EMOJI_SCENE_POOL_SIZE, retainedRainPool).then(pool => {
    if (scene.themeEmojiPoolRequestId !== requestId) return;
    scene.themeEmojiPoolLoading = false;
    if (themeEmojiCatalogueFailed || scene.themeEmojiPoolRequestSignature !== themeEmojiPoolSignature(pattern)
        || !themeEmojiPoolSceneIsActive(scene, pattern)) {
      scene.themeEmojiPoolRequestSignature = null;
      return;
    }
    scene.themeEmojiAssetPool = pool;
    scene.themeEmojiPoolAuthority = authority;
    assignThemeEmojiAssetIds(scene, pattern);
    if (drift) scene.themeEmojiActiveLoadKey = null;
    else queueThemeEmojiAssetPreload(scene, pattern, themeEmojiPoolIds(pool));
    invalidateBackground();
  }).catch(() => {
    if (scene.themeEmojiPoolRequestId === requestId) {
      scene.themeEmojiPoolRequestSignature = null;
      scene.themeEmojiPoolLoading = false;
    }
  });
}

export function reselectThemeEmojiAssets(pattern) {
  const canvasId = THEME_EMOJI_CANVAS_IDS[pattern];
  const canvas = canvasId && document.getElementById(canvasId);
  const scene = canvas?.__backgroundScene;
  if (!scene) return;
  const driftUnavailable = pattern === 'clanker-emoji-drift' && !canRenderThemeEmoji();
  const rainUnavailable = (pattern === 'clanker-emoji-rain' || pattern === 'clanker-matrix-rain')
    && (!canRenderThemeEmoji() || (pattern === 'clanker-matrix-rain'
      && !getBackgroundEffectControlValue(pattern, 'splashEmojiMix', false)));
  if (driftUnavailable || rainUnavailable) {
    scene.themeEmojiLoadController?.abort();
    scene.themeEmojiPoolRequestId = (scene.themeEmojiPoolRequestId || 0) + 1;
    scene.themeEmojiPoolRequestSignature = null;
    scene.themeEmojiPoolLoading = false;
    scene.themeEmojiAssetPool = null;
    scene.themeEmojiAssets = new Map();
    scene.themeEmojiArrivals?.clear();
    clearThemeEmojiAssetAssignments(scene);
    if (driftUnavailable) clearThemeEmojiGlowCache(scene);
    invalidateBackground();
    return;
  }
  requestThemeEmojiAssetPool(scene, pattern);
}
