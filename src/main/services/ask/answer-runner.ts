import type { AnswerErrorReason, LlmRequest, StreamEnd, Usage } from '../../../shared/types';
import { LLM_STALL_TIMEOUT_MS } from '../../../shared/constants';
import {
  AnswerRefusedError,
  ConnectionClosedError,
  type LlmProvider,
  type ProviderCapabilities,
  type ProviderContext,
} from '../llm/provider';
import { getLlmProvider } from '../llm/registry';
import { makeUsage } from '../llm/prices';
import { accountReasonInChain, EmptyAnswerError, isNetworkFailure, noCredit } from '../llm/errors';
import {
  ACCOUNT_SENTENCES,
  ACCOUNT_TRY_AGAIN_SENTENCE,
  ACCOUNT_UNREACHABLE_SENTENCE,
  type AccountReason,
} from '../../../shared/account-reasons';
import { isAccountProviderId } from '../../../shared/providers';
import type { AnswerTrace } from '../../brain/answer/pipeline';
import { providerContext } from '../config/provider-context';
import { settings } from '../config/settings';

// One answer in flight at a time: starting a new one aborts the previous.
// An answer goes to one provider, the one chosen in Settings, with the model of
// the request. A failure there is the answer's error: nothing else is tried.
//
// Errors from providers are never forwarded: their text can contain request
// bodies, headers, keys or echoed prompt content. Only a short category and the
// HTTP status leave this module (to the sink and to the console).

export interface AnswerSink {
  delta(text: string): void;
  /** Block ids the model cited for the text so far (providers with native citations). */
  citation(blockIds: string[]): void;
  /** `end` is how the stream ended: `length` means the answer was cut short, so the sink must not present it as whole. A refusal never reaches `done`; it is an `error`. */
  done(usage: Usage | null, end: StreamEnd): void;
  error(message: string, reason?: AnswerErrorReason): void;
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
  'auth' | 'no credit' | 'rate limit' | 'network' | 'timeout' | 'empty answer' | 'refused' | 'provider error';

export type ClassifiedError =
  { category: ErrorCategory; status?: number } | { category: 'account'; reason: AccountReason; status?: number };

/** Reads an error only to classify it. Nothing from its message, body or headers is returned. */
export function classifyError(err: unknown, providerId: string): ClassifiedError {
  if (typeof err !== 'object' || err === null) return { category: 'provider error' };
  const e = err as { status?: unknown; code?: unknown; name?: unknown; message?: unknown };
  const status = typeof e.status === 'number' && e.status >= 100 && e.status <= 599 ? e.status : undefined;
  const withStatus = (category: ErrorCategory) => (status === undefined ? { category } : { category, status });
  // Before the 401/403 check: a refusal by the account server must not send the user to check a key they do not have.
  const reason = accountReasonInChain(err, providerId);
  if (reason) return status === undefined ? { category: 'account', reason } : { category: 'account', reason, status };
  if (err instanceof EmptyAnswerError) return { category: 'empty answer' };
  if (err instanceof AnswerRefusedError) return { category: 'refused' };
  if (err instanceof ConnectionClosedError) return { category: 'network' };
  // The account has no key to check and no credit of its own: its sign-in is refused, or the server failed.
  const account = isAccountProviderId(providerId);
  if (status === 401 || status === 403) {
    return account
      ? { category: 'account', reason: 'not_signed_in', ...(status === undefined ? {} : { status }) }
      : withStatus('auth');
  }
  if (!account && noCredit(err)) return withStatus('no credit');
  if (status === 429) return withStatus('rate limit');
  if (status === 408 || status === 504 || e.name === 'TimeoutError') return withStatus('timeout');
  if (isNetworkFailure(err)) return withStatus('network');
  return withStatus('provider error');
}

/** What the window shows when the provider declined to answer. The runner decides by the error's class, never by this text. */
export const REFUSED_SENTENCE = 'the provider declined to answer this question.';

function describeError(providerId: string, err: unknown): string {
  const classified = classifyError(err, providerId);
  if (classified.category === 'account') return ACCOUNT_SENTENCES[classified.reason];
  const { category, status } = classified;
  // The account has no provider name, model or status the person can act on: a connection that failed says so, a limit says that,
  // and anything else says only to try again, all in the account's own words.
  if (isAccountProviderId(providerId)) {
    if (category === 'network') return ACCOUNT_UNREACHABLE_SENTENCE;
    return category === 'rate limit' ? ACCOUNT_SENTENCES.rate_limited : ACCOUNT_TRY_AGAIN_SENTENCE;
  }
  if (category === 'empty answer') {
    return `${providerId}: the model returned no text, likely because its output went to reasoning. Pick a non-reasoning model or a longer answer length.`;
  }
  if (category === 'refused') return `${providerId}: ${REFUSED_SENTENCE}`;
  return `${providerId}: ${category}${status === undefined ? '' : ` (HTTP ${status})`}`;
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
  const watchdog = setInterval(() => {
    if (Date.now() - lastEventAt > deps.stallMs) {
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
    const message = stalled
      ? isAccountProviderId(id)
        ? ACCOUNT_TRY_AGAIN_SENTENCE
        : `${id}: timeout (no data)`
      : describeError(id, err);
    console.error('[llm]', message); // category and status only, never the provider's own text
    sink.error(message, classifyError(err, id).category === 'refused' ? 'refused' : undefined);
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
