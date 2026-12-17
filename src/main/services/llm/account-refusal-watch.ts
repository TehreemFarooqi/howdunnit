import { accountReasonOfResponse } from '../../../shared/account-reasons';

// A request through the account that the server refuses as signed out means the session this PC holds is no longer one. Main finds that
// out here, from the one fetch every account request goes through, and has the account state read again once (which clears the token
// and tells the pages when the server no longer knows it). No page is told from here, and nothing of the response is kept.

/** The refusals that mean the account state the screens show is out of date: a session the server ended, a stopped account, a pause. */
const REREAD_ON: ReadonlySet<string> = new Set(['not_signed_in', 'account_stopped', 'hosted_paused']);

let watcher: (() => void) | null = null;

/** Sets what happens when a refusal as signed out is seen; null removes it. Set once at start, in the Store build only. */
export function onAccountSessionRefused(fn: (() => void) | null): void {
  watcher = fn;
}

/** Looks at one response from the account server. It reads a copy, so the caller still has the whole body. */
export async function noteAccountResponse(res: Response): Promise<void> {
  if (res.ok || watcher === null) return;
  if (res.status === 401) {
    watcher();
    return;
  }
  if (res.status < 400) return;
  try {
    const reason = await accountReasonOfResponse(res.clone());
    if (reason !== null && REREAD_ON.has(reason)) watcher?.();
  } catch {
    // A body that cannot be read says nothing.
  }
}
