import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGeminiClient, geminiProvider } from '../../../../src/main/services/llm/gemini';
import { classifyVerifyError } from '../../../../src/main/services/llm/verify-http';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('openai-like verify errors', () => {
  const KEY = ['sk', 'openai', 'VERIFYTEST', '0123456789abcdef'].join('-');
  it('classifies instead of echoing upstream text', () => {
    const echoing = (status?: number) =>
      Object.assign(new Error(`401 Incorrect API key provided: ${KEY}. See https://x`), { status });
    const message = (status?: number) => classifyVerifyError(echoing(status));
    expect(message(401)).toBe(message(403)); // a refused key is one message, whichever status says so
    expect(new Set([message(401), message(429), message(500), message(undefined)]).size).toBe(4); // each cause has its own message
    expect(message(500)).toContain('500');
    expect(classifyVerifyError('a string')).toBe(message(undefined)); // no status at all: the endpoint was not reached
    for (const s of [401, 429, 500, undefined]) expect(classifyVerifyError(echoing(s))).not.toContain(KEY);
  });
});

describe('Gemini client', () => {
  it('never switches to Vertex AI, even when the environment asks for it', async () => {
    vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', 'true');
    vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'p');
    vi.stubEnv('GOOGLE_CLOUD_LOCATION', 'us-central1');
    expect((await createGeminiClient('k')).vertexai).toBe(false);
  });
});

describe('Gemini verify errors', () => {
  const KEY = ['AIza', 'VERIFYTEST', '0123456789abcdef'].join('');
  it('returns a fixed message when the network call throws, never the upstream text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error(`getaddrinfo failed for https://x/?key=${KEY}`);
      }),
    );
    const r = await geminiProvider.verify({ apiKey: KEY });
    expect(r).toEqual({ ok: false, message: expect.any(String) });
    expect(JSON.stringify(r)).not.toContain('getaddrinfo');
    expect(JSON.stringify(r)).not.toContain(KEY);
  });
  it('classifies HTTP statuses', async () => {
    const respond = (status: number) =>
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('{}', { status })),
      );
    const message = async (status: number): Promise<string | undefined> => {
      respond(status);
      const r = await geminiProvider.verify({ apiKey: KEY });
      expect(r.ok).toBe(false);
      return r.message;
    };
    const [refused, limited, failed] = [await message(403), await message(429), await message(500)];
    expect(new Set([refused, limited, failed]).size).toBe(3); // each cause has its own message
    expect(failed).toContain('500');
    expect(await message(401)).toBe(refused); // a refused key is one message, whichever status says so
  });
});
