import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import type { Job } from '../src/jobs.ts';
import type { JobQueue } from '../src/queue.ts';
import { delaySeconds, shouldGiveUp } from '../src/retry.ts';
import { handlePaymentEvent } from '../src/webhooks.ts';
import type { PaymentEvent } from '../src/webhooks.ts';

const config = { region: 'westeurope', currency: 'EUR', invoiceDay: 1, webhookMaxAttempts: 3, alertLogicApp: 'la-billing-alerts' };
const secret = 'test-signing-secret';
const sign = (body: string) => createHmac('sha256', secret).update(body).digest('hex');

function setup() {
  const jobs: Job[] = [];
  const queries: string[] = [];
  const gaveUp: PaymentEvent[] = [];
  const deps = {
    db: { query: async (sql: string) => (queries.push(sql), { rows: [] }) },
    queue: { enqueue: async (job: Job) => void jobs.push(job) } as unknown as JobQueue,
    config,
    signingSecret: secret,
    giveUp: async (event: PaymentEvent) => void gaveUp.push(event),
  };
  return { jobs, queries, gaveUp, deps };
}

const event = (type: string, attempt = 1) => JSON.stringify({ id: 'e1', type, invoiceId: 'inv1', attempt });

test('a bad signature is refused', async () => {
  const { deps } = setup();
  await assert.rejects(handlePaymentEvent(event('payment.succeeded'), 'nope', deps), /signature/);
});

test('a succeeded payment marks the invoice paid', async () => {
  const { deps, queries } = setup();
  const body = event('payment.succeeded');
  assert.equal(await handlePaymentEvent(body, sign(body), deps), 'paid');
  assert.match(queries[0], /status = 'paid'/);
});

test('a failed payment is queued for a later try', async () => {
  const { deps, jobs } = setup();
  const body = event('payment.failed', 1);
  assert.equal(await handlePaymentEvent(body, sign(body), deps), 'retry');
  assert.equal(jobs[0].kind, 'payment-retry');
  assert.equal(jobs[0].payload.attempt, 2);
});

test('after the allowed number of tries the payment is given up on', async () => {
  const { deps, jobs, gaveUp } = setup();
  const body = event('payment.failed', 3);
  assert.equal(await handlePaymentEvent(body, sign(body), deps), 'gave-up');
  assert.equal(jobs.length, 0);
  assert.equal(gaveUp.length, 1);
});

test('the wait doubles and stops at an hour', () => {
  assert.deepEqual([1, 2, 3].map(delaySeconds), [30, 60, 120]);
  assert.equal(delaySeconds(20), 3600);
  assert.equal(shouldGiveUp(5, 5), true);
  assert.equal(shouldGiveUp(4, 5), false);
});
