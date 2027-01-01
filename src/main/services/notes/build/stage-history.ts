import { errorTag } from '../../../brain/model/errors';
import type { Usage } from '../../../../shared/types';
import { extractModelFor } from '../../../../shared/models';
import { recomputeStatuses } from '../../../brain/understand/decisions';
import { episodePlan } from '../../../brain/understand/episodes';
import { attachDecisions } from '../../../brain/understand/map';
import { rebuildWhySections } from '../../../brain/understand/page-why';
import { lookups } from '../../lookup/lookups';
import { workEffectOf } from '../../account/work-effect';
import { runAgent } from '../../llm/ai-sdk';
import { getLlmProvider } from '../../llm/registry';
import type { CallLimit } from '../../temporary';
import { MINING_MAX_OUTPUT_TOKENS, mineDecisions, type InOrder } from '../decision-mining';
import { live } from './stored-notes';
import type { BuildRun } from './build-run';
import type { StageStats } from './types';

/** History calls open at once while the files are being read, which need most of what the provider takes, and after that. */
export const HISTORY_CALLS_BESIDE_FILES = 4;
export const HISTORY_CALLS = 16;
/** The top with a provider at an address of the person, often one computer that serves only a few calls at once. */
export const HISTORY_CALLS_AT_AN_ADDRESS = 8;
/** After ready, what comes between two builds of the why sections while the pass goes on: pieces read, and time. */
const WHY_EVERY = 40;
const WHY_EVERY_MS = 60_000;

/**
 * The "Why it is this way" section of every page the app built, built again from the records there are now. No model call.
 * `judge` is for records of a pass that is still running, which have no status yet: it gives them one first.
 */
export function rebuildWhy(run: BuildRun, inOrder: InOrder, judge = false): Promise<void> {
  const { store, tree } = run;
  return inOrder(async () => {
    try {
      // Nothing is pruned while a pass runs: it prunes when it ends.
      if (judge) await recomputeStatuses(store, { prune: false });
      attachDecisions(store);
      await rebuildWhySections(store, tree, { topicIds: live(store).map((t) => t.id), redact: run.ctx!.redact });
    } catch (err) {
      console.error(`[notes] rebuilding the why sections failed: ${errorTag(err)}`);
    }
  });
}

/**
 * The one mining pass of a build, over every piece of history that is due. It runs beside the guide and the files and goes
 * on after the project is ready: until then it reports as the stage `decisions`, after that as `history`, and each call
 * counts to the stage it ended in. Does nothing when the pass cannot run (no extract model for the provider).
 */
export async function readHistory(run: BuildRun, limit: CallLimit, inOrder: InOrder): Promise<void> {
  const bc = run.ctx!;
  const { deps, store, reading } = run;
  const startLlm = bc.llm;
  const miningModel = extractModelFor(startLlm.provider, startLlm.model);
  if (!miningModel) return;
  const miningRun = deps.run ?? runAgent;
  const empty = (name: 'decisions' | 'history'): StageStats => ({
    name,
    ms: 0,
    steps: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
  });
  const stats = { decisions: empty('decisions'), history: empty('history') };
  const stage = (): 'decisions' | 'history' => (run.ready ? 'history' : 'decisions');
  const spentBefore = bc.sunkUsd;
  let passSpent = 0;
  // A reply that runAgent throws away, as a declined one, was paid for: its step still says what it cost.
  let thrownAway = 0;
  const count = (u: Usage): void => {
    const s = stats[stage()];
    s.steps += 1;
    s.inputTokens += u.inputTokens;
    s.outputTokens += u.outputTokens;
    s.costUsd += u.estimatedCost ?? 0;
  };
  const t0 = Date.now();
  // The build of the why sections that runs beside the pass, never two of them at once. The pass waits for none of them.
  let whySections: Promise<void> | undefined;
  const useWhatIsNew = (done: number): void => {
    if (!run.ready || whySections || bc.stopped() || done - (reading.whyAt ?? 0) < WHY_EVERY) return;
    if (bc.clock.now() - (reading.whyEndedAt ?? 0) < WHY_EVERY_MS) return;
    reading.whyAt = done;
    whySections = rebuildWhy(run, inOrder, true).then(() => {
      reading.whyEndedAt = bc.clock.now();
      whySections = undefined;
      void lookups.reload(store.path);
    });
  };
  run.enter(stage());
  const mined = await mineDecisions({
    store,
    model: miningModel,
    providerId: bc.llm.provider,
    limit,
    inOrder,
    signal: bc.signal,
    halt: run.noMoreHistory.signal,
    clock: bc.clock,
    // Mining stops for any reason the build stops, consent included.
    shouldStop: () => bc.checkStop() !== null,
    redact: deps.redact,
    ...(deps.historyOnly ? { noPassingTries: true as const } : {}),
    call: async (instructions, message, callSignal) => {
      let step: Usage | undefined;
      const r = await miningRun({
        ...(bc.account ? { run: bc.account.tag } : {}),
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
      bc.sunkUsd = spentBefore + passSpent;
      reading.underWay = { done: p.done, total: p.total };
      reading.byKind = p.byKind;
      // Known at once, so that a build whose account was refused does not become ready while the calls in flight end.
      if (p.refused) reading.refused = p.refused;
      run.rows.count(stage(), p.done, p.total);
      run.readingProgress(stage(), p.done, p.total);
      useWhatIsNew(p.done);
    },
  }).catch((err: unknown) => {
    console.error(`[notes] reading history failed: ${errorTag(err)}`);
    // Every failed call is caught inside the pass: what comes out of it is this app's own.
    reading.why = 'app error';
    reading.remaining = episodePlan(store).episodes.length;
    return null;
  });
  delete reading.underWay;
  await whySections;
  // Nothing was waiting to be read when the pass began (no piece unmined, so none left after it): the row is done at once, with no time
  // against it. A pass that read nothing because it was stopped or gave up has pieces left, and its row stays as it is.
  if (mined && mined.episodes === 0 && mined.remaining === 0 && !run.ready) run.rows.skip('decisions');
  if (mined) {
    passSpent = mined.spentUsd + thrownAway;
    bc.sunkUsd = spentBefore + passSpent;
    reading.remaining = mined.remaining;
    reading.leftOut = mined.leftOut;
    reading.why = bc.stopped() ?? mined.why;
    if (mined.refused) reading.refused = mined.refused;
    reading.pass = mined;
    // The records changed: the sections are built again from them.
    await rebuildWhy(run, inOrder);
  }
  const end = Date.now();
  stats.decisions.ms = (run.readyAt ?? end) - t0;
  stats.history.ms = run.readyAt === null ? 0 : end - run.readyAt;
  for (const name of ['decisions', 'history'] as const) {
    const s = stats[name];
    s.wallMs = s.ms;
    if (s.steps > 0) reading[name] = s;
  }
  const cutShort = run.noMoreHistory.signal.aborted && mined?.stopped === true;
  // A pass that left the rest for later has not finished its row, as one that gave up or was refused has not.
  const leftForLater = mined?.gaveUp !== undefined || workEffectOf(mined?.why) === 'stop-history';
  if (!run.ready && !bc.stopped() && !cutShort && !leftForLater && !reading.refused) run.leave('decisions');
}
