import { mayWait, TemporaryTrouble } from '../../temporary';
import type { BuildContext, PageOutcome, StopReason } from './types';

// The runs of a stage that go side by side, and what happens to them when the provider has trouble. The pages and the
// batches of files share it.

export interface PoolJob {
  id: string;
  run(): Promise<PageOutcome>;
}

export interface PoolOptions<J extends PoolJob> {
  ctx: BuildContext;
  /** How many go at once. A rate limit or an overload halves it. */
  concurrency: { now: number };
  /** Called when the number has just been halved. */
  halved?(now: number): void;
  /** A job that ran to an end: its work is stored, or given up on. */
  ended(job: J, result: 'written' | 'failed'): void;
  /** Called after every run, however it ended. */
  settled?(): void;
}

/**
 * Up to `concurrency` runs at once, each started from the front of the queue as a slot frees. Any stop from one run stops the
 * pool: nothing new starts, the others are aborted, and the pool waits until every run has settled. A job that hits a rate
 * limit or an overload goes back to the front of the queue; the pool halves (once per burst), waits for the runs in flight,
 * then pauses (the provider's retry-after, or 5 s doubling to 60 s) before it starts anything. It ends the build with that
 * reason only when no run has been answered for TEMPORARY_GIVE_UP_MS. The pause ends at once on a stop.
 */
export async function runPool<J extends PoolJob>(
  queue: readonly J[],
  o: PoolOptions<J>,
): Promise<{ stop: StopReason | null; fatal?: unknown }> {
  const bc = o.ctx;
  const pending = [...queue];
  const running = new Set<Promise<void>>();
  const trouble = new TemporaryTrouble(bc.clock);
  const tries = new Map<string, number>();
  let stop: StopReason | null = null;
  let fatal: unknown;
  let draining = false;
  const haltWith = (reason: StopReason, category?: string): void => {
    if (stop) return;
    stop = reason;
    if (category !== undefined) bc.errorCategory = category;
    if (!bc.stopped()) bc.stopWith(reason);
  };
  const finish = (job: J, outcome: PageOutcome): void => {
    const r = outcome.result;
    // A run that ended with an answer (work stored, or none) ends a spell of trouble; a stop or a temporary error does not.
    if (r === 'written' || r === 'failed') {
      trouble.progress();
      o.ended(job, r);
    } else if (!stop && r === 'error' && mayWait(outcome.category, job.id, tries)) {
      const wait = trouble.failed(outcome.retryAfterMs);
      if (wait === null) haltWith(r, outcome.category);
      else {
        pending.unshift(job);
        if (wait.first) {
          o.concurrency.now = Math.max(1, Math.floor(o.concurrency.now / 2));
          o.halved?.(o.concurrency.now);
        }
        draining = true;
      }
    } else haltWith(r, r === 'error' ? (outcome.category ?? 'provider error') : undefined);
    o.settled?.();
  };
  for (;;) {
    if (running.size === 0) draining = false;
    if (!stop && !draining && pending.length > 0 && trouble.waitMs() > 0) {
      await Promise.race([bc.clock.sleep(trouble.waitMs(), bc.signal), ...running]);
      const stopped = bc.checkStop();
      if (stopped) haltWith(stopped);
      continue;
    }
    while (!stop && !draining && pending.length > 0 && running.size < o.concurrency.now) {
      const job = pending.shift()!;
      const p: Promise<void> = job
        .run()
        .then((outcome) => finish(job, outcome))
        .catch((err: unknown) => {
          // A failure outside the model call stops the pool like any other stop and is thrown once the runs have settled.
          fatal ??= err;
          haltWith('error', 'provider error');
        })
        .then(() => {
          running.delete(p);
        });
      running.add(p);
    }
    if (running.size === 0) break;
    await Promise.race(running);
  }
  return { stop, fatal };
}
