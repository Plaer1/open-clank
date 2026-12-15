// Synapse: stable organic signal mesh with a few bounded pulses.
import { clankerNoise } from './shared.js';

const GRID = 92;
const MAX_PULSES = 18;
const TRAIL_LEN = 42;

export function create() {
  return {
    palette: 'theme',
    build({ width: W, height: H }) {
      const cols = Math.ceil(W / GRID);
      const rows = Math.ceil(H / GRID);
      const neurons = Array.from({ length: Math.max(48, Math.ceil(W * H / 18000)) }, (_, index) => {
        const seed = index * 31 + 7;
        return { x:clankerNoise(seed) * W, y:clankerNoise(seed + 5) * H, color:index % 6,
          radius:1.2 + clankerNoise(seed + 11) * 2.2, phase:clankerNoise(seed + 17) * Math.PI * 2 };
      });
      const edges = [];
      neurons.forEach((node, index) => {
        const nearby = neurons.slice(index + 1).map(other => ({ other, distance:Math.hypot(node.x - other.x, node.y - other.y) }))
          .filter(item => item.distance < GRID * 1.7).sort((a, b) => a.distance - b.distance).slice(0, 2);
        nearby.forEach(item => edges.push({ a:node, b:item.other, color:(index + edges.length) % 6 }));
      });
      const pulses = [];
      for (let index = 0; index < MAX_PULSES; index += 1) {
        const seed = index * 43 + 19;
        const speed = .025 + clankerNoise(seed + 3) * .035;
        if (clankerNoise(seed + 7) > .5) {
          const row = Math.floor(clankerNoise(seed + 11) * (rows + 1));
          pulses.push({ horizontal:true, anchor:row * GRID, speed, phase:clankerNoise(seed + 13), color:index % 6 });
        } else {
          const col = Math.floor(clankerNoise(seed + 11) * (cols + 1));
          pulses.push({ horizontal:false, anchor:col * GRID, speed, phase:clankerNoise(seed + 13), color:index % 6 });
        }
      }
      return { neurons, edges, pulses };
    },
    draw(ctx, { width: W, height: H, time, colors, size, scene }) {
      scene.edges.forEach(edge => {
        ctx.beginPath(); ctx.moveTo(edge.a.x, edge.a.y); ctx.lineTo(edge.b.x, edge.b.y);
        ctx.strokeStyle = colors[edge.color]; ctx.lineWidth = .7 * size; ctx.globalAlpha = .12; ctx.stroke();
      });
      scene.neurons.forEach(node => {
        const pulse = .72 + Math.sin(time / 2600 + node.phase) * .18;
        ctx.beginPath(); ctx.arc(node.x, node.y, node.radius * size * pulse, 0, Math.PI * 2);
        ctx.fillStyle = colors[node.color]; ctx.globalAlpha = .34; ctx.fill();
      });
      scene.pulses.forEach(p => {
        const span = (p.horizontal ? W : H) + TRAIL_LEN * 2;
        const head = (time * p.speed + p.phase * span) % span - TRAIL_LEN;
        const x = p.horizontal ? head : p.anchor;
        const y = p.horizontal ? p.anchor : head;
        const tx = x - (p.horizontal ? TRAIL_LEN : 0);
        const ty = y - (p.horizontal ? 0 : TRAIL_LEN);
        const grad = ctx.createLinearGradient(tx, ty, x, y);
        grad.addColorStop(0, 'transparent');
        grad.addColorStop(1, colors[p.color]);
        ctx.strokeStyle = grad;
        ctx.globalAlpha = .56;
        ctx.lineWidth = 1.4 * size;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.globalAlpha = .9;
        ctx.fillStyle = colors[p.color];
        ctx.beginPath();
        ctx.arc(x, y, 2 * size, 0, Math.PI * 2);
        ctx.fill();
      });
    },
  };
}
