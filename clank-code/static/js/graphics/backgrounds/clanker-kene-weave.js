// Shipibo Kene-Inspired Signal Weave and Signal Loom.
import { pulseGain } from '../kene-pulse.js';
import { createKeneTailBatch, traceKeneRange } from '../kene-tail-batch.js';
import { createKenePaintTrail } from '../kene-paint.js';
import { CLANKER_ADVANCED_SETTINGS, getBackgroundEffectControlValue } from './controls.js';
import { backgroundRandom, clankerNoise, pointOnCachedPolyline } from './shared.js';

const KENE_CONTROLS = [
  CLANKER_ADVANCED_SETTINGS,
  { key: 'weaveIntensity', label: 'Background intensity', min: 0, max: 100, step: 1, default: 100, unit: '%' },
  { key: 'snakeIntensity', label: 'Snake intensity', min: 0, max: 100, step: 1, default: 100, unit: '%' },
  { key: 'pulseWeave', label: 'Pulse background', type: 'toggle', default: false },
  { key: 'pulseSnakes', label: 'Pulse snakes', type: 'toggle', default: false },
  { key: 'pulseVariation', label: 'Pulse variation', min: 0, max: 100, step: 1, default: 30, unit: '%' },
  { key: 'pulseSpeed', label: 'Pulse speed', min: 10, max: 400, step: 5, default: 100, unit: '%' },
  { key: 'snakeCount', label: 'Number of snakes', min: 1, max: 128, step: 1, default: 7, advanced: true },
  { key: 'snakeSpeed', label: 'Snake speed', min: 25, max: 500, step: 5, default: 100, unit: '%', advanced: true },
  { key: 'snakeSpeedVariationToggle', label: 'Vary speed per snake', type: 'toggle', default: false, advanced: true },
  { key: 'snakeSpeedVariation', label: 'Speed variation amount', min: 0, max: 100, step: 5, default: 30, unit: '%', advanced: true, showWhen: { key: 'snakeSpeedVariationToggle', value: true } },
  { key: 'snakePaintTrail', label: 'Paint trail on grid', type: 'toggle', default: false, advanced: true },
  { key: 'snakeLengthVariation', label: 'Snake length variation', min: 0, max: 100, step: 5, default: 0, unit: '%', advanced: true },
  { key: 'snakeLifetimeVariation', label: 'Snake lifetime variation', min: 0, max: 100, step: 5, default: 0, unit: '%', advanced: true },
  { key: 'shorterLastLonger', label: 'Shorter snakes last longer', type: 'toggle', default: false, advanced: true },
  { key: 'shorterLifetimeScale', label: 'Short snake lifetime scale', min: 0, max: 200, step: 5, default: 100, unit: '%', advanced: true, showWhen: { key: 'shorterLastLonger', value: true } },
  { key: 'longerDisappearSooner', label: 'Longer snakes disappear sooner', type: 'toggle', default: false, advanced: true },
  { key: 'longerLifetimeScale', label: 'Long snake lifetime scale', min: 0, max: 200, step: 5, default: 100, unit: '%', advanced: true, showWhen: { key: 'longerDisappearSooner', value: true } },
];
export const keneWeaveControls = KENE_CONTROLS;
export const signalWeaveControls = [
  ...KENE_CONTROLS.map(control => control.key === 'advancedSettings' ? control : { ...control, advanced:true }),
  {key:'gridResolution',label:'Grid resolution',advanced:true,min:60,max:180,step:10,default:100,unit:'%'},
  {key:'signalActivity',label:'Signal traffic',advanced:true,min:0,max:100,step:5,default:50,unit:'%'},
];

// Fixed real-time fade-out for Signal Weave snakes: every snake fades out over
// the same wall-clock interval regardless of its per-snake lifetime/duration
// (which the lifetime/length controls still freely adjust). Fade-in stays
// phase-relative — unchanged. Derived from the default visual baseline
// (16000ms baseDuration / 7 ≈ 2286ms), rounded; clamped to half the cycle so a
// pathologically short lifetime still reaches full visibility before fading.
const SNAKE_FADE_OUT_MS = 2200;
const SNAKE_FADE_IN_MS = 2200;
function snakeFadeAlpha(progress, duration, fadeOutMs = SNAKE_FADE_OUT_MS) {
  const fadeInMs = Math.min(SNAKE_FADE_IN_MS, duration * 0.5);
  const elapsedMs = progress * duration;
  const fadeIn = elapsedMs < fadeInMs ? Math.max(0, elapsedMs / fadeInMs) : 1;
  const cap = Math.min(fadeOutMs, duration * 0.5);
  const remainingMs = (1 - progress) * duration;
  const fadeOut = remainingMs < cap ? Math.max(0, remainingMs / cap) : 1;
  return Math.min(1, fadeIn, fadeOut);
}
if (typeof window !== 'undefined') window.snakeFadeAlpha = snakeFadeAlpha; // test seam

function kenePoint(route, position) {
  return position >= 1 ? route.points.at(-1) : pointOnCachedPolyline(route, position);
}

function keneHeadGapSquared(point, heads, ignoredIndex) {
  let nearest = Infinity;
  for (let index = 0; index < heads.length; index += 1) {
    const head = heads[index];
    if (!head || index === ignoredIndex) continue;
    const dx = point.x - head.x;
    const dy = point.y - head.y;
    nearest = Math.min(nearest, dx * dx + dy * dy);
  }
  return nearest;
}

function keneBirthSites(routes, bounds, size, seed) {
  const padding = Math.min(10 * size, bounds.width / 4, bounds.height / 4);
  const visible = ({ x, y }, inset = 0) => x >= bounds.left + inset && x <= bounds.right - inset
    && y >= bounds.top + inset && y <= bounds.bottom - inset;
  const sites = routes.flatMap((route, routeIndex) => Array.from({ length: 17 }, (_, index) => {
    const offset = clankerNoise(seed + routeIndex * 89 + index * 59);
    const position = .10 + .80 * (index + offset) / 17;
    return { routeIndex, position, point: kenePoint(route, position) };
  }));
  const insetSites = sites.filter(site => visible(site.point, padding));
  if (insetSites.length) return insetSites;
  const visibleSites = sites.filter(site => visible(site.point));
  return visibleSites.length ? visibleSites : sites;
}

function keneBirthSite(sites, heads, index, seed, clearance) {
  // Compare the rendered coordinates: different walks can revisit the same
  // edge, and evenly spaced phases alone do not separate their heads.
  const start = Math.floor(clankerNoise(seed) * sites.length);
  let best = sites[start];
  let bestGap = -1;
  for (let offset = 0; offset < sites.length; offset += 1) {
    const siteIndex = (start + offset) % sites.length;
    const candidate = sites[siteIndex];
    const gap = clearance ? clearance[siteIndex] : keneHeadGapSquared(candidate.point, heads, index);
    if (gap > bestGap) {
      best = candidate;
      bestGap = gap;
    }
    if (gap === Infinity) break;
  }
  return best;
}

function keneSuccessor(scene, anchor, reverse, progress, index, size) {
  const { snakeRoutes, heads, maxSnakeStep } = scene;
  const endpoint = (route, backwards) => backwards ? route.points.at(-1) : route.points[0];
  const distanceFromAnchor = (route, backwards) => {
    const start = endpoint(route, backwards);
    return Math.hypot(start.x - anchor.x, start.y - anchor.y);
  };
  let nearestIndex = 0;
  let nearestDistance = Infinity;
  for (let routeIndex = 0; routeIndex < snakeRoutes.length; routeIndex += 1) {
    const distance = distanceFromAnchor(snakeRoutes[routeIndex], reverse);
    if (distance < nearestDistance) {
      nearestIndex = routeIndex;
      nearestDistance = distance;
    }
  }

  const nearestPoint = kenePoint(snakeRoutes[nearestIndex], reverse ? 1 - progress : progress);
  const nearestGapSquared = keneHeadGapSquared(nearestPoint, heads, index);
  const minGap = 24 * size;
  if (nearestGapSquared >= minGap * minGap) return { routeIndex: nearestIndex, reverse };

  // Preserve the normal endpoint handoff unless it would put the new head
  // next to another. Only explore nearby entries so detours still look local.
  let best = { routeIndex: nearestIndex, reverse, score: Math.sqrt(nearestGapSquared) - nearestDistance };
  for (let routeIndex = 0; routeIndex < snakeRoutes.length; routeIndex += 1) {
    const route = snakeRoutes[routeIndex];
    for (const backwards of [reverse, !reverse]) {
      const distance = distanceFromAnchor(route, backwards);
      if (distance > nearestDistance + Math.min(maxSnakeStep, minGap)) continue;
      const point = kenePoint(route, backwards ? 1 - progress : progress);
      const score = Math.min(minGap, Math.sqrt(keneHeadGapSquared(point, heads, index))) - distance;
      if (score > best.score) best = { routeIndex, reverse: backwards, score };
    }
  }
  return best;
}

// One renderer for both weave ids; Signal Loom is the hybrid with a signal layer.
export function create({ id: pattern }) {
  const hybrid = pattern==='clanker-signal-weave';
  const setting = (key,fallback) => getBackgroundEffectControlValue(pattern,key,fallback);
  const snakeSeed = backgroundRandom() * 10000;
  const upper = [
    [0, .5], [.09, .5], [.09, .28], [.22, .28], [.22, .1], [.4, .1], [.4, .36], [.5, .36],
    [.5, .5], [.5, .64], [.6, .64], [.6, .9], [.78, .9], [.78, .72], [.91, .72], [.91, .5], [1, .5],
  ];
  const lower = upper.map(([x, y]) => [x, 1 - y]);
  const outer = [...upper, ...lower.slice(0, -1).reverse()];
  return {
    sceneKey: hybrid ? () => setting('gridResolution',100) : null,
    build: ({ width, height, size, safeBounds, dpr, colors, outline, intensity }) => {
      const phase = value => {
        if (typeof window.__kenePhaseProbe !== 'function') return;
        try { window.__kenePhaseProbe(value); } catch (_) { /* diagnostic only */ }
      };
      phase('build-start');
      const spacing=220*size/(hybrid ? setting('gridResolution',100)/100 : 1);
      const desiredColumns=Math.max(4,Math.ceil(width/spacing));
      const desiredRows=Math.max(4,Math.ceil(height/spacing));
      // The two mirrored layers project eight paths per tile. Bound their
      // topology independently of DPR and even for very wide displays.
      const tileBudget=128;
      const factor=Math.min(1,Math.sqrt(tileBudget/(desiredColumns*desiredRows)));
      const columns=Math.min(tileBudget/4,Math.max(4,Math.floor(desiredColumns*factor)));
      const rows=Math.min(Math.floor(tileBudget/columns),Math.max(4,Math.floor(desiredRows*factor)));
      const tileWidth = safeBounds.width / columns;
      const tileHeight = safeBounds.height / rows;
      // Keep a full tile of connected geometry beyond each edge. The canvas
      // clips it to the chat pane, so the visible corners inherit neighboring
      // motifs instead of exposing the grid's finite boundary.
      // The canvas is already clipped to the chat pane; constructing a full
      // extra tile ring here multiplied first-paint raster work without adding
      // visible pixels. Keep the geometry bounded to the requested viewport.
      const gridMargin = 0;
      const firstColumn = -gridMargin;
      const firstRow = -gridMargin;
      const lastColumn = columns + gridMargin;
      const lastRow = rows + gridMargin;
      const paths = [];
      const junctions = [];
      const place = (points, column, row) => points.map(([x, y]) => ({
        x: safeBounds.left + (column + x) * tileWidth,
        y: safeBounds.top + (row + y) * tileHeight,
      }));
      const placeRotated = (points, centerX, centerY) => points.map(([x, y]) => ({
        x: centerX - (y - .5) * tileWidth,
        y: centerY + (x - .5) * tileHeight,
      }));
      const addMotif = (transform, color, layer, pair) => {
        paths.push({ points: transform(upper), color, layer, pair, mirror: 0 });
        paths.push({ points: transform(lower), color: (color + 2) % 6, layer, pair, mirror: 1 });
      };

      for (let row = firstRow; row < lastRow; row += 1) {
        for (let column = firstColumn; column < lastColumn; column += 1) {
          const color = ((row * 2 + column) % 6 + 6) % 6;
          addMotif(points => place(points, column, row), color, 0, `h:${row}:${column}`);
        }
      }
      phase(`paths:${paths.length}:junctions:${junctions.length}`);

      for (let row = firstRow; row < lastRow; row += 1) {
        for (let column = firstColumn; column <= columns + gridMargin; column += 1) {
          const junction = {
            x: safeBounds.left + column * tileWidth,
            y: safeBounds.top + (row + .5) * tileHeight,
            color: ((row * 2 + column) % 6 + 6) % 6,
          };
          junctions.push(junction);
          addMotif(
            points => placeRotated(points, junction.x, junction.y),
            (junction.color + 3) % 6,
            1,
            `v:${row}:${column}`,
          );
        }
      }

      // Offset duplicate: same grid shifted right half a column, down half a row
      for (let row = firstRow; row < lastRow; row += 1) {
        for (let column = firstColumn; column < lastColumn; column += 1) {
          const color = ((row * 2 + column + 3) % 6 + 6) % 6;
          addMotif(points => place(points, column + .5, row + .5), color, 0, `h2:${row}:${column}`);
        }
      }
      for (let row = firstRow; row < lastRow; row += 1) {
        for (let column = firstColumn; column <= columns + gridMargin; column += 1) {
          const junction = {
            x: safeBounds.left + (column + .5) * tileWidth,
            y: safeBounds.top + (row + 1) * tileHeight,
            color: ((row * 2 + column + 3) % 6 + 6) % 6,
          };
          junctions.push(junction);
          addMotif(
            points => placeRotated(points, junction.x, junction.y),
            (junction.color + 3) % 6,
            1,
            `v2:${row}:${column}`,
          );
        }
      }

      const graph = new Map();
      const pointKey = point => `${point.x.toFixed(3)}:${point.y.toFixed(3)}`;
      const graphPoint = point => {
        const key = pointKey(point);
        if (!graph.has(key)) graph.set(key, { x: point.x, y: point.y, key, neighbors: new Map() });
        return graph.get(key);
      };
      for (const path of paths) {
        for (let index = 1; index < path.points.length; index += 1) {
          const a = graphPoint(path.points[index - 1]);
          const b = graphPoint(path.points[index]);
          a.neighbors.set(b.key, b);
          b.neighbors.set(a.key, a);
        }
      }
      phase(`graph:${graph.size}`);

      const junctionNodes = junctions.map(junction => graph.get(pointKey(junction))).filter(Boolean);
      // Let animated signals begin and travel through the same overscan ring
      // as the static pattern, so their tails can enter and leave the pane.
      const overscanLeft = safeBounds.left - tileWidth;
      const overscanRight = safeBounds.right + tileWidth;
      const overscanTop = safeBounds.top - tileHeight;
      const overscanBottom = safeBounds.bottom + tileHeight;
      const insideOverscan = node => node
        && node.x >= overscanLeft && node.x <= overscanRight
        && node.y >= overscanTop && node.y <= overscanBottom;
      const overscanStarts = junctionNodes.filter(insideOverscan);
      const randomWalk = seed => {
        let current = overscanStarts[Math.floor(clankerNoise(seed) * overscanStarts.length)];
        if (!current) return [];
        let previous = null;
        const points = [{ x: current.x, y: current.y }];
        // Keep route construction bounded: all snakes reuse these routes, so
        // generating a small deterministic pool avoids a long synchronous
        // first paint while retaining enough geometry for the stress case.
        for (let step = 0; step < 48; step += 1) {
          let candidates = [...current.neighbors.values()].filter(node => node !== previous && insideOverscan(node));
          if (!candidates.length) candidates = [...current.neighbors.values()].filter(insideOverscan);
          if (!candidates.length) break;
          const choice = Math.floor(clankerNoise(seed + step * 37 + current.x * .013 + current.y * .017) * candidates.length);
          const next = candidates[Math.min(choice, candidates.length - 1)];
          if (!next) break;
          points.push({ x: next.x, y: next.y });
          previous = current;
          current = next;
        }
        return points;
      };
      const snakePoints = Array.from({ length: 36 }, (_, index) => randomWalk(snakeSeed + index * 113))
        .filter(route => route.length > 1)
        .slice(0, 24);
      const maxSnakeStep = snakePoints.reduce((maximum, route) => Math.max(maximum,
        ...route.slice(1).map((point, index) => Math.hypot(point.x - route[index].x, point.y - route[index].y))), 0);
      const measureRoute = points => {
        const cumulative = [0];
        for (let index = 1; index < points.length; index += 1) {
          cumulative.push(cumulative[index - 1] + Math.hypot(
            points[index].x - points[index - 1].x,
            points[index].y - points[index - 1].y,
          ));
        }
        return { points, cumulative, total: cumulative[cumulative.length - 1] || 1 };
      };
      const snakeRoutes=snakePoints.map(measureRoute);
      const transverse=hybrid ? paths.filter(path=>path.layer===1 && path.mirror===0) : [];
      const laneCount=Math.min(24,transverse.length);
      const signalLanes=Array.from({length:laneCount},(_,i)=>
        measureRoute(transverse[Math.floor(i*transverse.length/laneCount)].points));
      phase(`routes:${snakeRoutes.length}`);
      const birthSites = keneBirthSites(snakeRoutes, safeBounds, size, snakeSeed);
      // A snake owns its route and lifecycle for its entire lifetime.  The
      // previous renderer selected a new random route from the frame clock,
      // so changing speed or crossing the 16s boundary could teleport the
      // head.  Keep this small state beside the immutable route geometry and
      // only choose a successor when a lifetime reaches an endpoint.
      const snakes = Array.from({ length: 128 }, (_, index) => {
        const seed = snakeSeed + index * 131;
        return {
          routeIndex: 0,
          reverse: clankerNoise(seed + 17) > .5,
          progress: 0,
          spawned: false,
          cycle: 0,
          lengthNoise: clankerNoise(seed + 43),
          lifetimeNoise: clankerNoise(seed + 61),
          speedNoise: clankerNoise(seed + 71),
          lastTime: 0,
          transitionAlpha: 1,
        };
      });
      // Static geometry is identical across frames. Rasterizing it once keeps
      // the animation loop focused on the small set of moving signals. The
      // raster is a named function so a palette/intensity change can repaint
      // it without rebuilding the scene or restarting snake trajectories (T08).
      const staticCanvas = document.createElement('canvas');
      const pixelRatio = dpr || 1;
      staticCanvas.width = Math.max(1, Math.floor(width * pixelRatio));
      staticCanvas.height = Math.max(1, Math.floor(height * pixelRatio));
      const weaveIntensity = intensity * setting('weaveIntensity', 100) / 100;
      const rasterizeStatic = (staticColors, staticOutline, staticIntensity, staticSize) => {
        const staticCtx = staticCanvas.getContext('2d');
        if (!staticCtx) return;
        staticCtx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
        staticCtx.clearRect(0, 0, width, height);
        staticCtx.lineCap = 'round';
        staticCtx.lineJoin = 'round';
        paths.forEach(path => {
          staticCtx.beginPath();
          path.points.forEach((point, pointIndex) => pointIndex
            ? staticCtx.lineTo(point.x, point.y)
            : staticCtx.moveTo(point.x, point.y));
          staticCtx.strokeStyle = staticOutline;
          staticCtx.lineWidth = 3.4 * staticSize;
          staticCtx.globalAlpha = staticIntensity * (path.layer ? .2 : .24);
          staticCtx.stroke();
          staticCtx.strokeStyle = staticColors[path.color];
          staticCtx.lineWidth = 7 * staticSize;
          staticCtx.globalAlpha = staticIntensity * .025;
          staticCtx.stroke();
          staticCtx.strokeStyle = staticColors[path.color];
          staticCtx.lineWidth = 1.2 * staticSize;
          staticCtx.globalAlpha = staticIntensity * (path.layer ? .3 : .36);
          staticCtx.stroke();
        });
        junctions.forEach(junction => {
          staticCtx.fillStyle = staticColors[junction.color];
          staticCtx.globalAlpha = staticIntensity * .06;
          staticCtx.beginPath();
          staticCtx.arc(junction.x, junction.y, 7 * staticSize, 0, Math.PI * 2);
          staticCtx.fill();
          staticCtx.globalAlpha = staticIntensity * .7;
          staticCtx.beginPath();
          staticCtx.arc(junction.x, junction.y, 1.8 * staticSize, 0, Math.PI * 2);
          staticCtx.fill();
        });
        if (hybrid) {
          // Square terminals distinguish the transverse packet channels from
          // the round junctions and snakes without introducing a second grid.
          const pad=3*staticSize;
          for (const [i,lane] of signalLanes.entries()) {
            staticCtx.strokeStyle=staticColors[(i+1)%staticColors.length];
            staticCtx.lineWidth=staticSize;
            staticCtx.globalAlpha=staticIntensity*.7;
            for (const endpoint of [lane.points[0],lane.points.at(-1)]) {
              staticCtx.strokeRect(endpoint.x-pad,endpoint.y-pad,pad*2,pad*2);
            }
          }
        }
        staticCtx.globalAlpha = 1;
      };
      rasterizeStatic(colors, outline, weaveIntensity, size);
      phase('static-done');
      // Exact traveled-route paint. The helper retains only clipped route
      // intervals, so residue can never light adjacent lattice geometry.
      const paintField = createKenePaintTrail();
      return { paths, junctions, snakePoints, maxSnakeStep: maxSnakeStep, snakeSeed,
        snakeRoutes, signalLanes, snakes, birthSites, staticCanvas, rasterizeStatic, paintField,
        pulsePhase: 0, pulseLastTime: null,
        styleKey: `${weaveIntensity}:${outline}:${colors.join(',')}`,
        heads: [],
        layerVectors: [{ x: 1, y: 0 }, { x: 0, y: 1 }], mirroredPairs: paths.length / 2,
        junctionOffsetError: junctionNodes.length === junctions.length ? 0 : Infinity };
    },
    draw: (ctx, { width, height, time, reduced, scene, intensity, size, colors, outline }) => {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Style-only updates repaint the static raster in place. Snake state is
      // untouched so trajectories continue through palette/intensity changes.
      const weaveIntensity = intensity * setting('weaveIntensity', 100) / 100;
      let snakeIntensity = intensity * setting('snakeIntensity', 100) / 100;
      let weaveGain = 1;
      const pulseWeave = setting('pulseWeave', false);
      const pulseSnakes = setting('pulseSnakes', false);
      if (!reduced && (pulseWeave || pulseSnakes)) {
        const speed = setting('pulseSpeed', 100) / 100;
        const depth = setting('pulseVariation', 30) / 100;
        const delta = scene.pulseLastTime == null ? 0 : Math.max(0, time - scene.pulseLastTime);
        scene.pulsePhase += delta * speed / 2500;
        if (pulseWeave) weaveGain = pulseGain(scene.pulsePhase, depth, 761);
        if (pulseSnakes) snakeIntensity *= pulseGain(scene.pulsePhase, depth, 1453);
      }
      scene.pulseLastTime = reduced ? null : time;
      const styleKey = `${weaveIntensity}:${outline}:${colors.join(',')}`;
      if (scene.styleKey !== styleKey) {
        if (typeof scene.rasterizeStatic === 'function') {
          scene.rasterizeStatic(colors, outline, weaveIntensity, size);
        }
        scene.styleKey = styleKey;
      }
      if (scene.weaveGain !== weaveGain) {
        scene.staticCanvas.style.opacity = String(weaveGain);
        scene.weaveGain = weaveGain;
      }
      const renderTime = reduced ? 0 : time;

      // Exact route residue is drawn before heads/tails. The helper owns both
      // its fade clock and its bounded segment collection.
      const paintTrailOn = setting('snakePaintTrail', false);
      const paintField = scene.paintField;
      if (paintTrailOn) {
        paintField.draw(ctx, { time: renderTime, colors, intensity: weaveIntensity * weaveGain, size });
      } else if (paintField.segmentCount) {
        paintField.clear();
      }

      const snakeCount = setting('snakeCount', 7);
      const snakeSpeedPct = setting('snakeSpeed', 100) / 100;
      const speedVariationOn = setting('snakeSpeedVariationToggle', false);
      const speedVariation = setting('snakeSpeedVariation', 30) / 100;
      const lengthVariation = setting('snakeLengthVariation', 0) / 100;
      const lifetimeVariation = setting('snakeLifetimeVariation', 0) / 100;
      const shorterLastLonger = setting('shorterLastLonger', false);
      const shorterLifetimeScale = setting('shorterLifetimeScale', 100) / 100;
      const longerDisappearSooner = setting('longerDisappearSooner', false);
      const longerLifetimeScale = setting('longerLifetimeScale', 100) / 100;
      const baseTraverse = 16000 / snakeSpeedPct;
      if (!scene.birthSites.length) return;
      const visibleCount = Math.min(Math.ceil(snakeCount), scene.snakes.length);
      if (hybrid) {
        // Packet lanes use the transverse strands of the same woven lattice.
        // Interleave their phase so a junction never flashes in unison.
        const traffic=Math.round(setting('signalActivity',50)*.24);
        scene.signalCount=traffic;
        ctx.lineWidth=2.6*size;
        for (let i=0;i<traffic;i++) {
          const lane=scene.signalLanes[i%scene.signalLanes.length];
          const phase=(renderTime*.00012+i*.61803398875)%1;
          const head=kenePoint(lane,phase);
          ctx.strokeStyle=colors[i%colors.length]; ctx.globalAlpha=intensity*.85;
          ctx.beginPath();
          traceKeneRange(ctx,lane,Math.max(0,phase-.014)*lane.total,phase*lane.total);
          ctx.stroke();
          ctx.fillStyle=colors[i%colors.length];
          for (const [radius,opacity] of [[8,.10],[5,.32],[2.8,.95]]) {
            ctx.globalAlpha=intensity*opacity;
            ctx.beginPath();ctx.arc(head.x,head.y,radius*size,0,Math.PI*2);ctx.fill();
          }
          ctx.fillStyle=colors[(i+1)%colors.length];
          ctx.globalAlpha=intensity;
          ctx.beginPath();ctx.arc(head.x,head.y,1.3*size,0,Math.PI*2);ctx.fill();
        }
      }
      // At the original population limit, short local strokes rasterize
      // cheaply on software Canvas. Batch the larger populations instead.
      const denseBatch=visibleCount>64 ? createKeneTailBatch() : null;
      scene.heads.length = visibleCount;
      let birthClearance=null;
      for (let signalIndex = 0; signalIndex < visibleCount; signalIndex += 1) {
        const snake = scene.snakes[signalIndex];
        if (!snake.spawned) {
          const seed = scene.snakeSeed + signalIndex * 131;
          // A newly enabled suffix shares the same candidate sites. Maintain
          // the nearest occupied distance once instead of rescanning all heads.
          if (denseBatch && !birthClearance) {
            birthClearance=scene.birthSites.map(site=>keneHeadGapSquared(site.point,scene.heads,signalIndex));
          }
          const site = keneBirthSite(scene.birthSites, scene.heads, signalIndex, seed, birthClearance);
          if (birthClearance) scene.birthSites.forEach((candidate,i)=>{
            const dx=candidate.point.x-site.point.x, dy=candidate.point.y-site.point.y;
            birthClearance[i]=Math.min(birthClearance[i],dx*dx+dy*dy);
          });
          snake.routeIndex = site.routeIndex;
          snake.progress = snake.reverse ? 1 - site.position : site.position;
          snake.spawned = true;
        }
        const previousTime = snake.lastTime;
        const elapsed = previousTime && renderTime > previousTime
          ? Math.min(80, renderTime - previousTime) : 0;
        snake.lastTime = renderTime;
        // Capture the actual outgoing head before any rollover can change its
        // route or direction. Paint intervals use this state, never a chord
        // from the previous route to the next route.
        const oldRouteIndex = snake.routeIndex;
        const oldReverse = snake.reverse;
        const oldProgress = Math.max(0, Math.min(1, snake.progress));
        const oldCycle = snake.cycle;
        const oldRoute = scene.snakeRoutes[oldRouteIndex];
        const oldHeadProgress = oldReverse ? 1 - oldProgress : oldProgress;
        const random = scene.snakeSeed + signalIndex * 131 + oldCycle * 47;
        const oldColorIndex = Math.floor(clankerNoise(random + 31) * colors.length);
        const tailSteps = Math.max(8, Math.round(64 * (1 + (snake.lengthNoise * 2 - 1) * lengthVariation * .6)));
        const lengthRatio = tailSteps / 64;
        let traverseTime = baseTraverse;
        if (speedVariationOn) {
          traverseTime *= 1 + (snake.speedNoise * 2 - 1) * speedVariation * .45;
        }
        let duration = traverseTime * (1 + (snake.lifetimeNoise * 2 - 1) * lifetimeVariation * .45);
        if (shorterLastLonger && lengthRatio < 1) duration *= 1 + (1 - lengthRatio) * shorterLifetimeScale;
        if (longerDisappearSooner && lengthRatio > 1) duration *= Math.max(.2, 1 - (lengthRatio - 1) * longerLifetimeScale);
        // Integrate the current velocity.  Changing speed/lifetime controls
        // therefore changes only the next increment; the current head remains
        // where it was instead of being recomputed from a new global phase.
        snake.progress += elapsed / Math.max(1, duration);
        const rolledOver = snake.progress >= 1;
        if (rolledOver) {
          snake.progress %= 1;
          const anchor = snake.reverse ? oldRoute.points[0] : oldRoute.points.at(-1);
          const next = keneSuccessor(scene, anchor, clankerNoise(random + 17) > .5, snake.progress, signalIndex, size);
          snake.routeIndex = next.routeIndex;
          snake.reverse = next.reverse;
          snake.cycle += 1;
          snake.lengthNoise = clankerNoise(scene.snakeSeed + signalIndex * 131 + snake.cycle * 47 + 43);
          snake.lifetimeNoise = clankerNoise(scene.snakeSeed + signalIndex * 131 + snake.cycle * 47 + 61);
          snake.speedNoise = clankerNoise(scene.snakeSeed + signalIndex * 131 + snake.cycle * 47 + 71);
          snake.transitionAlpha = 1;
        }
        const progress = Math.max(0, Math.min(1, snake.progress));
        const route = scene.snakeRoutes[snake.routeIndex];
        const reverse = snake.reverse;
        const headProgress = reverse ? 1 - progress : progress;
        const headColorIndex = rolledOver
          ? Math.floor(clankerNoise(scene.snakeSeed + signalIndex * 131 + snake.cycle * 47 + 31) * colors.length)
          : oldColorIndex;
        if (paintTrailOn && paintField && !reduced && elapsed > 0) {
          if (rolledOver) {
            // Do not join routes: close the outgoing path and begin the new
            // path independently, with lifecycle-qualified merge keys.
            paintField.depositRange(
              oldRoute, oldHeadProgress, oldReverse ? 0 : 1, oldColorIndex, renderTime,
              `${signalIndex}:${oldCycle}:${oldRouteIndex}`,
            );
            paintField.depositRange(
              route, reverse ? 1 : 0, headProgress, headColorIndex, renderTime,
              `${signalIndex}:${snake.cycle}:${snake.routeIndex}`,
            );
          } else {
            paintField.depositRange(
              route, oldHeadProgress, headProgress, headColorIndex, renderTime,
              `${signalIndex}:${oldCycle}:${oldRouteIndex}`,
            );
          }
        }
        const fade = Math.max(snakeFadeAlpha(progress, duration), snake.transitionAlpha);
        snake.transitionAlpha = Math.max(0, snake.transitionAlpha - elapsed / SNAKE_FADE_IN_MS);
        const headPoint = kenePoint(route, headProgress);
        scene.heads[signalIndex] = {
          x: headPoint.x, y: headPoint.y, routeIndex: snake.routeIndex,
          reverse: snake.reverse, progress: snake.progress, cycle: snake.cycle,
        };
        if (denseBatch) {
          denseBatch.add(route,headProgress,reverse,tailSteps,headColorIndex,fade,headPoint);
          continue;
        }
        const tail = [];
        for (let step = tailSteps; step >= 0; step -= 1) {
          const pointProgress = headProgress + (reverse ? step : -step) * .0024;
          if (pointProgress >= 0 && pointProgress <= 1) tail.push(kenePoint(route, pointProgress));
        }
        if (tail.length < 2) continue;
        const signalColor = colors[headColorIndex];
        // Tail opacity is monotonic, so bounded buckets preserve the taper.
        // Canvas shadows were the expensive part: use a small transparent
        // stroke stack instead of a blurred stroke for every bucket.
        const tailSegments = tail.length - 1;
        const fadeBuckets = 8;
        const strokeTailBuckets = (strokeStyle, lineWidth, alpha, taper = 2.25) => {
          ctx.strokeStyle = strokeStyle;
          ctx.lineWidth = lineWidth;
          for (let bucket = 0; bucket < fadeBuckets; bucket += 1) {
            const first = Math.max(1, Math.floor(bucket * tailSegments / fadeBuckets) + 1);
            const last = Math.min(tailSegments, Math.floor((bucket + 1) * tailSegments / fadeBuckets));
            if (first > last) continue;
            ctx.beginPath();
            ctx.moveTo(tail[first - 1].x, tail[first - 1].y);
            for (let index = first; index <= last; index += 1) {
              ctx.lineTo(tail[index].x, tail[index].y);
            }
            const midpoint = ((first + last) / 2) / tailSegments;
            ctx.globalAlpha = snakeIntensity * alpha * fade * Math.pow(midpoint, taper);
            ctx.stroke();
          }
        };
        // Draw the halo as two continuous, low-alpha paths. Reusing this one
        // path avoids multiplying halo work by fade buckets and keeps either
        // tail endpoint quiet; the outline/core below retain the real taper.
        ctx.beginPath();
        ctx.moveTo(tail[0].x, tail[0].y);
        for (let index = 1; index < tail.length; index += 1) {
          ctx.lineTo(tail[index].x, tail[index].y);
        }
        ctx.strokeStyle = signalColor;
        ctx.lineWidth = 11 * size;
        ctx.globalAlpha = snakeIntensity * fade * .025;
        ctx.stroke();
        ctx.lineWidth = 6.5 * size;
        ctx.globalAlpha = snakeIntensity * fade * .055;
        ctx.stroke();
        strokeTailBuckets(outline, 7.5 * size, .72);
        strokeTailBuckets(signalColor, 3 * size, 1);
        const head = tail[tail.length - 1];
        scene.heads[signalIndex].x = head.x;
        scene.heads[signalIndex].y = head.y;
        // Soft circles are smooth on the existing Canvas2D surface and avoid a
        // per-snake/per-frame shadow kernel or a second canvas cache.
        ctx.fillStyle = signalColor;
        ctx.beginPath();
        ctx.arc(head.x, head.y, 10 * size, 0, Math.PI * 2);
        ctx.globalAlpha = snakeIntensity * fade * .045;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(head.x, head.y, 6.2 * size, 0, Math.PI * 2);
        ctx.globalAlpha = snakeIntensity * fade * .12;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(head.x, head.y, 5.1 * size, 0, Math.PI * 2);
        ctx.fillStyle = outline;
        ctx.globalAlpha = snakeIntensity * fade * .8;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(head.x, head.y, 3.8 * size, 0, Math.PI * 2);
        ctx.fillStyle = signalColor;
        ctx.globalAlpha = snakeIntensity * fade;
        ctx.fill();
      }
      denseBatch?.draw(ctx,colors,outline,size,snakeIntensity);
    },
  };
}
