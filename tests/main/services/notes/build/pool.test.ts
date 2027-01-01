import { describe, expect, it, vi } from 'vitest';
import { runPool, type PoolJob } from '../../../../../src/main/services/notes/build/pool';
import type { BuildContext, PageOutcome, StopReason } from '../../../../../src/main/services/notes/build/types';
import { CallLimit, TEMPORARY_GIVE_UP_MS, type Clock } from '../../../../../src/main/services/temporary';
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
  runPool(jobs, { ctx, concurrency: new CallLimit(now), ended: (j) => void ended.push(j.id) });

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

describe('the number the pool has open after a slowdown', () => {
  it('climbs back to the top with the answers, and never passes it', async () => {
    const clock = instantClock();
    let waited = false;
    const ctx = context({ ...clock, sleep: async (ms, signal) => ((waited = true), clock.sleep(ms, signal)) });
    let open = 0;
    let peak = 0;
    let peakAfter = 0;
    let refusals = 3;
    const jobs: PoolJob[] = Array.from({ length: 80 }, (_, i) => ({
      id: `j${i}`,
      run: async () => {
        open += 1;
        peak = Math.max(peak, open);
        if (waited) peakAfter = Math.max(peakAfter, open);
        const refuse = refusals > 0;
        if (refuse) refusals -= 1;
        await new Promise((resolve) => setImmediate(resolve));
        open -= 1;
        return refuse ? busy : written;
      },
    }));
    expect((await pool(ctx, jobs, 8)).stop).toBeNull();
    expect(peak).toBe(8);
    expect(peakAfter).toBe(8);
  });
});

describe('answers to calls started before a slowdown', () => {
  it.each([
    [8, 4],
    [2, 1],
  ])('do not count: with %i open and one refused, the next ones open %i', async (top, next) => {
    const began: string[] = [];
    const settle: Array<(o: PageOutcome) => void> = [];
    const jobs: PoolJob[] = Array.from({ length: 3 * top }, (_, i) => ({
      id: `j${i}`,
      run: () => new Promise<PageOutcome>((resolve) => (settle.push(resolve), void began.push(`j${i}`))),
    }));
    let done = false;
    const running = pool(context(instantClock()), jobs, top).finally(() => (done = true));
    const rest = () => new Promise((resolve) => setImmediate(resolve));
    await vi.waitFor(() => expect(began).toHaveLength(top));
    settle.shift()!(busy);
    for (const end of settle.splice(0)) end(written);
    await vi.waitFor(() => expect(began.length).toBeGreaterThan(top));
    await rest();
    expect(began).toHaveLength(top + next);
    while (!done) {
      for (const end of settle.splice(0)) end(written);
      await rest();
    }
    expect((await running).stop).toBeNull();
  });
});

describe('the pool while the cache is cold', () => {
  /** Jobs that run until the test settles them, and a lead the test begins. */
  function held(ids = ['a', 'b', 'c']) {
    const began: string[] = [];
    const settle = new Map<string, (o: PageOutcome) => void>();
    const jobs = ids.map((id) => ({
      id,
      run: () => new Promise<PageOutcome>((resolve) => (settle.set(id, resolve), void began.push(id))),
    }));
    let reply!: () => void;
    const lead = new Promise<void>((resolve) => (reply = resolve));
    return { began, settle, jobs, lead, reply };
  }
  const run = (h: ReturnType<typeof held>, ctx = context(instantClock())) =>
    runPool(h.jobs, { ctx, concurrency: new CallLimit(3), lead: h.lead, ended: () => {} });
  const starts = (h: ReturnType<typeof held>, ids: string[]) => vi.waitFor(() => expect(h.began).toEqual(ids));
  const rest = () => new Promise((resolve) => setImmediate(resolve));

  it('runs one job alone and starts the others when its reply begins', async () => {
    const h = held();
    const running = run(h);
    await starts(h, ['a']);
    await rest();
    expect(h.began).toEqual(['a']);
    h.reply();
    await starts(h, ['a', 'b', 'c']);
    for (const id of h.began) h.settle.get(id)!(written);
    expect((await running).stop).toBeNull();
  });

  it('keeps a lead that waits and tries again as the lead', async () => {
    const h = held(['a', 'b', 'c', 'd']);
    const running = run(h);
    await starts(h, ['a']);
    h.settle.get('a')!(busy);
    await starts(h, ['a', 'a']);
    await rest();
    expect(h.began).toEqual(['a', 'a']);
    h.settle.get('a')!(written);
    // Trouble halved the pool to one, as it does when warm, and the lead's answer brings it back to two, not three.
    await starts(h, ['a', 'a', 'b', 'c']);
    await rest();
    expect(h.began).toEqual(['a', 'a', 'b', 'c']);
    h.settle.get('b')!(written);
    await starts(h, ['a', 'a', 'b', 'c', 'd']);
    h.settle.get('c')!(written);
    h.settle.get('d')!(written);
    await running;
  });

  it('hands over to the next job when the lead ends without a reply', async () => {
    const h = held();
    const running = run(h);
    await starts(h, ['a']);
    h.settle.get('a')!({ result: 'failed' });
    await starts(h, ['a', 'b']);
    await rest();
    expect(h.began).toEqual(['a', 'b']);
    h.settle.get('b')!(written);
    await starts(h, ['a', 'b', 'c']);
    h.settle.get('c')!(written);
    await running;
  });

  it('ends on a stop though no reply ever began', async () => {
    const h = held();
    const running = run(h);
    await starts(h, ['a']);
    h.settle.get('a')!({ result: 'consent' });
    expect((await running).stop).toBe('consent');
    expect(h.began).toEqual(['a']);
  }, 5_000);
});
