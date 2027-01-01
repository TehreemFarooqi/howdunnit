import { mayWait, TemporaryTrouble, type CallLimit } from '../../temporary';
import type { BuildContext, PageOutcome, StopReason } from './types';

// The runs of a stage that go side by side, and what happens to them when the provider has trouble. The pages and the
// batches of files share it.

export interface PoolJob {
  id: string;
  run(): Promise<PageOutcome>;
}

export interface PoolOptions<J extends PoolJob> {
  ctx: BuildContext;
  /** How many go at once. A rate limit or an overload halves it; answered runs bring it back up. */
  concurrency: CallLimit;
  /**
   * Given while the provider's cache is cold, and settles when the first reply begins. Until then one job runs: what it
   * writes to the cache the others read from it, at a tenth of the price or less.
   */
  lead?: Promise<void>;
  /** Called when the number has just been halved. */
  halved?(now: number): void;
  /** A job that ran to an end: its work is stored, or given up on. */
  ended(job: J, result: 'written' | 'failed'): void;
  /** Called after every run, however it ended. */
  settled?(): void;
  /**
   * Asked before anything starts: while it says so, nothing new does, and the runs under way are left to end. The pool
   * ends if it still says so then.
   */
  closed?(): boolean;
}

/**
 * Up to `concurrency` runs at once (one while cold), each started from the front of the queue as a slot frees. Any stop from one run stops the
 * pool: nothing new starts, the others are aborted, and the pool waits until every run has settled. A job that hits a rate
 * limit or an overload goes back to the front of the queue; the pool halves (once per burst, and climbs back as runs are
 * answered), waits for the runs in flight,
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
  // A job that ends without a reply hands over to the next, and one that waits to try again is still first in the queue.
  let cold = o.lead !== undefined;
  const warmed = o.lead?.then(() => void (cold = false));
  const haltWith = (reason: StopReason, category?: string): void => {
    if (stop) return;
    stop = reason;
    if (category !== undefined) bc.errorCategory = category;
    if (!bc.stopped()) bc.stopWith(reason);
  };
  const finish = (job: J, outcome: PageOutcome, round: number): void => {
    const r = outcome.result;
    // A run that ended with an answer (work stored, or none) ends a spell of trouble; a stop or a temporary error does not.
    if (r === 'written') cold = false;
    if (r === 'written' || r === 'failed') {
      trouble.progress();
      o.concurrency.answered(round);
      o.ended(job, r);
    } else if (!stop && r === 'error' && mayWait(outcome.category, job.id, tries, outcome.replyBegan)) {
      const wait = trouble.failed(outcome.retryAfterMs);
      if (wait === null) haltWith(r, outcome.category);
      else {
        pending.unshift(job);
        o.concurrency.troubled(wait.first, round);
        if (wait.first) o.halved?.(o.concurrency.now);
        draining = true;
      }
    } else haltWith(r, r === 'error' ? (outcome.category ?? 'provider error') : undefined);
    o.settled?.();
  };
  for (;;) {
    if (running.size === 0) draining = false;
    if (!stop && !draining && pending.length > 0 && trouble.waitMs() > 0 && !o.closed?.()) {
      await Promise.race([bc.clock.sleep(trouble.waitMs(), bc.signal), ...running]);
      const stopped = bc.checkStop();
      if (stopped) haltWith(stopped);
      continue;
    }
    while (!stop && !draining && !o.closed?.() && pending.length > 0 && running.size < (cold ? 1 : o.concurrency.now)) {
      const job = pending.shift()!;
      const round = o.concurrency.round;
      const p: Promise<void> = job
        .run()
        .then((outcome) => finish(job, outcome, round))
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
    // The reply that warms the cache is waited for only beside the runs: one that never comes holds nothing back.
    await Promise.race(cold && warmed ? [...running, warmed] : running);
  }
  return { stop, fatal };
}
