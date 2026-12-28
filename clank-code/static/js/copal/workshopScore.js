// Root, fifth, then three upper voices in close position. The quiet loop
// changes chords every beat. The fallback loop holds each one for a bar.
const quiet = [
  [36, 43, 64, 67, 72], [41, 48, 63, 67, 69],
  [38, 45, 65, 69, 72], [43, 50, 65, 67, 71],
];
const legacy = [
  quiet[0], quiet[0], [41, 48, 65, 69, 72], [43, 50, 62, 67, 71],
];

// Four-bar phrases, one slot per eighth note. Negative slots are rests.
const relay = [
  2, 3, -1, 4, 3, -1, 2, -1,
  3, -1, 2, 3, -1, 4, 3, 2,
  2, 3, -1, 4, 4, -1, 3, 4,
  4, -1, 3, -1, 2, 3, -1, -1,
];
const rivets = [
  0, -1, -1, 1, 0, -1, 1, -1,
  0, -1, 1, -1, -1, 0, -1, 1,
  0, -1, -1, 1, 0, 1, -1, 0,
  1, 0, -1, 1, 0, -1, -1, -1,
];

export function workshopScore(track, step, energy, fallback = false) {
  const slot = step % 8;
  const bar = Math.floor(step / 8);
  const chord = fallback ? legacy[bar % 4] : quiet[Math.floor(slot / 2)];
  const phrase = step % 32;
  const notes = [];
  const play = (voice, beats, gain, wave = 'sine', transpose = 0) => {
    if (voice >= 0) notes.push({ midi: chord[voice] + transpose, beats, gain, wave });
  };

  if (track === 0) {
    // Copper Relay. A plucked question and answer with a low work pulse.
    const voice = relay[phrase];
    play(voice, slot % 2 ? .27 : .46, .067 + .021 * energy, 'triangle');
    if (slot === 0 || (energy > .35 && slot === 4)) play(0, .78, .075);
    if (energy > .68 && voice < 0) play(3, .18, .034, 'sine', 12);
  } else if (track === 1) {
    // Glass Lathe. Slowly rotating bell pairs, with a glint on the upbeats.
    const inversion = (bar + Math.floor(slot / 2)) % 3;
    if (slot % 2 === 0) {
      play(2 + inversion, .94, .073);
      play(2 + (inversion + 1) % 3, .84, .052, 'sine', -12);
    } else if (slot === 3 || (energy > .42 && slot !== 7) || energy > .8) {
      play(2 + (inversion + 2) % 3, .4, .026 + .02 * energy, 'sine', 12);
    }
  } else {
    // Rivet Shift. Syncopated bass against short, staggered chord stabs.
    play(rivets[phrase], slot === 0 ? .69 : .32, .094, 'triangle');
    if (slot === 2 || slot === 6 || (energy > .55 && slot === 5)) {
      play(2, .19, .041, 'triangle');
      play(4, .24, .046 + .02 * energy);
    } else if (energy > .25 && slot === 7 && bar % 2 === 1) {
      play(1, .16, .05, 'triangle', 12);
    }
  }
  return notes;
}
