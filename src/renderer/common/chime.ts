// The chime the audio check plays on this PC so that the capture of PC audio has something to hear. It is made here from two sine tones
// with a quick rise and a slow fall: no audio file and no network. The loudness is a plain fraction of full scale, kept low enough to be
// pleasant and high enough to clear the level meter's first step (a peak of 400 of 32,768) on the PC's own loopback.

/** The notes: pitch in hertz and the delay after the chime starts, in seconds. A rising fifth reads as "done" rather than as an alert. */
export const CHIME_NOTES = [
  { hz: 880, at: 0 },
  { hz: 1319, at: 0.12 },
] as const;
export const CHIME_PEAK_GAIN = 0.2;
export const CHIME_RISE_S = 0.02;
export const CHIME_FALL_S = 0.7;
export const CHIME_END_S = 0.8;

/** The parts of the Web Audio context the chime uses, so a test can stand in for it. */
export interface ChimeParam {
  setValueAtTime(value: number, at: number): unknown;
  linearRampToValueAtTime(value: number, at: number): unknown;
  exponentialRampToValueAtTime(value: number, at: number): unknown;
}
export interface ChimeNode {
  connect(to: unknown): unknown;
}
export interface ChimeOscillator extends ChimeNode {
  type: OscillatorType;
  frequency: { value: number };
  start(at: number): void;
  stop(at: number): void;
  onended: (() => void) | null;
}
export interface ChimeContext {
  currentTime: number;
  destination: unknown;
  createGain(): ChimeNode & { gain: ChimeParam };
  createOscillator(): ChimeOscillator;
}

/** Schedules the chime now. `done` is called when the last note has ended. */
export function playChime(ctx: ChimeContext, done: () => void = () => undefined): void {
  const t0 = ctx.currentTime;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, t0);
  gain.gain.linearRampToValueAtTime(CHIME_PEAK_GAIN, t0 + CHIME_RISE_S);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + CHIME_FALL_S);
  gain.connect(ctx.destination);
  CHIME_NOTES.forEach((note, i) => {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = note.hz;
    osc.connect(gain);
    osc.start(t0 + note.at);
    osc.stop(t0 + CHIME_END_S);
    if (i === CHIME_NOTES.length - 1) osc.onended = done;
  });
}
