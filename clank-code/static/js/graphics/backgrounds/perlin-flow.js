// Perlin Flow: colored particle streams along a smooth noise field.
import { releaseCanvas } from '../surfaceBudget.js';
import { clankerNoise, pointOnPolyline } from './shared.js';

function noise2d(x, y) { const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return n - Math.floor(n); }
function smoothNoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const a = noise2d(ix, iy), b = noise2d(ix + 1, iy), cc = noise2d(ix, iy + 1), d = noise2d(ix + 1, iy + 1);
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  return a + (b - a) * ux + (cc - a) * uy + (a - b - cc + d) * ux * uy;
}

const lineWidthFor = size => Math.max(.65, size * .85);
const HEAD_EVERY = 6;

function strokeStream(ctx, stream, colors, size) {
  ctx.strokeStyle = colors[stream.color];
  ctx.lineWidth = lineWidthFor(size);
  ctx.globalAlpha = .16;
  ctx.stroke(stream.path);
}

function fillHead(ctx, stream, head, colors, size) {
  ctx.beginPath(); ctx.arc(head.x, head.y, 2.1 * size, 0, Math.PI * 2);
  ctx.fillStyle = colors[(stream.color + 2) % colors.length];
  ctx.globalAlpha = .8; ctx.fill();
}

// The stream lines never move, so they are painted once into a layer of the
// canvas's own backing size and copied back 1:1 each frame.
function lineLayer(scene, canvas, base, colors, size) {
  const key = `${canvas.width}x${canvas.height}|${base.a},${base.d}|${size}|${colors.join('|')}`;
  if (scene.layerKey === key && scene.layer) return scene.layer;
  const layer = scene.layer || document.createElement('canvas');
  layer.width = canvas.width;
  layer.height = canvas.height;
  const paint = layer.getContext('2d');
  if (!paint) return null;
  paint.setTransform(base);
  for (const stream of scene.streams) strokeStream(paint, stream, colors, size);
  scene.layer = layer;
  scene.layerKey = key;
  return layer;
}

function releaseLayer(scene) {
  releaseCanvas(scene.layer);
  scene.layer = null;
  scene.layerKey = '';
}

export function create() {
  return {
    palette: 'theme',
    build({ width: W, height: H }) {
      const streams = Array.from({ length: Math.max(54, Math.ceil(W * H / 24000)) }, (_, index) => {
        const seed = index * 53 + 7;
        let x = clankerNoise(seed) * W;
        let y = clankerNoise(seed + 5) * H;
        const points = [{ x, y }];
        for (let step = 0; step < 42; step += 1) {
          const noise = smoothNoise(x * .0038 + index * .17, y * .0038 + 80);
          const angle = noise * Math.PI * 4 + index * .07;
          x += Math.cos(angle) * 11;
          y += Math.sin(angle) * 11;
          if (x < -12 || x > W + 12 || y < -12 || y > H + 12) break;
          points.push({ x, y });
        }
        return { points, color:index % 6, phase:clankerNoise(seed + 11) };
      }).filter(stream => stream.points.length > 4);
      streams.forEach((stream, index) => {
        stream.index = index;
        stream.path = new Path2D();
        stream.points.forEach((point, pointIndex) => pointIndex ? stream.path.lineTo(point.x, point.y) : stream.path.moveTo(point.x, point.y));
        const xs = stream.points.map(point => point.x), ys = stream.points.map(point => point.y);
        stream.bounds = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
      });
      return { streams, heads: streams.filter((_, index) => index % HEAD_EVERY === 0), layer: null, layerKey: '' };
    },
    releaseScene: releaseLayer,
    draw(ctx, { time, colors, size, scene }) {
      const base = ctx.getTransform();
      const layer = lineLayer(scene, ctx.canvas, base, colors, size);
      if (!layer) {
        // No second context: paint every stream and head in order, as before the layer existed.
        scene.streams.forEach((stream, index) => {
          strokeStream(ctx, stream, colors, size);
          if (index % HEAD_EVERY === 0) fillHead(ctx, stream, pointOnPolyline(stream.points, time / (10500 + index * 37) + stream.phase), colors, size);
        });
        return;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(layer, 0, 0);
      // A head is painted over its own line and under every later line. Where
      // no later line and no other head is near, painting it over the copied
      // layer gives exactly those pixels. Otherwise its box is cleared and
      // everything that touches the box is painted again in the original order.
      const radius = 2.1 * size;
      const pixel = 1 / Math.min(1, base.a, base.d);
      // What a line can paint beyond its points: a miter of at most ten half-widths, plus antialiasing.
      const reach = lineWidthFor(size) * 5 + 2 * pixel;
      const crowd = 2 * (radius + reach + 2 * pixel);
      const heads = scene.heads;
      for (const stream of heads) {
        stream.head = pointOnPolyline(stream.points, time / (10500 + stream.index * 37) + stream.phase);
        stream.crowded = false;
      }
      for (let i = 0; i < heads.length; i += 1) {
        for (let j = i + 1; j < heads.length; j += 1) {
          if (Math.abs(heads[i].head.x - heads[j].head.x) <= crowd && Math.abs(heads[i].head.y - heads[j].head.y) <= crowd) {
            heads[i].crowded = heads[j].crowded = true;
          }
        }
      }
      const touches = (stream, minX, maxX, minY, maxY) => {
        const points = stream.points, bounds = stream.bounds;
        if (bounds.maxX < minX || bounds.minX > maxX || bounds.maxY < minY || bounds.minY > maxY) return false;
        for (let i = 1; i < points.length; i += 1) {
          const a = points[i - 1], b = points[i];
          if (Math.max(a.x, b.x) >= minX && Math.min(a.x, b.x) <= maxX && Math.max(a.y, b.y) >= minY && Math.min(a.y, b.y) <= maxY) return true;
        }
        return false;
      };
      for (const target of heads) {
        const { x, y } = target.head;
        const left = Math.floor(base.a * (x - radius) + base.e) - 1;
        const top = Math.floor(base.d * (y - radius) + base.f) - 1;
        const right = Math.ceil(base.a * (x + radius) + base.e) + 1;
        const bottom = Math.ceil(base.d * (y + radius) + base.f) + 1;
        // The same box in scene units, widened by what a line can reach.
        const minX = (left - base.e) / base.a - reach, maxX = (right - base.e) / base.a + reach;
        const minY = (top - base.f) / base.d - reach, maxY = (bottom - base.f) / base.d + reach;
        let covered = target.crowded;
        for (let index = target.index + 1; !covered && index < scene.streams.length; index += 1) {
          covered = touches(scene.streams[index], minX, maxX, minY, maxY);
        }
        ctx.setTransform(base);
        if (!covered) {
          fillHead(ctx, target, target.head, colors, size);
          continue;
        }
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        ctx.rect(left, top, right - left, bottom - top);
        ctx.clip();
        ctx.clearRect(left, top, right - left, bottom - top);
        ctx.setTransform(base);
        for (const stream of scene.streams) {
          if (touches(stream, minX, maxX, minY, maxY)) strokeStream(ctx, stream, colors, size);
          const head = stream.head;
          if (head && head.x + radius >= minX && head.x - radius <= maxX
              && head.y + radius >= minY && head.y - radius <= maxY) fillHead(ctx, stream, head, colors, size);
        }
        ctx.restore();
      }
      ctx.setTransform(base);
    },
  };
}
