import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sendFailureAlert } from '../src/alerts.ts';

const config = { region: 'westeurope', currency: 'EUR', invoiceDay: 1, webhookMaxAttempts: 5, alertLogicApp: 'la-billing-alerts' };

test('the alert names the Logic App from the settings and carries the summary', async () => {
  const sent: Array<{ url: string; body: string }> = [];
  await sendFailureAlert(async (url, body) => (sent.push({ url, body }), { ok: true }), 'https://alerts.example.com/trigger', config, 'job failed');
  assert.equal(sent[0].url, 'https://alerts.example.com/trigger');
  assert.deepEqual(JSON.parse(sent[0].body), { logicApp: 'la-billing-alerts', region: 'westeurope', summary: 'job failed' });
});
