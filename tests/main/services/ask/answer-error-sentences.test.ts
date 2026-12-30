import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LlmEvent, LlmRequest } from '../../../../src/shared/types';
import type { LlmProvider } from '../../../../src/main/services/llm/provider';

vi.mock('electron', () => ({ app: { getPath: () => '' }, safeStorage: {}, BrowserWindow: class {} }));

import { classifyError, runAnswer } from '../../../../src/main/services/ask/answer-runner';
import { EmptyAnswerError } from '../../../../src/main/services/llm/errors';

// A typed or spoken question that fails is told in a sentence: who, what is wrong and what to do.

const request: LlmRequest = {
  system: [{ text: 'rules' }],
  messages: [{ role: 'user', content: 'how does it deploy?' }],
  model: 'a-model',
  maxTokens: 100,
};
const reply = (status: number, error: Record<string, unknown> = {}) =>
  Object.assign(new Error('provider words'), { status, error });

async function told(id: string, err: unknown, inMeeting = false): Promise<{ text: string; reason?: string }> {
  const p = {
    id,
    stream: async function* (): AsyncIterable<LlmEvent> {
      yield { type: 'delta', text: 'half' };
      throw err;
    },
  } as unknown as LlmProvider;
  let out: { text: string; reason?: string } = { text: '' };
  await runAnswer(
    {
      delta: () => undefined,
      done: () => undefined,
      citation: () => undefined,
      error: (text, reason) => void (out = { text, reason }),
    },
    request,
    {
      providerId: id,
      getProvider: () => p,
      contextFor: () => ({ apiKey: null }),
      stallMs: 15_000,
      stallCheckMs: 3000,
      inMeeting,
    },
  );
  return out;
}

afterEach(() => vi.restoreAllMocks());

const KINDS: Array<[string, unknown, RegExp]> = [
  ['auth', reply(401), /key.*Settings/],
  ['no credit', reply(429, { code: 'insufficient_quota' }), /billing/],
  ['spend limit', reply(429, { code: 'project_spend_limit_exceeded' }), /spending limit/],
  ['model', reply(404, { code: 'model_not_found' }), /model/],
  ['too large', reply(413), /cannot take this much/],
  ['request refused', reply(400), /did not accept/],
  ['refused', reply(400, { code: 'content_policy_violation' }), /declined/],
  ['rate limit', reply(429), /limiting/],
  ['overloaded', reply(529), /busy/],
  ['network', Object.assign(new Error('x'), { code: 'ECONNRESET' }), /reached/],
  ['timeout', reply(504), /too long/],
  ['provider error', new Error('x'), /error/],
];

describe('the sentence of a failed question', () => {
  it.each(KINDS)('%s: the provider by name and what to do', async (category, err, words) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(classifyError(err, 'openai').category).toBe(category);
    const { text } = await told('openai', err);
    expect(text).toContain('OpenAI');
    expect(text).toMatch(words);
    expect(text).not.toMatch(/HTTP|provider words|Continue preparing/);
    // The log keeps the category, and no provider text.
    expect(logged.mock.calls.flat().join(' ')).toContain(category);
    expect(logged.mock.calls.flat().join(' ')).not.toContain('provider words');
  });

  // Keys, models and addresses cannot be changed while a meeting runs.
  it.each([
    ['openai', reply(401)],
    ['openai', reply(404, { code: 'model_not_found' })],
    ['openai', reply(413)],
    ['ollama', reply(400)],
    ['ollama', Object.assign(new Error('x'), { code: 'ECONNRESET' })],
  ])('%s: a question of a meeting says that Settings is for after the meeting (%#)', async (id, err) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await told(id, err, true)).text).toContain('Settings after the meeting ends');
    const outside = (await told(id, err)).text;
    expect(outside).toContain('Settings');
    expect(outside).not.toContain('meeting');
  });

  it('marks a reply that the safety rules declined as refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await told('openai', reply(400, { code: 'content_policy_violation' }))).reason).toBe('refused');
    expect((await told('openai', reply(400))).reason).toBeUndefined();
  });

  it.each<[string, unknown]>([
    ['auth', reply(401)],
    ['no credit', reply(402)],
    ['request refused', reply(400)],
    ['network', Object.assign(new Error('x'), { code: 'ECONNREFUSED' })],
  ])('for an own address speaks of the server and the address, not of an account: %s', async (_name, err) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { text } = await told('openai-compatible', err);
    expect(text).toMatch(/server/);
    expect(text).toMatch(/address in Settings/);
    expect(text).not.toMatch(/account|billing/i);
  });

  it('tells the account that a project is too large without saying to ask again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { text } = await told('howdunnit', reply(413));
    expect(text).toMatch(/more text than Howdunnit can take/);
    expect(text).not.toMatch(/again/i);
  });

  it('says what to do about a declined question', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await told('openai', reply(400, { code: 'content_policy_violation' }))).text).toMatch(/other words/);
  });

  it('for a reply with no text names only a setting that exists: the model', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { text } = await told('openai', new EmptyAnswerError('no text'));
    expect(text).toMatch(/model in Settings/);
    expect(text).not.toMatch(/answer length/);
  });

  it('for an own address names the model or address as what to check', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await told('openai-compatible', reply(404))).text).toMatch(/address/);
    expect((await told('openai', reply(404))).text).not.toMatch(/address/);
  });
});
