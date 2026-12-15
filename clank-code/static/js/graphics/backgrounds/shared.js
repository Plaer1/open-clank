// Small deterministic helpers shared by several background renderers.

/** Stable pseudo-random value in [0, 1) for a seed: the same scene on every build. */
export function clankerNoise(seed) {
  const value = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return value - Math.floor(value);
}

export function clankerEdgeAlpha(x, y, extent, bounds) {
  const distance = Math.min(
    x - bounds.left,
    bounds.right - x,
    y - bounds.top,
    bounds.bottom - y,
  );
  const fadeBand = Math.max(8, Math.min(48, extent * .75));
  return Math.max(0, Math.min(1, (distance - extent) / fadeBand));
}

export function pointOnQuadratic(route, t) {
  const inv = 1 - t;
  return {
    x: inv * inv * route.a.x + 2 * inv * t * route.cx + t * t * route.b.x,
    y: inv * inv * route.a.y + 2 * inv * t * route.cy + t * t * route.b.y,
  };
}

export function pointOnPolyline(points, progress) {
  if (!points.length) return { x: 0, y: 0 };
  const lengths = [];
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const length = Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y);
    lengths.push(length);
    total += length;
  }
  let target = ((progress % 1) + 1) % 1 * total;
  for (let index = 0; index < lengths.length; index += 1) {
    if (target <= lengths[index]) {
      const amount = lengths[index] ? target / lengths[index] : 0;
      return {
        x: points[index].x + (points[index + 1].x - points[index].x) * amount,
        y: points[index].y + (points[index + 1].y - points[index].y) * amount,
      };
    }
    target -= lengths[index];
  }
  return points[points.length - 1];
}

export function pointOnCachedPolyline(route, progress) {
  if (!route.points.length) return { x: 0, y: 0 };
  const target = ((progress % 1) + 1) % 1 * route.total;
  // Find the segment containing the target without allowing the lower bound
  // to stall when the target falls before the first cumulative distance.
  let low = 0;
  let high = route.cumulative.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high + 1) / 2);
    if (route.cumulative[middle] <= target) low = middle;
    else high = middle - 1;
  }
  const segment = Math.min(low, route.points.length - 2);
  const start = route.cumulative[segment];
  const length = route.cumulative[segment + 1] - start;
  const amount = length ? (target - start) / length : 0;
  const a = route.points[segment];
  const b = route.points[segment + 1];
  return {
    x: a.x + (b.x - a.x) * amount,
    y: a.y + (b.y - a.y) * amount,
  };
}
