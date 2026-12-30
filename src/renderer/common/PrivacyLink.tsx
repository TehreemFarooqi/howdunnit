import React, { useState } from 'react';
import { accountAvailable } from '../../shared/flavour';
import { Mark } from './design/Icon';
import { cleanIpcError } from './format';

/** Opens the website's privacy page in the browser and says why when it could not. */
export function openPrivacy(
  api: Pick<Window['howdunnit'], 'accountOpenWeb'>,
  say: (error: string | null) => void,
): Promise<void> {
  say(null);
  return api.accountOpenWeb('privacy').catch((err: unknown) => say(cleanIpcError(err)));
}

/** The link to the privacy page, for the account build only: the free build has no website of its own and no channel to open one. */
export function PrivacyLink(): React.JSX.Element | null {
  const [error, setError] = useState<string | null>(null);
  if (!accountAvailable()) return null;
  return (
    <div>
      <button
        type="button"
        className="hd-btn hd-btn--link hd-btn--sm"
        data-testid="privacy-link"
        onClick={() => void openPrivacy(window.howdunnit, setError)}
      >
        Privacy
      </button>
      {error && (
        <p className="hd-error body-s key-error" role="alert">
          <Mark kind="cross" size={14} /> {error}
        </p>
      )}
    </div>
  );
}
