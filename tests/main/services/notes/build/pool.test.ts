import { describe, expect, it, vi } from 'vitest';
import { runPool, type PoolJob } from '../../../../../src/main/services/notes/build/pool';
import type { BuildContext, PageOutcome, StopReason } from '../../../../../src/main/services/notes/build/types';
import { TEMPORARY_GIVE_UP_MS, type Clock } from '../../../../../src/main/services/temporary';
import { instantClock } from '../../../../helpers/staged-agent';

// The calls of a stage that go side by side, when the provider has trouble: the parts of the guide and the batches of
// files share this.

function context(clock: Clock): BuildContext & { abort(): void } {
  const controller = new AbortController();
  let stop: StopReason | null = null;
  return {
    clock,
    signal: controller.signal,
    checkStop: () => stop ?? (controller.signal.aborted ? 'cancelled' : null),
    stopped: () => stop,
    stopWith: (reason: StopReason) => {
      stop ??= reason;
      controller.abort();
    },
    abort: () => controller.abort(),
  } as unknown as BuildContext & { abort(): void };
}

const busy: PageOutcome = { result: 'error', category: 'overloaded' };
const written: PageOutcome = { result: 'written' };
/** A job that is refused `times` before it is answered; `at` gets the time of each try. */
const job = (id: string, times: number, at: (id: string) => void = () => {}): PoolJob => ({
  id,
  run: async () => {
    at(id);
    return times-- > 0 ? busy : written;
  },
});
const pool = (ctx: BuildContext, jobs: PoolJob[], now = 1, ended: string[] = []) =>
  runPool(jobs, { ctx, concurrency: { now }, ended: (j) => void ended.push(j.id) });

describe('the pool when the provider has trouble', () => {
  it('starts nothing during the wait', async () => {
    const clock = instantClock();
    const at: Array<[string, number]> = [];
    const seen = (id: string): void => void at.push([id, clock.t]);
    await pool(context(clock), [job('a', 1, seen), job('b', 0, seen)]);
    const [first, ...rest] = at;
    expect(rest.map(([id]) => id)).toEqual(['a', 'b']);
    for (const [, t] of rest) expect(t - first[1]).toBeGreaterThanOrEqual(1_000);
  });

  it('gives up only after ten minutes with no answer, counted from the last one', async () => {
    const clock = instantClock();
    const start = clock.t;
    const ended: string[] = [];
    // Each meets most of ten minutes of trouble and is then answered: more than ten in all.
    const out = await pool(context(clock), [job('a', 10, undefined), job('b', 10)], 1, ended);
    expect(out.stop).toBeNull();
    expect(ended).toEqual(['a', 'b']);
    expect(clock.t - start).toBeGreaterThan(TEMPORARY_GIVE_UP_MS);
    const never = context(clock);
    const from = clock.t;
    expect((await pool(never, [job('c', Infinity)])).stop).toBe('error');
    expect(never.errorCategory).toBe('overloaded');
    expect(clock.t - from).toBeGreaterThanOrEqual(TEMPORARY_GIVE_UP_MS);
  });

  it('ends the wait at once on a stop', async () => {
    const sleep = vi.fn(
      (_ms: number, signal: AbortSignal) =>
        // The wait ends only with the stop: were it not ended, the test would hang.
        new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true })),
    );
    const ctx = context({ now: () => 0, random: () => 1, sleep });
    const at: string[] = [];
    const running = pool(ctx, [job('a', 5, (id) => void at.push(id))]);
    await vi.waitFor(() => expect(sleep).toHaveBeenCalled());
    ctx.abort();
    expect((await running).stop).toBe('cancelled');
    expect(at).toEqual(['a']);
  }, 5_000);

  it('on a stop from one job, waits for the others in flight and starts no more', async () => {
    const ctx = context(instantClock());
    const began: string[] = [];
    let finish!: () => void;
    let returned = false;
    const jobs: PoolJob[] = [
      { id: 'a', run: async () => (began.push('a'), { result: 'consent' }) },
      {
        id: 'b',
        run: () => new Promise<PageOutcome>((resolve) => ((finish = () => resolve(written)), began.push('b'))),
      },
      job('c', 0, (id) => void began.push(id)),
    ];
    const running = pool(ctx, jobs, 2).finally(() => (returned = true));
    await vi.waitFor(() => expect(ctx.signal.aborted).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(returned).toBe(false);
    finish();
    expect((await running).stop).toBe('consent');
    expect(began).toEqual(['a', 'b']);
  });
});
