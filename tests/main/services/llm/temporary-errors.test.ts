import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_REASONS } from '../../../../src/shared/account-reasons';
import { classifyAgentError, retryAfterMs } from '../../../../src/main/services/llm/errors';
import {
  abortableSleep,
  backoffDelay,
  BACKOFF_CAP_MS,
  BACKOFF_START_MS,
  isTemporary,
  MAX_TIMEOUT_RETRIES,
  mayWait,
  TEMPORARY_GIVE_UP_MS,
  TemporaryTrouble,
  type Clock,
} from '../../../../src/main/services/temporary';

// A provider's temporary overload or rate limit: how it is told from other errors, and how long a stage waits and retries.

const retryError = (last: unknown): Error =>
  Object.assign(new Error('Failed after 3 attempts'), { name: 'RetryError', lastError: last });

describe('classifyAgentError: temporary overload', () => {
  it.each([500, 502, 503, 529])('says overloaded for HTTP %i, with the status', (status) => {
    expect(classifyAgentError(Object.assign(new Error('x'), { statusCode: status }), 'anthropic')).toEqual({
      category: 'overloaded',
      status,
    });
  });
  it('says overloaded for a 503 inside a RetryError', () => {
    expect(
      classifyAgentError(retryError(Object.assign(new Error('high demand'), { statusCode: 503 })), 'anthropic'),
    ).toEqual({
      category: 'overloaded',
      status: 503,
    });
  });
  it('says overloaded for an overloaded_error type with no status, wherever the SDK keeps it', () => {
    const typed = Object.assign(new Error('x'), {
      data: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
    });
    expect(classifyAgentError(retryError(typed), 'anthropic')).toEqual({ category: 'overloaded' });
    expect(
      classifyAgentError(
        Object.assign(new Error('x'), { status: 200, data: { error: { type: 'overloaded_error' } } }),
        'anthropic',
      ).category,
    ).toBe('overloaded');
  });
  it('takes a 400 as a refused request, and 429, 504 and 401 as they were', () => {
    expect(classifyAgentError({ statusCode: 400 }, 'anthropic')).toEqual({ category: 'request refused', status: 400 });
    expect(classifyAgentError({ statusCode: 429 }, 'anthropic').category).toBe('rate limit');
    expect(classifyAgentError({ statusCode: 504 }, 'anthropic').category).toBe('timeout');
    expect(classifyAgentError({ statusCode: 401 }, 'anthropic').category).toBe('auth');
  });
  it('returns nothing from the response text', () => {
    const e = Object.assign(new Error('secret-sk-123'), {
      statusCode: 503,
      responseBody: 'secret-sk-123',
      data: { error: { message: 'secret-sk-123' } },
    });
    expect(JSON.stringify(classifyAgentError(e, 'anthropic'))).not.toContain('secret');
  });
  it('tells which categories are temporary', () => {
    expect(isTemporary('overloaded')).toBe(true);
    expect(isTemporary('rate limit')).toBe(true);
    expect(isTemporary('network')).toBe(true);
    expect(['provider error', 'auth', 'timeout', 'aborted', undefined].some((c) => isTemporary(c))).toBe(false);
  });
  it('waits for the account rate limit and for nothing else the account says', () => {
    expect(isTemporary('account:rate_limited')).toBe(true);
    for (const r of ACCOUNT_REASONS) if (r !== 'rate_limited') expect(isTemporary(`account:${r}`)).toBe(false);
    expect(mayWait('account:rate_limited', 'a', new Map())).toBe(true);
    expect(mayWait('account:allowance_used', 'a', new Map())).toBe(false);
  });
  it('allows a timeout to be retried up to its limit per work item, then no more; other categories never use the allowance', () => {
    const tries = new Map<string, number>();
    for (let i = 0; i < MAX_TIMEOUT_RETRIES; i++) expect(mayWait('timeout', 'a', tries)).toBe(true);
    expect(mayWait('timeout', 'a', tries)).toBe(false);
    expect(mayWait('timeout', 'b', tries)).toBe(true);
    expect(mayWait('network', 'a', tries)).toBe(true);
    expect(mayWait('provider error', 'a', tries)).toBe(false);
  });
});

describe('retryAfterMs', () => {
  it('reads retry-after-ms, and retry-after in seconds, down a RetryError', () => {
    expect(retryAfterMs(retryError({ statusCode: 429, responseHeaders: { 'retry-after-ms': '1500' } }))).toBe(1500);
    expect(retryAfterMs(retryError({ statusCode: 429, responseHeaders: { 'retry-after': '7' } }))).toBe(7000);
  });
  it('reads a date, and gives nothing for a missing or unreadable header', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    expect(retryAfterMs({ responseHeaders: { 'retry-after': 'Thu, 01 Jan 2026 00:00:20 GMT' } })).toBe(20_000);
    vi.useRealTimers();
    expect(retryAfterMs({ responseHeaders: {} })).toBeUndefined();
    expect(retryAfterMs({ responseHeaders: { 'retry-after': 'soon' } })).toBeUndefined();
    expect(retryAfterMs(new Error('x'))).toBeUndefined();
  });
});

describe('backoffDelay', () => {
  it('starts at the first constant, doubles, stops at the cap, and jitter only shortens it', () => {
    expect(backoffDelay(0, undefined, 1)).toBe(BACKOFF_START_MS);
    expect(backoffDelay(1, undefined, 1)).toBe(BACKOFF_START_MS * 2);
    expect(backoffDelay(20, undefined, 1)).toBe(BACKOFF_CAP_MS);
    expect(backoffDelay(0, undefined, 0)).toBe(BACKOFF_START_MS / 2);
  });
  it('uses the provider retry-after when it gave one', () => {
    expect(backoffDelay(5, 12_000, 0.3)).toBe(12_000);
    // A retry-after of zero is no reason to call again at once: every wait is at least a second.
    expect(backoffDelay(0, 0, 0.3)).toBe(1000);
    expect(backoffDelay(0, 400, 0.3)).toBe(1000);
  });
});

function fakeClock(): Clock & { t: number } {
  const c = {
    t: 1_000,
    now: () => c.t,
    random: () => 1,
    sleep: async (ms: number) => {
      c.t += ms;
    },
  };
  return c;
}

describe('TemporaryTrouble', () => {
  it('waits longer each time, escalates once per pause, and resets on progress', () => {
    const clock = fakeClock();
    const t = new TemporaryTrouble(clock);
    expect(t.failed()).toEqual({ waitMs: 5000, first: true });
    expect(t.failed()).toEqual({ waitMs: 5000, first: false }); // a second failure of the same burst waits for the same pause
    clock.t += 5000;
    expect(t.failed()).toEqual({ waitMs: 10_000, first: true });
    t.progress();
    clock.t += 10_000;
    expect(t.failed()).toEqual({ waitMs: 5000, first: true });
  });
  it('gives up after ten minutes with no progress, and a success resets the clock', () => {
    const clock = fakeClock();
    const t = new TemporaryTrouble(clock);
    clock.t += TEMPORARY_GIVE_UP_MS - 1;
    expect(t.failed()).not.toBeNull();
    t.progress();
    clock.t += TEMPORARY_GIVE_UP_MS - 1;
    expect(t.failed()).not.toBeNull();
    clock.t += TEMPORARY_GIVE_UP_MS;
    expect(t.failed()).toBeNull();
  });
});

describe('abortableSleep', () => {
  afterEach(() => vi.useRealTimers());
  it('ends after the time, and ends at once when the signal fires', async () => {
    vi.useFakeTimers();
    const ctl = new AbortController();
    let done = false;
    void abortableSleep(30_000, ctl.signal).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(done).toBe(false);
    ctl.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('returns at once for a signal that has already fired', async () => {
    const ctl = new AbortController();
    ctl.abort();
    await expect(abortableSleep(60_000, ctl.signal)).resolves.toBeUndefined();
  });
});
