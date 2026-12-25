import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '' }, safeStorage: {}, ipcMain: {}, BrowserWindow: class {} }));

import { runAnswer } from '../../../../src/main/services/ask/answer-runner';
import { getLlmProvider } from '../../../../src/main/services/llm/registry';
import { errorText } from '../../../../src/main/services/notes/build/messages';

afterEach(() => vi.unstubAllGlobals());

describe('Ollama on a computer without the memory for the model', () => {
  it('a question says so, and what to do', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response('{"error":"model requires more system memory (12.1 GiB) than is available"}', { status: 500 }),
    );
    const error = vi.fn();
    await runAnswer(
      { delta() {}, citation() {}, done() {}, error },
      { system: [], messages: [{ role: 'user', content: 'q' }], model: 'm', maxTokens: 9 },
      {
        providerId: 'ollama',
        getProvider: getLlmProvider,
        contextFor: () => ({ apiKey: null, baseURL: 'http://localhost:11434' }),
        stallMs: 15_000,
        stallCheckMs: 3_000,
      },
    );
    expect(error.mock.calls[0][0]).toMatch(/not have enough memory.*smaller one in Settings/);
    expect(error.mock.calls[0][2]).toMatchObject({ cause: 'too large' });
  });

  it('the project card says so too', () => {
    expect(errorText('too large', 'ollama', 'm')).toMatch(/not have enough memory.*smaller one in Settings/);
    expect(errorText('too large', 'anthropic', 'm')).not.toMatch(/memory/);
  });
});
