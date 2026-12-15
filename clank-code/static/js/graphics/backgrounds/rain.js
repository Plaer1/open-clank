// Rain: thin vertical streaks falling.
import { clankerNoise } from './shared.js';

const MAX_DROPS = 130;

function clearStreaks(scene) {
  for (const streak of scene.streaks) { streak.width = streak.height = 0; }
  scene.streaks = [];
  scene.streakKey = '';
}

// One small gradient surface per color, drawn stretched for every drop.
function ensureStreaks(scene, colors) {
  const key = colors.join('|');
  if (key === scene.streakKey) return;
  clearStreaks(scene);
  scene.streakKey = key;
  scene.streaks = colors.map(color => {
    const surface = document.createElement('canvas');
    surface.width = 4;
    surface.height = 128;
    const paint = surface.getContext('2d');
    const gradient = paint.createLinearGradient(0, 0, 0, 128);
    gradient.addColorStop(0, 'transparent');
    gradient.addColorStop(1, color);
    paint.fillStyle = gradient;
    paint.fillRect(0, 0, 4, 128);
    return surface;
  });
}

export function create() {
  return {
    palette: 'theme',
    build({ width: W }) {
      const drops = Array.from({ length: MAX_DROPS }, (_, index) => {
        const seed = index * 37 + 5;
        return { x:clankerNoise(seed) * W, len:20 + clankerNoise(seed + 3) * 52,
          speed:.035 + clankerNoise(seed + 7) * .07, phase:clankerNoise(seed + 11),
          alpha:.15 + clankerNoise(seed + 17) * .24, color:index % 6 };
      });
      return { drops, streaks: [], streakKey: '' };
    },
    releaseScene: clearStreaks,
    draw(ctx, { height: H, time, colors, size, scene }) {
      ensureStreaks(scene, colors);
      scene.drops.forEach(d => {
        const effLen = d.len * size;
        const span = H + effLen * 2;
        const y = ((d.phase + time / 1000 * d.speed) % 1) * span - effLen;
        ctx.globalAlpha = d.alpha;
        const lineWidth = 1.2 * Math.min(2, Math.max(.6, size));
        ctx.drawImage(scene.streaks[d.color], d.x - lineWidth / 2, y - effLen, lineWidth, effLen);
      });
    },
  };
}
