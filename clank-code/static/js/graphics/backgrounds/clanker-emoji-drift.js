// Clanker Emoji Drift: theme emoji artwork drifting across the viewport.
import { backgroundRandom } from './shared.js';
import { preloadThemeEmojiAssets } from '../../themeEmojiAssets.js';
import { invalidateBackground } from '../background-canvas.js';
import { nativeDriftSprite, releaseNativeSprites } from '../drift-sprites.js';
import { CLANKER_EMOJI_POOL_CONTROLS, withClankerAdvancedSettings } from './controls.js';
import { DRIFT_CONTROLS, buildClankerDriftScene, clankerDriftControls, clankerDriftFrame, clankerDriftState } from './drift.js';
import {
  THEME_EMOJI_GLOW_PADDING, THEME_EMOJI_GLOW_SOURCE_MAX_DIMENSION, clearThemeEmojiGlowCache,
  getThemeEmojiAlphaGlow, getThemeEmojiAssetForScene, pickThemeEmojiAssetId, queueThemeEmojiAssetPreload,
  requestThemeEmojiAssetPool, santaDriftSlot, themeEmojiPoolSceneIsActive,
} from './emoji-pool.js';

export const controls = withClankerAdvancedSettings([
  ...DRIFT_CONTROLS.map(control => control.key === 'driftSpeed'
    ? { ...control, min: 0, max: 200 } : control),
  ...CLANKER_EMOJI_POOL_CONTROLS,
]);

function resizeClankerEmojiDriftScene(scene, width, height) {
  // Shrinking the viewport is layout, not a particle departure. Keep visible
  // positions; bring fully clipped particles back in with their same artwork.
  for (const shard of scene.shards) {
    if (shard.driftDeparted) continue;
    const halfWidth = shard.driftHalfWidth || 32;
    const halfHeight = shard.driftHalfHeight || 32;
    const x = Number.isFinite(shard.renderX) ? shard.renderX : shard.x;
    const y = Number.isFinite(shard.renderY) ? shard.renderY : shard.y;
    const insetX = Math.min(width / 2, halfWidth);
    const insetY = Math.min(height / 2, halfHeight);
    const nextX = x + halfWidth < 0 || x - halfWidth > width
      ? Math.max(insetX, Math.min(width - insetX, x)) : x;
    const nextY = y + halfHeight < 0 || y - halfHeight > height
      ? Math.max(insetY, Math.min(height - insetY, y)) : y;
    shard.x += nextX - x;
    shard.y += nextY - y;
    shard.renderX = nextX;
    shard.renderY = nextY;
  }
  scene.driftResizePending = false;
}

function ensureDriftEmojiAssets(scene, count, size, controls, time, width, height) {
  const pool = scene.themeEmojiAssetPool;
  if (!pool || !count) return;
  if (scene.driftResizePending) return;
  // Match large sprites and DPR when possible, with <=16M scene-owned pixels
  // even at the 720-particle ceiling. Rain retains its existing source images.
  const desired = Math.ceil((9 + 5 * controls.sizeVariation) * size * 2.3 * Math.min(window.devicePixelRatio || 1, 2));
  // Keep one raster tier for this particle population so visible artwork is
  // never replaced by another raster while resizing or changing effect size.
  const dimension = scene.themeEmojiRasterDimension || Math.min(256,
    Math.floor(Math.sqrt(16 * 1024 * 1024 / scene.shards.length)), Math.max(128, desired));
  const key = `${count}:${dimension}`;
  if (scene.themeEmojiActiveLoadKey !== key) {
    scene.themeEmojiActiveLoadKey = key;
    scene.themeEmojiRasterDimension = dimension;
    queueThemeEmojiAssetPreload(scene, 'clanker-emoji-drift', scene.shards.slice(0, count).map(shard => shard.emojiAssetId));
  }
  // An async preload may finish during resize. Apply only after geometry has
  // settled, and start its fade at the actual spawn rather than fetch time.
  for (let index = 0; index < count; index += 1) {
    const shard = scene.shards[index];
    const asset = shard.driftReplacement;
    if (!asset) continue;
    const previousId = shard.emojiAssetId;
    shard.emojiAssetId = asset.id;
    shard.emojiAsset = asset;
    pool.entries[index] = asset.id;
    const insetX = Math.min(width / 2, shard.driftHalfWidth || 32);
    const insetY = Math.min(height / 2, shard.driftHalfHeight || 32);
    shard.x = insetX + backgroundRandom() * (width - insetX * 2);
    shard.y = insetY + backgroundRandom() * (height - insetY * 2);
    shard.renderX = shard.x;
    shard.renderY = shard.y;
    shard.driftDeparted = false;
    shard.driftReplacement = null;
    shard.driftArrivedAt = performance.now();
    if (!scene.shards.some(item => item.emojiAssetId === previousId)) scene.themeEmojiAssets.delete(previousId);
    scene.themeEmojiAssets.set(asset.id, asset);
    scene.themeEmojiArrivals?.delete(previousId);
  }
  if (scene.themeEmojiRefreshLoading || time < (scene.themeEmojiRefreshAt || 0)) return;
  const index = scene.shards.slice(0, count).findIndex(shard => shard.driftDeparted);
  // Never replace a visible or temporarily unloaded identity on a timer.
  if (index < 0) return;
  const assigned = new Set(scene.shards.map(shard => shard.emojiAssetId));
  for (const shard of scene.shards) if (shard.driftReplacement) assigned.add(shard.driftReplacement.id);
  let id = null;
  const santa = pool.santa.length && santaDriftSlot(index) ? pool.santa : null;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const candidate = santa ? santa[Math.floor(backgroundRandom() * santa.length)] : pickThemeEmojiAssetId(pool.refreshPool);
    if (candidate && !assigned.has(candidate)) { id = candidate; break; }
  }
  if (!id) {
    const shard = scene.shards[index];
    if (shard.emojiAsset) {
      shard.driftReplacement = shard.emojiAsset;
      invalidateBackground();
    }
    scene.themeEmojiRefreshAt = time + 2000;
    return;
  }
  scene.themeEmojiRefreshLoading = true;
  const shard = scene.shards[index];
  // The previous artwork has fully departed before this request is launched.
  preloadThemeEmojiAssets([id], { concurrency: 1, maxDimension: dimension,
    signal: scene.themeEmojiLoadController?.signal }).then(([asset]) => {
    if (!asset || !themeEmojiPoolSceneIsActive(scene, 'clanker-emoji-drift')
        || scene.themeEmojiAssetPool !== pool || scene.themeEmojiActiveLoadKey !== key) return;
    shard.driftReplacement = asset;
    scene.themeEmojiRefreshAt = 0;
    invalidateBackground();
  }).catch(() => {}).finally(() => {
    scene.themeEmojiRefreshLoading = false;
    if (!shard.driftReplacement) scene.themeEmojiRefreshAt = time + 2000;
  });
}

export function create() {
  return {
    releaseScene: scene => { clearThemeEmojiGlowCache(scene); releaseNativeSprites(scene.nativeSprites); },
    build: config => {
      const scene = buildClankerDriftScene(config);
      scene.nativeSprites = new Map();
      requestThemeEmojiAssetPool(scene, 'clanker-emoji-drift');
      return scene;
    },
    resizeScene: resizeClankerEmojiDriftScene,
    draw: (ctx, { width, height, time, delta, reduced, scene, intensity, size, colors }) => {
      const controls = clankerDriftControls('clanker-emoji-drift');
      const renderTime = reduced ? 0 : time;
      const driftFrame = clankerDriftFrame(delta);
      ctx.imageSmoothingEnabled = true;
      const count = Math.min(scene.shards.length, Math.round(scene.baseCount * controls.totalQuantity));
      ensureDriftEmojiAssets(scene, count, size, controls, renderTime, width, height);
      const now = performance.now();
      // Spread a lightweight preview through the field while full-resolution
      // artwork streams in. Every ready slot renders at the selected density.
      const previewStride = Math.max(1, Math.ceil(count / 64));
      for (let index = 0; index < count; index += 1) {
        const shard = scene.shards[index];
        if (shard.driftDeparted) continue;
        if (shard.emojiAsset?.id !== shard.emojiAssetId) shard.emojiAsset = null;
        const artwork = shard.emojiAsset || getThemeEmojiAssetForScene(scene, shard.emojiAssetId);
        if (!shard.emojiAsset && artwork && shard.nativeEmojiVisible) shard.nativeEmojiFadeAt = now;
        shard.emojiAsset = artwork;
        const previewSlot = index % previewStride === 0;
        shard.nativeEmojiVisible = !artwork && previewSlot;
        if (!artwork) shard.nativeEmojiFadeAt = null;
        const nativeAlpha = !artwork ? 1 : reduced || shard.nativeEmojiFadeAt == null
          ? 0 : Math.max(0, 1 - (now - shard.nativeEmojiFadeAt) / 220);
        const native = previewSlot && nativeAlpha > 0 ? nativeDriftSprite(scene.nativeSprites, index / previewStride) : null;
        const asset = artwork || native;
        if (!asset?.image || !asset.width || !asset.height) continue;
        const moving = !reduced && !scene.driftResizePending && controls.driftSpeed > 0;
        // Retain this lifetime's original excursion size, including saved slow
        // speeds; changing speed advances phase without scaling visible offsets.
        if (shard.driftMotionAmplitude == null && controls.driftSpeed > 0) {
          shard.driftMotionAmplitude = controls.driftSpeed
            * (1 + (shard.driftSpeedNoise * 2 - 1) * controls.driftSpeedVariation * .65);
        }
        if (moving) {
          // Variation is the sole speed spread: 0 is uniform, 100 gives stable
          // 0.1–1.9x slow/fast particles around the same mean base movement.
          const speedScale = .9 * controls.driftSpeed
            * (1 + (shard.driftSpeedNoise * 2 - 1) * controls.driftSpeedVariation * .9);
          const speed = 7.5 * size * speedScale;
          const heading = shard.phase;
          shard.x += Math.cos(heading) * speed * driftFrame.elapsed / 1000;
          shard.y += Math.sin(heading) * speed * driftFrame.elapsed / 1000;
          shard.driftMotionTime = (shard.driftMotionTime || 0) + driftFrame.elapsed * speedScale;
        }
        const { x, y, radius, bright, alphaScale, rotation } = clankerDriftState(shard, index,
          renderTime, size, controls, moving ? driftFrame.lerp : 0, driftFrame.elapsed, shard.driftMotionTime || 0);
        const imageHeight = Math.max(12, radius * 2.3);
        const imageWidth = imageHeight * asset.width / asset.height;
        const absCos = Math.abs(Math.cos(rotation));
        const absSin = Math.abs(Math.sin(rotation));
        const glow = bright && artwork ? getThemeEmojiAlphaGlow(scene, artwork, colors[shard.color]) : null;
        // Reserve the full glow footprint even before its idle raster finishes.
        const glowScale = Math.min(1, THEME_EMOJI_GLOW_SOURCE_MAX_DIMENSION / Math.max(asset.width, asset.height));
        const sourceWidth = Math.max(1, Math.round(asset.width * glowScale));
        const sourceHeight = Math.max(1, Math.round(asset.height * glowScale));
        const glowWidth = glow?.canvas ? imageWidth * glow.canvas.width / glow.sourceWidth
          : imageWidth * (bright ? 1 + THEME_EMOJI_GLOW_PADDING * 2 / sourceWidth : 1);
        const glowHeight = glow?.canvas ? imageHeight * glow.canvas.height / glow.sourceHeight
          : imageHeight * (bright ? 1 + THEME_EMOJI_GLOW_PADDING * 2 / sourceHeight : 1);
        const rotatedHalfWidth = (absCos * glowWidth + absSin * glowHeight) / 2;
        const rotatedHalfHeight = (absSin * glowWidth + absCos * glowHeight) / 2;
        shard.driftHalfWidth = rotatedHalfWidth;
        shard.driftHalfHeight = rotatedHalfHeight;
        const outside = x + rotatedHalfWidth < 0 || x - rotatedHalfWidth > width
          || y + rotatedHalfHeight < 0 || y - rotatedHalfHeight > height;
        if (outside && !reduced && !scene.driftResizePending && driftFrame.elapsed > 0) {
          if (artwork) shard.driftDeparted = true;
          else {
            // A native-only slot wraps without waiting for an artwork request.
            const spanX = width + 2 * rotatedHalfWidth;
            const spanY = height + 2 * rotatedHalfHeight;
            const shiftX = x + rotatedHalfWidth < 0 ? spanX : x - rotatedHalfWidth > width ? -spanX : 0;
            const shiftY = y + rotatedHalfHeight < 0 ? spanY : y - rotatedHalfHeight > height ? -spanY : 0;
            shard.x += shiftX;
            shard.y += shiftY;
            shard.renderX += shiftX;
            shard.renderY += shiftY;
          }
          continue;
        }
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rotation);
        const alpha = Math.min(1, intensity * alphaScale * (bright ? .78 : .34));
        if (native) {
          ctx.globalAlpha = alpha * nativeAlpha;
          ctx.drawImage(native.image, -imageHeight / 2, -imageHeight / 2, imageHeight, imageHeight);
        }
        const arrived = shard.driftArrivedAt ?? scene.themeEmojiArrivals?.get(artwork?.id);
        const arrivalAlpha = reduced || arrived == null ? 1 : Math.min(1, Math.max(0, (now - arrived) / (shard.driftArrivedAt == null ? 180 : 800)));
        const drawAlpha = alpha * Math.min(1 - nativeAlpha, arrivalAlpha);
        if (glow?.canvas) {
          ctx.globalAlpha = drawAlpha * .34;
          ctx.drawImage(glow.canvas, -glowWidth / 2, -glowHeight / 2, glowWidth, glowHeight);
        }
        if (artwork) {
          ctx.globalAlpha = drawAlpha;
          ctx.drawImage(artwork.image, -imageWidth / 2, -imageHeight / 2, imageWidth, imageHeight);
        }
        ctx.restore();
      }
    },
  };
}
