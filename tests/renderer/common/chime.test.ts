import { describe, expect, it, vi } from 'vitest';
import {
  CHIME_END_S,
  CHIME_NOTES,
  CHIME_PEAK_GAIN,
  playChime,
  type ChimeContext,
} from '../../../src/renderer/common/chime';
import { LEVEL_VOICED_PEAK } from '../../../src/renderer/common/level';

function fakeContext() {
  const ramps: [string, number, number][] = [];
  const oscillators: {
    frequency: { value: number };
    type: string;
    starts: number[];
    stops: number[];
    onended: (() => void) | null;
    connect: () => void;
  }[] = [];
  const dest = {};
  const connected: unknown[] = [];
  const ctx = {
    currentTime: 5,
    destination: dest,
    createGain: () => ({
      connect: (to: unknown) => void connected.push(to),
      gain: {
        setValueAtTime: (v: number, t: number) => void ramps.push(['set', v, t]),
        linearRampToValueAtTime: (v: number, t: number) => void ramps.push(['linear', v, t]),
        exponentialRampToValueAtTime: (v: number, t: number) => void ramps.push(['exp', v, t]),
      },
    }),
    createOscillator: () => {
      const o = {
        frequency: { value: 0 },
        type: '',
        starts: [] as number[],
        stops: [] as number[],
        onended: null as (() => void) | null,
        connect: vi.fn(),
        start: (t: number) => void o.starts.push(t),
        stop: (t: number) => void o.stops.push(t),
      };
      oscillators.push(o as never);
      return o;
    },
  } as unknown as ChimeContext;
  return { ctx, ramps, oscillators, dest, connected };
}

describe('the chime', () => {
  it('plays every note on the context clock, sends it to the output, and stops it by the end of the chime', () => {
    const f = fakeContext();
    playChime(f.ctx);
    expect(f.oscillators).toHaveLength(CHIME_NOTES.length);
    expect(f.oscillators.map((o) => o.starts[0])).toEqual(CHIME_NOTES.map((n) => 5 + n.at));
    expect(f.oscillators.every((o) => o.stops.length === 1 && o.stops[0]! <= 5 + CHIME_END_S)).toBe(true);
    expect(f.connected).toEqual([f.dest]);
  });

  it('starts silent and fades out before the end, so it neither clicks nor rings on', () => {
    const f = fakeContext();
    playChime(f.ctx);
    expect(f.ramps[0]).toEqual(['set', 0, 5]);
    const last = f.ramps.at(-1)!;
    expect(last[2]).toBeLessThanOrEqual(5 + CHIME_END_S);
  });

  it('is loud enough to clear the first step of the level meter and quiet enough not to be harsh', () => {
    expect(CHIME_PEAK_GAIN * 32768).toBeGreaterThan(LEVEL_VOICED_PEAK * 4);
    expect(CHIME_PEAK_GAIN).toBeLessThanOrEqual(0.3);
  });

  it('says when the last note has ended', () => {
    const f = fakeContext();
    const done = vi.fn();
    playChime(f.ctx, done);
    expect(done).not.toHaveBeenCalled();
    f.oscillators.at(-1)!.onended!();
    expect(done).toHaveBeenCalledOnce();
  });
});
