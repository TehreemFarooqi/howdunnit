import { describe, expect, it } from 'vitest';
import { getSttProvider } from '../../../src/main/services/stt/registry';

describe('registerSttProvider', () => {
  it('is not registered by default', () => {
    expect(() => getSttProvider('fake-stt')).toThrow();
  });
});
