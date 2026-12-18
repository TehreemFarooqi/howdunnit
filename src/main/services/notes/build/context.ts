import { redactTexts } from '../../../brain/index/redact';
import { MAX_TRACE_RUNS } from '../../../brain/understand/page-notes';
import type { Usage } from '../../../../shared/types';
import { runAgent, type AgentStep, type AgentTools } from '../../llm/ai-sdk';
import { classifyAgentError, retryAfterMs } from '../../llm/errors';
import { getLlmProvider } from '../../llm/registry';
import { providerFingerprint } from '../../project/consent-text';
import { Limiter } from '../../limiter';
import { isAccountProviderId } from '../../../../shared/providers';
import { PageKeys } from './page-key';
import { mayWait, realClock, TemporaryTrouble } from '../../temporary';
import { TOOL_STOPPED } from './messages';
import type { BuildContext, ContextInit, NotesLlm, RunDeps, StageStats, StopReason } from './types';

// The shared path every build stage runs through: one agent run under the stop rules. Before every
// step it checks that consent, provider, model, address, key and indexing are unchanged. A stopped build executes no tool. Nothing limits what a build spends.

/** The most a single model call may write. */
export const MAX_STEP_OUTPUT_TOKENS = 8000;

/** Whether the system page is final: written after the last page change. The key is `overview-final`, the name the system page had when it was called the overview; the stored key is not renamed. */
export const SYSTEM_FINAL_KEY = 'overview-final';

/**
 * Steps of a tracing run. Tracing a function takes about three steps (who it calls, its lines, a note), so 60 steps follow roughly twenty
 * functions, which is more than the outline of an ordinary functionality shows; the 30 steps of a single reading run were spent by
 * writers on two or three reads, which is the summary this replaces. A larger functionality is split between runs (SPLIT_CODE_CHARS),
 * each with its own budget, instead of being given more steps.
 */
export const TRACE_STEPS = 60;
/** Steps of the writing run: a few reads of a detail a note leaves open, then the hand-in. */
export const WRITE_STEPS = 8;
/** Steps of the single run that reads the material and hands the page in, used when tracing took no note. */
export const PAGE_STEPS = 30;
/** Steps of the run that hands in the settings page or the system page when no run came before it. */
export const TEXT_PAGE_STEPS = 30;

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
    ...(deps.pageModel !== undefined ? { pageModel: deps.pageModel } : {}),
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
    pageLosses: { codeBlocks: 0, unresolvedSources: 0, systemUnresolved: 0 },
    mapDropped: [],
    pageRuns: new Limiter(init.pageConcurrency ?? MAX_TRACE_RUNS),
    pageKeys: new PageKeys(isAccountProviderId(start.llm.provider)),
    dispose: () => deps.signal?.removeEventListener('abort', onOuterAbort),
  };
  return ctx;
}

/** Raise a stage's token counts and cost to the run's own total. Never lowers them: a total below the steps' sum is not believed. */
function wholeRun(stage: StageStats, total: Usage, priced: boolean): void {
  stage.inputTokens = Math.max(stage.inputTokens, total.inputTokens);
  stage.outputTokens = Math.max(stage.outputTokens, total.outputTokens);
  const cost = total.estimatedCost ?? (priced ? Number.POSITIVE_INFINITY : 0);
  stage.costUsd = Math.max(stage.costUsd, cost);
}

/** One agent run under the stop rules. Tools are wrapped so a stopped build executes nothing. */
export async function runStage(
  ctx: BuildContext,
  o: {
    name: string;
    instructions: string;
    message: string;
    tools: AgentTools;
    maxSteps: number;
    model?: string;
    /** Headers for this run's requests (the page key of a topic-page write). */
    headers?: Record<string, string>;
  },
): Promise<{ stop: StopReason | null }> {
  const { llm } = ctx;
  const model = o.model ?? llm.model;
  const stage: StageStats = { name: o.name, ms: 0, steps: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };

  const already = ctx.checkStop();
  if (already) return { stop: already };

  const tools: AgentTools = {};
  for (const [name, t] of Object.entries(o.tools)) {
    tools[name] = {
      description: t.description,
      inputSchema: t.inputSchema,
      ...(t.strict ? { strict: true } : {}),
      execute: async (i, c) => {
        if (ctx.checkStop()) return TOOL_STOPPED;
        return t.execute(i, c);
      },
    };
  }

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
    // Between steps: a change of consent, destination, key or indexing aborts the run before the next call.
    if (step.toolCalls.length > 0) ctx.checkStop();
  };

  ctx.stages.push(stage);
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
      tools,
      maxSteps: o.maxSteps,
      maxOutputTokens: MAX_STEP_OUTPUT_TOKENS,
      ...(o.headers ? { headers: o.headers } : {}),
      signal: ctx.signal,
      onStep,
    });
    // The steps are the running tally (progress, and the figure of a run that fails). The run's own total is the stage's figure when it is
    // larger: the command-line agent's step events carry only part of each message's output (docs/experiments.md), while the
    // total is complete. With the API the two are equal.
    wholeRun(stage, done.usage, llm.pricing === 'known');
    const s = ctx.stopped();
    if (s) return { stop: s };
    return { stop: null };
  } catch (err) {
    const s = ctx.checkStop();
    if (s) return { stop: s };
    throw err;
  } finally {
    stage.ms = Date.now() - t0;
  }
}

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
    const r = await run();
    if (r !== 'error' || !mayWait(ctx.errorCategory, 'run', tries)) return r;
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
  }
  console.error(`${label} failed: ${category}`);
  return 'error';
}
