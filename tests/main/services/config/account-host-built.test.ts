import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false } }));
vi.mock('../../../../src/shared/flavour', () => ({ BUILT_SERVER_ORIGIN: 'https://staging.example.test' }));

import { accountHost } from '../../../../src/main/services/config/account-host';

// A Store build made for staging names its server when it is built; nothing a user sets in a packaged app moves it.
describe('account host in a build that baked in an address', () => {
  it('is that address, packaged or not', () => {
    expect(accountHost({ isPackaged: true, env: {} })).toBe('https://staging.example.test');
    expect(accountHost({ isPackaged: false, env: {} })).toBe('https://staging.example.test');
  });

  it('is not moved by the environment in a packaged build, and is by a valid one in an unpackaged build', () => {
    expect(accountHost({ isPackaged: true, env: { HOWDUNNIT_SERVER_URL: 'https://evil.test' } })).toBe(
      'https://staging.example.test',
    );
    expect(accountHost({ isPackaged: false, env: { HOWDUNNIT_SERVER_URL: 'http://127.0.0.1:8787' } })).toBe(
      'http://127.0.0.1:8787',
    );
    expect(accountHost({ isPackaged: false, env: { HOWDUNNIT_SERVER_URL: 'not a url' } })).toBe(
      'https://staging.example.test',
    );
  });
});
