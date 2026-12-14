import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
vi.mock('../../../../src/main/services/config/secrets', () => ({
  getSecret: (id: string) => store.get(id) ?? null,
  setSecret: async (id: string, v: string) => {
    if (v) store.set(id, v);
    else store.delete(id);
  },
}));

import {
  clearAccountToken,
  readAccountToken,
  writeAccountToken,
} from '../../../../src/main/services/account/account-token';

beforeEach(() => store.clear());

const STAGING = 'https://howdunnit-server-staging.example.workers.dev';
const PROD = 'https://api.howdunnit.com';

describe('account token', () => {
  it('is written, read back and cleared under its own id', async () => {
    await writeAccountToken(PROD, 'tok-123');
    expect(store.has('howdunnit')).toBe(true);
    expect(readAccountToken(PROD)).toBe('tok-123');
    await clearAccountToken();
    expect(readAccountToken(PROD)).toBeNull();
  });

  it('is read back only for the origin that issued it', async () => {
    await writeAccountToken(STAGING, 'staging-tok');
    expect(readAccountToken(PROD)).toBeNull();
    expect(readAccountToken('http://127.0.0.1:8787')).toBeNull();
    expect(readAccountToken(STAGING)).toBe('staging-tok');
  });

  it('reads a value that is not its own format as no token', () => {
    store.set('howdunnit', 'bare-token-without-origin');
    expect(readAccountToken(PROD)).toBeNull();
  });

  it('refuses an empty token or origin rather than clearing by accident', async () => {
    await expect(writeAccountToken(PROD, '')).rejects.toThrow();
    await expect(writeAccountToken('', 'tok')).rejects.toThrow();
  });
});
