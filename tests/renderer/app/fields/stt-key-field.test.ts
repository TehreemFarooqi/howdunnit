import { describe, expect, it } from 'vitest';
import { sttNeedsKeyField } from '../../../../src/renderer/app/fields/stt-key-field';

describe('sttNeedsKeyField', () => {
  it('is true for a shipped provider that needs a key, from the shared spec and so on the first render', () => {
    expect(sttNeedsKeyField('deepgram')).toBe(true);
  });
  it('is false for an id with no spec, such as the fake provider of the end-to-end run', () => {
    expect(sttNeedsKeyField('fake')).toBe(false);
    expect(sttNeedsKeyField('')).toBe(false);
  });
});
