import type { AccountRun } from '../account/run-log';
import type { AnswerErrorReason, LlmRequest, StreamEnd, Usage } from '../../../shared/types';
import { LLM_ADDRESS_FIRST_WORD_MS, LLM_STALL_TIMEOUT_MS } from '../../../shared/constants';
import {
  AnswerRefusedError,
  ConnectionClosedError,
  type LlmProvider,
  type ProviderCapabilities,
  type ProviderContext,
} from '../llm/provider';
import { getLlmProvider } from '../llm/registry';
import { makeUsage } from '../llm/prices';
import { classifyAgentError, EmptyAnswerError } from '../llm/errors';
import {
  ACCOUNT_SENTENCES,
  accountSentence,
  ACCOUNT_TRY_AGAIN_SENTENCE,
  ACCOUNT_UNREACHABLE_SENTENCE,
  type AccountReason,
} from '../../../shared/account-reasons';
import { knownResetsAt } from '../account/reset-day';
import { isAccountProviderId, specOf } from '../../../shared/providers';
import { NO_MEMORY_SENTENCE } from '../llm/memory-sentence';
import type { AnswerTrace } from '../../brain/answer/pipeline';
import { providerContext } from '../config/provider-context';
import { settings } from '../config/settings';

// One answer in flight at a time: starting a new one aborts the previous.
// An answer goes to one provider, the one chosen in Settings, with the model of
// the request. A failure there is the answer's error: nothing else is tried.
//
// Errors from providers are never forwarded: their text can contain request
// bodies, headers, keys or echoed prompt content. Only the app's own sentence for
// the category leaves this module for the sink, and the category and HTTP status
// for the console.

/**
 * A failure the person has to act on: `cause` names it, so a meeting says it once, and `message` is the sentence a typed question shows.
 * Main only: no window is sent the cause.
 */
export interface Problem {
  cause: string;
  message: string;
}

export interface AnswerSink {
  delta(text: string): void;
  /** Block ids the model cited for the text so far (providers with native citations). */
  citation(blockIds: string[]): void;
  /** `end` is how the stream ended: `length` means the answer was cut short, so the sink must not present it as whole. A refusal never reaches `done`; it is an `error`. */
  done(usage: Usage | null, end: StreamEnd): void;
  error(message: string, reason?: AnswerErrorReason, problem?: Problem): void;
}

/** What one finished answer cost in time, size and money. Numbers and ids only, never any text. */
export interface AnswerMetrics {
  provider: string;
  model: string;
  /** Request start to the first delta; null when the answer had no text. */
  ttftMs: number | null;
  totalMs: number;
  /** Characters in the system blocks, messages and documents: a size measure, never the text itself. */
  inputChars: number;
  usage: Usage | null;
  /** What the evidence was made of: numbers and fixed words only. Absent for an answer that has no trace. */
  trace?: AnswerTrace;
}

/** Ids can be user-typed (ollama, openai-compatible): keep them to safe characters and a short length so they cannot forge fields. */
function logId(id: string): string {
  return id.replace(/[^\w.:/@+-]/g, '_').slice(0, 64);
}

/** The trace's fields, numbers and fixed words only (the reasons are a fixed list of codes). */
function formatTrace(t: AnswerTrace): string {
  const reasons = t.reasons.map((r) => r.replace(/[^\w-]/g, '_').slice(0, 32)).join(',') || 'none';
  return (
    ` coverage=${logId(t.coverage)} reasons=${reasons} pages=${t.pages} decisions=${t.decisions}` +
    ` historyHits=${t.historyHits} noteChars=${t.noteChars} evidenceChars=${t.evidenceChars}`
  );
}

/** The one log line per answer. Built from numbers and ids only. */
export function formatMetrics(m: AnswerMetrics): string {
  const u = m.usage;
  const cost = u?.estimatedCost == null ? 'n/a' : u.estimatedCost.toFixed(4);
  return (
    `[metrics] answer provider=${logId(m.provider)} model=${logId(m.model)} ttft=${m.ttftMs ?? 'n/a'} total=${m.totalMs} in=${m.inputChars}` +
    ` cacheRead=${u ? (u.cacheReadTokens ?? 0) : 'n/a'} cacheWrite=${u ? (u.cacheWriteTokens ?? 0) : 'n/a'} cost=${cost}` +
    (m.trace ? formatTrace(m.trace) : '')
  );
}

export function defaultMetricsSink(m: AnswerMetrics): void {
  console.info(formatMetrics(m));
}

function inputSize(req: LlmRequest): number {
  let n = 0;
  for (const b of req.system) n += b.text.length;
  for (const m of req.messages) n += m.content.length;
  for (const d of req.documents ?? []) {
    n += d.title.length;
    for (const b of d.blocks) n += b.text.length;
  }
  return n;
}

export interface RunDeps {
  /** The one provider the answer goes to. */
  providerId: string;
  getProvider(id: string): LlmProvider;
  contextFor(id: string): Omit<ProviderContext, 'signal'>;
  stallMs: number;
  stallCheckMs: number;
  /** Clock for the metrics (default Date.now). The stall watchdog keeps using the real clock. */
  now?: () => number;
  /** Called once per answer that finishes. Errors and cancelled answers produce no metrics. */
  onMetrics?: (m: AnswerMetrics) => void;
  /** The account refused the call: its category, for the report of the run. */
  onRefused?: (category: string) => void;
  /** The question belongs to a meeting: a sentence that sends the person to Settings says to do it afterwards. */
  inMeeting?: boolean;
}

export function defaultDeps(): RunDeps {
  const cfg = settings().get();
  return {
    providerId: cfg.llm.provider,
    getProvider: getLlmProvider,
    contextFor: (id) => providerContext(id, cfg),
    stallMs: LLM_STALL_TIMEOUT_MS,
    stallCheckMs: 3000,
    onMetrics: defaultMetricsSink,
  };
}

/** What an answer adds to its deps when it belongs to an account run: the run goes with the request, a refusal to the run. */
export function forAccountRun(
  contextFor: RunDeps['contextFor'],
  account: AccountRun,
): Pick<RunDeps, 'contextFor' | 'onRefused'> {
  return {
    contextFor: (id) => ({ ...contextFor(id), run: account.tag }),
    onRefused: (category) => account.refused(category),
  };
}

let current: AbortController | null = null;
let cancelCount = 0;

/** How many times `cancelAnswer` has run. A caller that waits before it starts an answer compares this to see whether it was cancelled or replaced meanwhile. */
export function cancelledCount(): number {
  return cancelCount;
}

/** User cancellation (or a newer answer): ends quietly, with no error event. */
export function cancelAnswer(): void {
  cancelCount++;
  current?.abort();
  current = null;
}

export type ErrorCategory =
  | 'auth'
  | 'no credit'
  | 'spend limit'
  | 'model'
  | 'too large'
  | 'no memory'
  | 'request refused'
  | 'refused'
  | 'rate limit'
  | 'overloaded'
  | 'network'
  | 'timeout'
  | 'empty answer'
  | 'provider error';

export type ClassifiedError =
  { category: ErrorCategory; status?: number } | { category: 'account'; reason: AccountReason; status?: number };

/** Reads an error only to classify it. Nothing from its message, body or headers is returned. */
export function classifyError(err: unknown, providerId: string): ClassifiedError {
  if (err instanceof EmptyAnswerError) return { category: 'empty answer' };
  if (err instanceof ConnectionClosedError) return { category: 'network' };
  // The preparation's reading of an error, so that a question and a preparation say the same thing is wrong.
  const { category, status } = classifyAgentError(err, providerId);
  const found: ClassifiedError = category.startsWith('account:')
    ? { category: 'account', reason: category.slice('account:'.length) as AccountReason }
    : {
        category:
          category === 'declined'
            ? 'refused'
            : category === 'no-tools' || category === 'aborted' || category === 'app error' || category === 'disk full'
              ? 'provider error'
              : (category as ErrorCategory),
      };
  return status === undefined ? found : { ...found, status };
}

/**
 * What is wrong and what to do about it, for each category, of a provider the person chose. `after` is empty outside a meeting; in one
 * it says when the change can be made, since keys, models and addresses cannot be changed while a meeting runs.
 */
const SENTENCES: Record<ErrorCategory, (name: string, ownAddress: boolean, after: string) => string> = {
  auth: (name, ownAddress, after) =>
    ownAddress
      ? `${name} refused the key. Check the key and the server's address in Settings${after}.`
      : `${name} refused the key. Check it in Settings${after}, and what it may do in your account there.`,
  'no credit': (name, ownAddress, after) =>
    ownAddress
      ? `${name}: the server says no credit or quota is left for this key. Check the key and the address in Settings${after}.`
      : `${name} has no credit or billing for this key, or the day's quota is used. Check billing with them.`,
  'spend limit': (name) => `The spending limit set with ${name} is reached. Raise it there or wait for the reset.`,
  model: (name, ownAddress, after) =>
    ownAddress
      ? `${name}: the model was not found, or the address is wrong. Check both in Settings${after}.`
      : `This key may not use the chosen model at ${name}. Choose another model in Settings${after} or check your account there.`,
  'too large': (name, _, after) =>
    `The model at ${name} cannot take this much text. Choose another model or provider in Settings${after}.`,
  'request refused': (name, ownAddress, after) =>
    ownAddress
      ? `${name}: the server did not accept the request. Check the model and the address in Settings${after}.`
      : `${name} did not accept the request. Look for a notice in your account there.`,
  'no memory': (_, __, after) => `${NO_MEMORY_SENTENCE}${after}.`,
  refused: (name) => `${name} declined to answer this question. Ask it in other words.`,
  'rate limit': (name) => `${name} is limiting requests. Wait a moment, then ask again.`,
  overloaded: (name) => `${name} is busy. Ask again in a moment.`,
  network: (name, ownAddress, after) =>
    ownAddress
      ? `${name}: the server could not be reached. Check that it is running and the address in Settings${after}, then ask again.`
      : `${name} could not be reached. Check your connection, then ask again.`,
  timeout: (name) => `${name} took too long to answer. Ask again.`,
  'empty answer': (name, _, after) =>
    `${name}: the model returned no text, likely because its output went to reasoning. Choose a non-reasoning model in Settings${after}.`,
  'provider error': (name) => `${name} returned an error. Ask again.`,
};

function sentence(providerId: string, category: ErrorCategory, inMeeting: boolean): string {
  const spec = specOf(providerId);
  const after = inMeeting ? ' after the meeting ends' : '';
  return SENTENCES[category](spec?.displayName ?? providerId, spec?.kind === 'address', after);
}

function describeError(providerId: string, classified: ClassifiedError, inMeeting: boolean): string {
  if (classified.category === 'account') return accountSentence(classified.reason, knownResetsAt());
  const { category } = classified;
  // The account has no provider name, model or status the person can act on: a connection that failed says so, a limit says that,
  // and anything else says only to try again, all in the account's own words.
  if (isAccountProviderId(providerId)) {
    if (category === 'network') return ACCOUNT_UNREACHABLE_SENTENCE;
    // Asking again cannot help with this one.
    if (category === 'too large') return 'This project holds more text than Howdunnit can take in one request.';
    return category === 'rate limit' ? ACCOUNT_SENTENCES.rate_limited : ACCOUNT_TRY_AGAIN_SENTENCE;
  }
  return sentence(providerId, category, inMeeting);
}

const PERSON_MUST_ACT: ReadonlySet<ErrorCategory> = new Set([
  'auth',
  'no credit',
  'spend limit',
  'model',
  'too large',
  'no memory',
]);
/** The account's reasons that pass by themselves or leave the person nothing to do. */
const NOTHING_TO_DO: ReadonlySet<AccountReason> = new Set([
  'rate_limited',
  'account_pending',
  'model_not_allowed',
  'request_not_allowed',
]);

/**
 * The problem an error is, or null when it passes by itself (busy, a limit, a time-out, the network on the way to a hosted provider) or
 * there is nothing for the person to do. A server at the person's own address that cannot be reached is theirs to start.
 */
export function problemOf(classified: ClassifiedError, providerId: string, inMeeting = false): Problem | null {
  let cause: string;
  if (classified.category === 'account') {
    if (NOTHING_TO_DO.has(classified.reason)) return null;
    cause = `account:${classified.reason}`;
  } else {
    const { category } = classified;
    const mustAct = isAccountProviderId(providerId)
      ? category === 'too large' // its other categories only ever say to try again
      : PERSON_MUST_ACT.has(category) || (category === 'network' && specOf(providerId)?.kind === 'address');
    if (!mustAct) return null;
    cause = category;
  }
  return { cause, message: describeError(providerId, classified, inMeeting) };
}

/** Builds the request from what the provider can do: native citations or labelled ones. */
export type RequestFor = (capabilities: ProviderCapabilities) => LlmRequest;

export async function runAnswer(
  sink: AnswerSink,
  request: LlmRequest | RequestFor,
  deps: RunDeps = defaultDeps(),
  /** Ends this answer, and only this answer, when it aborts: for a caller that must be able to cancel its own run without touching whichever answer is current. */
  signal?: AbortSignal,
): Promise<void> {
  cancelAnswer();
  const controller = new AbortController(); // aborted by cancellation or by the caller's own signal
  current = controller;
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  const id = deps.providerId;
  // The watchdog aborts this call only, so a stall is told apart from a cancellation, which aborts `controller` and stays quiet.
  const call = new AbortController();
  const onCancel = (): void => call.abort();
  controller.signal.addEventListener('abort', onCancel);
  let stalled = false;
  let usage: Usage | null = null;
  // A stream that gives no end is not known to be whole: only an end event of `complete` makes the answer one.
  let end: StreamEnd = 'length';
  let lastEventAt = Date.now();
  const now = deps.now ?? Date.now;
  const startedAt = now();
  let firstDeltaAt: number | null = null;
  let answered: { provider: string; model: string; inputChars: number } | undefined;
  const firstWordMs = specOf(id)?.kind === 'address' ? LLM_ADDRESS_FIRST_WORD_MS : deps.stallMs;
  const watchdog = setInterval(() => {
    if (Date.now() - lastEventAt > (firstDeltaAt === null ? firstWordMs : deps.stallMs)) {
      stalled = true;
      call.abort();
    }
  }, deps.stallCheckMs);

  try {
    if (controller.signal.aborted) return;
    const provider = deps.getProvider(id);
    const req = typeof request === 'function' ? request(provider.capabilities) : request;
    const ctx = { ...deps.contextFor(id), signal: call.signal };
    answered = { provider: id, model: req.model, inputChars: inputSize(req) };

    for await (const event of provider.stream(req, ctx)) {
      if (controller.signal.aborted) return; // cancelled or replaced: nothing more reaches the sink
      lastEventAt = Date.now();
      if (event.type === 'delta') {
        if (event.text !== '') firstDeltaAt ??= now();
        sink.delta(event.text);
      } else if (event.type === 'citation') {
        sink.citation(event.blockIds);
      } else if (event.type === 'usage') {
        usage = makeUsage(id, req.model, event, { cacheTtl: req.cacheTtl });
      } else if (event.type === 'done') {
        end = event.end;
      }
    }
    if (controller.signal.aborted) return; // cancelled while finishing: quiet
    // The watchdog aborted and the provider ended quietly: still a stall, not a finished answer.
    if (stalled) throw new Error('stalled');
    // The provider declined or filtered the answer: what streamed before it is not an answer, and the window is told so as an error.
    if (end === 'refused') throw new AnswerRefusedError('The provider declined to answer');
    // The sink is told below, outside this try: a sink that throws is not a provider failure.
  } catch (err) {
    if (controller.signal.aborted) return; // user cancellation or a newer answer: quiet
    // A stall is the watchdog's own abort, so it is a timeout whatever the call then threw.
    const classified: ClassifiedError = stalled ? { category: 'timeout' } : classifyError(err, id);
    const inMeeting = deps.inMeeting === true;
    if (classified.category === 'account') deps.onRefused?.(`account:${classified.reason}`);
    const message = describeError(id, classified, inMeeting);
    // Category and status only, never the provider's own text.
    const status = classified.status === undefined ? '' : ` (HTTP ${classified.status})`;
    console.error(`[llm] ${logId(id)}: ${classified.category}${status}`);
    const reason = classified.category === 'refused' ? 'refused' : undefined;
    const problem = problemOf(classified, id, inMeeting);
    if (problem) sink.error(message, reason, problem);
    else sink.error(message, reason);
    return;
  } finally {
    clearInterval(watchdog);
    controller.signal.removeEventListener('abort', onCancel);
    if (current === controller && controller.signal.aborted) current = null;
  }
  sink.done(usage, end);
  if (answered) {
    try {
      deps.onMetrics?.({
        ...answered,
        ttftMs: firstDeltaAt === null ? null : firstDeltaAt - startedAt,
        totalMs: now() - startedAt,
        usage,
      });
    } catch {
      // A broken metrics sink must never turn a finished answer into an error.
    }
  }
}
