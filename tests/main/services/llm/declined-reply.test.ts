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
