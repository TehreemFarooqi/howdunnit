import { redactTexts } from '../../../brain/index/redact';
import type { Usage } from '../../../../shared/types';
import { runAgent, type AgentStep } from '../../llm/ai-sdk';
import { classifyAgentError, retryAfterMs } from '../../llm/errors';
import { getLlmProvider } from '../../llm/registry';
import { providerFingerprint } from '../../project/consent-text';
import { isAccountProviderId } from '../../../../shared/providers';
import { PageKeys } from './page-key';
import { mayWait, realClock, TemporaryTrouble } from '../../temporary';
import type { BuildContext, ContextInit, NotesLlm, RunDeps, StageStats, StopReason } from './types';

// The shared path every build stage runs through: one model call under the stop rules. Before every
// call it checks that consent, provider, model, address, key and indexing are unchanged. Nothing limits what a build spends.

/** Whether the preparation is final: '1' once the guide is whole and every file is gone through. The key is `overview-final`, after the name the system page had when it was called the overview; the stored key is not renamed. */
export const SYSTEM_FINAL_KEY = 'overview-final';

/**
 * Where a build's requests go: the provider, the model and the address, as one value (the fingerprint the prepare sheet's agreement is
 * bound to). A build compares it with its start before every step, so a change of address or model ends it like a change of provider.
 * An unresolvable call has no destination.
 */
function destinationOf(llm: NotesLlm | null): string | null {
  return llm
    ? providerFingerprint({
        providerId: llm.provider,
        model: llm.model,
        ...(llm.baseURL ? { baseURL: llm.baseURL } : {}),
      })
    : null;
}

/** The context for one build, with a `dispose` that detaches it from the outer abort signal. */
export function createBuildContext(deps: RunDeps, init: ContextInit): BuildContext & { dispose(): void } {
  const { start } = init;
  const controller = new AbortController();
  const onOuterAbort = (): void => controller.abort();
  deps.signal?.addEventListener('abort', onOuterAbort, { once: true });
  let stop: StopReason | null = null;
  const checkStop = (): StopReason | null => {
    if (stop) return stop;
    const c = deps.consent();
    if (!c?.on) stop = 'consent';
    else if (deps.currentProvider() !== start.provider) stop = 'provider';
    else if (deps.llm()?.apiKey !== start.llm.apiKey) stop = 'key';
    else if (destinationOf(deps.llm()) !== destinationOf(start.llm)) stop = 'provider';
    else if (deps.isIndexing()) stop = 'indexing';
    else if (deps.meetingActive()) stop = 'meeting';
    else if (deps.signal?.aborted) stop = 'cancelled';
    if (stop) controller.abort();
    return stop;
  };
  const ctx: BuildContext & { dispose(): void } = {
    store: init.store,
    tree: init.tree,
    projectName: init.projectName,
    checkStop,
    redact: deps.redact ?? redactTexts,
    stages: [],
    spentUsd: () => ctx.sunkUsd + ctx.stages.reduce((s, st) => s + st.costUsd, 0),
    llm: start.llm,
    run: deps.run ?? runAgent,
    maxRetries: deps.maxRetries,
    clock: deps.clock ?? realClock,
    signal: controller.signal,
    stopped: () => stop,
    stopWith: (reason) => {
      stop ??= reason;
      controller.abort();
    },
    sunkUsd: 0,
    pageKeys: new PageKeys(isAccountProviderId(start.llm.provider)),
    dispose: () => deps.signal?.removeEventListener('abort', onOuterAbort),
  };
  return ctx;
}

/**
 * The context of one of the stages that run side by side. A provider's error stops that stage alone; whatever stops the whole
 * build (the stop rules of `parent`, or a stop recorded on it) reaches every stage at once. What a run spends and reads is
 * counted in the parent's records; the category of a failure is each stage's own.
 */
export function stageScope(parent: BuildContext): BuildContext & { dispose(): void } {
  const controller = new AbortController();
  const onParentAbort = (): void => controller.abort();
  if (parent.signal.aborted) controller.abort();
  else parent.signal.addEventListener('abort', onParentAbort, { once: true });
  let own: StopReason | null = null;
  return {
    ...parent,
    signal: controller.signal,
    checkStop: () => parent.checkStop() ?? own,
    stopped: () => parent.stopped() ?? own,
    stopWith: (reason) => {
      own ??= reason;
      controller.abort();
    },
    errorCategory: undefined,
    errorRetryAfterMs: undefined,
    dispose: () => parent.signal.removeEventListener('abort', onParentAbort),
  };
}

/** Raise a stage's token counts and cost to the run's own total. Never lowers them: a total below the steps' sum is not believed. */
function wholeRun(stage: StageStats, total: Usage, priced: boolean): void {
  stage.inputTokens = Math.max(stage.inputTokens, total.inputTokens);
  stage.outputTokens = Math.max(stage.outputTokens, total.outputTokens);
  const cost = total.estimatedCost ?? (priced ? Number.POSITIVE_INFINITY : 0);
  stage.costUsd = Math.max(stage.costUsd, cost);
}

/** One call without tools under the stop rules. */
export async function runStage(
  ctx: BuildContext,
  o: {
    name: string;
    instructions: string;
    message: string;
    model?: string;
    /** Headers for this run's requests (the page key of a topic-page write). */
    headers?: Record<string, string>;
    /** See RunAgentOptions. */
    onReply?: () => void;
    /** What the call may write. */
    maxOutputTokens: number;
    /** See RunAgentOptions: a long call without tools, and one whose request is never read from the cache again. */
    stream?: boolean;
    cache?: boolean;
  },
): Promise<{ stop: StopReason | null; text?: string; cutShort?: true }> {
  const { llm } = ctx;
  const model = o.model ?? llm.model;
  const stage: StageStats = { name: o.name, ms: 0, steps: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };

  const already = ctx.checkStop();
  if (already) return { stop: already };

  const onStep = (step: AgentStep): void => {
    stage.steps += 1;
    stage.inputTokens += step.usage.inputTokens;
    stage.outputTokens += step.usage.outputTokens;
    stage.costUsd += step.usage.estimatedCost ?? (llm.pricing === 'known' ? Number.POSITIVE_INFINITY : 0);
    try {
      ctx.progress?.();
    } catch {
      // A window that wanted progress may be gone; the build goes on.
    }
  };

  ctx.stages.push(stage);
  let began = false;
  const t0 = Date.now();
  try {
    const done = await ctx.run({
      model,
      provider: llm.provider,
      capabilities: getLlmProvider(llm.provider).capabilities,
      apiKey: llm.apiKey,
      baseURL: llm.baseURL,
      maxRetries: ctx.maxRetries,
      instructions: o.instructions,
      messages: [{ role: 'user', content: o.message }],
      tools: {},
      maxSteps: 1,
      maxOutputTokens: o.maxOutputTokens,
      ...(o.stream ? { stream: true } : {}),
      ...(o.cache !== undefined ? { cache: o.cache } : {}),
      ...(o.headers ? { headers: o.headers } : {}),
      onReply: () => {
        began = true;
        o.onReply?.();
      },
      signal: ctx.signal,
      onStep,
    });
    // The steps are the running tally (progress, and the figure of a run that fails). The run's own total is the stage's figure when it is
    // larger: the command-line agent's step events carry only part of each message's output (docs/experiments.md), while the
    // total is complete. With the API the two are equal.
    wholeRun(stage, done.usage, llm.pricing === 'known');
    const s = ctx.stopped();
    if (s) return { stop: s };
    return { stop: null, text: done.text, ...(done.cutShort ? { cutShort: done.cutShort } : {}) };
  } catch (err) {
    const s = ctx.checkStop();
    if (s) return { stop: s };
    if (began && typeof err === 'object' && err !== null) brokenOff.add(err);
    throw err;
  } finally {
    stage.ms = Date.now() - t0;
  }
}

/** The errors of calls whose reply had begun. */
const brokenOff = new WeakSet<object>();

/** Whether the reply of the call that threw `err` had begun. */
export const replyBegan = (err: unknown): boolean => typeof err === 'object' && err !== null && brokenOff.has(err);

/**
 * A single-run stage (the map, a page written alone, the system page) that ends with a rate limit, an overload or a dropped connection is tried again after
 * a wait, until the provider has answered nothing for TEMPORARY_GIVE_UP_MS; then it ends with that reason. The wait ends at once on a stop.
 */
export async function retryTemporary<T extends string>(ctx: BuildContext, run: () => Promise<T>): Promise<T> {
  const trouble = new TemporaryTrouble(ctx.clock);
  const tries = new Map<string, number>();
  for (;;) {
    ctx.errorCategory = undefined;
    ctx.errorRetryAfterMs = undefined;
    ctx.errorReplyBegan = undefined;
    const r = await run();
    if (r !== 'error' || !mayWait(ctx.errorCategory, 'run', tries, ctx.errorReplyBegan)) return r;
    const wait = trouble.failed(ctx.errorRetryAfterMs);
    if (wait === null) return r;
    await ctx.clock.sleep(wait.waitMs, ctx.signal);
    const stopped = ctx.checkStop();
    if (stopped) return stopped as T;
  }
}

/** What an error out of a run means when it ends the stage and is no failure of the provider: a stop of the build, a cancel, or a provider with no tool support. Null for any other error. */
export function endOfRun(ctx: BuildContext, err: unknown): StopReason | null {
  const stop = ctx.checkStop();
  if (stop) return stop;
  const { category } = classifyAgentError(err, ctx.llm.provider);
  if (category === 'aborted') return 'cancelled';
  if (category === 'no-tools') return 'no-tools';
  return null;
}

/**
 * A provider failure of a run: its category (and the wait the provider asked for) go to `onError` when the run is one of several side
 * by side, else to the build context, where the retry rules read them. Logs the category and nothing else. Returns the 'error' result.
 */
export function failRun(
  ctx: BuildContext,
  err: unknown,
  label: string,
  onError?: (category: string, retryAfter?: number) => void,
): 'error' {
  const { category } = classifyAgentError(err, ctx.llm.provider);
  if (onError) onError(category, retryAfterMs(err));
  else {
    ctx.errorCategory = category;
    ctx.errorRetryAfterMs = retryAfterMs(err);
    ctx.errorReplyBegan = replyBegan(err);
  }
  console.error(`${label} failed: ${category}`);
  return 'error';
}
