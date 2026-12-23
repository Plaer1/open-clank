// Scene, controls and per-shard motion shared by Gem Drift and Emoji Drift.
import { easingAlpha } from '../scene-owner.js';
import { getBackgroundEffectControlValue } from './controls.js';
import { clankerNoise } from './shared.js';

export const DRIFT_CONTROLS = [
  { key: 'driftSpeed', label: 'Drift speed', min: 25, max: 500, step: 5, default: 100, unit: '%' },
  { key: 'driftSpeedVariation', label: 'Drift speed variation', min: 0, max: 100, step: 1, default: 20, unit: '%' },
  { key: 'gemSizeVariation', label: 'Size variation', min: 0, max: 999, step: 1, default: 100, unit: '%' },
  { key: 'intensityVariation', label: 'Intensity variation', min: 0, max: 999, step: 1, default: 100, unit: '%' },
  { key: 'middleIntensity', label: 'Middle intensity', min: 0, max: 200, step: 1, default: 100, unit: '%' },
  { key: 'totalQuantity', label: 'Total quantity', min: 0, max: 250, step: 5, default: 100, unit: '%' },
  { key: 'glowLikelihood', label: 'Glow likelihood', min: 0, max: 100, step: 1, default: 11, unit: '%' },
  { key: 'rotationLikelihood', label: 'Rotation likelihood', min: 0, max: 100, step: 1, default: 35, unit: '%' },
  { key: 'rotationSpeed', label: 'Rotation speed', min: 0, max: 500, step: 5, default: 100, unit: '%' },
  { key: 'rotationSpeedVariation', label: 'Rotation speed variation', min: 0, max: 100, step: 1, default: 30, unit: '%' },
];

export function buildClankerDriftScene({ width, height, size, safeBounds }) {
  const baseCount = Math.max(140, Math.ceil(width * height / 5600));
  const count = Math.min(720, Math.ceil(baseCount * 2.5));
  const scene = {
    baseCount,
    themeEmojiAssetPool: null,
    shards: Array.from({ length: count }, (_, index) => {
      const seed = index * 67 + 11;
      return {
        x: safeBounds.left + clankerNoise(seed) * safeBounds.width,
        y: safeBounds.top + clankerNoise(seed + 5) * safeBounds.height,
        baseRadius: 9,
        radiusNoise: clankerNoise(seed + 9) * 2 - 1,
        stretch: .7 + clankerNoise(seed + 13) * .55,
        rotation: clankerNoise(seed + 17) * Math.PI * 2,
        angle: 0,
        color: Math.floor(clankerNoise(seed + 7) * 6),
        shape: Math.floor(clankerNoise(seed + 15) * 4),
        phase: clankerNoise(seed + 23) * Math.PI * 2,
        drift: (3 + clankerNoise(seed + 29) * 9) * size,
        driftSpeedNoise: clankerNoise(seed + 43),
        rotationNoise: clankerNoise(seed + 47),
        rotationSpeedNoise: clankerNoise(seed + 53),
        rotationDirection: clankerNoise(seed + 59) < .5 ? -1 : 1,
        glowNoise: clankerNoise(seed + 31),
        intensityNoise: clankerNoise(seed + 37) * 2 - 1,
        emojiAssetId: null,
      };
    }),
  };
  return scene;
}

export function clankerDriftControls(pattern) {
  return {
    driftSpeed: getBackgroundEffectControlValue(pattern, 'driftSpeed', 100) / 100,
    driftSpeedVariation: getBackgroundEffectControlValue(pattern, 'driftSpeedVariation', 20) / 100,
    sizeVariation: getBackgroundEffectControlValue(pattern, 'gemSizeVariation', 100) / 100,
    intensityVariation: getBackgroundEffectControlValue(pattern, 'intensityVariation', 100) / 100,
    middleIntensity: getBackgroundEffectControlValue(pattern, 'middleIntensity', 100) / 100,
    totalQuantity: getBackgroundEffectControlValue(pattern, 'totalQuantity', 100) / 100,
    glowLikelihood: getBackgroundEffectControlValue(pattern, 'glowLikelihood', 11) / 100,
    rotationLikelihood: getBackgroundEffectControlValue(pattern, 'rotationLikelihood', 35) / 100,
    rotationSpeed: getBackgroundEffectControlValue(pattern, 'rotationSpeed', 100) / 100,
    rotationSpeedVariation: getBackgroundEffectControlValue(pattern, 'rotationSpeedVariation', 30) / 100,
  };
}

// Position smoothing and rotation integrate the frame clock's delta, so both
// run at one speed on every refresh rate.
export function clankerDriftFrame(delta) {
  return { lerp: easingAlpha(delta, 48), elapsed: delta };
}

export function clankerDriftState(shard, index, time, size, controls, lerpAlpha, elapsedMs = 0, positionTime = null) {
  const driftSpeed = controls.driftSpeed * (1 + (shard.driftSpeedNoise * 2 - 1) * controls.driftSpeedVariation * .65);
  // Emoji integrates positional phase independently so speed changes never
  // rewind its wobble. Gem retains the original time/amplitude behavior.
  const phaseTime = positionTime ?? time * driftSpeed;
  const amplitude = positionTime == null ? driftSpeed : (shard.driftMotionAmplitude ?? driftSpeed);
  const driftX = Math.sin(phaseTime / (5900 + index % 7 * 340) + shard.phase) * shard.drift * amplitude;
  const driftY = Math.cos(phaseTime / (7000 + index % 5 * 410) + shard.phase) * shard.drift * .72 * amplitude;
  const rawX = shard.x + driftX;
  const rawY = shard.y + driftY;
  if (!Number.isFinite(shard.renderX) || !Number.isFinite(shard.renderY)) {
    shard.renderX = rawX;
    shard.renderY = rawY;
  } else {
    shard.renderX += (rawX - shard.renderX) * lerpAlpha;
    shard.renderY += (rawY - shard.renderY) * lerpAlpha;
  }
  const rotationSpeed = controls.rotationSpeed
    * (1 + (shard.rotationSpeedNoise * 2 - 1) * controls.rotationSpeedVariation * .65);
  // T12: integrate angle over delta time so a speed change does not jump phase.
  if (shard.rotationNoise < controls.rotationLikelihood && elapsedMs > 0) {
    shard.angle = (shard.angle || 0) + elapsedMs * .00045 * rotationSpeed * shard.rotationDirection;
  }
  return {
    x: shard.renderX,
    y: shard.renderY,
    radius: Math.max(1.5 * size, (shard.baseRadius + shard.radiusNoise * 5 * controls.sizeVariation) * size),
    bright: shard.glowNoise < controls.glowLikelihood,
    alphaScale: controls.middleIntensity * Math.max(0, 1 + shard.intensityNoise * .28 * controls.intensityVariation),
    rotation: shard.rotation + (shard.angle || 0),
  };
}
