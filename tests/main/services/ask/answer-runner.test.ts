/* eslint-disable require-yield -- stub providers that only throw or wait are still async generators */
import { APIError } from '@anthropic-ai/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LlmEvent, LlmRequest, Usage } from '../../../../src/shared/types';
import { STREAM_ENDED_EARLY } from '../../../../src/main/services/llm/provider';
import { ConnectionClosedError, type LlmProvider } from '../../../../src/main/services/llm/provider';

vi.mock('electron', () => ({ app: { getPath: () => '' }, safeStorage: {}, BrowserWindow: class {} }));

import {
  cancelAnswer,
  classifyError,
  defaultDeps,
  defaultMetricsSink,
  formatMetrics,
  runAnswer,
  type AnswerMetrics,
  type AnswerSink,
  type RunDeps,
} from '../../../../src/main/services/ask/answer-runner';
import { ACCOUNT_SENTENCES } from '../../../../src/shared/account-reasons';
import { EmptyAnswerError } from '../../../../src/main/services/llm/errors';

const request: LlmRequest = {
  system: [{ text: 'rules' }],
  messages: [{ role: 'user', content: 'how does it deploy?' }],
  model: 'claude-sonnet-5-5',
  maxTokens: 100,
};

function provider(id: string, stream: LlmProvider['stream']): LlmProvider {
  return {
    id,
    displayName: id,
    needsApiKey: false,
    capabilities: {
      nativeCitations: false,
      promptCaching: false,
      streaming: true,
      toolUse: true,
      strictTools: false,
      cachedAgentSteps: false,
      storeOptOut: false,
    },
    listModels: async () => [],
    verify: async () => ({ ok: true }),
    stream,
  } as LlmProvider;
}

function sinkSpy() {
  const events: string[] = [];
  const usages: (Usage | null)[] = [];
  const sink: AnswerSink = {
    delta: (t) => events.push(`delta:${t}`),
    done: (u, end) => {
      events.push(end === 'complete' ? 'done' : `done:${end}`);
      usages.push(u);
    },
    citation: (ids) => events.push(`citation:${ids.join(',')}`),
    error: (m, reason) => events.push(reason ? `error:${reason}:${m}` : `error:${m}`),
  };
  return { sink, events, usages };
}

/** The one provider an answer goes to. Asking for any other id is a test failure. */
function deps(p: LlmProvider, over: Partial<RunDeps> = {}): RunDeps {
  return {
    providerId: p.id,
    getProvider: (id) => {
      if (id !== p.id) throw new Error(`asked for a second provider: ${id}`);
      return p;
    },
    contextFor: () => ({ apiKey: null }),
    stallMs: 15_000,
    stallCheckMs: 3000,
    ...over,
  };
}

afterEach(() => {
  cancelAnswer();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('runAnswer', () => {
  it('streams deltas, then done with an estimated cost', async () => {
    const p = provider('a', async function* () {
      yield { type: 'delta', text: 'Hel' } satisfies LlmEvent;
      yield { type: 'delta', text: 'lo' } satisfies LlmEvent;
      yield { type: 'usage', inputTokens: 1000, outputTokens: 100 } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const { sink, events, usages } = sinkSpy();
    await runAnswer(sink, request, deps(p));
    expect(events).toEqual(['delta:Hel', 'delta:lo', 'done']);
    // claude-sonnet-5-5: (1000 * $2 + 100 * $10) / 1e6
    expect(usages[0]?.estimatedCost).toBeCloseTo(0.003, 6);
  });

  it('gives no cost to an answer from a custom endpoint, even under a hosted model name', async () => {
    const p = provider('openai-compatible', async function* () {
      yield { type: 'usage', inputTokens: 1000, outputTokens: 100 } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const { sink, usages } = sinkSpy();
    await runAnswer(sink, request, deps(p));
    expect(usages[0]).toMatchObject({ inputTokens: 1000, outputTokens: 100, estimatedCost: null });
  });

  it('estimates the cost of a request with a one-hour cache at the one-hour write rate', async () => {
    const p = provider('a', async function* () {
      yield {
        type: 'usage',
        inputTokens: 10_000,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 10_000,
      } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const long = sinkSpy();
    await runAnswer(long.sink, { ...request, cacheTtl: '1h' }, deps(p));
    // claude-sonnet-5-5: 10,000 cache-write tokens at 2x the $2 input price
    expect(long.usages[0]?.estimatedCost).toBeCloseTo(0.04, 6);
    const short = sinkSpy();
    await runAnswer(short.sink, request, deps(p));
    expect(short.usages[0]?.estimatedCost).toBeCloseTo(0.025, 6);
  });

  it('ends its own answer, quietly, when the signal it was given aborts', async () => {
    let seen!: AbortSignal;
    const p = provider('a', (_req, ctx) => {
      seen = ctx.signal;
      return (async function* () {
        await new Promise<void>((resolve) => ctx.signal.addEventListener('abort', () => resolve(), { once: true }));
      })();
    });
    const own = new AbortController();
    const { sink, events } = sinkSpy();
    const ran = runAnswer(sink, request, deps(p), own.signal);
    await new Promise((r) => setTimeout(r, 0));
    own.abort();
    await ran;
    expect(seen.aborted).toBe(true);
    expect(events).toEqual([]);
  });

  it('forwards citation events to the sink', async () => {
    const p = provider('a', async function* () {
      yield { type: 'delta', text: 'Hi' } satisfies LlmEvent;
      yield { type: 'citation', blockIds: ['S1', 'S2'] } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const { sink, events } = sinkSpy();
    await runAnswer(sink, request, deps(p));
    expect(events).toEqual(['delta:Hi', 'citation:S1,S2', 'done']);
  });
  it('delivers nothing from an answer that was cancelled, even if the provider keeps producing', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const p = provider('a', async function* () {
      yield { type: 'delta', text: 'one' } satisfies LlmEvent;
      await gate;
      yield { type: 'delta', text: 'two' } satisfies LlmEvent;
      yield { type: 'citation', blockIds: ['S1'] } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const { sink, events } = sinkSpy();
    const run = runAnswer(sink, request, deps(p));
    await vi.waitFor(() => expect(events).toEqual(['delta:one']));
    cancelAnswer();
    release();
    await run;
    expect(events).toEqual(['delta:one']);
  });
  it('the primary provider uses the model of the request', async () => {
    const seen: string[] = [];
    const p = provider('a', async function* (req) {
      seen.push(req.model);
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    await runAnswer(sinkSpy().sink, request, deps(p));
    expect(seen).toEqual(['claude-sonnet-5-5']);
  });
  it('calls one provider, the configured one, with the model of the request', async () => {
    const { settings } = await import('../../../../src/main/services/config/settings');
    expect(defaultDeps().providerId).toBe(settings().get().llm.provider);
    expect(Object.keys(defaultDeps())).not.toContain('chain');
  });

  it('an error before any text is what the answer reports: one call, nothing tried after it', async () => {
    const calls: string[] = [];
    const bad = provider('bad', async function* (req) {
      calls.push(req.model);
      throw Object.assign(new Error('boom'), { status: 429 });
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { sink, events } = sinkSpy();
    await runAnswer(sink, request, deps(bad));
    expect(calls).toEqual(['claude-sonnet-5-5']);
    expect(events).toEqual([expect.stringMatching(/^error:bad is limiting requests/)]);
  });

  it("the account's rate limit ends an answer at once, with its reason: no wait and one call, however long the retry-after", async () => {
    // Meeting answers and typed questions both go through runAnswer; only the notes build waits for a rate limit.
    const calls: string[] = [];
    const limited = provider('howdunnit', async function* (req) {
      calls.push(req.model);
      throw APIError.generate(
        403,
        { type: 'error', error: { type: 'rate_limited', message: 'm' } },
        'm',
        new Headers({ 'retry-after': '60' }),
      );
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { sink, events } = sinkSpy();
    const t0 = Date.now();
    await runAnswer(sink, request, deps(limited));
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(calls).toHaveLength(1);
    expect(events).toEqual([`error:${ACCOUNT_SENTENCES.rate_limited}`]);
  });

  it('builds the request from what the provider can do', async () => {
    const caps = {
      nativeCitations: true,
      promptCaching: false,
      streaming: true,
      toolUse: true,
      strictTools: false,
      cachedAgentSteps: false,
      storeOptOut: false,
    };
    const p = {
      ...provider('p', async function* (req: LlmRequest) {
        yield { type: 'delta', text: req.system[0].text } as LlmEvent;
        yield { type: 'done', end: 'complete' } as LlmEvent;
      }),
      capabilities: caps,
    };
    const { sink, events } = sinkSpy();
    await runAnswer(
      sink,
      (c) => ({ ...request, system: [{ text: c.nativeCitations ? 'native' : 'labelled' }] }),
      deps(p),
    );
    expect(events).toEqual(['delta:native', 'done']);
  });

  it('reports the failure when the only provider fails', async () => {
    const bad = provider('bad', async function* () {
      throw new Error('nope');
    });
    const { sink, events } = sinkSpy();
    await runAnswer(sink, request, deps(bad));
    expect(events).toEqual([expect.stringMatching(/^error:bad returned an error/)]);
  });
});

describe('errors are sanitised', () => {
  const KEY = ['sk', 'ant', 'api03', 'SECRETKEY0123456789'].join('-'); // pieces: no key-shaped literal in source; fake, gitleaks:allow
  const PROMPT = 'confidential prompt text about the payroll migration';

  it('never lets a key or prompt text from a provider error reach the sink or the console', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const leaky = provider('leaky', async function* () {
      throw Object.assign(new Error(`401 invalid x-api-key ${KEY}; request body: ${PROMPT}`), {
        status: 401,
        headers: { 'x-api-key': KEY },
        error: { message: PROMPT },
        cause: new Error(PROMPT),
        request: { body: PROMPT },
      });
    });
    const { sink, events } = sinkSpy();
    await runAnswer(sink, request, deps(leaky));
    const everything = JSON.stringify([events, spy.mock.calls.map((c) => c.map(String))]);
    expect(everything).not.toContain('SECRETKEY');
    expect(everything).not.toContain('payroll');
    expect(events).toEqual([expect.stringMatching(/^error:leaky refused the key\./)]);
  });

  it('maps errors to a short category plus the HTTP status where known', () => {
    const e = (message: string, extra: object = {}) => Object.assign(new Error(message), extra);
    // A full disk is no category of an answer: it is told as any other failure.
    expect(classifyError(e('x', { code: 'ENOSPC' }), 'anthropic')).toEqual({ category: 'provider error' });
    expect(classifyError(e('x', { status: 401 }), 'anthropic')).toEqual({ category: 'auth', status: 401 });
    expect(classifyError(e('x', { status: 403 }), 'anthropic')).toEqual({ category: 'auth', status: 403 });
    expect(classifyError(e('x', { status: 429 }), 'anthropic')).toEqual({ category: 'rate limit', status: 429 });
    expect(classifyError(e('x', { status: 504 }), 'anthropic')).toEqual({ category: 'timeout', status: 504 });
    expect(classifyError(e('x', { status: 500 }), 'anthropic')).toEqual({ category: 'overloaded', status: 500 });
    expect(classifyError(e('fetch failed'), 'anthropic')).toEqual({ category: 'network' });
    expect(classifyError(e('x', { code: 'ECONNREFUSED' }), 'anthropic')).toEqual({ category: 'network' });
    expect(classifyError(Object.assign(new Error('x'), { name: 'TimeoutError' }), 'anthropic')).toEqual({
      category: 'timeout',
    });
    expect(classifyError(new ConnectionClosedError(STREAM_ENDED_EARLY), 'anthropic')).toEqual({ category: 'network' });
    // A connection that fails at the socket arrives wrapped (the SDK's error, the fetch TypeError), the code on the innermost cause.
    for (const code of ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET']) {
      const wrapped = e('Cannot connect to API', { cause: e('terminated', { cause: e('x', { code }) }) });
      expect(classifyError(wrapped, 'howdunnit')).toEqual({ category: 'network' });
    }
    expect(classifyError(e('Cannot connect to API: other side closed'), 'howdunnit')).toEqual({ category: 'network' });
    expect(classifyError(e('wrapped', { cause: new TypeError('fetch failed') }), 'howdunnit')).toEqual({
      category: 'network',
    });
    expect(
      classifyError(new TypeError('terminated', { cause: e('x', { code: 'UND_ERR_SOCKET' }) }), 'howdunnit'),
    ).toEqual({ category: 'network' });
    expect(classifyError(e('x', { code: 'EPIPE', cause: e('x', { code: 'ECONNRESET' }) }), 'howdunnit')).toEqual({
      category: 'network',
    });
    expect(classifyError('a string', 'anthropic')).toEqual({ category: 'provider error' });
    expect(classifyError(null, 'anthropic')).toEqual({ category: 'provider error' });
  });
});

describe('a sink that throws on done', () => {
  it('is not a provider error: no error event and no second call', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const streamed = vi.fn();
    const good = provider('good', async function* () {
      streamed();
      yield { type: 'delta', text: 'hi' } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const { sink, events } = sinkSpy();
    sink.done = () => {
      throw new Error('window gone');
    };
    await expect(runAnswer(sink, request, deps(good))).rejects.toThrow('window gone');
    expect(events).toEqual(['delta:hi']);
    expect(streamed).toHaveBeenCalledTimes(1);
    expect(logged).not.toHaveBeenCalled();
  });
});

describe('cancellation and timeout are different', () => {
  it('a new answer aborts the previous one quietly', async () => {
    const slow = provider('slow', async function* (_req, ctx) {
      await new Promise<void>((resolve) => ctx.signal.addEventListener('abort', () => resolve()));
      throw new Error('aborted');
    });
    const quick = provider('quick', async function* () {
      yield { type: 'delta', text: 'second' } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const first = sinkSpy();
    const firstRun = runAnswer(first.sink, request, deps(slow));
    const second = sinkSpy();
    await runAnswer(second.sink, request, deps(quick));
    await firstRun;
    expect(first.events).toEqual([]);
    expect(second.events).toEqual(['delta:second', 'done']);
  });

  it('a new answer silences the previous one even when its provider ignores the abort and keeps yielding', async () => {
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => (releaseFirst = r));
    const stubborn = provider('stubborn', async function* () {
      yield { type: 'delta', text: 'a1' } satisfies LlmEvent;
      await gate; // never looks at ctx.signal
      yield { type: 'delta', text: 'a2' } satisfies LlmEvent;
      yield { type: 'citation', blockIds: ['S1'] } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const quick = provider('quick', async function* () {
      yield { type: 'delta', text: 'b1' } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const first = sinkSpy();
    const firstRun = runAnswer(first.sink, request, deps(stubborn));
    await new Promise((r) => setTimeout(r, 10));
    expect(first.events).toEqual(['delta:a1']);
    const second = sinkSpy();
    await runAnswer(second.sink, request, deps(quick));
    releaseFirst();
    await firstRun;
    expect(first.events).toEqual(['delta:a1']); // nothing after the second answer started
    expect(second.events).toEqual(['delta:b1', 'done']);
  });

  it('cancelAnswer() mid-stream ends quietly: no error, no done', async () => {
    const waiting = provider('waiting', async function* (_req, ctx) {
      yield { type: 'delta', text: 'partial' } satisfies LlmEvent;
      await new Promise<never>((_resolve, reject) =>
        ctx.signal.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    });
    const { sink, events } = sinkSpy();
    const run = runAnswer(sink, request, deps(waiting));
    await new Promise((r) => setTimeout(r, 10));
    cancelAnswer();
    await run;
    expect(events).toEqual(['delta:partial']);
  });

  it('a provider that fails after its text started ends in an error and never in done, so the meeting counts nothing', async () => {
    const breaking = provider('breaking', async function* () {
      yield { type: 'delta', text: 'partial' } satisfies LlmEvent;
      throw new Error('connection reset');
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { sink, events } = sinkSpy();
    await runAnswer(sink, request, deps(breaking));
    expect(events).toEqual(['delta:partial', expect.stringMatching(/^error:breaking returned an error/)]);
  });

  it('a newer question replaces a running answer and the replaced one never reaches done, so the meeting counts nothing for it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = provider('slow', async function* () {
      yield { type: 'delta', text: 'old' } satisfies LlmEvent;
      await gate;
      yield { type: 'delta', text: 'late' } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const quick = provider('quick', async function* () {
      yield { type: 'delta', text: 'new' } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const first = sinkSpy();
    const second = sinkSpy();
    const firstRun = runAnswer(first.sink, request, deps(slow));
    await new Promise((r) => setTimeout(r, 10));
    await runAnswer(second.sink, request, deps(quick));
    release();
    await firstRun;
    expect(first.events).toEqual(['delta:old']);
    expect(second.events).toEqual(['delta:new', 'done']);
  });

  it('a stall before the first token is a visible timeout error', async () => {
    vi.useFakeTimers();
    const silent = provider('silent', async function* (_req, ctx) {
      await new Promise<never>((_resolve, reject) =>
        ctx.signal.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    });
    const { sink, events } = sinkSpy();
    const run = runAnswer(sink, request, deps(silent, { stallMs: 100, stallCheckMs: 20 }));
    await vi.advanceTimersByTimeAsync(400);
    await run;
    expect(events).toEqual([expect.stringMatching(/^error:silent took too long/)]);
  });
  it('a stall mid-answer is a visible timeout error', async () => {
    vi.useFakeTimers();
    const silent = provider('silent', async function* (_req, ctx) {
      yield { type: 'delta', text: 'start' } satisfies LlmEvent;
      await new Promise<never>((_resolve, reject) =>
        ctx.signal.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    });
    const { sink, events } = sinkSpy();
    const run = runAnswer(sink, request, deps(silent, { stallMs: 100, stallCheckMs: 20 }));
    await vi.advanceTimersByTimeAsync(400);
    await run;
    expect(events).toEqual(['delta:start', expect.stringMatching(/^error:silent took too long/)]);
  });

  it('a stall is a timeout even when the provider ends quietly on abort (before the first token)', async () => {
    vi.useFakeTimers();
    const quiet = provider('quiet', async function* (_req, ctx) {
      await new Promise<void>((resolve) => ctx.signal.addEventListener('abort', () => resolve()));
    });
    const { sink, events } = sinkSpy();
    const run = runAnswer(sink, request, deps(quiet, { stallMs: 100, stallCheckMs: 20 }));
    await vi.advanceTimersByTimeAsync(400);
    await run;
    expect(events).toEqual([expect.stringMatching(/^error:quiet took too long/)]);
  });
  it('a stall is a visible timeout even when the provider ends quietly on abort (after the first token)', async () => {
    vi.useFakeTimers();
    const quiet = provider('quiet', async function* (_req, ctx) {
      yield { type: 'delta', text: 'start' } satisfies LlmEvent;
      await new Promise<void>((resolve) => ctx.signal.addEventListener('abort', () => resolve()));
    });
    const { sink, events } = sinkSpy();
    const run = runAnswer(sink, request, deps(quiet, { stallMs: 100, stallCheckMs: 20 }));
    await vi.advanceTimersByTimeAsync(400);
    await run;
    expect(events).toEqual(['delta:start', expect.stringMatching(/^error:quiet took too long/)]);
  });
});

describe('answer metrics', () => {
  /** A clock the test moves by hand; the stream steps it between events. */
  function clock() {
    let t = 1000;
    return { now: () => t, advance: (ms: number) => void (t += ms) };
  }

  it('a throwing metrics sink never rejects a finished answer', async () => {
    const p = provider('a', async function* () {
      yield { type: 'delta', text: 'Hi' } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const { sink, events } = sinkSpy();
    await expect(
      runAnswer(
        sink,
        request,
        deps(p, {
          onMetrics: () => {
            throw new Error('sink broke');
          },
        }),
      ),
    ).resolves.toBeUndefined();
    expect(events).toContain('done');
  });

  it('measures first token and total from the start of the request, and the input size in characters', async () => {
    const c = clock();
    const p = provider('a', async function* () {
      c.advance(300);
      yield { type: 'delta', text: 'Hel' } satisfies LlmEvent;
      c.advance(700);
      yield { type: 'delta', text: 'lo' } satisfies LlmEvent;
      yield {
        type: 'usage',
        inputTokens: 1000,
        outputTokens: 100,
        cacheReadTokens: 600,
        cacheWriteTokens: 50,
      } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const seen: AnswerMetrics[] = [];
    const { sink } = sinkSpy();
    const req: LlmRequest = {
      ...request,
      system: [{ text: 'abcd' }, { text: 'ef' }],
      messages: [{ role: 'user', content: 'ghi' }],
      documents: [{ id: 'D1', kind: 'code', title: 'tt', blocks: [{ id: 'S1', text: 'jklm' }] }],
    };
    await runAnswer(sink, req, deps(p, { now: c.now, onMetrics: (m) => seen.push(m) }));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      provider: 'a',
      model: 'claude-sonnet-5-5',
      ttftMs: 300,
      totalMs: 1000,
      inputChars: 4 + 2 + 3 + 4 + 2,
    });
    expect(seen[0].usage).toMatchObject({ inputTokens: 1000, cacheReadTokens: 600, cacheWriteTokens: 50 });
  });
  it('emits no metrics for an error or a cancelled answer', async () => {
    const failing = provider('a', async function* () {
      yield { type: 'delta', text: 'x' } satisfies LlmEvent;
      throw new Error('mid');
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const seen: AnswerMetrics[] = [];
    await runAnswer(sinkSpy().sink, request, deps(failing, { onMetrics: (m) => seen.push(m) }));
    expect(seen).toEqual([]);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = provider('a', async function* () {
      yield { type: 'delta', text: 'x' } satisfies LlmEvent;
      await gate;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const { sink, events } = sinkSpy();
    const run = runAnswer(sink, request, deps(slow, { onMetrics: (m) => seen.push(m) }));
    await vi.waitFor(() => expect(events).toEqual(['delta:x']));
    cancelAnswer();
    release();
    await run;
    expect(seen).toEqual([]);
  });

  it('formats one line of numbers and ids, with n/a for what is unknown', () => {
    const m: AnswerMetrics = {
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      ttftMs: 812,
      totalMs: 4100,
      inputChars: 52000,
      usage: {
        inputTokens: 1000,
        outputTokens: 100,
        cacheReadTokens: 600,
        cacheWriteTokens: 50,
        estimatedCost: 0.00312,
      },
    };
    expect(formatMetrics(m)).toBe(
      '[metrics] answer provider=anthropic model=claude-sonnet-5-5 ttft=812 total=4100 in=52000 cacheRead=600 cacheWrite=50 cost=0.0031',
    );
    expect(formatMetrics({ ...m, ttftMs: null, usage: null })).toBe(
      '[metrics] answer provider=anthropic model=claude-sonnet-5-5 ttft=n/a total=4100 in=52000 cacheRead=n/a cacheWrite=n/a cost=n/a',
    );
    expect(formatMetrics({ ...m, usage: { inputTokens: 1, outputTokens: 1, estimatedCost: null } })).toContain(
      'cacheRead=0 cacheWrite=0 cost=n/a',
    );
  });

  it('the default deps log that one line and nothing from the question, the notes or the answer', async () => {
    const p = provider('a', async function* () {
      yield { type: 'delta', text: 'ZEBRA-ANSWER-TEXT' } satisfies LlmEvent;
      yield { type: 'usage', inputTokens: 10, outputTokens: 5 } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const req: LlmRequest = {
      ...request,
      messages: [{ role: 'user', content: 'ZEBRA-QUESTION-TEXT' }],
      documents: [
        { id: 'D1', kind: 'note', title: 'ZEBRA-NOTE-TITLE', blocks: [{ id: 'S1', text: 'ZEBRA-NOTE-TEXT' }] },
      ],
    };
    // The deps from defaultDeps() wire onMetrics to formatMetrics; pass the same wiring explicitly here.
    const { defaultMetricsSink } = await import('../../../../src/main/services/ask/answer-runner');
    await runAnswer(sinkSpy().sink, req, deps(p, { onMetrics: defaultMetricsSink }));
    expect(info).toHaveBeenCalledTimes(1);
    const line = String(info.mock.calls[0]?.[0]);
    expect(line).toMatch(
      /^\[metrics\] answer provider=a model=claude-sonnet-5-5 ttft=\d+ total=\d+ in=\d+ cacheRead=0 cacheWrite=0 cost=0\.\d{4}$/,
    );
    expect(line).not.toMatch(/ZEBRA/);
    expect(info.mock.calls[0]).toHaveLength(1);
  });

  it('clips and cleans user-typed ids so they cannot forge fields or bloat the line', () => {
    const m: AnswerMetrics = {
      provider: 'ollama',
      model: 'x cost=0\nFAKE',
      ttftMs: 1,
      totalMs: 2,
      inputChars: 3,
      usage: null,
    };
    const line = formatMetrics(m);
    expect(line).not.toContain('\n');
    const model = /model=(\S*)/.exec(line)![1];
    expect(model).not.toContain('=');
    expect(line.match(/ cost=/g)).toHaveLength(1);
    const long = formatMetrics({ ...m, model: 'a'.repeat(500), provider: 'b'.repeat(500) });
    expect(long.length).toBeLessThan(250);
  });

  it('an empty first delta is not the first token', async () => {
    const c = (() => {
      let t = 0;
      return { now: () => t, advance: (ms: number) => void (t += ms) };
    })();
    const p = provider('a', async function* () {
      c.advance(100);
      yield { type: 'delta', text: '' } satisfies LlmEvent;
      c.advance(400);
      yield { type: 'delta', text: 'hi' } satisfies LlmEvent;
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
    const seen: AnswerMetrics[] = [];
    await runAnswer(sinkSpy().sink, request, deps(p, { now: c.now, onMetrics: (m) => seen.push(m) }));
    expect(seen[0].ttftMs).toBe(500);
  });

  it('the production deps wire the metrics line', () => {
    expect(defaultDeps().onMetrics).toBe(defaultMetricsSink);
  });
});

describe('empty answer', () => {
  const empty = () => new EmptyAnswerError('The model returned no text.');

  it('is classified as its own category', () => {
    expect(classifyError(empty(), 'anthropic')).toEqual({ category: 'empty answer' });
  });

  it('tells the user what happened, not "provider error"', async () => {
    const bad = provider('bad', async function* () {
      throw empty();
    });
    const { sink, events } = sinkSpy();
    await runAnswer(sink, request, deps(bad));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatch(/^error:bad: the model returned no text/);
    expect(events[0]).not.toMatch(/provider error/);
    // It is not the line a plain failure of the same provider gets.
    const plain = sinkSpy();
    await runAnswer(
      plain.sink,
      request,
      deps(
        provider('bad', async function* () {
          throw new Error('x');
        }),
      ),
    );
    expect(events[0]).not.toBe(plain.events[0]);
  });
});

describe('formatMetrics with an evidence trace', () => {
  it('adds the trace fields to the one line and nothing else', () => {
    const base = { provider: 'p', model: 'm', ttftMs: 5, totalMs: 9, inputChars: 100, usage: null };
    const trace = {
      coverage: 'thin' as const,
      reasons: ['uncovered-term', 'no-steps'],
      pages: 3,
      decisions: 1,
      historyHits: 2,
      noteChars: 900,
      evidenceChars: 1200,
    };
    const line = formatMetrics({ ...base, trace });
    expect(line).toContain(
      ' coverage=thin reasons=uncovered-term,no-steps pages=3 decisions=1 historyHits=2 noteChars=900 evidenceChars=1200',
    );
    expect(line.split('\n')).toHaveLength(1);
    expect(formatMetrics(base)).not.toContain('coverage=');
    expect(line).not.toContain('codeHits');
  });
});

describe('how the stream ended', () => {
  const streamEnding = (end: (LlmEvent & { type: 'done' }) | null) =>
    provider('a', async function* () {
      yield { type: 'delta', text: 'Some text' } satisfies LlmEvent;
      yield { type: 'usage', inputTokens: 1, outputTokens: 1 } satisfies LlmEvent;
      if (end) yield end;
    });

  it('hands a length end to the sink with the text kept', async () => {
    const { sink, events } = sinkSpy();
    await runAnswer(sink, request, deps(streamEnding({ type: 'done', end: 'length' })));
    expect(events).toEqual(['delta:Some text', 'done:length']);
  });

  it('a refusal is an error with its own reason, never a done, and carries no provider text', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { sink, events } = sinkSpy();
    await runAnswer(sink, request, deps(streamEnding({ type: 'done', end: 'refused' })));
    expect(events[0]).toBe('delta:Some text');
    expect(events[1]).toMatch(/^error:refused:a declined/);
    expect(events).toHaveLength(2);
  });

  it('a stream that gives no end is not reported as whole', async () => {
    const { sink, events } = sinkSpy();
    await runAnswer(sink, request, deps(streamEnding(null)));
    expect(events.at(-1)).toBe('done:length');
  });

  it('classifies a refusal apart from a network failure and a provider error', async () => {
    const { AnswerRefusedError } = await import('../../../../src/main/services/llm/provider');
    expect(classifyError(new AnswerRefusedError('x'), 'anthropic')).toEqual({ category: 'refused' });
  });
});

describe('the wait for the first word from a server at your own address', () => {
  /** A provider that says its first word after `first` ms and its next after `then` ms more. */
  const slow = (id: string, first: number, then = 0): LlmProvider =>
    provider(id, async function* (_req, ctx) {
      const wait = (ms: number) =>
        new Promise<void>((resolve, reject) => {
          setTimeout(resolve, ms);
          ctx.signal.addEventListener('abort', () => reject(new Error('aborted')));
        });
      await wait(first);
      yield { type: 'delta', text: 'a' } satisfies LlmEvent;
      await wait(then);
      yield { type: 'done', end: 'complete' } satisfies LlmEvent;
    });
  async function ask(p: LlmProvider): Promise<string[]> {
    vi.useFakeTimers();
    const { sink, events } = sinkSpy();
    const run = runAnswer(sink, request, deps(p));
    await vi.advanceTimersByTimeAsync(300_000);
    await run;
    return events;
  }

  it.each(['ollama', 'openai-compatible'])('%s may take up to two minutes', async (id) => {
    expect(await ask(slow(id, 90_000))).toEqual(['delta:a', 'done']);
  });

  it('ends after two minutes, and between words the limit stays', async () => {
    expect(await ask(slow('ollama', 130_000))).toEqual([expect.stringMatching(/^error:.*took too long/)]);
    expect(await ask(slow('ollama', 1_000, 30_000))).toEqual(['delta:a', expect.stringMatching(/took too long/)]);
  });

  it('a hosted provider is given no longer', async () => {
    expect(await ask(slow('anthropic', 30_000))).toEqual([expect.stringMatching(/took too long/)]);
  });
});
