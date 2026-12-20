import type { AccountStatus } from '../../../shared/types';

// The plan step as plain functions: when an account counts as paid for, and the wait for a payment.
// Nothing here talks to main or draws: PlanStep does.

/** How often the account is read while a payment is awaited, and for how long at most. */
export const WAIT_POLL_MS = 5_000;
export const WAIT_MAX_MS = 30 * 60_000;

/** Paid for: the account is switched on and has a plan. */
export function fundedStatus(s: AccountStatus): boolean {
  return s.signedIn && s.unavailable === undefined && s.status === 'active' && s.plan !== null;
}

/** A subscription in a live or paused status: the website refuses a new checkout for it, and it is managed on the account page of the website. */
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

export interface PricingOpenerHandlers {
  onStart(): void;
  onOpened(): void;
  onError(err: unknown): void;
}

/**
 * The action that opens the pricing page. It is in flight from the moment it is called until the open settles, and a call made meanwhile
 * does nothing. The flag is held here, not in a render, so two clicks before the screen redraws still open the page once.
 */
export function createPricingOpener(open: () => Promise<void>, h: PricingOpenerHandlers): () => void {
  let inFlight = false;
  return () => {
    if (inFlight) return;
    inFlight = true;
    h.onStart();
    open().then(
      () => {
        inFlight = false;
        h.onOpened();
      },
      (err: unknown) => {
        inFlight = false;
        h.onError(err);
      },
    );
  };
}
