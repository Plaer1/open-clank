// Constellations: drifting dots that form and dissolve connecting lines.
import { clankerNoise } from './shared.js';

const STAR_COUNT = 88;
const CONNECT_DIST = 148;

export function create() {
  return {
    palette: 'theme',
    build({ width: W, height: H }) {
      const stars = [];
      for (let i = 0; i < STAR_COUNT; i++) {
        const seed = i * 41 + 3;
        stars.push({
          x: clankerNoise(seed) * W, y: clankerNoise(seed + 5) * H,
          driftX: 2 + clankerNoise(seed + 7) * 8,
          driftY: 2 + clankerNoise(seed + 11) * 8,
          r: .8 + clankerNoise(seed + 13) * 1.8,
          phase: clankerNoise(seed + 17) * Math.PI * 2,
          color: i % 6,
        });
      }
      return { stars };
    },
    draw(ctx, { time, colors, size, scene }) {
      const points = scene.stars.map(star => ({ ...star,
        drawX: star.x + Math.sin(time / 8500 + star.phase) * star.driftX,
        drawY: star.y + Math.cos(time / 9800 + star.phase) * star.driftY }));

      ctx.lineWidth = .6 * size;
      for (let i = 0; i < points.length; i++) {
        for (let j = i + 1; j < points.length; j++) {
          const dx = points[i].drawX - points[j].drawX;
          const dy = points[i].drawY - points[j].drawY;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < CONNECT_DIST) {
            ctx.strokeStyle = colors[(points[i].color + points[j].color) % colors.length];
            ctx.globalAlpha = (1 - dist / CONNECT_DIST) * .16;
            ctx.beginPath();
            ctx.moveTo(points[i].drawX, points[i].drawY);
            ctx.lineTo(points[j].drawX, points[j].drawY);
            ctx.stroke();
          }
        }
      }

      for (const s of points) {
        const twinkle = .5 + .5 * Math.sin(time / 1700 + s.phase);
        ctx.fillStyle = colors[s.color];
        ctx.globalAlpha = (.18 + twinkle * .34);
        ctx.beginPath();
        ctx.arc(s.drawX, s.drawY, s.r * size, 0, Math.PI * 2);
        ctx.fill();
      }
    },
  };
}
