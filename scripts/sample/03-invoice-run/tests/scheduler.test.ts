import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isBillingDay, periodOf, scheduleInvoiceRun } from '../src/scheduler.ts';
import type { Job } from '../src/jobs.ts';
import type { JobQueue } from '../src/queue.ts';

const config = { region: 'westeurope', currency: 'EUR', invoiceDay: 1, webhookMaxAttempts: 5, alertLogicApp: 'la-billing-alerts' };

function recordingQueue() {
  const jobs: Job[] = [];
  return { jobs, queue: { enqueue: async (job: Job) => void jobs.push(job) } as unknown as JobQueue };
}

test('the run starts on the 1st and on no other day', () => {
  assert.equal(isBillingDay(new Date(Date.UTC(2026, 10, 1)), 1), true);
  assert.equal(isBillingDay(new Date(Date.UTC(2026, 10, 2)), 1), false);
});

test('on the 1st every customer gets one job for the month', async () => {
  const { jobs, queue } = recordingQueue();
  const count = await scheduleInvoiceRun(queue, ['c1', 'c2'], new Date(Date.UTC(2026, 10, 1)), config);
  assert.equal(count, 2);
  assert.deepEqual(jobs.map((j) => j.id), ['invoice:c1:2026-11', 'invoice:c2:2026-11']);
});

test('on another day nothing is queued', async () => {
  const { jobs, queue } = recordingQueue();
  assert.equal(await scheduleInvoiceRun(queue, ['c1'], new Date(Date.UTC(2026, 10, 15)), config), 0);
  assert.equal(jobs.length, 0);
});

test('the period is year and month', () => {
  assert.equal(periodOf(new Date(Date.UTC(2026, 0, 1))), '2026-01');
});
