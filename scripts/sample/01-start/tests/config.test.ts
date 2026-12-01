import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseConfig } from '../src/config.ts';

const good = { region: 'westeurope', currency: 'EUR', invoiceDay: 1, webhookMaxAttempts: 5, alertLogicApp: 'la-billing-alerts' };

test('reads a complete settings file', () => {
  assert.deepEqual(parseConfig(JSON.stringify(good)), good);
});

test('refuses a missing currency', () => {
  assert.throws(() => parseConfig(JSON.stringify({ ...good, currency: '' })), /currency/);
});

test('refuses an invoice day that not every month has', () => {
  assert.throws(() => parseConfig(JSON.stringify({ ...good, invoiceDay: 31 })), /invoiceDay/);
});
