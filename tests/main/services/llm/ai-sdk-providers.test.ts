import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runAgent } from '../../../../src/main/services/llm/ai-sdk';
import { PROVIDER_HOSTS } from '../../../../src/main/services/llm/hosts';
import { getLlmProvider } from '../../../../src/main/services/llm/registry';

const caps = (id: string) => ({ capabilities: getLlmProvider(id).capabilities });

const echo = {
  description: 'Echo a word back.',
  inputSchema: z.object({ word: z.string() }),
  execute: async (input: { word: string }) => `echo:${input.word}`,
};
const base = {
  model: 'some-model',
  instructions: 'Be brief.',
  messages: [{ role: 'user' as const, content: 'hi' }],
  tools: { echo },
  maxSteps: 3,
};

const ENV_NAMES = ['OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_BASE_URL'] as const;
const savedEnv: Record<string, string | undefined> = {};
for (const n of ENV_NAMES) savedEnv[n] = process.env[n];

afterEach(() => {
  vi.unstubAllGlobals();
  for (const n of ENV_NAMES) {
    if (savedEnv[n] === undefined) delete process.env[n];
    else process.env[n] = savedEnv[n];
  }
});

function leakEnv(): void {
  process.env.OPENAI_API_KEY = 'env-leak';
  process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'env-leak';
  process.env.ANTHROPIC_API_KEY = 'env-leak';
  process.env.OPENAI_BASE_URL = 'https://env.leak.test';
}

function recordFetch(status = 401): Request[] {
  const seen: Request[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Request(input, init));
    return new Response('{}', { status });
  });
  return seen;
}

const cases = [
  { provider: 'anthropic', host: 'api.anthropic.com', apiKey: 'k-a' },
  { provider: 'openai', host: 'api.openai.com', apiKey: 'k-o' },
  { provider: 'gemini', host: 'generativelanguage.googleapis.com', apiKey: 'k-g' },
  { provider: 'ollama', host: 'localhost:11434', apiKey: null, baseURL: 'http://localhost:11434' },
  { provider: 'openai-compatible', host: 'llm.example.test', apiKey: 'k-c', baseURL: 'https://llm.example.test/v1' },
] as const;

describe('runAgent on any provider', () => {
  it.each(cases)('$provider calls only its own host with the passed key', async (c) => {
    const seen = recordFetch();
    leakEnv();
    await expect(runAgent({ ...base, ...c, ...caps(c.provider), maxRetries: 0 })).rejects.toThrow();
    expect(seen.length).toBeGreaterThan(0);
    for (const r of seen) {
      expect(new URL(r.url).host).toBe(c.host);
      expect(JSON.stringify([...r.headers])).not.toContain('env-leak');
      expect(await r.clone().text()).not.toMatch(/"temperature"/);
    }
  });

  it.each(cases)('$provider sends store:false only to openai', async (c) => {
    const seen = recordFetch();
    await expect(runAgent({ ...base, ...c, ...caps(c.provider), maxRetries: 0 })).rejects.toThrow();
    for (const r of seen) {
      const body = await r.clone().text();
      if (c.provider === 'openai') expect(body).toContain('"store":false');
      else expect(body).not.toMatch(/"store"/);
    }
  });

  it('exposes the default hosts', () => {
    expect(PROVIDER_HOSTS.openai).toBe('https://api.openai.com/v1');
  });

  it('refuses a missing key for openai before any fetch', async () => {
    const seen = recordFetch();
    leakEnv();
    await expect(runAgent({ ...base, provider: 'openai', ...caps('openai'), apiKey: null })).rejects.toThrow(
      /API key is required for openai/,
    );
    expect(seen).toHaveLength(0);
  });

  it('refuses ollama without a base URL before any fetch', async () => {
    const seen = recordFetch();
    await expect(runAgent({ ...base, provider: 'ollama', ...caps('ollama'), apiKey: null })).rejects.toThrow(
      /base URL is required for ollama/,
    );
    expect(seen).toHaveLength(0);
  });

  it('marks the system block with cache_control for anthropic only', async () => {
    const seen = recordFetch();
    await expect(
      runAgent({ ...base, provider: 'anthropic', ...caps('anthropic'), apiKey: 'k-a', maxRetries: 0 }),
    ).rejects.toThrow();
    expect(await seen[0].clone().text()).toContain('cache_control');
    for (const c of cases.filter((x) => x.provider === 'openai' || x.provider === 'gemini')) {
      const before = seen.length;
      await expect(runAgent({ ...base, ...c, ...caps(c.provider), maxRetries: 0 })).rejects.toThrow();
      for (const r of seen.slice(before)) expect(await r.clone().text()).not.toMatch(/cache_?control/i);
    }
  });
});
