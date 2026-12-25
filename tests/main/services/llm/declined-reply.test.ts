import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runAgent, type AgentStep, type RunAgentOptions } from '../../../../src/main/services/llm/ai-sdk';
import { classifyAgentError } from '../../../../src/main/services/llm/errors';
import { getLlmProvider } from '../../../../src/main/services/llm/registry';

// A reply the provider's safety rules broke off is thrown away, streamed or not; what it cost is still counted.

afterEach(() => vi.unstubAllGlobals());

const chunk = (delta: object, finish: string | null = null, usage?: object) =>
  `data: ${JSON.stringify({
    id: 'x',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'm',
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(usage ? { usage } : {}),
  })}\n\n`;
const USAGE = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };

function answer(streamed: boolean): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      streamed
        ? new Response(chunk({ content: 'half a page' }) + chunk({}, 'content_filter', USAGE) + 'data: [DONE]\n\n', {
            headers: { 'content-type': 'text/event-stream' },
          })
        : new Response(
            JSON.stringify({
              id: 'x',
              object: 'chat.completion',
              created: 1,
              model: 'm',
              choices: [
                { index: 0, message: { role: 'assistant', content: 'half a page' }, finish_reason: 'content_filter' },
              ],
              usage: USAGE,
            }),
            { headers: { 'content-type': 'application/json' } },
          ),
    ),
  );
}

const options = (more: Partial<RunAgentOptions>): RunAgentOptions => ({
  provider: 'openai-compatible',
  capabilities: getLlmProvider('openai-compatible').capabilities,
  model: 'm',
  apiKey: null,
  baseURL: 'http://127.0.0.1:1',
  instructions: 'i',
  messages: [{ role: 'user', content: 'q' }],
  tools: {},
  maxSteps: 1,
  maxRetries: 0,
  ...more,
});

describe('a reply the provider declined', () => {
  it.each<[string, Partial<RunAgentOptions>, boolean]>([
    ['streamed', { stream: true }, true],
    ['unstreamed', {}, false],
    [
      'of a run with tools',
      { maxSteps: 3, tools: { t: { description: 'd', inputSchema: z.object({}), execute: () => 'x' } } },
      false,
    ],
  ])('is an error and its tokens are counted: %s', async (_name, more, streamed) => {
    answer(streamed);
    const steps: AgentStep[] = [];
    const err = await runAgent(options({ ...more, onStep: (s) => steps.push(s) })).then(
      () => {
        throw new Error('the call did not fail');
      },
      (e: unknown) => e,
    );
    expect(classifyAgentError(err, 'openai-compatible').category).toBe('declined');
    expect((err as Error).message).not.toContain('half a page');
    expect(steps.map((s) => [s.usage.inputTokens, s.usage.outputTokens])).toEqual([[11, 7]]);
  });
});

// A reply counts as whole only when the provider says it ended normally.

const completion =
  (finish: string | null, message: object = { content: 'half a page' }) =>
  () =>
    new Response(
      JSON.stringify({
        id: 'x',
        object: 'chat.completion',
        created: 1,
        model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finish }],
        usage: USAGE,
      }),
      { headers: { 'content-type': 'application/json' } },
    );
const streamed = (finish: string) => () =>
  new Response(chunk({ content: 'half a page' }) + chunk({}, finish, USAGE) + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });

describe('a reply that did not end normally', () => {
  it.each<[string, () => Response, Partial<RunAgentOptions>]>([
    ['unstreamed, a word the library does not know', completion('gave_up'), {}],
    ['unstreamed, no reason', completion(null), {}],
    ['streamed, a word the library does not know', streamed('gave_up'), { stream: true }],
  ])('is cut short: %s', async (_name, respond, more) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond()),
    );
    expect((await runAgent(options(more))).cutShort).toBe(true);
  });

  it.each<[string, () => Response, Partial<RunAgentOptions>]>([
    ['unstreamed', completion('stop'), {}],
    ['streamed', streamed('stop'), { stream: true }],
    // What compatible servers call a normal end; the library has no name for any of these.
    ...['eos', 'eos_token', 'end_turn', 'stop_sequence'].flatMap(
      (word): Array<[string, () => Response, Partial<RunAgentOptions>]> => [
        [`unstreamed, ${word}`, completion(word), {}],
        [`streamed, ${word}`, streamed(word), { stream: true }],
      ],
    ),
  ])('is not one that ended normally: %s', async (_name, respond, more) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond()),
    );
    expect((await runAgent(options(more))).cutShort).toBeUndefined();
  });

  it('is not a run that stopped at its step limit in the middle of tool use', async () => {
    const call = { id: 'c', type: 'function', function: { name: 't', arguments: '{}' } };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => completion('tool_calls', { content: null, tool_calls: [call] })()),
    );
    const done = await runAgent(
      options({ tools: { t: { description: 'd', inputSchema: z.object({}), execute: () => 'x' } } }),
    );
    expect(done.stoppedAtStepLimit).toBe(true);
    expect(done.cutShort).toBeUndefined();
  });

  const gemini = (finishReason: string) => () => {
    const body = {
      candidates: [{ content: { parts: [{ text: 'half a page' }], role: 'model' }, finishReason }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
    };
    return [body, `data: ${JSON.stringify(body)}\n\n`] as const;
  };

  it.each(['LANGUAGE', 'OTHER'])('is declined where answers call it refused: Gemini %s', async (reason) => {
    for (const stream of [false, true]) {
      const [body, events] = gemini(reason)();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          stream
            ? new Response(events, { headers: { 'content-type': 'text/event-stream' } })
            : new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }),
        ),
      );
      const run = runAgent(
        options({ provider: 'gemini', capabilities: getLlmProvider('gemini').capabilities, apiKey: 'k', stream }),
      );
      const err = await run.then(
        () => null,
        (e: unknown) => e,
      );
      expect(classifyAgentError(err, 'gemini').category).toBe('declined');
    }
  });
});
