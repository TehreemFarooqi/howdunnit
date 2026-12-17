import { useCallback, useEffect, useState } from 'react';
import { accountAvailable } from '../../../shared/flavour';
import type { AccountStatus } from '../../../shared/types';
import { accountView, type AccountView } from './account-view';

/**
 * The account state every screen reacts to: read when the shell starts, when a screen that shows it comes up (`reloadKey`), and each time
 * main says it changed (sign-in, sign-out, a session the server ended). Reads nothing in the GitHub build or while answers use own keys.
 * `retry` reads once more, for the banner's Try again.
 */
export function useAccountView(provider: string, reloadKey: unknown): { view: AccountView; retry: () => void } {
  const available = accountAvailable();
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const live = accountView({ available, provider, status: { signedIn: false } }) !== 'off';

  const read = useCallback(async (): Promise<void> => {
    try {
      setStatus(await window.howdunnit.accountStatus());
    } catch {
      setStatus({ signedIn: true, unavailable: 'unreadable' });
    }
  }, []);

  useEffect(() => {
    if (!live) {
      setStatus(null);
      return;
    }
    void read();
    return window.howdunnit.onAccountChanged(() => void read());
  }, [live, read, reloadKey]);

  return { view: accountView({ available, provider, status }), retry: () => void read() };
}
