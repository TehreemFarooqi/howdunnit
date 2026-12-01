import type { Job } from './jobs.ts';
import type { JobQueue } from './queue.ts';

export type Handler = (job: Job) => Promise<void>;

/** Claims one job, runs its handler and marks it done. Returns false when there was nothing to do. A handler that throws leaves the job claimed, for requeueStale to find. */
export async function runOnce(queue: JobQueue, handlers: Record<Job['kind'], Handler>): Promise<boolean> {
  const [job] = await queue.claim(1);
  if (!job) return false;
  await handlers[job.kind](job);
  await queue.complete(job.id);
  return true;
}
