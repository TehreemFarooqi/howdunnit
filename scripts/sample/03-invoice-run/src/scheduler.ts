import type { AppConfig } from './config.ts';
import type { JobQueue } from './queue.ts';

/** True on the day of the month the invoice run starts, 1st by default (set by `invoiceDay` in config/app.json). */
export function isBillingDay(now: Date, invoiceDay: number): boolean {
  return now.getUTCDate() === invoiceDay;
}

/** The period an invoice covers, such as "2026-11". */
export function periodOf(now: Date): string {
  return now.getUTCFullYear() + '-' + String(now.getUTCMonth() + 1).padStart(2, '0');
}

/**
 * On the billing day, puts one invoice job per customer on the queue. On any other day it does nothing.
 * The job id carries the period, so the same customer is never given two jobs for one month.
 */
export async function scheduleInvoiceRun(queue: JobQueue, customerIds: string[], now: Date, config: AppConfig): Promise<number> {
  if (!isBillingDay(now, config.invoiceDay)) return 0;
  const period = periodOf(now);
  for (const customerId of customerIds) {
    await queue.enqueue({ id: 'invoice:' + customerId + ':' + period, kind: 'invoice', payload: { customerId, period } });
  }
  return customerIds.length;
}
