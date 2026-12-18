import { z } from 'zod';
import {
  isCreemUrl,
  paymentReasonOfBody,
  type CheckoutRequest,
  type PaymentFailure,
  type PlanList,
} from '../../../shared/payments';

// The three payment calls to the Howdunnit server: the plans on offer, a checkout and the billing page. Main only, Store build only, and the
// credential is the account's, sent in `x-api-key` and nowhere else. The only addresses ever opened in the person's browser are the ones
// the server names, and only when they are https on creem.io. No error carries a reply or any text the server sent.

export const PAYMENTS_TIMEOUT_MS = 15_000;

export interface PaymentsDeps {
  host(): string;
  readToken(): string | null;
  /** The account's fetch: it never follows a redirect, so the credential never travels to another origin. */
  fetch: typeof fetch;
  openExternal(url: string): Promise<void>;
  /** How long a call waits; defaults to PAYMENTS_TIMEOUT_MS. */
  timeoutMs?: number;
}

/** The one error a payment call rejects with: the server's code, or `unreachable`. The caller shows the sentence for it. */
export class PaymentError extends Error {
  constructor(readonly reason: PaymentFailure) {
    super(`payment call failed: ${reason}`);
    this.name = 'PaymentError';
  }
}

const cents = z.number().int().positive().nullable();
const count = z.number().int().nonnegative();
const plansBody = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  plans: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        name: z.string().min(1).max(64),
        limits: z.object({
          meetingMinutes: count,
          typedQuestions: count,
          newPages: count,
          pageUpdates: count,
          projects: count,
        }),
        prices: z.object({ month: cents, year: cents }),
      }),
    )
    .max(20),
});
const urlBody = z.object({ url: z.string().max(2048) });

/** One call. A refusal rejects with its code; no network, no answer, a redirect or a reply that is not the server's rejects as `unreachable`. */
async function call(d: PaymentsDeps, path: string, init: RequestInit & { json?: unknown }): Promise<unknown> {
  const token = d.readToken();
  if (!token) throw new PaymentError('not_signed_in');
  const { json, ...rest } = init;
  let res: Response;
  try {
    res = await d.fetch(new URL(path, d.host()), {
      ...rest,
      headers: { ...(json === undefined ? {} : { 'content-type': 'application/json' }), 'x-api-key': token },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
      redirect: 'error',
      signal: AbortSignal.timeout(d.timeoutMs ?? PAYMENTS_TIMEOUT_MS),
    });
  } catch {
    throw new PaymentError('unreachable');
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  if (!res.ok) throw new PaymentError(paymentReasonOfBody(body) ?? 'unreachable');
  if (body === undefined) throw new PaymentError('unreachable');
  return body;
}

/** The plans the server offers, as it described them. */
export async function fetchPlans(d: PaymentsDeps): Promise<PlanList> {
  const parsed = plansBody.safeParse(await call(d, '/app/plans', { method: 'GET' }));
  if (!parsed.success) throw new PaymentError('unreachable');
  return parsed.data;
}

/** Opens the page the server named, if and only if it is a Creem page; anything else is a server fault and opens nothing. */
async function openNamed(d: PaymentsDeps, body: unknown): Promise<void> {
  const parsed = urlBody.safeParse(body);
  if (!parsed.success || !isCreemUrl(parsed.data.url)) throw new PaymentError('payments_unavailable');
  await d.openExternal(parsed.data.url);
}

/** Starts a checkout for the plan and period and opens Creem's page for it in the person's browser. */
export async function startCheckout(d: PaymentsDeps, req: CheckoutRequest): Promise<void> {
  await openNamed(d, await call(d, '/app/checkout', { method: 'POST', json: { plan: req.plan, period: req.period } }));
}

/** Opens Creem's billing page for the account's subscription in the person's browser. */
export async function openBilling(d: PaymentsDeps): Promise<void> {
  await openNamed(d, await call(d, '/app/billing', { method: 'POST' }));
}
