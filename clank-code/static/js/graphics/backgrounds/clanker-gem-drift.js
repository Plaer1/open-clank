// Clanker Gem Drift: faceted shards drifting and turning in place.
import { rasterGem } from '../drift-sprites.js';
import { releaseCanvas } from '../surfaceBudget.js';
import { withClankerAdvancedSettings } from './controls.js';
import { clankerEdgeAlpha } from './shared.js';
import { DRIFT_CONTROLS, buildClankerDriftScene, clankerDriftControls, clankerDriftFrame, clankerDriftState } from './drift.js';

export const controls = withClankerAdvancedSettings(DRIFT_CONTROLS);

function releaseGemRasters(scene) {
  if (scene.gemRasters) {
    for (const sprite of scene.gemRasters.values()) releaseCanvas(sprite.canvas);
    scene.gemRasters.clear();
  }
  // A new map, so every shard looks its sprite up again.
  scene.gemRasters = new Map();
  scene.gemRasterStyle = null;
}

export function create() {
  return {
    build: buildClankerDriftScene,
    releaseScene: releaseGemRasters,
    draw: (ctx, { width, height, time, delta, reduced, scene, intensity, size, colors, outline }) => {
      const controls = clankerDriftControls('clanker-gem-drift');
      const renderTime = reduced ? 0 : time;
      const driftFrame = clankerDriftFrame(delta);
      const canvasBounds = { left: 0, top: 0, right: width, bottom: height };
      const count = Math.min(scene.shards.length, Math.round(scene.baseCount * controls.totalQuantity));
      const paintOpacity = intensity * controls.middleIntensity * (1 + controls.intensityVariation * .28);
      if (!paintOpacity) return;
      const pixelsPerUnit = size * Math.min(window.devicePixelRatio || 1, 2);
      const style = `${colors.join('|')}:${outline}:${paintOpacity}:${pixelsPerUnit}`;
      if (scene.gemRasterStyle !== style) {
        releaseGemRasters(scene);
        scene.gemRasterStyle = style;
      }
      const rasters = scene.gemRasters;
      for (let index = 0; index < count; index += 1) {
        const shard = scene.shards[index];
        const { x, y, radius, bright, alphaScale, rotation } = clankerDriftState(shard, index, renderTime, size, controls, driftFrame.lerp, driftFrame.elapsed);
        const extent = radius * Math.max(1, shard.stretch) + (bright ? 12 : 3) * size;
        const edgeAlpha = clankerEdgeAlpha(x, y, extent, canvasBounds);
        if (!edgeAlpha) continue;
        // A scene uses only 12 shape/color pairs and 11 radius tiers. Keep
        // vector paths and shadows out of the animation loop after rasterizing.
        const radiusTier = Math.round(radius / size);
        // The shard remembers its sprite; the keyed lookup runs only when its
        // tier or glow changed or the rasters were rebuilt.
        let sprite = shard.gemSprite;
        if (shard.gemRasters !== rasters || shard.gemTier !== radiusTier || shard.gemBright !== bright) {
          const key = `${shard.shape}:${shard.color}:${radiusTier}:${Number(bright)}`;
          sprite = rasters.get(key);
          if (!sprite) {
            sprite = rasterGem(shard, radiusTier, bright, colors, outline, paintOpacity, pixelsPerUnit);
            if (!sprite) continue;
            rasters.set(key, sprite);
          }
          shard.gemSprite = sprite;
          shard.gemRasters = rasters;
          shard.gemTier = radiusTier;
          shard.gemBright = bright;
        }
        const half = sprite.half * radius / radiusTier;
        // Placed with translate and rotate: one composed setTransform is a few
        // calls cheaper but moved about 600 edge pixels in a measured frame.
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rotation);
        ctx.globalAlpha = Math.min(1, intensity * alphaScale / paintOpacity) * edgeAlpha;
        ctx.drawImage(sprite.canvas, -half * shard.stretch, -half, half * 2 * shard.stretch, half * 2);
        ctx.restore();
      }
    },
  };
}
