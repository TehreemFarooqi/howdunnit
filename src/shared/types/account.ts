// What the account service tells the main window. Types only: no token, code or server text is part of any of them.

import type { AccountReason } from '../account-reasons';

/**
 * Why the state of a stored session could not be read: the server refused the read with one of its codes (a pause, for one), or the
 * read failed some other way (no network, a server error, a reply that is not the server's). The session stays stored either way.
 */
export type AccountUnavailable = AccountReason | 'unreadable';

export type AccountStatus =
  | { signedIn: false }
  | { signedIn: true; unavailable: AccountUnavailable }
  | {
      signedIn: true;
      unavailable?: undefined;
      email: string;
      status: 'pending' | 'active' | 'stopped';
      allowanceUsedMicros: number;
      allowanceMicros: number;
    };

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

export type AccountUseResult = { ok: true } | { ok: false; reason: 'not-signed-in' | 'projects-changed' };
