// Absolute quarter notes, including during odd meters. The mixer schedules its
// first downbeat on this grid and reports the transport position thereafter.
export function createDriftTimeline({ now = () => performance.now(), bpm = 104 } = {}) {
  let origin = now(), beat = 0, playback = null;

  function read() {
    const time = now();
    const sample = playback?.();
    if (Number.isFinite(sample?.beat) && Number.isFinite(sample.bpm) && sample.bpm > 0) {
      // AudioContext time can briefly trail the handoff by a render quantum.
      beat = Math.max(beat, sample.beat);
      bpm = sample.bpm;
    } else {
      beat += Math.max(0, time - origin) * bpm / 60000;
    }
    origin = Math.max(time, origin);
    return {beat, bpm};
  }

  return {
    read,
    connect(source) {
      read();
      playback = source;
    },
    disconnect() {
      read();
      playback = null;
    },
    setTempo(value) {
      read();
      if (!playback && Number.isFinite(value) && value > 0) bpm = value;
    },
    nextBeatDelay() {
      read();
      return (Math.ceil(beat + .055 * bpm / 60) - beat) * 60 / bpm;
    },
  };
}
