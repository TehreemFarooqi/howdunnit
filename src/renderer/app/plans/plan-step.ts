import { minutesText } from '../settings/plan-meters';
import type { AccountLimits, AccountStatus } from '../../../shared/types';
import type { BillingPeriod, PlanOffer } from '../../../shared/payments';

// The plan step as plain functions: what a price and a limit read like, when an account counts as paid for, and the wait for a payment.
// Nothing here talks to main or draws: PlanStep does.

/** How often the account is read while a payment is awaited, and for how long at most. */
export const WAIT_POLL_MS = 5_000;
export const WAIT_MAX_MS = 30 * 60_000;

/** An amount in cents as the currency writes it: no cents when there are none. */
function money(cents: number, currency: string): string {
  const whole = cents % 100 === 0;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

/** What a card says a plan costs for the chosen period, or null when the plan is not offered for it. Yearly reads per month, with the year beside it. */
export function priceLine(plan: PlanOffer, period: BillingPeriod, currency: string): string | null {
  const price = plan.prices[period];
  if (price === null) return null;
  if (period === 'month') return `${money(price, currency)} a month`;
  return `${money(Math.round(price / 12), currency)} a month, billed ${money(price, currency)} a year`;
}

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** A plan's limits as plain lines, in the order the account's meters list them. */
export function limitLines(l: AccountLimits): string[] {
  const hours =
    l.meetingMinutes % 60 === 0 ? plural(l.meetingMinutes / 60, 'hour', 'hours') : minutesText(l.meetingMinutes);
  return [
    `${hours} of meetings a month`,
    `${plural(l.typedQuestions, 'typed question', 'typed questions')} a month`,
    `${plural(l.newPages, 'new page', 'new pages')} a month`,
    `${plural(l.pageUpdates, 'page update', 'page updates')} a month`,
    plural(l.projects, 'project', 'projects'),
  ];
}

/** Paid for: the account is switched on and has a plan. */
export function fundedStatus(s: AccountStatus): boolean {
  return s.signedIn && s.unavailable === undefined && s.status === 'active' && s.plan !== null;
}

/** A subscription in a live or paused status: the server refuses a new checkout for it, and it is managed on the billing page. */
const BLOCKING = ['active', 'trialing', 'past_due', 'scheduled_cancel', 'paused'];
export function blocksCheckout(s: AccountStatus): boolean {
  return s.signedIn && s.unavailable === undefined && !!s.billing && BLOCKING.includes(s.billing.status);
}

export interface WatchPlan {
  read(): Promise<AccountStatus>;
  funded(s: AccountStatus): boolean;
  onFunded(): void;
  onGaveUp(): void;
  /** The account is signed out or its session is gone: nothing will be paid for here. */
  onSignedOut?(): void;
}

/**
 * Reads the account every WAIT_POLL_MS until it is funded (then calls `onFunded` once) or WAIT_MAX_MS have passed (then `onGaveUp` once).
 * A read that fails is tried again at the next beat; a read still on its way when the watch stops is ignored. Returns the way to stop it.
 */
export function watchForPlan(w: WatchPlan): () => void {
  let live = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waited = 0;
  const beat = (): void => {
    timer = setTimeout(() => {
      waited += WAIT_POLL_MS;
      void w
        .read()
        .then(
          (s) => s,
          () => null,
        )
        .then((s) => {
          if (!live) return;
          if (s !== null && !s.signedIn) {
            live = false;
            w.onSignedOut?.();
          } else if (s !== null && w.funded(s)) {
            live = false;
            w.onFunded();
          } else if (waited >= WAIT_MAX_MS) {
            live = false;
            w.onGaveUp();
          } else beat();
        });
    }, WAIT_POLL_MS);
  };
  beat();
  return () => {
    live = false;
    clearTimeout(timer);
  };
}
