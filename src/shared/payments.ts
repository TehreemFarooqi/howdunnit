// What the Howdunnit account server says about plans and payment, and the sentences for what it refuses. Types and constants only: no
// token, address or server text is part of any of them. Store build only; the GitHub build never reads any of this.

import type { AccountLimits } from './types';

export type BillingPeriod = 'month' | 'year';

/** One plan the server offers. A price is the whole period's amount in the smallest unit (cents), or null when that period is not offered. */
export interface PlanOffer {
  id: string;
  name: string;
  limits: AccountLimits;
  prices: { month: number | null; year: number | null };
}

export interface PlanList {
  currency: string;
  plans: PlanOffer[];
}

/** What the checkout call is given: a plan id from the list and a period. Nothing else leaves the app. */
export interface CheckoutRequest {
  plan: string;
  period: BillingPeriod;
}

/** What a prepare answers: it started, or the account has no plan yet and the person has to choose one first. */
export type PrepareOutcome = { ok: true } | { ok: false; reason: 'plan-needed' };

/** The codes the payment routes refuse with, in the server's error shape. The code decides what the app does; the sentence is what the person reads. */
export const PAYMENT_REASONS = [
  'not_signed_in',
  'account_stopped',
  'already_subscribed',
  'no_subscription',
  'payments_unavailable',
  'rate_limited',
  'request_not_allowed',
] as const;
export type PaymentReason = (typeof PAYMENT_REASONS)[number];

/** A payment call that could not be done: the server's code, or `unreachable` when no code came (no network, no answer, a reply that is not the server's). */
export type PaymentFailure = PaymentReason | 'unreachable';

/** One sentence per failure. Each names only controls that exist: Settings, and its Manage billing button once an account has a plan. */
export const PAYMENT_SENTENCES: Record<PaymentFailure, string> = {
  not_signed_in: "You're signed out of Howdunnit.",
  account_stopped: 'Your Howdunnit account has been stopped.',
  already_subscribed: 'This account already has a plan. Open Settings and choose Manage billing.',
  no_subscription: 'This account has no plan to manage yet.',
  payments_unavailable: 'Payments are not available right now. Try again in a moment.',
  rate_limited: 'Too many checkouts were started today. Try again tomorrow.',
  request_not_allowed: 'Howdunnit did not accept this request.',
  unreachable: "Howdunnit can't be reached. Check your connection, then try again.",
};

/**
 * What a prepare, a build or a catch-up is refused with while the account has no plan and no plan step is on the screen to take over.
 * Names the one place that has the control: Settings, in the Howdunnit account group.
 */
export const PLAN_NEEDED_SENTENCE = 'This account has no plan yet. Open Settings and press Choose a plan.';

/** The payment code in a refusal body (`{ type: 'error', error: { type } }`), or null. Only a code from the list counts. */
export function paymentReasonOfBody(body: unknown): PaymentReason | null {
  if (typeof body !== 'object' || body === null) return null;
  const inner = (body as { error?: unknown }).error;
  if (typeof inner !== 'object' || inner === null) return null;
  const t = (inner as { type?: unknown }).type;
  return typeof t === 'string' && (PAYMENT_REASONS as readonly string[]).includes(t) ? (t as PaymentReason) : null;
}

/** A Creem address the app may open in the person's browser: https on creem.io or a subdomain of it, with no sign-in part, no port and well-formed labels. */
export function isCreemUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const u = new URL(value);
    const host = u.hostname;
    const labelsOk = host.split('.').every((l) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l));
    return (
      u.protocol === 'https:' &&
      u.username === '' &&
      u.password === '' &&
      u.port === '' &&
      labelsOk &&
      (host === 'creem.io' || host.endsWith('.creem.io'))
    );
  } catch {
    return false;
  }
}
