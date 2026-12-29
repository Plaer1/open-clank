// Serve clank-code at localhost. In a blank same-origin browser tab, call
// await (await import('/tests/clankshop_audio_browser.mjs')).testAllAudio()
// Use a disposable tab because the offline render temporarily controls intervals.
import { createClankshopAudio } from '../static/js/copal/clankshopAudio.js';

const rate = 24000;
const duration = 18;

function levels(samples, from, to) {
  let peak = 0, power = 0, clipped = 0, jump = 0;
  const segment = samples.subarray(rate * from, rate * to);
  for (const [i, value] of segment.entries()) {
    if (!Number.isFinite(value)) throw new Error('Non-finite audio');
    power += value * value;
    peak = Math.max(peak, Math.abs(value));
    if (i) jump = Math.max(jump, Math.abs(value - segment[i - 1]));
    if (Math.abs(value) >= 1) clipped++;
  }
  return { peak, rms: Math.sqrt(power / segment.length), jump, clipped };
}

export async function measureAudio(mode, track, muted = false) {
  const offline = new OfflineAudioContext(1, duration * rate, rate);
  const timers = new Set();
  const { setInterval, clearInterval } = globalThis;
  const clock = () => offline.currentTime * 1000;
  globalThis.setInterval = (fn, delay) => {
    const entry = { fn, delay, next: clock() + delay };
    timers.add(entry);
    return entry;
  };
  globalThis.clearInterval = entry => timers.delete(entry);
  // OfflineAudioContext suspensions are for stepping the harness clock only.
  // Keep the mixer running until close() disconnects its graph.
  class Context {
    constructor() {
      return new Proxy(offline, {
        get(target, key) {
          if (key === 'state') return 'running';
          if (['resume', 'close', 'suspend'].includes(key)) return async () => {};
          const value = target[key];
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    }
  }
  const audio = createClankshopAudio({ Context, now: clock });
  const prefs = {
    audio_enabled: true, music_enabled: true, hits_enabled: true,
    master_volume: muted ? 0 : 1, music_volume: 1, effects_volume: 1,
  };
  try {
    audio.setScene(mode);
    audio.setTrack(track);
    if (!await audio.enable(prefs)) throw new Error('Audio initialization failed');
    // Schedule each suspension before resuming so offline rendering cannot
    // outrun the next event, even when the test host is busy.
    let render;
    for (let tick = 1; tick <= 500; tick++) {
      const paused = offline.suspend(tick * .032);
      if (!render) render = offline.startRendering();
      else await offline.resume();
      await paused;
      for (const entry of timers) {
        if (entry.next <= clock() + .1) {
          entry.fn();
          entry.next += entry.delay;
        }
      }
      if (tick === 250) audio.setActivity(12, 80);
      if (tick >= 300 && tick < 400 && tick % 10 === 0) {
        audio.hit({ kind: mode === 'drift' ? 'pickup' : 'stamp' });
      }
      if (tick === 400) audio.setTrack((track + 1) % 3);
    }
    audio.close();
    await offline.resume();
    const samples = (await render).getChannelData(0);
    const result = {
      mode, track, muted, timers: timers.size,
      full: levels(samples, 0, 16),
      quiet: levels(samples, .5, 8),
      busy: levels(samples, 9.6, 12.8),
      transition: levels(samples, 12.8, 15.9),
      closed: levels(samples, 16.1, duration),
    };
    if (result.timers || result.closed.peak || result.full.clipped ||
        (muted ? result.full.peak : ![result.quiet, result.busy, result.transition].every(s => s.rms > 0))) {
      throw new Error(JSON.stringify(result));
    }
    return { result, samples };
  } finally {
    audio.close();
    globalThis.setInterval = setInterval;
    globalThis.clearInterval = clearInterval;
  }
}

export async function testAllAudio() {
  const results = [];
  for (const mode of ['workshop', 'idle', 'drift']) {
    for (const track of [0, 1, 2]) results.push((await measureAudio(mode, track)).result);
    results.push((await measureAudio(mode, 0, true)).result);
  }
  return results;
}
