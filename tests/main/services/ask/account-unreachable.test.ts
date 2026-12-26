import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_UNREACHABLE_SENTENCE } from '../../../../src/shared/account-reasons';
import { runAnswer } from '../../../../src/main/services/ask/answer-runner';
import type { LlmProvider } from '../../../../src/main/services/llm/provider';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  safeStorage: {},
}));

async function failWith(providerId: string, err: Error): Promise<string[]> {
  const events: string[] = [];
  const stream = async function* (): AsyncGenerator<never> {
    yield* [];
    throw err;
  };
  await runAnswer(
    {
      delta: () => undefined,
      citation: () => undefined,
      done: () => events.push('done'),
      error: (m) => events.push(m),
    },
    { system: [], messages: [{ role: 'user', content: 'q' }], model: 'm', maxTokens: 10 },
    {
      providerId,
      getProvider: () => ({ id: providerId, capabilities: {}, stream }) as unknown as LlmProvider,
      contextFor: () => ({ apiKey: 't' }),
      stallMs: 15_000,
      stallCheckMs: 3000,
    },
  );
  return events;
}

const refused = Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' });

describe('an answer that could not reach the server', () => {
  it('through the account says Howdunnit cannot be reached, with no provider id or jargon', async () => {
    expect(await failWith('howdunnit', refused)).toEqual([ACCOUNT_UNREACHABLE_SENTENCE]);
  });
  it('through an own-key provider names the provider and the connection', async () => {
    const [m] = await failWith('anthropic', refused);
    expect(m).toContain('Anthropic (Claude)');
    expect(m).toContain('connection');
  });
});
