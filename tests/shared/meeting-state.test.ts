import { describe, expect, it } from 'vitest';
import { isMeetingActive, isMeetingRunning } from '../../src/shared/meeting-state';

describe('isMeetingRunning', () => {
  it('is true while a meeting starts or listens, and false when it is idle or ended in an error', () => {
    expect((['idle', 'starting', 'listening', 'error'] as const).map(isMeetingRunning)).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });
});

describe('isMeetingActive: what main refuses other settings and keys on', () => {
  it('is true while a meeting starts or listens, and while a bar exists in any state (just agreed, or closing)', () => {
    expect(isMeetingActive('starting', false)).toBe(true);
    expect(isMeetingActive('listening', false)).toBe(true);
    expect(isMeetingActive('idle', true)).toBe(true);
    expect(isMeetingActive('error', true)).toBe(true);
  });
  it('is false with no meeting and no bar', () => {
    expect(isMeetingActive('idle', false)).toBe(false);
    expect(isMeetingActive('error', false)).toBe(false);
  });
});
