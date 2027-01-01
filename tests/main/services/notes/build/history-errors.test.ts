import { afterEach, describe, expect, it, vi } from 'vitest';
import { MINING_INSTRUCTIONS } from '../../../../../src/main/services/notes/decision-mining';
import { AnswerRefusedError } from '../../../../../src/main/services/llm/provider';
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import { seed } from '../../../../helpers/decision-mining';
import { guideAgent } from '../../../../helpers/guide-agent';
import { buildDeps, newStore, STEP_COST } from '../../../../helpers/staged-agent';
import type { RunAgentOptions } from '../../../../../src/main/services/llm/ai-sdk';

// What a preparation does when the provider fails while the history is read.

afterEach(() => vi.restoreAllMocks());

async function prepare(mine: (o: RunAgentOptions) => never) {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const store = newStore();
  seed(store, 1);
  const agent = guideAgent();
  try {
    return await buildNotes(
      buildDeps(store, {
        run: async (o) => (o.instructions === MINING_INSTRUCTIONS ? mine(o) : agent.run(o)),
      }),
    );
  } finally {
    store.close();
  }
}

describe('the history read of a preparation', () => {
  it.each<[number, RegExp]>([
    [401, /refused the key/],
    [402, /billing/],
    [404, /may not use/],
  ])('ends it with the reason, not as ready with history left: %d', async (status, words) => {
    const out = await prepare(() => {
      throw Object.assign(new Error('x'), { statusCode: status });
    });
    expect(out.reason).toBe('error');
    expect(out.message).toMatch(words);
  });

  it('counts what a declined reply cost, and finishes', async () => {
    const usage = {
      inputTokens: 900,
      outputTokens: 90,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedCost: STEP_COST,
    };
    const without = await prepare(() => {
      throw new AnswerRefusedError('x');
    });
    const counted = await prepare((o) => {
      o.onStep?.({ stepNumber: 0, text: '', toolCalls: [], usage });
      throw new AnswerRefusedError('x');
    });
    expect(counted.reason).toBe('finished');
    const stage = counted.stages.find((s) => s.name === 'decisions')!;
    // A declined piece is tried twice, and both replies are paid for.
    expect([stage.inputTokens, stage.outputTokens]).toEqual([1800, 180]);
    expect(counted.spentUsd).toBeCloseTo(without.spentUsd + 2 * STEP_COST);
  });
});
