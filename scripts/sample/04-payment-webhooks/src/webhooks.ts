import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AppConfig } from './config.ts';
import type { Db } from './db.ts';
import type { JobQueue } from './queue.ts';
import { delaySeconds, shouldGiveUp } from './retry.ts';

export interface PaymentEvent {
  id: string;
  type: string;
  invoiceId: string;
  attempt: number;
}

export interface WebhookDeps {
  db: Db;
  queue: JobQueue;
  config: AppConfig;
  /** The shared signing secret of the payment provider, read from the environment at start. */
  signingSecret: string;
  /** Called when a payment has failed as many times as the settings allow. */
  giveUp: (event: PaymentEvent) => Promise<void>;
}

/** True when `signature` is the HMAC-SHA256 of the raw request body under the signing secret. */
export function verifySignature(body: string, signature: string, secret: string): boolean {
  const expected = createHmac('sha256', secret).update(body).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Handles one event from the payment provider.
 * A succeeded payment marks the invoice paid. A failed payment is queued to be tried again, later each time, until the
 * settings' `webhookMaxAttempts` is reached; then `giveUp` is called. Other event types are ignored.
 */
export async function handlePaymentEvent(body: string, signature: string, deps: WebhookDeps): Promise<'paid' | 'retry' | 'gave-up' | 'ignored'> {
  if (!verifySignature(body, signature, deps.signingSecret)) throw new Error('webhook: bad signature');
  const event = JSON.parse(body) as PaymentEvent;

  if (event.type === 'payment.succeeded') {
    await deps.db.query("UPDATE invoices SET status = 'paid', paid_at = now() WHERE id = $1", [event.invoiceId]);
    return 'paid';
  }
  if (event.type === 'payment.failed') {
    if (shouldGiveUp(event.attempt, deps.config.webhookMaxAttempts)) {
      await deps.giveUp(event);
      return 'gave-up';
    }
    await deps.queue.enqueue({
      id: 'payment-retry:' + event.invoiceId + ':' + (event.attempt + 1),
      kind: 'payment-retry',
      payload: { invoiceId: event.invoiceId, attempt: event.attempt + 1, delaySeconds: delaySeconds(event.attempt) },
    });
    return 'retry';
  }
  return 'ignored';
}
