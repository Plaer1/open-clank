// Descriptors resolve to verified packaged or consent-scoped local artwork.
const MAX_DECODED_PIXELS = 16 * 1024 * 1024;
const SVG_MEDIA_TYPE = 'image/svg+xml';
const SUPPORTED_IMAGE_TYPES = new Set(['image/png', 'image/webp', SVG_MEDIA_TYPE]);
let catalogPromise = null;
let catalogIndexPromise = null;
const loaded = new Map();
const pending = new Map();
let decodedPixels = 0;
let activeLoads = 0;
const loadWaiters = [];
let catalogState = 'loading';
let cacheEpoch = 0;
let batchSize = 0;
const BATCH_MIME = 'application/vnd.openclank.emoji-batch';

// Defer URL creation. A scene samples a few dozen of ~150,000 entries.
class Artwork {
  constructor(id, kind, suffix) {
    this.id = id;
    this.kind = kind;
    this.suffix = suffix;
  }
  get src() { return `/api/theme-emoji/${this.kind}/${encodeURIComponent(this.id)}${this.suffix}`; }
}

export function invalidateThemeEmojiAssets() {
  cacheEpoch++;
  batchSize = 0;
  catalogPromise = null;
  catalogIndexPromise = null;
  loaded.clear();
  pending.clear();
  decodedPixels = 0;
  catalogState = 'loading';
}


async function fetchLocal(url, json = false) {
  let response;
  try {
    response = await fetch(url, { credentials: 'same-origin' });
  } catch (cause) {
    const error = new Error('Local emoji catalogue request was interrupted', { cause });
    error.transient = true;
    error.connectionInterrupted = true;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(`Local emoji catalogue request failed (${response.status})`);
    error.transient = response.status === 502 || response.status === 504;
    error.authenticationRequired = response.status === 401 || response.status === 403;
    throw error;
  }
  return json ? response.json() : response.text();
}

export function getThemeEmojiCatalog() {
  if (!catalogPromise) {
    catalogState = 'loading';
    const epoch = cacheEpoch;
    const request = Promise.allSettled([
      fetchLocal('/api/theme-emoji/google/catalog', true),
      fetchLocal('/api/theme-emoji/kitchen/catalog'),
    ]).then(([googleResult, kitchenResult]) => {
      if (epoch !== cacheEpoch) throw new DOMException('Emoji catalogue changed', 'AbortError');
      const google = googleResult.value?.entries;
      const params = new URLSearchParams();
      if (googleResult.value?.packRevision) params.set('pack', googleResult.value.packRevision);
      const suffix = params.size ? `?${params}` : '';
      const kitchen = kitchenResult.value?.split(/\r?\n/).filter(Boolean) || [];
      const batch = googleResult.value?.batchSize;
      batchSize = Number.isInteger(batch) && batch > 1 ? Math.min(24, batch) : 0;
      const entries = (Array.isArray(google) ? google : []).map(entry => new Artwork(entry.id, 'google', suffix));
      for (const id of kitchen) entries.push(new Artwork(id, 'kitchen', suffix));
      if (!entries.length) throw googleResult.reason || kitchenResult.reason || new Error('Emoji catalogue is empty');
      catalogState = 'ready';
      return entries;
    }).catch(error => {
      if (epoch === cacheEpoch) {
        catalogPromise = null;
        catalogState = error.authenticationRequired ? 'authentication-required'
          : error.transient ? 'interrupted' : 'unavailable';
      }
      throw error;
    });
    catalogPromise = request;
  }
  return catalogPromise;
}

export function getThemeEmojiCatalogStatus() {
  return { kitchen: catalogState, local: true };
}

function acquireLoadSlot(signal) {
  if (signal?.aborted) return Promise.resolve(false);
  if (activeLoads < 6) { activeLoads++; return Promise.resolve(true); }
  return new Promise(resolve => loadWaiters.push({ resolve, signal }));
}

function releaseLoadSlot() {
  while (loadWaiters.length) {
    const next = loadWaiters.shift();
    if (next.signal?.aborted) { next.resolve(false); continue; }
    next.resolve(true);
    return;
  }
  activeLoads = Math.max(0, activeLoads - 1);
}

function getCatalogIndex() {
  if (!catalogIndexPromise) {
    const epoch = cacheEpoch;
    catalogIndexPromise = getThemeEmojiCatalog()
      .then(entries => new Map(entries.map(entry => [entry.id, entry])))
      .catch(error => { if (epoch === cacheEpoch) catalogIndexPromise = null; throw error; });
  }
  return catalogIndexPromise;
}

function trimDecodedCache() {
  while (decodedPixels > MAX_DECODED_PIXELS && loaded.size > 1) {
    const key = loaded.keys().next().value;
    const asset = loaded.get(key);
    loaded.delete(key);
    decodedPixels = Math.max(0, decodedPixels - asset.width * asset.height);
  }
}

function rasterCacheKey(id, maxDimension) {
  return `${id}:${maxDimension}`;
}

async function fetchBatch(ids, signal) {
  const query = new URLSearchParams({ids:ids.join(',')});
  const response = await fetch('/api/theme-emoji/batch?' + query, {
    mode:'same-origin', credentials:'same-origin', redirect:'error', signal,
  });
  // An older server or a large SVG batch can still use the individual URLs.
  if ([404, 413, 414].includes(response.status)) return null;
  if (!response.ok || response.headers.get('Content-Type')?.split(';')[0] !== BATCH_MIME) {
    throw new Error(`Emoji batch request failed (${response.status})`);
  }
  const data = new DataView(await response.arrayBuffer());
  if (data.byteLength < 4 || data.byteLength > 2097152 || data.getUint32(0) !== 0x4f434231) {
    throw new Error('Invalid emoji batch');
  }
  const blobs = new Map();
  let cursor = 4;
  for (const id of ids) {
    if (cursor + 5 > data.byteLength) throw new Error('Missing emoji frame');
    const type = [null, 'image/webp', SVG_MEDIA_TYPE][data.getUint8(cursor)];
    const size = data.getUint32(cursor + 1);
    cursor += 5;
    if (!type || !size || cursor + size > data.byteLength) throw new Error('Invalid emoji frame');
    blobs.set(id, new Blob([new Uint8Array(data.buffer, cursor, size)], {type}));
    cursor += size;
  }
  if (cursor !== data.byteLength) throw new Error('Unexpected trailing emoji data');
  return blobs;
}

function groupMisses(queue, maxDimension, signal) {
  const batches = new Map();
  if (!batchSize || queue.length < 2) return batches;
  const misses = new Set();
  for (const {id} of queue) {
    const key = rasterCacheKey(id, maxDimension);
    if (!loaded.has(key) && !pending.has(key)) misses.add(id);
  }
  const ids = [...misses];
  for (let i = 0; i + 1 < ids.length; i += batchSize) {
    const group = ids.slice(i, i + batchSize);
    let promise;
    // Start only as a decode slot becomes available. Drop each frame after use.
    const take = async id => {
      const frames = await (promise ??= fetchBatch(group, signal));
      const blob = frames?.get(id);
      frames?.delete(id);
      return blob;
    };
    for (const id of group) batches.set(id, take);
  }
  return batches;
}

function loadImage(entry, maxDimension, signal, take) {
  const cached = getThemeEmojiAsset(entry.id, { maxDimension });
  if (cached) return Promise.resolve(cached);
  const key = rasterCacheKey(entry.id, maxDimension);
  const existing = pending.get(key);
  if (existing && !existing.signal?.aborted) return existing.promise;
  const task = { signal, promise: null };
  const epoch = cacheEpoch;
  task.promise = (async () => {
    const acquired = await acquireLoadSlot(signal);
    if (!acquired) return null;
    const image = new Image();
    let sourceUrl = null;
    let abort;
    try {
      if (signal?.aborted || epoch !== cacheEpoch) return null;
      let blob = take ? await take(entry.id) : null;
      if (!blob) {
        const response = await fetch(entry.src, { mode: 'same-origin', credentials: 'same-origin', redirect: 'error', signal });
        if (!response.ok) throw new Error(`Emoji artwork request failed (${response.status})`);
        blob = await response.blob();
      }
      const mime = blob.type.split(';', 1)[0].trim().toLowerCase();
      if (!SUPPORTED_IMAGE_TYPES.has(mime)) throw new Error('Unsupported emoji artwork type');
      if (signal?.aborted || epoch !== cacheEpoch) return null;
      sourceUrl = URL.createObjectURL(blob);
      const aborted = new Promise((_, reject) => {
        abort = () => reject(new DOMException('Emoji scene disposed', 'AbortError'));
      });
      signal?.addEventListener('abort', abort, { once: true });
      image.decoding = 'async';
      // Keep SVG markup inside the browser's image decoder. Nothing from
      // the response enters the document tree or runs as SVG document code.
      image.src = sourceUrl;
      // A cancelled decoder is not required to settle promptly in every
      // browser. Scene abort must independently release the global slot.
      await Promise.race([image.decode(), aborted]);
      if (signal?.aborted || epoch !== cacheEpoch) return null;
      const width = image.naturalWidth;
      const height = image.naturalHeight;
      if (!width || !height) throw new Error('Emoji artwork has empty bounds');
      const longestSide = Math.max(width, height);
      const scale = mime === SVG_MEDIA_TYPE ? (maxDimension || 128) / longestSide
        : Math.min(1, (maxDimension || longestSide) / longestSide);
      const rasterWidth = Math.max(1, Math.round(width * scale));
      const rasterHeight = Math.max(1, Math.round(height * scale));
      const drawable = document.createElement('canvas');
      drawable.width = rasterWidth;
      drawable.height = rasterHeight;
      const ctx = drawable.getContext('2d');
      if (!ctx) throw new Error('Emoji raster context unavailable');
      ctx.drawImage(image, 0, 0, rasterWidth, rasterHeight);
      const asset = { id: entry.id, kind: entry.kind, image: drawable, width: rasterWidth,
        height: rasterHeight, aspectRatio: rasterWidth / rasterHeight, rasterMaxDimension: maxDimension };
      loaded.set(key, asset);
      decodedPixels += rasterWidth * rasterHeight;
      trimDecodedCache();
      return asset;
    } catch (error) {
      if (!signal?.aborted) console.error('Emoji artwork image could not be decoded', entry.id, error);
      return null;
    } finally {
      if (abort) signal?.removeEventListener('abort', abort);
      if (sourceUrl) {
        image.removeAttribute('src');
        URL.revokeObjectURL(sourceUrl);
      }
      releaseLoadSlot();
    }
  })().finally(() => { if (pending.get(key) === task) pending.delete(key); });
  pending.set(key, task);
  return task.promise;
}

export async function preloadThemeEmojiAssets(ids, { concurrency = 6, maxDimension = 0, signal, onAsset } = {}) {
  maxDimension = Math.max(0, Math.min(512, Math.floor(Number(maxDimension) || 0)));
  const epoch = cacheEpoch;
  const byId = await getCatalogIndex();
  const results = new Array(ids.length).fill(null);
  const queue = ids.map((id, index) => ({ id, index })).filter(item => byId.has(item.id));
  const batches = groupMisses(queue, maxDimension, signal);
  let cursor = 0;
  const workers = Math.max(1, Math.min(6, Math.floor(Number(concurrency) || 6), queue.length || 1));
  await Promise.all(Array.from({ length: workers }, async () => {
    while (!signal?.aborted && epoch === cacheEpoch && cursor < queue.length) {
      const item = queue[cursor++];
      const asset = await loadImage(byId.get(item.id), maxDimension, signal, batches.get(item.id));
      results[item.index] = asset;
      if (!signal?.aborted && epoch === cacheEpoch && typeof onAsset === 'function') onAsset(asset, item.id, item.index);
    }
  }));
  return results;
}

export function getThemeEmojiAsset(id, { maxDimension = 0 } = {}) {
  const key = rasterCacheKey(id, maxDimension);
  const asset = loaded.get(key);
  if (!asset) return null;
  loaded.delete(key);
  loaded.set(key, asset);
  return asset;
}
