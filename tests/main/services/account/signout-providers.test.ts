import { afterEach, describe, expect, it, vi } from 'vitest';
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
import { runAnswer, cancelAnswer, type AnswerSink } from '../../../../src/main/services/ask/answer-runner';
import { runAgent } from '../../../../src/main/services/llm/ai-sdk';
import { howdunnitProvider } from '../../../../src/main/services/llm/anthropic';
import { classifyAgentError } from '../../../../src/main/services/llm/errors';
import { ERROR_TEXT } from '../../../../src/main/services/notes/build/messages';
import { ACCOUNT_SENTENCES } from '../../../../src/shared/account-reasons';

afterEach(() => {
  cancelAnswer();
  vi.unstubAllGlobals();
});

const REQ = {
  model: 'claude-sonnet-5-5',
  maxTokens: 60,
  system: [],
  messages: [{ role: 'user', content: 'q' }],
} as never;

describe('after sign-out', () => {
  it('a notes build and a typed answer, on both SDK paths, end as not signed in, and no request is sent', async () => {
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
    const ctx = providerContext('howdunnit', settings().get());
    expect(ctx.apiKey).toBeNull();
    expect(revoked).toEqual(['session-tok']);

    // From here on, any request would be a leak of a call the server refuses: count them.
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      sent.push(String(input));
      return new Response('{}', { status: 200 });
    });
    const signal = new AbortController().signal;

    // The notes build's two paths: the agent loop (AI SDK) and the native stream. Each fails with the code the server would send.
    const agentErr = await runAgent({
      provider: 'howdunnit',
      capabilities: howdunnitProvider.capabilities,
      apiKey: ctx.apiKey,
      baseURL: ctx.baseURL,
      model: 'claude-sonnet-5-5',
      instructions: 'x',
      messages: [{ role: 'user', content: 'hi' }],
      tools: {},
      maxSteps: 1,
      maxRetries: 0,
    } as never).then(
      () => null,
      (e: unknown) => e,
    );
    const nativeErr = await (async () => {
      try {
        for await (const _ of howdunnitProvider.stream(REQ, { ...ctx, signal })) void _;
        return null;
      } catch (e) {
        return e;
      }
    })();
    for (const err of [agentErr, nativeErr]) {
      expect(err).not.toBeNull();
      const c = classifyAgentError(err, 'howdunnit');
      expect(c.category).toBe('account:not_signed_in');
      expect(ERROR_TEXT[c.category]).toBe(ACCOUNT_SENTENCES.not_signed_in);
    }

    // The typed answer, which has no check ahead of the call, shows the same sentence.
    const errors: string[] = [];
    const sink: AnswerSink = {
      delta: () => undefined,
      done: () => undefined,
      citation: () => undefined,
      error: (m) => errors.push(m),
    };
    await runAnswer(sink, REQ, {
      providerId: 'howdunnit',
      getProvider: () => howdunnitProvider,
      contextFor: () => providerContext('howdunnit', settings().get()),
      stallMs: 15_000,
      stallCheckMs: 3000,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(ACCOUNT_SENTENCES.not_signed_in);

    expect(sent).toEqual([]);
  });
});
