// What the account service tells the main window. Types only: no token, code or server text is part of any of them.

import type { AccountReason } from '../account-reasons';

/**
 * Why the state of a stored session could not be read: the server refused the read with one of its codes (a pause, for one), or the
 * read failed some other way (no network, a server error, a reply that is not the server's). The session stays stored either way.
 */
export type AccountUnavailable = AccountReason | 'unreadable';

export interface AccountPlan {
  id: string;
  name: string;
}
export interface AccountLimits {
  meetingMinutes: number;
  typedQuestions: number;
  newPages: number;
  pageUpdates: number;
  projects: number;
}
export interface AccountUsed {
  meetingMinutes: number;
  typedQuestions: number;
  newPages: number;
  pageUpdates: number;
}
/** The subscription behind a plan. `renewsAt` while it renews, `endsAt` once it is set to end; either may be null. */
export interface AccountBilling {
  period: 'month' | 'year';
  status: string;
  renewsAt: string | null;
  endsAt: string | null;
}
/** The account as the server describes it. `plan` and `limits` are null until the account is funded. */
export interface AccountSummary {
  email: string;
  status: 'pending' | 'active' | 'stopped';
  plan: AccountPlan | null;
  limits: AccountLimits | null;
  used: AccountUsed;
  /** When the counts start again, ISO 8601. */
  resetsAt: string;
  /** The subscription behind the plan; null (or absent) when the account has none. */
  billing?: AccountBilling | null;
}

/**
 * Nobody is signed in. `signInFailed` says why the last sign-in that the browser handed back came to nothing, until a new one starts:
 * the app takes the hand-back by itself, so no request of the page is there to carry the answer.
 */
export interface AccountSignedOut {
  signedIn: false;
  signInFailed?: 'code-refused' | 'server' | 'meeting-running';
}

/** What the account service returns. */
export type ServerAccountStatus =
  | AccountSignedOut
  | { signedIn: true; unavailable: AccountUnavailable }
  | ({ signedIn: true; unavailable?: undefined } & AccountSummary);

/** What the pages receive: a readable status also says how many projects are connected to the account. */
export type AccountStatus =
  | AccountSignedOut
  | { signedIn: true; unavailable: AccountUnavailable }
  | ({ signedIn: true; unavailable?: undefined; projectsConnected: number } & AccountSummary);

export type AccountResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'bad-code' | 'code-refused' | 'no-sign-in' | 'expired' | 'server' | 'meeting-running' | 'superseded';
    };

/** What starting a sign-in answers: how long main will still accept it, so the page can say when it has run out. */
export interface AccountSignInStarted {
  expiresInMs: number;
}
