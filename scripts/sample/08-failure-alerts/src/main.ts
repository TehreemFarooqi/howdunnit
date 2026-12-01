import { sendFailureAlert } from './alerts.ts';
import type { Post } from './alerts.ts';
import { loadConfig } from './config.ts';
import type { Db } from './db.ts';
import { JobQueue } from './queue.ts';
import { runInvoiceJob } from './run-invoices.ts';
import { scheduleInvoiceRun } from './scheduler.ts';
import { runOnce } from './worker.ts';

/** The clients the service needs from outside. The entry file of the deployed service creates them (a Postgres client, fetch). */
export interface Services {
  db: Db;
  post: Post;
  alertEndpoint: string;
  now: () => Date;
}

/**
 * One pass of the service: on the billing day it queues the invoice jobs, then it works the queue until it is empty.
 * A job that throws raises a failure alert and the pass goes on; the job stays claimed until requeueStale gives it another try.
 */
export async function runPass(services: Services): Promise<void> {
  const config = loadConfig();
  const queue = new JobQueue(services.db);
  const { rows: customers } = await services.db.query<{ id: string }>('SELECT id FROM customers');
  await scheduleInvoiceRun(queue, customers.map((c) => c.id), services.now(), config);
  await queue.requeueStale(15);

  const handlers = {
    invoice: (job: Parameters<typeof runInvoiceJob>[0]) => runInvoiceJob(job, { db: services.db, config }),
    // A failed payment is tried again by the payment provider's own call to the webhook, so there is nothing to run here.
    'payment-retry': async () => undefined,
  };
  for (;;) {
    try {
      if (!(await runOnce(queue, handlers))) break;
    } catch (err) {
      await sendFailureAlert(services.post, services.alertEndpoint, config, 'A job failed: ' + (err instanceof Error ? err.message : String(err)));
    }
  }
}
