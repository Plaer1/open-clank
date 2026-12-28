import test from 'node:test';
import assert from 'node:assert/strict';
import { createClankshopAudio } from '../static/js/copal/clankshopAudio.js';
import { workshopScore } from '../static/js/copal/workshopScore.js';
import { idleScore } from '../static/js/copal/idleScore.js';
import { driftScore } from '../static/js/copal/driftScore.js';

test('nine distinct arrangements respond to activity and supply playable notes', () => {
  const phrases = new Set();
  for (const score of [workshopScore, idleScore, driftScore]) {
    for (let track = 0; track < 3; track++) {
      const play = energy => Array.from({ length: 64 }, (_, step) => score(track, step, energy));
      const quiet = play(0), busy = play(1);
      assert.notDeepEqual(quiet, busy, score.name + track);
      for (const phrase of [quiet, busy]) {
        assert.ok(phrase.flat().length);
        for (const { midi, beats, wave, gain } of phrase.flat()) {
          assert.ok(Number.isFinite(midi) && midi >= 0 && midi <= 127);
          assert.ok(Number.isFinite(beats) && beats > 0);
          assert.ok(gain > 0 && gain <= 1);
          assert.ok(['sine', 'triangle', 'square', 'sawtooth'].includes(wave));
        }
      }
      // Changing only volume or timbre is insufficient.
      phrases.add(JSON.stringify(quiet.map(step => step.map(note => note.midi))));
    }
  }
  assert.equal(phrases.size, 9);
});

test('selection belongs to each scene and does not opt in to sound', async () => {
  const audio = createClankshopAudio({ Context: class {
    constructor() { assert.fail('audio opened before opt-in'); }
  } });
  audio.configure({ audio_enabled: true, music_enabled: true });
  audio.setTrack(1);
  audio.setScene('idle');
  audio.setTrack(2);
  audio.setScene('drift');
  audio.setActivity(12);
  assert.equal(audio.track(), 0);
  audio.setScene('workshop');
  assert.equal(audio.track(), 1);
  audio.setScene('idle');
  for (const invalid of [-1, 3, 1.5, NaN]) audio.setTrack(invalid);
  assert.equal(audio.track(), 2);
  assert.equal(await audio.enable({ audio_enabled: false }), false);
  audio.close();
});

// Keep audio time fixed at the downbeat. No actual output device is opened.
function mixer(t) {
  const tones = [], gains = [];
  const node = () => ({
    connect() {}, disconnect() { this.disconnected = true; },
    start() { this.started = true; }, stop() {},
  });
  class Context {
    currentTime = 0;
    async resume() { this.state = 'running'; }
    async suspend() { this.state = 'suspended'; }
    async close() { this.state = 'closed'; }
    async decodeAudioData() { return { duration: 8, numberOfChannels: 1 }; }
    createDynamicsCompressor() {
      return { ...node(), threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} };
    }
    createGain() {
      const gain = {
        setTargetAtTime(value) { this.value = value; },
        setValueAtTime() {}, linearRampToValueAtTime() {},
      };
      gains.push(gain);
      return { ...node(), gain };
    }
    createBufferSource() { return { ...node(), playbackRate: {} }; }
    createOscillator() {
      const tone = { ...node(), frequency: {} };
      tones.push(tone);
      return tone;
    }
  }
  const audio = createClankshopAudio({
    Context, now: () => 0,
    fetchAsset: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) }),
  });
  t.after(() => audio.close());
  return { audio, tones, gains };
}

const prefs = { audio_enabled: true, music_enabled: true, master_volume: .4, background_audio: 'quarter' };

test('background attenuation and hidden-tab silence apply to procedural music', async t => {
  const { audio, tones, gains } = mixer(t);
  assert.equal(await audio.enable(prefs), true);
  assert.ok(tones.some(tone => tone.started));
  await audio.visibility(false);
  assert.equal(gains[0].value, .1);
  await audio.visibility(false, true);
  assert.equal(gains[0].value, 0);
  assert.ok(tones.every(tone => tone.disconnected));
});

test('music mute stops active notes and prevents new ones on activity', async t => {
  const { audio, tones } = mixer(t);
  assert.equal(await audio.enable(prefs), true);
  const count = tones.length;
  assert.ok(count > 0);
  audio.configure({ ...prefs, music_enabled: false });
  audio.setActivity(12);
  audio.setTrack(2);
  assert.ok(tones.every(tone => tone.disconnected));
  assert.equal(tones.length, count);
});
