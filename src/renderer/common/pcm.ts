import { AUDIO_FRAME_SAMPLES } from '../../shared/audio';

/**
 * Turns Web Audio float samples (any channel count) into mono signed 16-bit frames. It does not resample: the audio
 * context is created at 16 kHz, so Chromium has already resampled (with a proper filter) before a sample gets here.
 * Pure code: it runs in the audio worklet and in tests.
 */
export class PcmFramer {
  private frame: Int16Array;
  private filled = 0;

  constructor(
    private readonly onFrame: (frame: ArrayBuffer) => void,
    private readonly frameSamples: number = AUDIO_FRAME_SAMPLES,
  ) {
    this.frame = new Int16Array(frameSamples);
  }

  push(channels: readonly Float32Array[]): void {
    const n = channels[0]?.length ?? 0;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (const c of channels) sum += c[i] ?? 0;
      this.emit(sum / channels.length);
    }
  }

  private emit(sample: number): void {
    const c = Math.max(-1, Math.min(1, sample));
    this.frame[this.filled++] = Math.round(c < 0 ? c * 32768 : c * 32767); // NaN becomes 0 in an Int16Array
    if (this.filled === this.frameSamples) {
      const done = this.frame.buffer as ArrayBuffer;
      this.frame = new Int16Array(this.frameSamples);
      this.filled = 0;
      this.onFrame(done);
    }
  }
}
