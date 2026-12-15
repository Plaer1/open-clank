import { getBackgroundEffectControlValue } from './controls.js';
import { clankerNoise, pointOnQuadratic } from './shared.js';

export const controls = [
  { key: 'gridDensity', label: 'Grid density', min: 50, max: 200, step: 5, default: 100, unit: '%' },
  { key: 'activity', label: 'Signal activity', min: 0, max: 200, step: 5, default: 100, unit: '%' },
  { key: 'speed', label: 'Signal speed', min: 0, max: 250, step: 5, default: 100, unit: '%' },
  { key: 'trackBrightness', label: 'Track brightness', min: 0, max: 100, step: 5, default: 100, unit: '%' },
];

// S25 Signal Routes — persistent bead state on a bounded path graph.
//
// The previous renderer wrapped each packet's progress with `% 1`, so a packet
// that reached a route endpoint teleported back to the start. Beads here own a
// distance along one edge and roll into a connected edge at the junction, so
// position is continuous through the graph. A fixed pool, branch cooldown and
// retirement keep density stable over long runs; palette/intensity changes do
// not rebuild the scene (see `_mountClankerEffect` scene key).
export function create() {
  // Pool and branch policy. `MAX_ROUTE_BEADS` is a hard cap; splits refuse to
  // spawn above it and old beads retire when a younger one needs the slot.
  const MAX_ROUTE_BEADS = 48;
  const control = key => getBackgroundEffectControlValue('clanker-routefield', key, 100);
  const BEAD_LIFETIME_MS = 42000;
  const BRANCH_COOLDOWN_MS = 5200;
  // Roll weights for the seeded per-frame bead policy. The effective per-frame
  // direction-change chance is WEIGHT * .02 (≈ 0.0032) — the name says weight,
  // not chance, so the scale at the use site is not a surprise.
  const DIRECTION_CHANGE_WEIGHT = .16;
  const COLOR_CHANGE_CHANCE = .12;
  const SPLIT_CHANCE = .08;
  // Sampled polyline segments per quadratic edge — enough for smooth travel
  // without paying a bezier evaluation per bead per frame.
  const SAMPLES_PER_ROUTE = 18;

  const sampleQuadratic = (route) => {
    const points = [];
    for (let index = 0; index <= SAMPLES_PER_ROUTE; index += 1) {
      points.push(pointOnQuadratic(route, index / SAMPLES_PER_ROUTE));
    }
    const cumulative = [0];
    for (let index = 1; index < points.length; index += 1) {
      cumulative.push(cumulative[index - 1] + Math.hypot(
        points[index].x - points[index - 1].x,
        points[index].y - points[index - 1].y,
      ));
    }
    return { points, cumulative, total: cumulative[cumulative.length - 1] || 1 };
  };

  const beadPosition = (route, distance) => {
    const samples = route.samples;
    const clamped = Math.max(0, Math.min(samples.total, distance));
    let low = 0;
    let high = samples.cumulative.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high + 1) / 2);
      if (samples.cumulative[middle] <= clamped) low = middle;
      else high = middle - 1;
    }
    const segment = Math.min(low, samples.points.length - 2);
    const start = samples.cumulative[segment];
    const length = samples.cumulative[segment + 1] - start;
    const amount = length ? (clamped - start) / length : 0;
    const a = samples.points[segment];
    const b = samples.points[segment + 1];
    return { x: a.x + (b.x - a.x) * amount, y: a.y + (b.y - a.y) * amount };
  };

  return {
    sceneKey: () => control('gridDensity'),
    build: ({ width, height, dpr, size, safeBounds }) => {
      const density = control('gridDensity') / 100;
      const columns = Math.min(36, Math.max(3, Math.round(density * Math.max(6, Math.ceil(width / (210 * size)) + 1))));
      const rows = Math.min(24, Math.max(3, Math.round(density * Math.max(5, Math.ceil(height / (165 * size)) + 1))));
      const gapX = safeBounds.width / (columns - 1);
      const gapY = safeBounds.height / (rows - 1);
      const nodes = [];
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const seed = row * 97 + column * 29;
          const baseX = safeBounds.left + column * gapX;
          const baseY = safeBounds.top + row * gapY;
          nodes.push({
            x: column === 0 ? safeBounds.left : column === columns - 1 ? safeBounds.right : baseX + (clankerNoise(seed) - .5) * gapX * .38,
            y: row === 0 ? safeBounds.top : row === rows - 1 ? safeBounds.bottom : baseY + (clankerNoise(seed + 13) - .5) * gapY * .34,
            color: (row * 2 + column) % 6,
            hub: (row + column * 2) % 6 === 0,
            // Branch cooldown clock (ms) — a junction that just split stays
            // quiet so one hot node cannot monopolize the pool.
            lastBranchAt: -BRANCH_COOLDOWN_MS,
            incident: [],
          });
        }
      }
      const routes = [];
      const nodeAt = (row, column) => nodes[row * columns + column];
      const connect = (a, b, seed) => {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const length = Math.hypot(dx, dy) || 1;
        const bend = (clankerNoise(seed) - .5) * Math.min(gapX, gapY) * .7;
        const route = {
          a, b,
          index: routes.length,
          phase: clankerNoise(seed + 41),
          color: (a.color + b.color + seed) % 6,
          cx: Math.max(safeBounds.left, Math.min(safeBounds.right, (a.x + b.x) / 2 - (dy / length) * bend)),
          cy: Math.max(safeBounds.top, Math.min(safeBounds.bottom, (a.y + b.y) / 2 + (dx / length) * bend)),
        };
        route.samples = sampleQuadratic(route);
        routes.push(route);
        a.incident.push(route.index);
        b.incident.push(route.index);
      };
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const seed = row * 101 + column * 17;
          if (column < columns - 1) connect(nodeAt(row, column), nodeAt(row, column + 1), seed);
          if (row < rows - 1 && (row + column) % 2 === 0) connect(nodeAt(row, column), nodeAt(row + 1, column), seed + 7);
          if (row < rows - 1 && column < columns - 1 && (row * 3 + column) % 5 === 0) {
            connect(nodeAt(row, column), nodeAt(row + 1, column + 1), seed + 19);
          }
        }
      }

      // Persistent bead pool. Each bead owns one edge and a distance along it.
      // Positions survive palette/intensity changes because the scene is not
      // rebuilt for style (T08) — only for geometry/topology.
      const beads = [];
      const seedBeads = Math.min(22, Math.max(10, Math.round(routes.length * .28)));
      const seedBead = (index, time) => {
        const routeIndex = Math.floor(clankerNoise(index * 53 + 3) * routes.length);
        const route = routes[Math.min(routeIndex, routes.length - 1)];
        beads.push({
          routeIndex: route.index,
          distance: clankerNoise(index * 29 + 7) * route.samples.total,
          direction: clankerNoise(index * 19 + 11) > .5 ? 1 : -1,
          color: route.color,
          speed: 34 + clankerNoise(index * 41 + 13) * 26,
          glow: .55 + clankerNoise(index * 61 + 17) * .45,
          bornAt: time - clankerNoise(index * 71 + 19) * BEAD_LIFETIME_MS,
          // Last time this bead asked for a split — feeds the junction clock.
          lastSplitAt: -BRANCH_COOLDOWN_MS,
        });
      };

      const staticCanvas = document.createElement('canvas');
      const ratio = Math.min(dpr, 1.5, 4096 / width, 4096 / height, Math.sqrt(2_000_000 / (width * height)));
      staticCanvas.width = Math.max(1, Math.floor(width * ratio));
      staticCanvas.height = Math.max(1, Math.floor(height * ratio));
      const tracks = staticCanvas.getContext('2d');

      return {
        staticCanvas, tracks, ratio, seedBeads, seedBead,
        nodes,
        hubs: nodes.filter(node => node.hub),
        routes,
        beads,
        beadPolicy: {
          MAX_ROUTE_BEADS, BEAD_LIFETIME_MS, BRANCH_COOLDOWN_MS,
          DIRECTION_CHANGE_WEIGHT, COLOR_CHANGE_CHANCE, SPLIT_CHANCE,
        },
        stats: { splits: 0, retirements: 0, transitions: 0 },
        lastTime: 0,
      };
    },
    draw: (ctx, { time, reduced, scene, intensity, size, colors, outline }) => {
      // Reduced motion is a hard visual freeze: geometry stays visible and
      // beads are pinned to their seeded positions so a delayed repaint cannot
      // move the scene. No continuous travel, no junction rolls.
      const renderTime = reduced ? 0 : time;
      const elapsed = (!reduced && scene.lastTime && renderTime > scene.lastTime)
        ? Math.min(64, renderTime - scene.lastTime) : 0;
      if (!reduced) scene.lastTime = renderTime;

      const trackIntensity = intensity * control('trackBrightness') / 100;
      const trackStyle = `${trackIntensity}:${outline}:${colors.join(',')}`;
      if (scene.tracks && trackStyle !== scene.trackStyle) {
        scene.trackStyle = trackStyle;
        const tracks = scene.tracks;
        tracks.setTransform(scene.ratio, 0, 0, scene.ratio, 0, 0);
        tracks.clearRect(0, 0, scene.staticCanvas.width / scene.ratio, scene.staticCanvas.height / scene.ratio);
        for (const node of scene.hubs) {
          tracks.save();
          tracks.translate(node.x, node.y);
          tracks.rotate(-.28);
          tracks.fillStyle = outline;
          tracks.globalAlpha = trackIntensity * .72;
          tracks.fillRect(-18 * size, -6 * size, 36 * size, 12 * size);
          for (let segment = 0; segment < 3; segment += 1) {
            tracks.fillStyle = colors[(node.color + segment) % colors.length];
            tracks.globalAlpha = trackIntensity * (.5 + segment * .1);
            tracks.fillRect((-15 + segment * 11) * size, -3 * size, 8 * size, 6 * size);
          }
          tracks.restore();
        }
        for (const route of scene.routes) {
          tracks.beginPath();
          tracks.moveTo(route.a.x, route.a.y);
          tracks.quadraticCurveTo(route.cx, route.cy, route.b.x, route.b.y);
          tracks.setLineDash([]);
          tracks.strokeStyle = outline;
          tracks.lineWidth = 3 * size;
          tracks.globalAlpha = trackIntensity * .34;
          tracks.stroke();
          tracks.strokeStyle = colors[route.color];
          tracks.lineWidth = 1 * size;
          tracks.globalAlpha = trackIntensity * .12;
          tracks.stroke();
          tracks.setLineDash([2 * size, 16 * size]);
          tracks.lineDashOffset = 0;
          tracks.strokeStyle = colors[route.color];
          tracks.lineWidth = 1.2 * size;
          tracks.globalAlpha = trackIntensity * .30;
          tracks.stroke();
        }
        tracks.setLineDash([]);
        for (const node of scene.nodes) {
          const radius = (node.hub ? 5 : 3.5) * size;
          tracks.beginPath();
          tracks.arc(node.x, node.y, radius + 2 * size, 0, Math.PI * 2);
          tracks.fillStyle = outline;
          tracks.globalAlpha = trackIntensity * 0.82;
          tracks.fill();
          tracks.beginPath();
          tracks.arc(node.x, node.y, radius, 0, Math.PI * 2);
          tracks.fillStyle = colors[node.color];
          tracks.globalAlpha = trackIntensity * (node.hub ? 0.88 : 0.62);
          tracks.fill();
        }
      }

      const activity = control('activity') / 100;
      if (activity !== scene.activity) {
        scene.activity = activity;
        const count = Math.min(MAX_ROUTE_BEADS, Math.round(scene.seedBeads * activity));
        scene.beads.length = Math.min(scene.beads.length, count);
        while (scene.beads.length < count) scene.seedBead(scene.beads.length, renderTime);
        scene.beadPolicy.MAX_ROUTE_BEADS = Math.min(MAX_ROUTE_BEADS, Math.ceil(count * 2.5));
      }
      const speed = control('speed') / 100;
      // ── Beads ──
      const policy = scene.beadPolicy;
      const advance = (bead) => {
        if (!speed || !elapsed || !scene.routes.length) return;
        const route = scene.routes[bead.routeIndex];
        if (!route) return;
        const now = renderTime;
        // Lifetime: retire and respawn on a random edge so density stays
        // stable without letting the pool grow.
        if (now - bead.bornAt > policy.BEAD_LIFETIME_MS) {
          const respawnIndex = Math.floor(clankerNoise(now * .001 + bead.routeIndex * 7) * scene.routes.length);
          const respawn = scene.routes[Math.min(respawnIndex, scene.routes.length - 1)];
          bead.routeIndex = respawn.index;
          bead.distance = clankerNoise(now * .0013 + respawn.index) * respawn.samples.total;
          bead.direction = clankerNoise(now * .0017 + respawn.index) > .5 ? 1 : -1;
          bead.color = respawn.color;
          bead.bornAt = now;
          bead.glow = .55 + clankerNoise(now * .0019) * .45;
          scene.stats.retirements += 1;
          return;
        }
        // `speed` is pixels per second; integrating elapsed milliseconds at
        // 0.001 keeps motion continuous and slow enough to follow on each edge.
        bead.distance += bead.speed * speed * size * .001 * elapsed * bead.direction;

        // Occasional direction / color changes — seeded, not per-frame random.
        const roll = clankerNoise(now * .0007 + bead.routeIndex * 13 + bead.distance * .001);
        if (roll < policy.DIRECTION_CHANGE_WEIGHT * .02) bead.direction *= -1;
        else if (roll < (policy.DIRECTION_CHANGE_WEIGHT + policy.COLOR_CHANGE_CHANCE) * .02) {
          bead.color = (bead.color + 1) % colors.length;
        }

        const total = route.samples.total;
        if (bead.distance <= 0 || bead.distance >= total) {
          // Reached a junction. Roll into a connected edge starting at the
          // arrival node — the bead's position stays exactly on the junction.
          const reachedEnd = bead.distance >= total;
          const arrivingAt = reachedEnd ? route.b : route.a;
          const leavingFrom = reachedEnd ? route.a : route.b;
          const candidates = arrivingAt.incident
            .map(index => scene.routes[index])
            .filter(candidate => candidate && candidate !== route);
          if (!candidates.length) {
            bead.direction = reachedEnd ? -1 : 1;
            bead.distance = Math.max(0, Math.min(total, bead.distance));
            return;
          }
          // Prefer an edge that does not immediately reverse onto the node we
          // just left, so travel reads as continuous flow through the junction.
          const forward = candidates.filter(candidate =>
            candidate.a !== leavingFrom && candidate.b !== leavingFrom);
          const pool = forward.length ? forward : candidates;
          const choice = Math.floor(clankerNoise(now * .0009 + bead.routeIndex * 17) * pool.length);
          const next = pool[Math.min(choice, pool.length - 1)];
          bead.routeIndex = next.index;
          // Continuous handoff: enter the new edge at the shared junction.
          const enterFromB = next.b === arrivingAt;
          bead.direction = enterFromB ? -1 : 1;
          bead.distance = enterFromB ? next.samples.total : 0;
          if (clankerNoise(now * .0011 + next.index) < policy.COLOR_CHANGE_CHANCE * .2) {
            bead.color = next.color;
          }
          scene.stats.transitions += 1;

          // Splits: at a cooled-down junction, with pool headroom, a second
          // bead peels onto a different incident edge.
          const cooled = now - arrivingAt.lastBranchAt >= policy.BRANCH_COOLDOWN_MS;
          const wantsSplit = clankerNoise(now * .0021 + next.index * 3) < policy.SPLIT_CHANCE;
          if (cooled && wantsSplit && scene.beads.length < policy.MAX_ROUTE_BEADS) {
            const alternate = candidates.filter(candidate => candidate !== next);
            if (alternate.length) {
              const alt = alternate[Math.floor(clankerNoise(now * .0023 + next.index) * alternate.length)];
              const altFromB = alt.b === arrivingAt;
              scene.beads.push({
                routeIndex: alt.index,
                distance: altFromB ? alt.samples.total : 0,
                direction: altFromB ? -1 : 1,
                color: alt.color,
                speed: bead.speed * (0.85 + clankerNoise(now * .0027) * .3),
                glow: .55 + clankerNoise(now * .0029) * .45,
                bornAt: now,
                lastSplitAt: now,
              });
              arrivingAt.lastBranchAt = now;
              bead.lastSplitAt = now;
              scene.stats.splits += 1;
            }
          }
        }
      };

      if (!reduced) {
        for (const bead of scene.beads) advance(bead);
        // Hard cap enforcement: if a burst pushed past the pool, retire the
        // oldest beads. Density must never grow without bound.
        while (scene.beads.length > policy.MAX_ROUTE_BEADS) {
          scene.beads.shift();
          scene.stats.retirements += 1;
        }
      }

      for (const bead of scene.beads) {
        const route = scene.routes[bead.routeIndex];
        if (!route) continue;
        const point = beadPosition(route, bead.distance);
        const radius = (4 + bead.glow * 1.25) * size;
        // A compact bright marker and local halo keep motion legible while
        // the tracks remain scaffolding rather than the dominant signal.
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius + 4.2 * size, 0, Math.PI * 2);
        ctx.fillStyle = colors[bead.color];
        ctx.globalAlpha = intensity * .22 * bead.glow;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
        ctx.fillStyle = outline;
        ctx.lineWidth = 1.35 * size;
        ctx.globalAlpha = intensity * .92;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius * .76, 0, Math.PI * 2);
        ctx.fillStyle = colors[bead.color];
        ctx.globalAlpha = intensity * .98;
        ctx.fill();
      }
    },
  };
}
