import { describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../../helpers/temp';

const h = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, isPackaged: false },
  safeStorage: {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async (s: string) => Buffer.from('enc:' + s)),
    decryptStringAsync: vi.fn(async (b: Buffer) => ({ result: b.toString().slice(4), shouldReEncrypt: false })),
  },
}));

import { APIError } from '@anthropic-ai/sdk';
import { AccountService } from '../../../../src/main/services/account/account-service';
import {
  clearAccountToken,
  readAccountToken,
  writeAccountToken,
} from '../../../../src/main/services/account/account-token';
import { accountHost } from '../../../../src/main/services/config/account-host';
import { providerContext } from '../../../../src/main/services/config/provider-context';
import { getSecret, initSecrets } from '../../../../src/main/services/config/secrets';
import { settings } from '../../../../src/main/services/config/settings';
import { classifyAgentError } from '../../../../src/main/services/llm/errors';
import { ERROR_TEXT } from '../../../../src/main/services/notes/build/messages';
import { ACCOUNT_SENTENCES } from '../../../../src/shared/account-reasons';

describe('after sign-out', () => {
  it('the token is gone from the secrets store and the account provider has no key, so a build that goes on ends as not signed in', async () => {
    h.dir = tempDir('account-signout-');
    await initSecrets();
    await writeAccountToken(accountHost(), 'session-tok');
    expect(providerContext('howdunnit', settings().get()).apiKey).toBe('session-tok');

    const revoked: string[] = [];
    const svc = new AccountService({
      openExternal: async () => undefined,
      fetch: (async (_u: unknown, init?: RequestInit) => {
        revoked.push(String((init?.headers as Record<string, string>)['x-api-key']));
        return new Response(null, { status: 204 });
      }) as unknown as typeof fetch,
      now: Date.now,
      host: accountHost,
      readToken: () => readAccountToken(accountHost()),
      writeToken: (t) => writeAccountToken(accountHost(), t),
      clearToken: clearAccountToken,
      meetingActive: () => false,
      onChange: () => undefined,
    });
    await svc.signOut();

    expect(getSecret('howdunnit')).toBeFalsy();
    expect(readAccountToken(accountHost())).toBeNull();
    expect(providerContext('howdunnit', settings().get()).apiKey).toBeNull();
    expect(revoked).toEqual(['session-tok']);
    // The next call a build makes carries no token; the server answers 401 not_signed_in, and that is how the build ends.
    const refusal = APIError.generate(
      401,
      { type: 'error', error: { type: 'not_signed_in', message: 'm' } },
      'm',
      new Headers(),
    );
    const c = classifyAgentError(refusal, 'howdunnit');
    expect(c.category).toBe('account:not_signed_in');
    expect(ERROR_TEXT[c.category]).toBe(ACCOUNT_SENTENCES.not_signed_in);
  });
});
