import type { Job } from './jobs.ts';

/** The two Redis list commands the queue needs. */
export interface RedisLike {
  lpush(key: string, value: string): Promise<number>;
  rpop(key: string): Promise<string | null>;
}

const KEY = 'billing:jobs';

/** The job queue, kept in a Redis list. */
export class JobQueue {
  private readonly redis: RedisLike;

  constructor(redis: RedisLike) {
    this.redis = redis;
  }

  async enqueue(job: Job): Promise<void> {
    await this.redis.lpush(KEY, JSON.stringify(job));
  }

  /** Takes the oldest job off the list, or returns null when the list is empty. */
  async claim(): Promise<Job | null> {
    const raw = await this.redis.rpop(KEY);
    return raw === null ? null : (JSON.parse(raw) as Job);
  }
}
