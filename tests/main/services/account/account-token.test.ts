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

describe('account token origins are compared as origins', () => {
  it('matches a trailing slash, an upper-case host and an explicit default port, on write and on read', async () => {
    await writeAccountToken('https://API.Howdunnit.com:443/', 'tok-a');
    expect(readAccountToken('https://api.howdunnit.com')).toBe('tok-a');
    expect(readAccountToken('https://api.howdunnit.com/')).toBe('tok-a');
    expect(readAccountToken('HTTPS://api.howdunnit.com:443')).toBe('tok-a');
  });

  it('matches a stored origin that was written un-normalised', () => {
    store.set('howdunnit', JSON.stringify({ origin: 'https://api.howdunnit.com/', token: 'tok-b' }));
    expect(readAccountToken('https://api.howdunnit.com')).toBe('tok-b');
  });

  it('never matches another scheme or another port', async () => {
    await writeAccountToken('https://api.howdunnit.com', 'tok-c');
    expect(readAccountToken('http://api.howdunnit.com')).toBeNull();
    expect(readAccountToken('https://api.howdunnit.com:8443')).toBeNull();
  });

  it('fails closed on an origin that is not a URL', async () => {
    await writeAccountToken(PROD, 'tok-d');
    expect(readAccountToken('not a url')).toBeNull();
    await expect(writeAccountToken('not a url', 'tok')).rejects.toThrow();
    store.set('howdunnit', JSON.stringify({ origin: 'not a url', token: 'tok-e' }));
    expect(readAccountToken(PROD)).toBeNull();
  });

  it('reads stored JSON null, and an object with an origin but no token, as no token', () => {
    store.set('howdunnit', 'null');
    expect(readAccountToken(PROD)).toBeNull();
    store.set('howdunnit', JSON.stringify({ origin: PROD }));
    expect(readAccountToken(PROD)).toBeNull();
  });
});
