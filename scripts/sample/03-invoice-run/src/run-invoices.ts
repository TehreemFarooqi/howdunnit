import type { AppConfig } from './config.ts';
import type { Db } from './db.ts';
import { buildInvoice, prorate } from './invoice.ts';
import type { InvoiceLine } from './invoice.ts';
import type { Job } from './jobs.ts';

interface CustomerRow {
  monthly_cents: number;
  started_on: string;
}

export interface InvoiceDeps {
  db: Db;
  config: AppConfig;
}

/**
 * Handles one invoice job: reads the customer's plan, works out the line (a part month for a customer who started during the period),
 * and stores the invoice. Running the same job twice stores one invoice, because the insert skips a customer and period that already have one.
 */
export async function runInvoiceJob(job: Job, deps: InvoiceDeps): Promise<void> {
  const customerId = String(job.payload.customerId);
  const period = String(job.payload.period);
  const { rows } = await deps.db.query<CustomerRow>('SELECT monthly_cents, started_on FROM customers WHERE id = $1', [customerId]);
  if (rows.length === 0) throw new Error('invoice job for an unknown customer: ' + customerId);
  const { monthly_cents: monthlyCents, started_on: startedOn } = rows[0];

  const started = new Date(startedOn);
  const startedThisPeriod = startedOn.slice(0, 7) === period;
  const line: InvoiceLine = startedThisPeriod
    ? { description: 'Plan, first month', amountCents: prorate(monthlyCents, started) }
    : { description: 'Plan', amountCents: monthlyCents };

  const invoice = buildInvoice(customerId, deps.config.currency, [line]);
  await deps.db.query(
    'INSERT INTO invoices (customer_id, period, currency, total_cents) VALUES ($1, $2, $3, $4) ON CONFLICT (customer_id, period) DO NOTHING',
    [invoice.customerId, period, invoice.currency, invoice.totalCents],
  );
}
