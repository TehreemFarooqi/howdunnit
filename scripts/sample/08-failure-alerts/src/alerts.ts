import type { AppConfig } from './config.ts';
import type { PaymentEvent } from './webhooks.ts';

/** Sends an HTTP POST. In production this is fetch; tests pass a fake. */
export type Post = (url: string, body: string) => Promise<{ ok: boolean }>;

/**
 * Tells the on-call person that something failed. The message goes to the Logic App named in the settings (la-billing-alerts),
 * which emails the on-call alias. `endpoint` is the Logic App's trigger address, read from the environment at start.
 */
export async function sendFailureAlert(post: Post, endpoint: string, config: AppConfig, summary: string): Promise<void> {
  const body = JSON.stringify({ logicApp: config.alertLogicApp, region: config.region, summary });
  const res = await post(endpoint, body);
  if (!res.ok) console.error('alert: the Logic App did not accept the message: ' + summary);
}

/** The `giveUp` the webhook handler is given: a payment that failed as many times as the settings allow raises an alert. */
export function paymentGiveUp(post: Post, endpoint: string, config: AppConfig): (event: PaymentEvent) => Promise<void> {
  return (event) =>
    sendFailureAlert(post, endpoint, config, 'Payment for invoice ' + event.invoiceId + ' failed ' + event.attempt + ' times and will not be tried again');
}
