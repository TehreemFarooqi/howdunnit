import { describe, expect, it } from 'vitest';
import { keepTyping } from '../../../src/renderer/common/ask-input';

describe('ask input state', () => {
  it('an input opened before the listening state changed is not kept (main refused it, the window is passive)', () => {
    expect(keepTyping(false, false)).toBe(true);
    expect(keepTyping(true, true)).toBe(true);
    expect(keepTyping(false, true)).toBe(false);
    expect(keepTyping(true, false)).toBe(false);
  });
});
