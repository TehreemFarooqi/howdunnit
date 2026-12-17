import { useCallback, useEffect, useRef, useState } from 'react';
import { accountAvailable } from '../../../shared/flavour';
import type { AccountStatus } from '../../../shared/types';
import { accountView, latestOnly, type AccountView } from './account-view';

/**
 * The account state every screen reacts to: read when the shell starts, when a screen that shows it comes up (`reloadKey`), and each time
 * main says it changed (sign-in, sign-out, a session the server ended). Reads nothing in the GitHub build or while answers use own keys.
 * `retry` reads once more, for the banner's Try again.
 */
export function useAccountView(
  provider: string,
  reloadKey: unknown,
): { view: AccountView; retry: () => Promise<void> } {
  const available = accountAvailable();
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const live = accountView({ available, provider, status: { signedIn: false } }) !== 'off';

  const reads = useRef(latestOnly());
  const read = useCallback(async (): Promise<void> => {
    const mine = reads.current.next();
    let next: AccountStatus;
    try {
      next = await window.howdunnit.accountStatus();
    } catch {
      next = { signedIn: true, unavailable: 'unreadable' };
    }
    if (reads.current.isLatest(mine)) setStatus(next);
  }, []);

  useEffect(() => {
    if (!live) {
      reads.current.next(); // a read still on its way is for an account that is no longer the answers provider
      setStatus(null);
      return;
    }
    void read();
    return window.howdunnit.onAccountChanged(() => void read());
  }, [live, read, reloadKey]);

  return { view: accountView({ available, provider, status }), retry: read };
}
