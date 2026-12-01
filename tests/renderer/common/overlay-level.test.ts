import { describe, expect, it } from 'vitest';
import { VOICED_PEAK } from '../../e2e/app/fake-stt';
import { LEVEL_VOICED_PEAK, levelStep, nextLevel, peakOf } from '../../../src/renderer/common/level';

const frame = (samples: number[]): ArrayBuffer => new Int16Array(samples).buffer;

describe('level meter', () => {
  it('is dark below the fake speech service voiced threshold and steps up at fixed boundaries', () => {
    expect(LEVEL_VOICED_PEAK).toBe(VOICED_PEAK);
    expect(levelStep(0)).toBe(0);
    expect(levelStep(399)).toBe(0);
    expect(levelStep(400)).toBe(1);
    expect(levelStep(1999)).toBe(1);
    expect(levelStep(2000)).toBe(2);
    expect(levelStep(7999)).toBe(2);
    expect(levelStep(8000)).toBe(3);
    expect(levelStep(32768)).toBe(3);
  });

  it('reads the loudest absolute sample of a frame, including the most negative one', () => {
    expect(peakOf(frame([0, 0, 0]))).toBe(0);
    expect(peakOf(frame([10, -300, 250]))).toBe(300);
    expect(peakOf(frame([-32768, 5]))).toBe(32768);
    expect(peakOf(new ArrayBuffer(0))).toBe(0);
  });

  it('rises at once and falls back one step for each quieter frame', () => {
    expect(nextLevel(0, 9000)).toBe(3);
    expect(nextLevel(3, 100)).toBe(2);
    expect(nextLevel(2, 100)).toBe(1);
    expect(nextLevel(1, 100)).toBe(0);
    expect(nextLevel(0, 100)).toBe(0);
    expect(nextLevel(3, 3000)).toBe(2);
    expect(nextLevel(1, 3000)).toBe(2);
    expect(nextLevel(2, 3000)).toBe(2);
  });
});
