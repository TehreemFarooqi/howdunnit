// The bar's level meter: three steps drawn from the loudest sample of the frames this page sends for the PC's audio.
// Nothing here leaves the page and no sample is kept: a frame is read for its peak and handed on.

/** The peak below which the fake speech service hears silence; the meter stays dark below it. */
export const LEVEL_VOICED_PEAK = 400;
const STEP_2_PEAK = 2000;
const STEP_3_PEAK = 8000;

/** The step (0 to 3) a peak of 16-bit samples lights. */
export function levelStep(peak: number): 0 | 1 | 2 | 3 {
  if (peak >= STEP_3_PEAK) return 3;
  if (peak >= STEP_2_PEAK) return 2;
  if (peak >= LEVEL_VOICED_PEAK) return 1;
  return 0;
}

/** The loudest absolute sample of a frame of 16-bit PCM. */
export function peakOf(frame: ArrayBuffer): number {
  const samples = new Int16Array(frame, 0, Math.floor(frame.byteLength / 2));
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    if (v > peak) peak = v;
  }
  return peak;
}

/** Rises to the new step at once and falls back one step for each frame quieter than the step shown. */
export function nextLevel(previous: number, peak: number): number {
  const step = levelStep(peak);
  return step >= previous ? step : Math.max(0, previous - 1);
}
