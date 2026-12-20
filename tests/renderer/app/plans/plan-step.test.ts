import { describe, expect, it, vi } from 'vitest';
import {
  blocksCheckout,
  createPricingOpener,
  fundedStatus,
  WAIT_MAX_MS,
  WAIT_POLL_MS,
  watchForPlan,
} from '../../../../src/renderer/app/plans/plan-step';
import type { AccountStatus } from '../../../../src/shared/types';

const limits = { meetingMinutes: 240, typedQuestions: 500, newPages: 30, pageUpdates: 60, projects: 2 };

describe('when an account counts as funded', () => {
  const readable = (over: Record<string, unknown>): AccountStatus =>
    ({
      signedIn: true,
      projectsConnected: 0,
      email: 'a@b.test',
      status: 'active',
      plan: { id: 'starter', name: 'Starter' },
      limits,
      used: { meetingMinutes: 0, typedQuestions: 0, newPages: 0, pageUpdates: 0 },
      resetsAt: '2027-01-01T00:00:00.000Z',
      ...over,
    }) as AccountStatus;

  it('is active with a plan, and nothing else', () => {
    expect(fundedStatus(readable({}))).toBe(true);
    expect(fundedStatus(readable({ status: 'pending', plan: null, limits: null }))).toBe(false);
    expect(fundedStatus(readable({ status: 'stopped' }))).toBe(false);
    expect(fundedStatus(readable({ plan: null }))).toBe(false);
    expect(fundedStatus({ signedIn: false })).toBe(false);
    expect(fundedStatus({ signedIn: true, unavailable: 'unreadable' })).toBe(false);
  });
});

describe('a subscription that blocks a new checkout', () => {
  const withBilling = (status: string | null): AccountStatus =>
    ({
      signedIn: true,
      status: 'pending',
      billing: status ? { period: 'month', status, renewsAt: null, endsAt: null } : null,
    }) as unknown as AccountStatus;
  it('is one in a live or paused status, and nothing else', () => {
    for (const s of ['active', 'trialing', 'past_due', 'scheduled_cancel', 'paused'])
      expect(blocksCheckout(withBilling(s))).toBe(true);
    for (const s of ['canceled', 'expired', 'unpaid', null]) expect(blocksCheckout(withBilling(s))).toBe(false);
    expect(blocksCheckout({ signedIn: false })).toBe(false);
    expect(blocksCheckout({ signedIn: true, unavailable: 'unreadable' })).toBe(false);
  });
});

describe('waiting for the payment', () => {
  const pending = { signedIn: true, status: 'pending' } as unknown as AccountStatus;
  const paid = { signedIn: true, status: 'active', plan: { id: 's', name: 'S' } } as unknown as AccountStatus;

  function setup(reads: Array<AccountStatus | Error>) {
    vi.useFakeTimers();
    let i = 0;
    const read = vi.fn(async () => {
      const r = reads[Math.min(i++, reads.length - 1)]!;
      if (r instanceof Error) throw r;
      return r;
    });
    const onFunded = vi.fn();
    const onGaveUp = vi.fn();
    const stop = watchForPlan({ read, funded: (s) => s === paid, onFunded, onGaveUp });
    return { read, onFunded, onGaveUp, stop };
  }

  it('reads the account every five seconds and says so once it is funded, then reads no more', async () => {
    const t = setup([pending, pending, paid]);
    expect(t.read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(WAIT_POLL_MS);
    expect(t.read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(WAIT_POLL_MS);
    expect(t.onFunded).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(WAIT_POLL_MS);
    expect(t.onFunded).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(WAIT_POLL_MS * 4);
    expect(t.read).toHaveBeenCalledTimes(3);
    expect(t.onGaveUp).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('keeps reading through a read that fails', async () => {
    const t = setup([new Error('offline'), paid]);
    await vi.advanceTimersByTimeAsync(WAIT_POLL_MS * 2);
    expect(t.onFunded).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('gives up after thirty minutes, once, and reads no more', async () => {
    const t = setup([pending]);
    await vi.advanceTimersByTimeAsync(WAIT_MAX_MS + WAIT_POLL_MS * 3);
    expect(t.onGaveUp).toHaveBeenCalledTimes(1);
    expect(t.onFunded).not.toHaveBeenCalled();
    const reads = t.read.mock.calls.length;
    expect(reads).toBeLessThanOrEqual(WAIT_MAX_MS / WAIT_POLL_MS);
    expect(reads).toBeGreaterThan(WAIT_MAX_MS / WAIT_POLL_MS - 3);
    await vi.advanceTimersByTimeAsync(WAIT_POLL_MS * 10);
    expect(t.read.mock.calls.length).toBe(reads);
    vi.useRealTimers();
  });

  it('stops and says so when the account is signed out or its session is gone', async () => {
    const signedOut = { signedIn: false } as AccountStatus;
    vi.useFakeTimers();
    const read = vi.fn(async () => signedOut);
    const onSignedOut = vi.fn();
    watchForPlan({ read, funded: () => false, onFunded: vi.fn(), onGaveUp: vi.fn(), onSignedOut });
    await vi.advanceTimersByTimeAsync(WAIT_POLL_MS * 5);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('stopping ends it: no read, no word', async () => {
    const t = setup([paid]);
    t.stop();
    await vi.advanceTimersByTimeAsync(WAIT_POLL_MS * 5);
    expect(t.read).not.toHaveBeenCalled();
    expect(t.onFunded).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('a read that finishes after stopping is ignored', async () => {
    vi.useFakeTimers();
    let release: (s: AccountStatus) => void = () => undefined;
    const read = vi.fn(() => new Promise<AccountStatus>((r) => (release = r)));
    const onFunded = vi.fn();
    const stop = watchForPlan({ read, funded: () => true, onFunded, onGaveUp: vi.fn() });
    await vi.advanceTimersByTimeAsync(WAIT_POLL_MS);
    stop();
    release(paid);
    await vi.advanceTimersByTimeAsync(WAIT_POLL_MS);
    expect(onFunded).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('opening the pricing page', () => {
  const deferred = (): { promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void } => {
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  const setup = (open: () => Promise<void>) => {
    const events: string[] = [];
    const click = createPricingOpener(open, {
      onStart: () => events.push('start'),
      onOpened: () => events.push('opened'),
      onError: (e) => events.push(`error:${String(e)}`),
    });
    return { click, events };
  };

  it('opens once and then reports it opened', async () => {
    const d = deferred();
    const open = vi.fn(() => d.promise);
    const { click, events } = setup(open);
    click();
    expect(open).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['start']);
    d.resolve();
    await d.promise;
    await Promise.resolve();
    expect(events).toEqual(['start', 'opened']);
  });

  it('a second click before the first finishes opens nothing more', async () => {
    const d = deferred();
    const open = vi.fn(() => d.promise);
    const { click } = setup(open);
    click();
    click();
    expect(open).toHaveBeenCalledTimes(1);
    d.resolve();
    await d.promise;
  });

  it('a failed open reports the error and can be tried again', async () => {
    const open = vi.fn().mockRejectedValueOnce(new Error('no browser')).mockResolvedValueOnce(undefined);
    const { click, events } = setup(open);
    click();
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual(['start', 'error:Error: no browser']);
    click();
    await new Promise((r) => setTimeout(r, 0));
    expect(open).toHaveBeenCalledTimes(2);
    expect(events.at(-1)).toBe('opened');
  });
});
