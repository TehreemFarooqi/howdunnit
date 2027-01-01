import { describe, expect, it, vi } from 'vitest';

// The run a request belongs to is told to the account server and to nobody else.

const sent = vi.hoisted(() => [] as Array<{ headers?: Record<string, string> }>);
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = {
      create: async (_body: unknown, opts: { headers?: Record<string, string> }) => {
        sent.push(opts);
        return (async function* () {})();
      },
    };
  },
}));
vi.mock('../../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => true }));

import { anthropicProvider, howdunnitProvider } from '../../../../src/main/services/llm/anthropic';

const run = { kind: 'typed' as const, id: 'r-1', project: 'ab'.repeat(16) };

describe('the run of a request', () => {
  it('is sent to the account and not to another provider that is handed one', async () => {
    for (const provider of [howdunnitProvider, anthropicProvider]) {
      const events = provider.stream({ model: 'claude-sonnet-5-5', maxTokens: 10, system: [], messages: [] } as never, {
        apiKey: 'synthetic',
        baseURL: 'https://api.howdunnit.com',
        signal: new AbortController().signal,
        run,
      });
      // The stream is empty, which the provider may report as cut short: only what was sent matters here.
      await (async () => {
        for await (const _ of events) void _;
      })().catch(() => undefined);
    }
    expect(sent).toHaveLength(2);
    expect(sent[0].headers).toEqual({ 'x-howdunnit-run': `typed:r-1:${run.project}` });
    expect(sent[1].headers).toBeUndefined();
  });
});
