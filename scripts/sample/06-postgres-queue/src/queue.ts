import type { Db } from './db.ts';
import type { Job } from './jobs.ts';

/** The job queue, kept in the jobs table of the same Postgres database as the invoices. */
export class JobQueue {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** Adds a job. A job with an id that is already in the table is left alone, so scheduling twice does no harm. */
  async enqueue(job: Job): Promise<void> {
    await this.db.query(
      "INSERT INTO jobs (id, kind, payload, status) VALUES ($1, $2, $3, 'queued') ON CONFLICT (id) DO NOTHING",
      [job.id, job.kind, JSON.stringify(job.payload)],
    );
  }

  /**
   * Claims up to `limit` of the oldest queued jobs. The inner select locks the rows it picks with FOR UPDATE SKIP LOCKED, so two workers
   * never pick the same job, and a claimed job stays in the table (marked "claimed") until it is completed, so it is not lost if the worker dies.
   */
  async claim(limit = 1): Promise<Job[]> {
    const { rows } = await this.db.query<Job>(
      "UPDATE jobs SET status = 'claimed', claimed_at = now() " +
        "WHERE id IN (SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED) " +
        'RETURNING id, kind, payload',
      [limit],
    );
    return rows;
  }

  async complete(id: string): Promise<void> {
    await this.db.query("UPDATE jobs SET status = 'done' WHERE id = $1", [id]);
  }

  /** Puts jobs that were claimed more than `minutes` ago and never completed back in the queue, for a worker that died. Returns how many. */
  async requeueStale(minutes: number): Promise<number> {
    const { rows } = await this.db.query(
      "UPDATE jobs SET status = 'queued', claimed_at = NULL WHERE status = 'claimed' AND claimed_at < now() - ($1 || ' minutes')::interval RETURNING id",
      [minutes],
    );
    return rows.length;
  }
}
