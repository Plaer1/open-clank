// Automatic upgrades spend no mutable balance. Each threshold describes the
// cumulative cost of installing that part and every part before it.
const PARTS = [
  [1, 'Copper coil', 2],
  [5, 'Spark plug', 3],
  [10, 'Flywheel', 4, { boostDuration: 2 }],
  [25, 'Relay bank', 6],
  [50, 'Twin pistons', 8, { bonus: 5 }],
  [100, 'Pressure gauge', 12],
  [250, 'Dynamo', 16, { boostDuration: 4 }],
  [500, 'Crystal lens', 24],
  [1000, 'Cooling fins', 32],
  [2500, 'Pulse motor', 48, { bonus: 10 }],
  [5000, 'Flux ring', 64],
  [10000, 'Solar array', 96],
  [25000, 'Ion drive', 128, { boostDuration: 6 }],
  [50000, 'Prism core', 192],
  [100000, 'Star forge', 256, { bonus: 20 }],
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
  // Pause keeps prior actions. Clear keeps just the highest installed part,
  // a floor on eligibility, never an extra balance to spend a second time.
  const retained = count(human?.retained_credits) ?? 0;
  const earned = Math.max(retained, best + Math.floor((actions ?? 0) / 20));
  const credits = calls === null && actions === null && !earned
    ? null : Math.min(Number.MAX_SAFE_INTEGER, earned);
  return { credits, partial: calls === null || actions === null || coverage === 'partial' };
}

export function idleProgress(report, { preview = false, seconds = 0, taps = 0, bonusSeconds = 0 } = {}) {
  const { credits, partial } = earnings(preview ? null : report);
  const upgrades = PARTS.map(([threshold, label, multiplier, effect]) => ({
    ...effect,
    id: threshold, label, threshold, multiplier, unlocked: credits !== null && credits >= threshold,
  }));
  let level = 0, boostDuration = .25, tapValue = 5;
  for (const part of upgrades) {
    if (!part.unlocked) break;
    level++;
    boostDuration = part.boostDuration ?? boostDuration;
    tapValue += part.bonus ?? 0;
  }
  const multiplier = upgrades[level - 1]?.multiplier ?? 1;
  const bonus = tapValue * multiplier;
  const next = upgrades[level] ?? null;
  const remaining = next && credits !== null ? next.threshold - credits : null;

  // Session bonuses exist only in the points display. They never enter the
  // account report, the next threshold, or the saved station tiers.
  const time = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const boosted = Number.isFinite(bonusSeconds) ? Math.min(time, Math.max(0, bonusSeconds)) : 0;
  const sessionPoints = Math.min(Number.MAX_SAFE_INTEGER,
    Math.floor((time + boosted) * multiplier + (count(taps) ?? 0) * bonus));
  const points = Math.min(Number.MAX_SAFE_INTEGER, (credits ?? 0) * 10 * multiplier + sessionPoints);
  return { credits, partial, upgrades, level, next, remaining, multiplier, rate: multiplier,
    bonus, boostDuration, sessionPoints, points };
}
