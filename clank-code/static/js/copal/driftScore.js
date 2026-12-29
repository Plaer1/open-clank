import { driftHarmony } from './driftHarmony.js';

// Scale degrees relative to each bar's bass. Negative degrees dip below it.
// Keep the final four eighths available for 5/4, 9/8 and 12/8.
const relay = [
  [2, null, null, 4, 3, null, 1, null, 0, null, 2, 1],
  [0, null, 2, null, null, 4, null, 2, null, 1, null, 0],
  [4, null, null, 5, 4, null, 2, null, 3, null, 1, 2],
  [2, null, 0, null, null, -1, null, 0, null, 2, null, 0],
];
const glass = [
  [4, null, null, 2, null, null, 0, null, null, -1, null, null],
  [2, null, null, 1, null, null, 0, null, null, 2, null, null],
];

// The mixer owns time, envelopes and output. Use the transport's local beat
// so a meter change never moves the first chord away from the road downbeat.
export function driftScore(track, step, energy, timing = {}) {
  if (timing.changing) return [];
  const [beats, unit] = (timing.meter || '4/4').split('/').map(Number);
  const count = beats * 8 / unit;
  const pulse = timing.beat == null ? step % count
    : Math.min(count - 1, Math.round(timing.beat * 8 / unit));
  const bar = timing.bar ?? Math.floor(step / count) % 4;
  const { root, tones } = driftHarmony(timing.palette, bar);
  const degree = tones.indexOf(root);
  const base = 64 - (root >= 7 ? 12 : 0);
  const notes = [];
  const add = (offset, length, gain, wave = 'sine', octave = 0) => {
    const index = degree + offset;
    const rise = Math.floor(index / tones.length);
    const midi = base + tones[index - rise * tones.length] + 12 * (rise + octave);
    notes.push({ midi, beats: Math.min(length, (count - pulse) / 2), gain, wave });
  };
  const answer = Math.floor(step / 32) % 2;

  if (track === 0) {
    // Slipstream. Offbeat chord chops give way to a higher answering phrase.
    if (pulse % 2) {
      add(2, .33, .042 + .012 * energy, 'triangle');
      add(bar === 3 && pulse === count - 1 ? 0 : 4, .39, .04);
    } else if (pulse === 0 || energy > .45) {
      add([0, 2, 4, answer ? 2 : 3][(pulse / 2 + bar) % 4], .42, .036, 'sine', 1);
    }
  } else if (track === 1) {
    // Night Relay. A syncopated line over sustained low roots.
    const part = relay[bar];
    if (pulse === 0) add(0, 1.42, .05, 'triangle', -1);
    if (part[pulse] != null) {
      add(part[pulse], part[pulse + 1] == null ? .82 : .34, .052 + .02 * energy);
    } else if (energy > .32 && pulse > 0 && part[pulse - 1] != null) {
      add(part[pulse - 1], .22, .024, 'triangle', answer);
    }
  } else {
    // Tunnel Glass. A three-eighth bell ostinato with a delayed low reply.
    const part = glass[bar % 2];
    if (part[pulse] != null) {
      add(part[pulse], .68, .055 + .014 * energy, 'triangle');
      add(part[pulse], .12, .023, 'sine', 1);
    } else if (pulse % 3 === 2 && (answer || energy > .25)) {
      add(part[pulse - 2], .26, .028, 'sine', -1);
    }
  }
  return notes;
}
