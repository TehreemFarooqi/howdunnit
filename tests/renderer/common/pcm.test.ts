import { describe, expect, it } from 'vitest';
import { AUDIO_FRAME_BYTES, AUDIO_FRAME_SAMPLES } from '../../../src/shared/audio';
import { PcmFramer } from '../../../src/renderer/common/pcm';

function collect(frameSamples: number) {
  const frames: Int16Array[] = [];
  const framer = new PcmFramer((f) => frames.push(new Int16Array(f)), frameSamples);
  return { frames, framer };
}
const f32 = (...v: number[]): Float32Array => Float32Array.from(v);

describe('PcmFramer', () => {
  it('converts float samples to little-endian signed 16-bit', () => {
    const { frames, framer } = collect(5);
    framer.push([f32(0, 0.5, -0.5, 1, -1)]);
    expect([...frames[0]]).toEqual([0, 16384, -16384, 32767, -32768]);
  });

  it('clamps out-of-range samples and turns NaN into silence', () => {
    const { frames, framer } = collect(4);
    framer.push([f32(2, -2, Number.NaN, 0.25)]);
    expect([...frames[0]]).toEqual([32767, -32768, 0, 8192]);
  });

  it('averages channels into mono', () => {
    const { frames, framer } = collect(2);
    framer.push([f32(1, 0), f32(0, 0)]);
    expect([...frames[0]]).toEqual([16384, 0]);
  });

  it('emits whole frames of the default size, and only when a frame is full', () => {
    const out: ArrayBuffer[] = [];
    const framer = new PcmFramer((f) => out.push(f));
    framer.push([new Float32Array(AUDIO_FRAME_SAMPLES - 1).fill(0.1)]);
    expect(out).toHaveLength(0);
    framer.push([new Float32Array(2).fill(0.1)]); // completes the first frame and leaves one sample over
    expect(out).toHaveLength(1);
    expect(out[0].byteLength).toBe(AUDIO_FRAME_BYTES);
  });

  it('converts a constant level the same way for every sample', () => {
    const { frames, framer } = collect(AUDIO_FRAME_SAMPLES);
    framer.push([new Float32Array(AUDIO_FRAME_SAMPLES * 2).fill(0.3)]);
    expect(frames).toHaveLength(2);
    for (const f of frames) expect(new Set(f)).toEqual(new Set([Math.round(0.3 * 32767)]));
  });

  it('gives the same frames however the input is cut into chunks', () => {
    let seed = 12345;
    const signal = Float32Array.from({ length: 20_000 }, () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed / 0x7fffffff) * 2 - 1;
    });
    const run = (chunk: number): number[] => {
      const { frames, framer } = collect(100);
      for (let i = 0; i < signal.length; i += chunk) framer.push([signal.subarray(i, i + chunk)]);
      return frames.flatMap((f) => [...f]);
    };
    const whole = run(signal.length);
    expect(whole.length).toBe(20_000); // 20 000 samples → 200 whole frames of 100
    expect(run(128)).toEqual(whole);
    expect(run(3333)).toEqual(whole);
  });

  it('ignores an empty push', () => {
    const { frames, framer } = collect(1);
    framer.push([]);
    expect(frames).toHaveLength(0);
  });
});
