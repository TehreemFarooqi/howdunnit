import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyAgentError } from '../../../../src/main/services/llm/errors';
import { getLlmProvider } from '../../../../src/main/services/llm/registry';

afterEach(() => vi.unstubAllGlobals());

/** Every request is refused as rate limited, asking for this wait. Returns how many requests went out and what the call threw. */
async function refused(id: 'anthropic' | 'openai', headers: Record<string, string>) {
  const send = vi.fn(
    async () =>
      new Response('{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}', {
        status: 429,
        headers: { 'content-type': 'application/json', ...headers },
      }),
  );
  vi.stubGlobal('fetch', send);
  const stream = getLlmProvider(id).stream(
    { model: 'm', system: [], messages: [{ role: 'user', content: 'q' }], maxTokens: 10 },
    { apiKey: 'k', signal: new AbortController().signal },
  );
  const error = await (async () => {
    for await (const _ of stream) void _;
  })().then(
    () => null,
    (e: unknown) => e,
  );
  return { requests: send.mock.calls.length, ...classifyAgentError(error, id) };
}

describe.each(['anthropic', 'openai'] as const)('a rate limit from %s', (id) => {
  it.each<Record<string, string>>([
    { 'retry-after': '60' },
    { 'retry-after-ms': '20000' },
    { 'retry-after': new Date(Date.now() + 60_000).toUTCString() },
  ])('that asks for a long wait (%o) fails at once', async (headers) => {
    expect(await refused(id, headers)).toEqual({ requests: 1, category: 'rate limit', status: 429 });
  });

  it('that asks for a short wait is still tried again', async () => {
    expect(await refused(id, { 'retry-after-ms': '10' })).toMatchObject({ requests: 3, category: 'rate limit' });
  });
});

describe.each([
  ['anthropic', 503],
  ['anthropic', 529],
  ['openai', 503],
] as const)('a busy %s (HTTP %i)', (id, code) => {
  it('that asks for a long wait fails at once', async () => {
    const send = vi.fn(async () => new Response('{}', { status: code, headers: { 'retry-after': '30' } }));
    vi.stubGlobal('fetch', send);
    const stream = getLlmProvider(id).stream(
      { model: 'm', system: [], messages: [{ role: 'user', content: 'q' }], maxTokens: 10 },
      { apiKey: 'k', signal: new AbortController().signal },
    );
    await expect(
      (async () => {
        for await (const _ of stream) void _;
      })(),
    ).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });
});
