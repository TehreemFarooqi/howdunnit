import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildInvoice, prorate } from '../src/invoice.ts';

test('a customer who starts on a Monday near the end of the month pays for the business days left', () => {
  // June 2026 has 22 business days. From Monday the 22nd to the end there are 7 of them.
  assert.equal(prorate(22000, new Date(Date.UTC(2026, 5, 22))), 7000);
});

test('the total is the sum of the lines', () => {
  const invoice = buildInvoice('c1', 'EUR', [
    { description: 'Plan', amountCents: 5000 },
    { description: 'Extra seat', amountCents: 1200 },
  ]);
  assert.equal(invoice.totalCents, 6200);
});
