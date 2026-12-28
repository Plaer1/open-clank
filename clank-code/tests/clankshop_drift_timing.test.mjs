import test from 'node:test';
import assert from 'node:assert/strict';
import { createPresentation } from '../static/js/copal/clankshopModes.js';
import { createDriftTimeline } from '../static/js/copal/driftTimeline.js';

// Sample the real presentation at simulated frame boundaries. The reference
// clock is independent of the game's frame deltas and gate.remaining.
for (const hz of [30, 60, 90, 120, 144]) {
  test(`Drift resolves each pickup within one frame at ${hz} Hz`, t => {
    const frame = 1000 / hz;
    const errors = [];
    for (let trial = 0; trial < 60; trial++) {
      let ms = 0;
      const bpm = 113;
      const clock = createDriftTimeline({ now: () => ms, bpm });
      const panel = createPresentation();
      const { road } = panel;
      const tick = () => panel.advance(frame / 1000, 'normal', true, 1, clock.read());
      if (trial % 2) {
        panel.human(32);
        tick();
        panel.suspend();
        ms += 60000;
        tick();
        assert.equal(road.gates.length, 0);
        assert.equal(road.pickups, 0);
      }
      ms += trial * 17.31;
      const offset = [-150, 0, 150][trial % 3];
      panel.calibrate(offset);
      panel.human(1);
      tick();
      const gate = road.gates[0];
      assert.ok(Number.isInteger(gate.beat));
      const due = ms + (gate.beat - clock.read().beat) * 60000 / bpm + offset;
      let tapped = false;
      while (road.gates.length && ms < due + 500) {
        ms += frame;
        if (!tapped && ms >= due - 70) {
          panel.steer(gate.pickup, clock.read());
          tapped = true;
        }
        tick();
      }
      assert.equal(road.judgement, 'perfect');
      const error = ms - due;
      assert.ok(error >= -1e-6 && error <= frame + 1e-6, `trial ${trial}, error ${error} ms`);
      errors.push(error);
      panel.steer(gate.pickup, clock.read());
      tick();
      assert.equal(road.pickups, 1);
      assert.equal(road.streak, 1);
      assert.equal(road.actions, 0);
    }
    errors.sort((a, b) => a - b);
    const percentile = p => errors[Math.ceil(errors.length * p) - 1].toFixed(2);
    t.diagnostic(`60 hits, model delay (ms) p50 ${percentile(.5)}, p95 ${percentile(.95)}, max ${percentile(1)}`);
  });
}

test('Drift tracks the playback clock, then coasts from its last beat when muted', () => {
  let ms = 0;
  const clock = createDriftTimeline({ now: () => ms, bpm: 120 });
  ms += 625;
  const start = clock.read().beat;
  let audioBeat = start;
  clock.connect(() => ({ beat: audioBeat, bpm: 120 }));
  ms += 1000;
  audioBeat += 1.5;
  assert.equal(clock.read().beat, start + 1.5);
  clock.disconnect();
  ms += 500;
  assert.equal(clock.read().beat, start + 2.5);
  clock.setTempo(100);
  assert.equal(clock.read().beat, start + 2.5);
  ms += 600;
  assert.equal(clock.read().beat, start + 3.5);
});

test('Drift uses tap time between frames and drops expired pickups after a stall', () => {
  for (const [lateMs, expected] of [[110, 'perfect'], [130, 'miss']]) {
    const panel = createPresentation();
    const { road } = panel;
    panel.calibrate(500);
    assert.equal(road.calibrationMs, 300);
    panel.calibrate(0);
    const tick = beat => panel.advance(.016, 'quiet', true, 1, { beat, bpm: 120 });
    panel.human(1);
    tick(0);
    const gate = road.gates[0];
    panel.steer((gate.pickup + 1) % 3, { beat: 0, bpm: 120 });
    tick(gate.beat - .04);
    panel.steer(gate.pickup, { beat: gate.beat + lateMs / 500, bpm: 120 });
    tick(gate.beat + .3);
    assert.equal(road.judgement, expected);
    const points = road.score;
    const hits = road.pickups;
    panel.human(100);
    tick(gate.beat + 1);
    tick(gate.beat + 50);
    assert.equal(road.gates.length, 0);
    assert.equal(road.pickups, hits);
    assert.equal(road.score, points);
  }
});
