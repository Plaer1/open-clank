// Eighth-note clock at 66 BPM. The quiet bed moves E / D / C / D on
// quarter notes. Leave the thirds open so the legacy bed can play too.
const note = (midi, beats, gain, wave = 'sine') => ({ midi, beats, gain, wave });
const roots = [52, 50, 48, 50];

// Lantern Glass: two struck bells and a delayed, softer reflection.
const bells = [[76, 79], [71, 72], [79, 76], [83, 79], [76, 72], [71, 67], [79, 76], [76, 67]];
function lantern(bar, tick, energy) {
  const [first, second] = bells[bar];
  if (tick === 0) return [note(first, 1.4, .068 + .02 * energy)];
  if (tick === 3 && energy > .24) return [note(69, .32, .04, 'triangle')];
  if (tick === 4) return [note(second, .82, .064)];
  if (tick === 6 && bar % 2 === 0) return [note(first - 12, .72, .038)];
  if (tick === 7 && energy > .65) return [note(74, .28, .036)];
  return [];
}

// Pocket Dynamo: a 3+3+2 bass pulse with syncopated wooden clicks.
function dynamo(bar, tick, energy) {
  const root = roots[Math.floor(tick / 2)];
  if (tick === 0 || tick === 3 || tick === 6) {
    const fifth = (tick === 3) !== (bar % 4 === 3);
    return [note(root + (fifth ? 7 : 0), .33, .084 + .014 * energy, 'triangle')];
  }
  if (tick === 5 || (tick === 1 && bar % 2) || (tick === 7 && energy > .32)) {
    return [note(root + 19, .18, .044 + .028 * energy)];
  }
  if (tick === 2 && energy > .7) return [note(74, .13, .032)];
  return [];
}

// Cloud Spool: slow alternating suspensions with a rising inner voice.
const canopy = [67, 64, 71, 69, 64, 67, 69, 62];
function spool(bar, tick, energy) {
  if (tick === 0) return [note(canopy[bar], 3.65, .062), note(59, 1.8, .032, 'triangle')];
  if (tick === 4) return [note(bar % 2 ? 55 : 60, 1.72, .046, 'triangle')];
  if (energy > .18 && tick === 2) return [note(69, .8, .026 + .022 * energy)];
  if (energy > .48 && tick === 5) return [note(72, .42, .038)];
  if (energy > .74 && tick === 6) return [note(74, .76, .044)];
  return [];
}

const arrangements = [lantern, dynamo, spool];
export function idleScore(track, step, energy) {
  return arrangements[track](Math.floor(step / 8) % 8, step % 8, energy);
}
