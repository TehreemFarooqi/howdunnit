import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  bodies: [] as Record<string, unknown>[],
  chunks: [] as unknown[],
  failWith: null as Error | null,
}));
vi.mock('openai', () => ({
  default: class {
    chat = {
      completions: {
        create: async (body: Record<string, unknown>) => {
          h.bodies.push(body);
          return (async function* () {
            for (const c of h.chunks) yield c;
            if (h.failWith) throw h.failWith;
          })();
        },
      },
    };
  },
}));

import {
  COMPATIBLE_STYLE,
  makeOpenAiLike,
  OPENAI_STYLE,
  openAiReasoningEffort,
} from '../../../../src/main/services/llm/openai-like';

const text = (t: string) => ({ choices: [{ delta: { content: t } }] });
const finish = { choices: [{ delta: {}, finish_reason: 'stop' }] };
const usageOnly = { choices: [], usage: { prompt_tokens: 5, completion_tokens: 2000 } };

async function run(strict: boolean, model: string) {
  const p = makeOpenAiLike({
    id: 'x',
    displayName: 'X',
    needsApiKey: false,
    style: strict ? OPENAI_STYLE : COMPATIBLE_STYLE,
  });
  const events = [];
  for await (const e of p.stream({ system: [], messages: [{ role: 'user', content: 'hi' }], model, maxTokens: 2000 }, {
    apiKey: 'k',
    baseURL: 'http://localhost:1/v1',
    signal: undefined,
  } as never))
    events.push(e);
  return events;
}

beforeEach(() => {
  h.bodies.length = 0;
  h.failWith = null;
  h.chunks = [text('hello'), finish, usageOnly];
});

describe('openAiReasoningEffort', () => {
  it.each(['gpt-5-mini', 'gpt-5', 'gpt-5-nano', 'gpt-5-mini-2025-08-07'])('%s -> minimal', (m) => {
    expect(openAiReasoningEffort(m)).toBe('minimal');
  });
  it.each(['gpt-5.1', 'gpt-5.4-mini', 'gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6-astra', 'o3', 'o4-mini'])(
    '%s -> low',
    (m) => {
      expect(openAiReasoningEffort(m)).toBe('low');
    },
  );
  it.each(['gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.1-terra-2026-10-01'])(
    '%s -> none (the answer and question models reason not at all)',
    (m) => {
      expect(openAiReasoningEffort(m)).toBe('none');
    },
  );
  it.each(['gpt-4.1', 'gpt-4o', 'gpt-5-chat-latest', 'llama3', ''])('%j -> undefined', (m) => {
    expect(openAiReasoningEffort(m)).toBeUndefined();
  });
});

describe('request body', () => {
  it('strict OpenAI + gpt-5-mini sends minimal', async () => {
    await run(true, 'gpt-5-mini');
    expect(h.bodies[0]?.reasoning_effort).toBe('minimal');
  });
  it('strict OpenAI + gpt-6.1-terra sends none', async () => {
    await run(true, 'gpt-6.1-terra');
    expect(h.bodies[0]?.reasoning_effort).toBe('none');
  });
  it('strict OpenAI + gpt-4.1 sends no reasoning_effort', async () => {
    await run(true, 'gpt-4.1');
    expect(h.bodies[0]).not.toHaveProperty('reasoning_effort');
  });
  it('compatible + gpt-5-mini sends none', async () => {
    await run(false, 'gpt-5-mini');
    expect(h.bodies[0]).not.toHaveProperty('reasoning_effort');
  });
});

describe('empty answer guard', () => {
  it('throws when strict OpenAI streams no text', async () => {
    h.chunks = [finish, usageOnly];
    await expect(run(true, 'gpt-5-mini')).rejects.toThrow(/no text/i);
  });
  it('does not raise the empty-answer error when the user aborts before any text', async () => {
    const ac = new AbortController();
    h.chunks = [];
    h.failWith = Object.assign(new Error('aborted'), { name: 'AbortError' });
    ac.abort();
    const p = makeOpenAiLike({ id: 'x', displayName: 'X', needsApiKey: false, style: OPENAI_STYLE });
    const it = p.stream(
      { system: [], messages: [{ role: 'user', content: 'hi' }], model: 'gpt-5-mini', maxTokens: 10 },
      { apiKey: 'k', signal: ac.signal } as never,
    );
    await expect(
      (async () => {
        for await (const _ of it) void _;
      })(),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('does not throw when text arrived', async () => {
    const ev = await run(true, 'gpt-5-mini');
    expect(ev.at(-1)).toEqual({ type: 'done', end: 'complete' });
  });
});
