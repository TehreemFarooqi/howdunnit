import type { Topic } from '../../../brain/model/topic';
import { clearStaleReasons } from '../../../brain/understand/refresh';
import { mayWait, TemporaryTrouble } from '../../temporary';
import type { BuildRun } from './build-run';
import { SYSTEM_FINAL_KEY } from './context';
import type { PageOutcome, StopReason } from './types';

/**
 * Topic pages written side by side: the default, and the most a caller may ask for. A rate limit or an overload halves it for the rest of the build.
 * Four: two builds ran at four without the provider slowing them, and a project of 1,702 files was ready in 11.7 minutes
 * where two at a time would have taken about 17 (docs/experiments.md).
 */
export const PAGE_CONCURRENCY = 4;
const MAX_PAGE_CONCURRENCY = 4;
/** A number from 1 to MAX_PAGE_CONCURRENCY; anything that is not a finite number gives the default. */
export const clampConcurrency = (n: unknown): number =>
  typeof n === 'number' && Number.isFinite(n)
    ? Math.min(MAX_PAGE_CONCURRENCY, Math.max(1, Math.floor(n)))
    : PAGE_CONCURRENCY;

/** One run of the pages stage: a functionality page, or the settings page, which is written beside them. */
export interface PageJob {
  id: string;
  /** The functionality of a page run; null for the settings page. */
  topic: Topic | null;
  run(): Promise<PageOutcome>;
}

/**
 * Stage 3: up to `pageConcurrency` page runs at once, each started from the front of the queue as a slot frees. The settings page is
 * one more run in the queue, after the functionality pages (it needs only the map and the settings files). What follows a page
 * runs here, once per page, in the order pages finish. Any stop from one run stops the pool: nothing new starts, the others are
 * aborted, and the pool waits until every run has settled. A page that hits a rate limit or an overload goes back to the front of
 * the queue; the pool halves (once per burst), waits for the runs in flight, then pauses (the provider's retry-after, or 5 s doubling
 * to 60 s) before it starts anything. It ends the build with that reason only when no run has been answered for TEMPORARY_GIVE_UP_MS. The
 * pause ends at once on a stop.
 */
export async function writePages(
  run: BuildRun,
  queue: PageJob[],
): Promise<{ stop: StopReason | null; fatal?: unknown }> {
  const bc = run.ctx!;
  const { store } = run;
  const pending = [...queue];
  const running = new Set<Promise<void>>();
  const trouble = new TemporaryTrouble(bc.clock);
  const tries = new Map<string, number>();
  let stop: StopReason | null = null;
  let fatal: unknown;
  let draining = false;
  /** Pages of this queue that have finished, written or failed. */
  let finished = 0;
  const haltWith = (reason: StopReason, category?: string): void => {
    if (stop) return;
    stop = reason;
    if (category !== undefined) bc.errorCategory = category;
    if (!bc.stopped()) bc.stopWith(reason);
  };
  const finish = (job: PageJob, outcome: PageOutcome): void => {
    const r = outcome.result;
    // A run that ended with an answer (a page, or no page) ends a spell of trouble; a stop or a temporary error does not.
    if (r === 'written' || r === 'failed') trouble.progress();
    if (r === 'written') {
      run.markWritten(job.id);
      run.failed.delete(job.id);
      clearStaleReasons(store, job.id);
      // The system page is written again after any page.
      store.meta.set(SYSTEM_FINAL_KEY, '0');
      if (run.refresh && job.topic?.status === 'stale') run.refresh = { ...run.refresh, done: run.refresh.done + 1 };
    } else if (r === 'failed') {
      if (job.topic) run.failed.add(job.id);
      else run.settingsFailed = true;
    } else if (!stop && r === 'error' && mayWait(outcome.category, job.id, tries)) {
      const wait = trouble.failed(outcome.retryAfterMs);
      if (wait === null) haltWith(r, outcome.category);
      else {
        pending.unshift(job);
        if (wait.first) {
          run.concurrency.now = Math.max(1, Math.floor(run.concurrency.now / 2));
          bc.pageRuns.setMax(run.concurrency.now);
        }
        draining = true;
      }
    } else haltWith(r, r === 'error' ? (outcome.category ?? 'provider error') : undefined);
    if (r === 'written' || r === 'failed') run.rows.count('pages', ++finished);
    run.progress();
  };
  for (;;) {
    if (running.size === 0) draining = false;
    if (!stop && !draining && pending.length > 0 && trouble.waitMs() > 0) {
      await Promise.race([bc.clock.sleep(trouble.waitMs(), bc.signal), ...running]);
      const stopped = bc.checkStop();
      if (stopped) haltWith(stopped);
      continue;
    }
    while (!stop && !draining && pending.length > 0 && running.size < run.concurrency.now) {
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
