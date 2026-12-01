import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildInvoice, prorate } from '../src/invoice.ts';

test('a customer who starts on the 22nd of a 30 day month pays for 9 of the 30 days', () => {
  assert.equal(prorate(30000, new Date(Date.UTC(2026, 5, 22))), 9000);
});

test('a part month counts weekend days too', () => {
  const saturday = prorate(31000, new Date(Date.UTC(2026, 9, 31))); // 31 October 2026 is a Saturday: 1 of 31 days
  assert.equal(saturday, 1000);
});

test('starting on the 1st costs the whole month', () => {
  assert.equal(prorate(31000, new Date(Date.UTC(2026, 9, 1))), 31000);
});

test('the total is the sum of the lines', () => {
  const invoice = buildInvoice('c1', 'EUR', [
    { description: 'Plan', amountCents: 5000 },
    { description: 'Extra seat', amountCents: 1200 },
  ]);
  assert.equal(invoice.totalCents, 6200);
});
