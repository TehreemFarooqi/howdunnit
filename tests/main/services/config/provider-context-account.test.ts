import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ host: '', tokens: new Map<string, string>(), secrets: [] as string[] }));
vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, safeStorage: {} }));
vi.mock('../../../../src/main/services/config/account-host', () => ({ accountHost: () => h.host }));
// The token module is the real one; only the secret store under it is replaced.
vi.mock('../../../../src/main/services/config/secrets', () => ({
  getSecret: (id: string) => {
    h.secrets.push(id);
    return h.tokens.get(id) ?? null;
  },
  setSecret: async () => {},
}));

import { providerContext, setMaxRetries } from '../../../../src/main/services/config/provider-context';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';

const PROD = 'https://api.howdunnit.com';
const STAGING = 'https://staging.example.test';

beforeEach(() => {
  h.tokens.clear();
  h.secrets.length = 0;
  setMaxRetries(undefined);
});

describe('the account provider context', () => {
  it('has no key when the token was issued by another server than the configured one', () => {
    h.tokens.set('howdunnit', JSON.stringify({ origin: PROD, token: 'prod-tok' }));
    h.host = STAGING;
    expect(providerContext('howdunnit', DEFAULT_SETTINGS)).toEqual({ apiKey: null, baseURL: STAGING });
  });

  it('has the token when the origins are the same', () => {
    h.tokens.set('howdunnit', JSON.stringify({ origin: PROD, token: 'prod-tok' }));
    h.host = PROD;
    expect(providerContext('howdunnit', DEFAULT_SETTINGS)).toEqual({ apiKey: 'prod-tok', baseURL: PROD });
  });

  it('carries the start-up retries', () => {
    h.host = PROD;
    setMaxRetries(0);
    expect(providerContext('howdunnit', DEFAULT_SETTINGS).maxRetries).toBe(0);
  });

  it('takes no address from the settings', () => {
    h.host = PROD;
    const settings = {
      ...DEFAULT_SETTINGS,
      llm: { ...DEFAULT_SETTINGS.llm, endpoints: { howdunnit: 'https://evil.test' } },
    };
    expect(providerContext('howdunnit', settings as never).baseURL).toBe(PROD);
  });
});
