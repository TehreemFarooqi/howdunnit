import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

import { accountHost } from '../../../../src/main/services/config/account-host';

describe('account host', () => {
  it('is fixed in a packaged build, whatever the environment says', () => {
    expect(accountHost({ isPackaged: true, env: { HOWDUNNIT_SERVER_URL: 'https://evil.test' } })).toBe(
      'https://api.howdunnit.com',
    );
  });

  it('may be pointed elsewhere only in an unpackaged build, and only at a bare http(s) origin', () => {
    expect(accountHost({ isPackaged: false, env: { HOWDUNNIT_SERVER_URL: 'http://127.0.0.1:8787' } })).toBe(
      'http://127.0.0.1:8787',
    );
    expect(accountHost({ isPackaged: false, env: { HOWDUNNIT_SERVER_URL: 'file:///x' } })).toBe(
      'https://api.howdunnit.com',
    );
    expect(accountHost({ isPackaged: false, env: { HOWDUNNIT_SERVER_URL: 'https://a.test/path' } })).toBe(
      'https://api.howdunnit.com',
    );
    expect(accountHost({ isPackaged: false, env: { HOWDUNNIT_SERVER_URL: 'not a url' } })).toBe(
      'https://api.howdunnit.com',
    );
  });

  it('refuses http to any host but loopback, even in an unpackaged build', () => {
    for (const bad of ['http://staging.example.test', 'http://10.0.0.5:8787'])
      expect(accountHost({ isPackaged: false, env: { HOWDUNNIT_SERVER_URL: bad } }), bad).toBe(
        'https://api.howdunnit.com',
      );
    expect(accountHost({ isPackaged: false, env: { HOWDUNNIT_SERVER_URL: 'http://localhost:8787' } })).toBe(
      'http://localhost:8787',
    );
  });

  it('returns a normalised origin: no trailing slash, lower-case host, no default port', () => {
    expect(accountHost({ isPackaged: false, env: { HOWDUNNIT_SERVER_URL: 'HTTPS://Staging.Example.TEST:443/' } })).toBe(
      'https://staging.example.test',
    );
  });
});
