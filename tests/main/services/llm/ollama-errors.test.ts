import { afterEach, expect, it, vi } from 'vitest';
import { classifyAgentError } from '../../../../src/main/services/llm/errors';
import { getLlmProvider } from '../../../../src/main/services/llm/registry';

afterEach(() => vi.unstubAllGlobals());

it('says that a model Ollama does not have is not there', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{"error":"model \\"m\\" not found"}', { status: 404 })),
  );
  const stream = getLlmProvider('ollama').stream(
    { model: 'm', system: [], messages: [{ role: 'user', content: 'q' }], maxTokens: 10 },
    { apiKey: null, baseURL: 'http://127.0.0.1:1', signal: new AbortController().signal },
  );
  const err = await (async () => {
    for await (const _ of stream) void _;
  })().then(
    () => null,
    (e: unknown) => e,
  );
  expect(classifyAgentError(err, 'ollama')).toEqual({ category: 'model', status: 404 });
});
