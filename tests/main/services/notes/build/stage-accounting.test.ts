import { describe, expect, it } from 'vitest';
import type { BuildContext } from '../../../../../src/main/services/notes/build/types';
import { runStage } from '../../../../../src/main/services/notes/build/context';
import { estimateCost } from '../../../../../src/main/services/llm/prices';
import type { RunAgentOptions, RunAgentResult } from '../../../../../src/main/services/llm/ai-sdk';
import type { Usage } from '../../../../../src/shared/types';

// The cost of a build by its stage rows must equal the whole-run usage. A gap would come from output tokens of
// Sonnet runs: the command-line agent's step events carry a partial output count (a few tokens per message), while
// the run's own total is complete. A stage's row must be the run's total, never less.

const MODEL = 'claude-sonnet-5-5';
const usage = (input: number, output: number): Usage => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  estimatedCost: estimateCost(MODEL, input, output),
});

function context(run: (o: RunAgentOptions) => Promise<RunAgentResult>): BuildContext {
  const ac = new AbortController();
  const ctx = {
    stages: [],
    llm: { provider: 'anthropic', model: MODEL, apiKey: 'k', pricing: 'known' },
    run,
    signal: ac.signal,
    maxRetries: 0,
    checkStop: () => null,
    stopped: () => null,
  };
  return ctx as unknown as BuildContext;
}

const result = (u: Usage): RunAgentResult => ({ text: '', toolCalls: [], usage: u, stoppedAtStepLimit: false });

describe('a stage row is the whole run', () => {
  it('takes the run total when the steps report only part of the output', async () => {
    const ctx = context(async (o) => {
      o.onStep?.({ stepNumber: 0, text: '', toolCalls: [], usage: usage(1000, 5) });
      o.onStep?.({ stepNumber: 1, text: '', toolCalls: [], usage: usage(1500, 7) });
      return result(usage(2500, 3000)); // the run's own count includes the thinking and the page text the step events leave out
    });
    await runStage(ctx, { name: 'page', instructions: 'i', message: 'm', tools: {}, maxSteps: 5 });
    const [row] = ctx.stages;
    expect(row.steps).toBe(2);
    expect(row.inputTokens).toBe(2500);
    expect(row.outputTokens).toBe(3000);
    expect(row.costUsd).toBeCloseTo(estimateCost(MODEL, 2500, 3000) ?? NaN, 9);
  });

  it('is unchanged when the steps already add up to the run total (the API path)', async () => {
    const ctx = context(async (o) => {
      o.onStep?.({ stepNumber: 0, text: '', toolCalls: [], usage: usage(1000, 400) });
      o.onStep?.({ stepNumber: 1, text: '', toolCalls: [], usage: usage(1500, 600) });
      return result(usage(2500, 1000));
    });
    await runStage(ctx, { name: 'page', instructions: 'i', message: 'm', tools: {}, maxSteps: 5 });
    expect(ctx.stages[0].outputTokens).toBe(1000);
    expect(ctx.stages[0].costUsd).toBeCloseTo(estimateCost(MODEL, 2500, 1000) ?? NaN, 9);
  });

  it('keeps what the steps counted when the run fails before it reports a total', async () => {
    const ctx = context(async (o) => {
      o.onStep?.({ stepNumber: 0, text: '', toolCalls: [], usage: usage(1000, 50) });
      throw new Error('boom');
    });
    await expect(
      runStage(ctx, { name: 'page', instructions: 'i', message: 'm', tools: {}, maxSteps: 5 }),
    ).rejects.toThrow('boom');
    expect(ctx.stages[0].outputTokens).toBe(50);
  });
});
