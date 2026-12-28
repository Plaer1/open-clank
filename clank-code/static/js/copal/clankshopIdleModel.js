// Automatic upgrades spend no mutable balance. Each threshold describes the
// cumulative cost of installing that part and every part before it.
const PARTS = [
  [1, 'Copper coil', 2],
  [5, 'Spark plug', 3],
  [10, 'Flywheel', 4],
  [25, 'Relay bank', 6],
  [50, 'Twin pistons', 8],
  [100, 'Pressure gauge', 12],
  [250, 'Dynamo', 16],
  [500, 'Crystal lens', 24],
  [1000, 'Cooling fins', 32],
  [2500, 'Pulse motor', 48],
  [5000, 'Flux ring', 64],
  [10000, 'Solar array', 96],
  [25000, 'Ion drive', 128],
  [50000, 'Prism core', 192],
  [100000, 'Star forge', 256],
  [250000, 'Orbital crown', 512],
];

const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;

// Only the account report can fund parts. A legacy tier proves a minimum
// number of completed calls even if that history is no longer available.
function earnings(report) {
  const { tools, human, progression } = report ?? {};
  const coverage = tools?.coverage?.state;
  const calls = coverage === 'unavailable' || tools?.state === 'unavailable'
    ? null : count(tools?.completed_calls);
  const actions = count(human?.total);
  const legacy = [0, 25, 100, 500][count(progression?.tier)] ?? 0;
  const best = Math.max(legacy, count(progression?.peak_completed_calls) ?? 0, calls ?? 0);
  const credits = calls === null && actions === null && !best
    ? null : Math.min(Number.MAX_SAFE_INTEGER, best + Math.floor((actions ?? 0) / 20));
  return { credits, partial: calls === null || actions === null || coverage === 'partial' };
}

export function idleProgress(report, { preview = false, seconds = 0, taps = 0 } = {}) {
  const { credits, partial } = earnings(preview ? null : report);
  const upgrades = PARTS.map(([threshold, label, multiplier]) => ({
    id: threshold, label, threshold, multiplier, unlocked: credits !== null && credits >= threshold,
  }));
  const level = upgrades.filter(part => part.unlocked).length;
  const multiplier = upgrades[level - 1]?.multiplier ?? 1;

  // Session bonuses exist only in the points display. They never enter the
  // account report, the next threshold, or the saved station tiers.
  const time = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const base = (credits ?? 0) * 10 + time + (count(taps) ?? 0) * 5;
  const points = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(base * multiplier));
  return { credits, partial, upgrades, level, next: upgrades[level] ?? null, multiplier, rate: multiplier, points };
}
