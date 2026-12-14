import { describe, expect, it } from 'vitest';
import { FLAVOUR, accountAvailable } from '../../src/shared/flavour';

describe('build flavour', () => {
  it('is the GitHub flavour unless the build says otherwise', () => {
    expect(FLAVOUR).toBe('github');
    expect(accountAvailable()).toBe(false);
  });
});
