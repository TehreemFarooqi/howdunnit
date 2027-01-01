import { noteResetsAt } from '../../../../src/main/services/account/reset-day';
import { dayOf } from '../../../../src/shared/account-reasons';
import { APIError } from '@anthropic-ai/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LlmEvent, LlmRequest } from '../../../../src/shared/types';
import type { LlmProvider } from '../../../../src/main/services/llm/provider';

vi.mock('electron', () => ({ app: { getPath: () => '' }, safeStorage: {}, BrowserWindow: class {} }));

import { cancelAnswer, runAnswer, type AnswerSink } from '../../../../src/main/services/ask/answer-runner';
import { ACCOUNT_SENTENCES, ACCOUNT_TRY_AGAIN_SENTENCE } from '../../../../src/shared/account-reasons';
import { EmptyAnswerError } from '../../../../src/main/services/llm/errors';

// What a person using the Howdunnit account reads when an answer fails for a reason the server gave no code for: a sentence in the
// account's own words, never a provider id, a model to pick or a key to check.

const request: LlmRequest = {
  system: [{ text: 'rules' }],
  messages: [{ role: 'user', content: 'how does it deploy?' }],
  model: 'claude-sonnet-5-5',
  maxTokens: 100,
};

function provider(id: string, fail: () => unknown, end: 'complete' | 'refused' = 'complete'): LlmProvider {
  return {
    id,
    displayName: id,
    needsApiKey: false,
    capabilities: {
      nativeCitations: false,
      promptCaching: false,
      streaming: true,
      toolUse: true,
      strictTools: false,
      cachedAgentSteps: false,
      storeOptOut: false,
    },
    listModels: async () => [],
    verify: async () => ({ ok: true }),
    stream: async function* () {
      const err = fail();
      if (err) throw err;
      yield { type: 'done', end } satisfies LlmEvent;
    },
  } as LlmProvider;
}

async function failureOf(id: string, fail: () => unknown, end: 'complete' | 'refused' = 'complete'): Promise<string> {
  const p = provider(id, fail, end);
  let text = '';
  const sink: AnswerSink = {
    delta: () => undefined,
    done: () => undefined,
    citation: () => undefined,
    error: (m) => void (text = m),
  };
  await runAnswer(sink, request, {
    providerId: id,
    getProvider: () => p,
    contextFor: () => ({ apiKey: null }),
    stallMs: 15_000,
    stallCheckMs: 3000,
  });
  return text;
}

afterEach(() => {
  cancelAnswer();
  vi.restoreAllMocks();
});

const status = (code: number, type = 'api_error'): Error =>
  APIError.generate(code, { type: 'error', error: { type, message: 'm' } }, 'm', new Headers());

describe('a failed answer through the Howdunnit account', () => {
  it.each([
    ['a refused sign-in with no code', () => status(401, 'authentication_error'), ACCOUNT_SENTENCES.not_signed_in],
    ['a server error', () => status(500), ACCOUNT_TRY_AGAIN_SENTENCE],
    ['a request that took too long', () => status(408), ACCOUNT_TRY_AGAIN_SENTENCE],
    ['too many requests with no code', () => status(429, 'rate_limit_error'), ACCOUNT_SENTENCES.rate_limited],
    ['an answer with no text', () => new EmptyAnswerError('empty'), ACCOUNT_TRY_AGAIN_SENTENCE],
    ['a credit message from upstream', () => status(400, 'billing_error'), ACCOUNT_TRY_AGAIN_SENTENCE],
  ])("%s says it in the account's words", async (_name, fail, expected) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const text = await failureOf('howdunnit', fail);
    expect(text).toBe(expected);
    expect(text).not.toMatch(/howdunnit:|provider|API key|model|HTTP/i);
  });

  it('a used-up allowance names the day the account starts again, when that is known', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const until = new Date(Date.now() + 86_400_000).toISOString();
    noteResetsAt(until);
    const text = await failureOf('howdunnit', () => status(402, 'allowance_used'));
    noteResetsAt(null);
    expect(text).toContain(dayOf(until));
  });

  it.each(['allowance_used', 'answers_used', 'typed_used'] as const)(
    'a refusal with %s reads as its own sentence',
    async (code) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      expect(await failureOf('howdunnit', () => status(402, code))).toBe(ACCOUNT_SENTENCES[code]);
    },
  );

  it('typed questions used up name the day new ones arrive, when that is known', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const until = new Date(Date.now() + 86_400_000).toISOString();
    noteResetsAt(until);
    const text = await failureOf('howdunnit', () => status(402, 'typed_used'));
    noteResetsAt(null);
    expect(text).toContain(dayOf(until));
  });

  it("an answer the provider declined says it in the account's words too, and is still marked refused", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let reason: string | undefined;
    const p = provider('howdunnit', () => null, 'refused');
    let text = '';
    await runAnswer(
      {
        delta: () => undefined,
        done: () => undefined,
        citation: () => undefined,
        error: (m, r) => ((text = m), (reason = r)),
      },
      request,
      {
        providerId: 'howdunnit',
        getProvider: () => p,
        contextFor: () => ({ apiKey: null }),
        stallMs: 15_000,
        stallCheckMs: 3000,
      },
    );
    expect(reason).toBe('refused');
    expect(text).toBe(ACCOUNT_TRY_AGAIN_SENTENCE);
  });
});

describe('a failed answer through a provider the person chose keeps its category', () => {
  it('names the provider and the category', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await failureOf('anthropic', () => status(401, 'authentication_error'))).toMatch(
      /^Anthropic \(Claude\) refused the key\./,
    );
    expect(await failureOf('anthropic', () => new EmptyAnswerError('empty'))).toMatch(
      /^Anthropic \(Claude\): the model returned no text/,
    );
  });
});
