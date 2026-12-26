import { errorTag } from '../../../brain/model/errors';
import type { Usage } from '../../../../shared/types';
import { extractModelFor } from '../../../../shared/models';
import type { FIRST_PASS_KINDS } from '../../../brain/understand/episodes';
import { attachDecisions } from '../../../brain/understand/map';
import { rebuildWhySections } from '../../../brain/understand/page-why';
import { runAgent } from '../../llm/ai-sdk';
import { getLlmProvider } from '../../llm/registry';
import { DEFAULT_MAX_EPISODES, MINING_MAX_OUTPUT_TOKENS, mineDecisions } from '../decision-mining';
import { live } from './stored-notes';
import type { BuildRun } from './build-run';
import type { StageStats } from './types';

/**
 * One mining pass over the pieces of `kinds`, as the stage `name`. The bounds are the build's, not the pass's: the pieces the
 * first pass read are taken from the 150, so the second pass reads what is left.
 * Returns the stage's numbers, or null when the pass cannot run (no extract model for the provider).
 */
export async function readHistory(
  run: BuildRun,
  name: 'decisions' | 'history',
  kinds: typeof FIRST_PASS_KINDS,
): Promise<StageStats | null> {
  const bc = run.ctx!;
  const { deps, store, tree, reading } = run;
  const startLlm = bc.llm;
  const miningModel = extractModelFor(startLlm.provider, startLlm.model);
  if (!miningModel) return null;
  const miningRun = deps.run ?? runAgent;
  const stats: StageStats = { name, ms: 0, steps: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const spentBefore = bc.sunkUsd;
  const readBefore = reading.piecesRead;
  let passSpent = 0;
  // A reply that runAgent throws away, as a declined one, was paid for: its step still says what it cost.
  let thrownAway = 0;
  const count = (u: Usage): void => {
    stats.steps += 1;
    stats.inputTokens += u.inputTokens;
    stats.outputTokens += u.outputTokens;
  };
  const t0 = Date.now();
  run.enter(name);
  const mined = await mineDecisions({
    store,
    model: miningModel,
    providerId: bc.llm.provider,
    kinds,
    // The pieces the first pass read count against the second, as the first last reported them even if it threw.
    maxEpisodes: Math.max(0, DEFAULT_MAX_EPISODES - readBefore),
    signal: bc.signal,
    clock: bc.clock,
    // Mining stops for any reason the build stops, consent included.
    shouldStop: () => bc.checkStop() !== null,
    redact: deps.redact,
    call: async (instructions, message, callSignal) => {
      let step: Usage | undefined;
      const r = await miningRun({
        onStep: (s) => (step = s.usage),
        model: miningModel,
        provider: startLlm.provider,
        capabilities: getLlmProvider(startLlm.provider).capabilities,
        apiKey: startLlm.apiKey,
        baseURL: startLlm.baseURL,
        maxRetries: deps.maxRetries,
        instructions,
        messages: [{ role: 'user', content: message }],
        tools: {},
        maxSteps: 1,
        maxOutputTokens: MINING_MAX_OUTPUT_TOKENS,
        signal: callSignal,
        cache: false, // every record differs, so a cache write would never be read
      }).catch((err: unknown) => {
        if (step) {
          count(step);
          thrownAway += step.estimatedCost ?? 0;
        }
        throw err;
      });
      count(r.usage);
      return { text: r.text, costUsd: r.usage.estimatedCost };
    },
    onProgress: (p) => {
      passSpent = p.spentUsd + thrownAway;
      reading.piecesRead = readBefore + p.done;
      bc.sunkUsd = spentBefore + passSpent;
      run.rows.count(name, p.done, p.total);
      run.readingProgress(name, p.done, p.total);
    },
  }).catch((err: unknown) => {
    console.error(`[notes] reading history failed: ${errorTag(err)}`);
    return null;
  });
  // Nothing was waiting to be read when the pass began (no piece unmined, so none left after it): the row is done at once, with no time
  // against it. A pass that read nothing because it was stopped or gave up has pieces left, and its row stays as it is.
  if (mined && mined.episodes === 0 && mined.remaining === 0) run.rows.skip(name);
  if (mined) {
    passSpent = mined.spentUsd + thrownAway;
    reading.piecesRead = readBefore + mined.episodes;
    bc.sunkUsd = spentBefore + passSpent;
    reading.remaining += mined.remaining;
    reading.leftOut += mined.leftOut;
    if (mined.gaveUp) reading.busy = true;
    if (mined.refused) reading.refused = mined.refused;
    if (name === 'decisions') reading.first = mined;
    else reading.later = mined;
    attachDecisions(store);
    // The records changed: the "Why it is this way" section of every page the app built is built again from them. No model call.
    try {
      await rebuildWhySections(store, tree, { topicIds: live(store).map((t) => t.id), redact: bc.redact });
    } catch (err) {
      console.error(`[notes] rebuilding the why sections failed: ${errorTag(err)}`);
    }
  }
  stats.ms = Date.now() - t0;
  stats.wallMs = stats.ms;
  stats.costUsd = passSpent;
  return stats;
}
