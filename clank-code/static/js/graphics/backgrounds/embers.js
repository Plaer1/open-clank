// Embers: warm particles rising with a persistent glow.
import { clankerNoise } from './shared.js';

function makeEmber(index, W) {
  const seed = index * 59 + 7;
  return {
    x:clankerNoise(seed) * W,
    phase:clankerNoise(seed + 5),
    speed:.012 + clankerNoise(seed + 11) * .03,
    r:.7 + clankerNoise(seed + 13) * 1.8,
    wobble:clankerNoise(seed + 17) * Math.PI * 2,
    drift:5 + clankerNoise(seed + 19) * 20,
    color:[1, 4, 3][index % 3],
    bright:index % 11 === 0,
    sprite:null,
  };
}

function bakeEmberSprite(ember, color, size, dpr) {
  const radius = ember.r * size;
  const blur = (ember.bright ? 10 : 4) * size;
  // Three blur radii retain the original soft edge without clipping it.
  const padding = radius + blur * 3;
  const logicalSize = Math.max(1, padding * 2);
  const backingSize = Math.max(1, Math.ceil(logicalSize * dpr));
  const sprite = document.createElement('canvas');
  sprite.width = backingSize;
  sprite.height = backingSize;
  const spriteCtx = sprite.getContext('2d');
  if (!spriteCtx) return null;
  const backingScale = backingSize / logicalSize;
  spriteCtx.setTransform(backingScale, 0, 0, backingScale, 0, 0);
  spriteCtx.fillStyle = color;
  spriteCtx.shadowColor = color;
  spriteCtx.shadowBlur = blur;
  spriteCtx.beginPath();
  spriteCtx.arc(logicalSize / 2, logicalSize / 2, radius, 0, Math.PI * 2);
  spriteCtx.fill();
  return { canvas: sprite, width: logicalSize, height: logicalSize };
}

function releaseSprites(scene) {
  for (const ember of scene.embers) {
    if (ember.sprite) ember.sprite.canvas.width = ember.sprite.canvas.height = 0;
    ember.sprite = null;
  }
  scene.spriteStyleKey = '';
}

// Particle properties are static between resize/style changes, so preserve
// the original Canvas shadow in a DPR-aware sprite instead of rerasterizing
// 96 blurred circles every frame.
function refreshEmberSprites(scene, colors, size) {
  const styleKey = `${scene.dpr}|${size}|${colors.join('\u0000')}`;
  if (styleKey === scene.spriteStyleKey) return;
  releaseSprites(scene);
  scene.spriteStyleKey = styleKey;
  for (const ember of scene.embers) ember.sprite = bakeEmberSprite(ember, colors[ember.color], size, scene.dpr);
}

export function create() {
  return {
    palette: 'theme',
    build({ width: W, dpr }) {
      return { embers: Array.from({ length:96 }, (_, index) => makeEmber(index, W)), dpr, spriteStyleKey: '' };
    },
    releaseScene: releaseSprites,
    draw(ctx, { height: H, time, colors, size: sz, scene }) {
      refreshEmberSprites(scene, colors, sz);
      ctx.globalCompositeOperation = 'lighter';
      for (const e of scene.embers) {
        const lifeRatio = (e.phase + time / 1000 * e.speed) % 1;
        const fade = Math.min(1, lifeRatio * 7, (1 - lifeRatio) * 7);
        const x = e.x + Math.sin(time / 1800 + e.wobble) * e.drift;
        const y = H + 18 - lifeRatio * (H + 36);
        ctx.globalAlpha = fade * (e.bright ? .82 : .38);
        if (e.sprite) ctx.drawImage(e.sprite.canvas, x - e.sprite.width / 2, y - e.sprite.height / 2, e.sprite.width, e.sprite.height);
      }
    },
  };
}
