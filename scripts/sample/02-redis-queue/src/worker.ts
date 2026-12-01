import type { Job } from './jobs.ts';
import type { JobQueue } from './queue.ts';

export type Handler = (job: Job) => Promise<void>;

/** Takes one job from the queue and runs its handler. Returns false when there was nothing to do. */
export async function runOnce(queue: JobQueue, handlers: Record<Job['kind'], Handler>): Promise<boolean> {
  const job = await queue.claim();
  if (!job) return false;
  await handlers[job.kind](job);
  return true;
}
