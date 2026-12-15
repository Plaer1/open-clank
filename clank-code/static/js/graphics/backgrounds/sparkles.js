// Sparkles: slow-glow four-point star shapes.
import { clankerNoise } from './shared.js';

function makeSpark(index, W, H) {
  const seed = index * 43 + 13;
  return { x:clankerNoise(seed) * W, y:clankerNoise(seed + 5) * H,
    size:2 + clankerNoise(seed + 7) * 5, phase:clankerNoise(seed + 11) * Math.PI * 2,
    speed:.00045 + clankerNoise(seed + 17) * .00085, life:.45 + clankerNoise(seed + 19) * .55,
    color:index % 6, bright:index % 13 === 0 };
}

function drawStar(ctx, x, y, r, c, alpha) {
  ctx.save(); ctx.translate(x, y); ctx.fillStyle = c; ctx.globalAlpha = alpha;
  // 4-point star
  ctx.beginPath();
  ctx.moveTo(0, -r); ctx.quadraticCurveTo(r * 0.15, -r * 0.15, r, 0);
  ctx.quadraticCurveTo(r * 0.15, r * 0.15, 0, r);
  ctx.quadraticCurveTo(-r * 0.15, r * 0.15, -r, 0);
  ctx.quadraticCurveTo(-r * 0.15, -r * 0.15, 0, -r);
  ctx.fill();
  ctx.restore();
}

export function create() {
  return {
    palette: 'theme',
    build({ width: W, height: H }) {
      return { sparkles: Array.from({ length:96 }, (_, index) => makeSpark(index, W, H)) };
    },
    draw(ctx, { time, colors, size: sizeMult, scene }) {
      scene.sparkles.forEach(s => {
        const glow = .5 + .5 * Math.sin(time * s.speed + s.phase);
        const alpha = (.06 + glow * (s.bright ? .42 : .2)) * s.life;
        const scale = 0.72 + glow * 0.28;
        drawStar(ctx, s.x, s.y, s.size * scale * sizeMult, colors[s.color], alpha);
      });
    },
  };
}
