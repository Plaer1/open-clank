// Petals: gentle falling flower petals.
import { clankerNoise } from './shared.js';

function makePetal(index, W) {
  const seed = index * 47 + 3;
  return {
    x:clankerNoise(seed) * W,
    size:3 + clankerNoise(seed + 5) * 5,
    rot:clankerNoise(seed + 7) * Math.PI * 2,
    vr:(-clankerNoise(seed + 11) + .5) * .0012,
    speed:.018 + clankerNoise(seed + 13) * .028,
    phase:clankerNoise(seed + 17),
    drift:clankerNoise(seed + 19) * Math.PI * 2,
    wobble:8 + clankerNoise(seed + 23) * 22,
    color:index % 6,
  };
}

export function create() {
  return {
    palette: 'theme',
    build({ width: W }) {
      return { petals: Array.from({ length:64 }, (_, index) => makePetal(index, W)) };
    },
    draw(ctx, { height: H, time, colors, size: sz, scene }) {
      scene.petals.forEach(p => {
        const progress = (p.phase + time / 1000 * p.speed) % 1;
        const y = progress * (H + 40) - 20;
        const x = p.x + Math.sin(time / 2600 + p.drift) * p.wobble;
        ctx.save(); ctx.translate(x, y); ctx.rotate(p.rot + time * p.vr);
        ctx.globalAlpha = .24;
        ctx.fillStyle = colors[p.color];
        ctx.beginPath(); ctx.ellipse(-p.size * 0.2 * sz, 0, p.size * 0.6 * sz, p.size * 0.3 * sz, 0.3, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = .16;
        ctx.beginPath(); ctx.ellipse(p.size * 0.2 * sz, 0, p.size * 0.6 * sz, p.size * 0.3 * sz, -0.3, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      });
    },
  };
}
