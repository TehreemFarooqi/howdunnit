import { describe, expect, it, vi } from 'vitest';
import { onStartupFailure } from '../../src/main/startup-failure';

describe('onStartupFailure', () => {
  it('logs the error name only and quits', () => {
    const quit = vi.fn();
    const lines: string[] = [];
    onStartupFailure(new TypeError('C:\\Users\\someone\\secret path'), quit, (l) => lines.push(l));
    expect(quit).toHaveBeenCalledTimes(1);
    expect(lines).toEqual(['[startup] failed: TypeError']);
  });

  it('names a non-Error throw by its type', () => {
    const lines: string[] = [];
    onStartupFailure(
      'boom',
      () => {},
      (l) => lines.push(l),
    );
    expect(lines).toEqual(['[startup] failed: string']);
  });
});
