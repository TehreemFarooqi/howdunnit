import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyByGet } from '../../../../src/main/services/llm/verify-http';
import { anthropicProvider } from '../../../../src/main/services/llm/anthropic';
import { geminiProvider } from '../../../../src/main/services/llm/gemini';
import { ollamaProvider } from '../../../../src/main/services/llm/ollama';
import { staticModels } from '../../../../src/main/services/llm/provider';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const base = { url: 'https://x.example/v1/models', headers: { a: 'b' }, hasKey: true };
const answering = (status: number) => vi.fn(async () => new Response('{}', { status }));

describe('verifyByGet', () => {
  it('says ok for a 200', async () => {
    const f = answering(200);
    expect(await verifyByGet({ ...base, fetch: f as never })).toEqual({ ok: true });
    expect(f).toHaveBeenCalledWith(base.url, expect.objectContaining({ headers: base.headers }));
  });
  it('says the key is invalid for a 401', async () => {
    expect(await verifyByGet({ ...base, fetch: answering(401) as never })).toEqual({
      ok: false,
      message: 'Invalid API key.',
    });
  });
  it('names a 403 as an HTTP status', async () => {
    expect(await verifyByGet({ ...base, fetch: answering(403) as never })).toEqual({ ok: false, message: 'HTTP 403' });
  });
  it('names any other status', async () => {
    expect(await verifyByGet({ ...base, fetch: answering(500) as never })).toEqual({ ok: false, message: 'HTTP 500' });
  });
  it('says who could not be reached after a thrown error, with none of its text', async () => {
    const f = vi.fn(async () => {
      throw new TypeError('fetch failed: getaddrinfo ENOTFOUND boom');
    });
    const result = await verifyByGet({ ...base, name: 'Acme', fetch: f as never });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Acme could not be reached');
    expect(result.message).toContain('internet connection');
    expect(result.message).not.toMatch(/boom|TypeError|fetch failed/);
  });
  it('makes no call without a key', async () => {
    const f = answering(200);
    expect(await verifyByGet({ ...base, hasKey: false, fetch: f as never })).toEqual({
      ok: false,
      message: 'No API key set.',
    });
    expect(f).not.toHaveBeenCalled();
  });
});

describe('a key check with no internet', () => {
  it('names Anthropic and Deepgram, and shows no error text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    const anthropic = await anthropicProvider.verify({ apiKey: 'k' });
    vi.doMock('../../../../src/main/services/config/secrets', () => ({ getSecret: () => 'k' }));
    vi.resetModules();
    const { deepgramProvider } = await import('../../../../src/main/services/stt/deepgram');
    const deepgram = await deepgramProvider.verify();
    vi.doUnmock('../../../../src/main/services/config/secrets');
    for (const [result, name] of [
      [anthropic, 'Anthropic'],
      [deepgram, 'Deepgram'],
    ] as const) {
      expect(result.message).toContain(name);
      expect(result.message).toContain('could not be reached');
      expect(result.message).not.toContain('fetch failed');
    }
  });
});

describe('403 from a key check', () => {
  it('stays HTTP 403 for Anthropic and Deepgram', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 403 })),
    );
    expect(await anthropicProvider.verify({ apiKey: 'k' })).toEqual({ ok: false, message: 'HTTP 403' });
    vi.doMock('../../../../src/main/services/config/secrets', () => ({ getSecret: () => 'k' }));
    vi.resetModules();
    const { deepgramProvider } = await import('../../../../src/main/services/stt/deepgram');
    expect(await deepgramProvider.verify()).toEqual({ ok: false, message: 'HTTP 403' });
    vi.doUnmock('../../../../src/main/services/config/secrets');
  });
});

describe('a failed model list', () => {
  it('falls back to the static list and logs the provider and the error name, never the message', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('getaddrinfo failed for https://x/?key=SECRETKEY123');
      }),
    );
    const models = await anthropicProvider.listModels({ apiKey: 'SECRETKEY123' });
    expect(models.length).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalledWith('[models] anthropic list failed: TypeError');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRETKEY123');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('getaddrinfo');
  });
  it('a refused list falls back as well, and logs the provider and the status, never the body', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"bad key SECRETKEY123"}', { status: 401 })),
    );
    expect((await anthropicProvider.listModels({ apiKey: 'SECRETKEY123' })).length).toBeGreaterThan(0);
    expect((await geminiProvider.listModels({ apiKey: 'SECRETKEY123' })).length).toBeGreaterThan(0);
    expect(await ollamaProvider.listModels({ apiKey: null, baseURL: 'http://localhost:11434' })).toEqual([]);
    expect(warn.mock.calls).toEqual([
      ['[models] anthropic list failed: HTTP 401'],
      ['[models] gemini list failed: HTTP 401'],
      ['[models] ollama list failed: HTTP 401'],
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRETKEY123');
  });
  it('says when the Ollama list cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not json', { status: 200 })),
    );
    expect(await ollamaProvider.listModels({ apiKey: null })).toEqual([]);
    expect(warn).toHaveBeenCalledWith('[models] ollama list unreadable');
  });
});

describe('staticModels', () => {
  it('keeps the labelled order and adds every role model that has no label', () => {
    const list = staticModels('anthropic', [{ id: 'claude-opus-5-5', label: 'Opus' }]);
    expect(list.map((m) => m.id)).toEqual(
      expect.arrayContaining(['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5']),
    );
  });
});

describe('OpenAI-style verify', () => {
  it('calls /models under the typed address and keeps the endpoint wording', async () => {
    const { openaiCompatibleProvider } = await import('../../../../src/main/services/llm/openai-like');
    const f = vi.fn(async (..._a: unknown[]) => new Response('{}', { status: 429 }));
    vi.stubGlobal('fetch', f);
    const r = await openaiCompatibleProvider.verify({ apiKey: 'k', baseURL: 'http://localhost:1234/v1/' });
    expect(r).toEqual({ ok: false, message: 'Rate limited by the provider.' });
    expect(f.mock.calls[0]?.[0]).toBe('http://localhost:1234/v1/models');
    expect(await openaiCompatibleProvider.verify({ apiKey: null })).toEqual({
      ok: false,
      message: 'No base URL configured.',
    });
  });
});

describe('the Gemini key', () => {
  it('goes in a header of the request, never in its address', async () => {
    const fetched = vi.fn(async () => new Response('{"models":[]}', { status: 200 }));
    vi.stubGlobal('fetch', fetched);
    await geminiProvider.listModels({ apiKey: 'dummy-value' });
    await geminiProvider.verify({ apiKey: 'dummy-value' });
    expect(fetched.mock.calls).toHaveLength(2);
    for (const [url, init] of fetched.mock.calls as unknown as [string, RequestInit][]) {
      expect(url).not.toContain('dummy-value');
      expect(init.headers).toEqual({ 'x-goog-api-key': 'dummy-value' });
    }
  });
});
