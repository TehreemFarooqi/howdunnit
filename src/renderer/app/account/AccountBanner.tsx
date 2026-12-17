import React, { useState } from 'react';
import { cleanIpcError } from '../../common/format';
import { Mark } from '../../common/design/Icon';
import { ACCOUNT_BANNERS, isAccountFailure, type AccountBlock, type BannerAction } from './account-view';
import { SignInInPlace } from './SignInInPlace';

const LABELS: Record<Exclude<BannerAction, 'sign-in'>, string> = {
  'own-keys': 'Use your own API keys',
  'sign-out': 'Sign out',
  retry: 'Try again',
};

/**
 * What Home, the Ask view and the meeting screen say when the account cannot be used: the sentence in the error style and the way
 * forward in the same place, with no trip to Settings. Sign in runs here (SignInInPlace); "Use your own API keys" opens Settings,
 * Answers on the own-key provider; Sign out and Try again act on the account at once.
 */
export function AccountBanner({
  block,
  onUseOwnKeys,
  onRetry,
  textId,
}: {
  block: AccountBlock;
  onUseOwnKeys: () => void;
  onRetry: () => void | Promise<void>;
  /** An id on the sentence, for a control that is greyed out by it to point at. */
  textId?: string;
}): React.JSX.Element {
  const { text, actions } = ACCOUNT_BANNERS[block];
  const failure = isAccountFailure(block);
  // A press that is still working says so and ignores a second press; a refusal (Sign out while a meeting runs) is said in a sentence.
  const [busy, setBusy] = useState<BannerAction | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const run = async (a: Exclude<BannerAction, 'sign-in'>): Promise<void> => {
    if (a === 'own-keys') return onUseOwnKeys();
    if (busy !== null) return;
    setBusy(a);
    setFailed(null);
    try {
      if (a === 'retry') await onRetry();
      else await window.howdunnit.accountSignOut();
    } catch (err) {
      setFailed(cleanIpcError(err));
    } finally {
      setBusy(null);
    }
  };
  const buttons = actions
    .filter((a): a is Exclude<BannerAction, 'sign-in'> => a !== 'sign-in')
    .map((a) => (
      <button
        key={a}
        type="button"
        className={a === 'own-keys' ? 'hd-btn hd-btn--link hd-btn--sm' : 'hd-btn hd-btn--secondary hd-btn--sm'}
        data-testid={`account-${a}`}
        aria-disabled={busy === a ? true : undefined}
        onClick={() => void run(a)}
      >
        {LABELS[a]}
      </button>
    ));
  return (
    <div className="home__key home__key--account" data-testid="account-banner" data-block={block}>
      {failure ? (
        <p className="body-s hd-error home__key-text" role="alert" id={textId} data-testid="account-banner-text">
          <Mark kind="cross" size={14} />
          <span>{text}</span>
        </p>
      ) : (
        <p className="body-s hd-muted home__key-text" role="status" id={textId} data-testid="account-banner-text">
          <span>{text}</span>
        </p>
      )}
      {failed !== null && (
        <p className="body-s hd-error" role="alert" data-testid="account-banner-failed">
          <Mark kind="cross" size={14} />
          <span>{failed}</span>
        </p>
      )}
      <div className="home__key-actions">
        {actions.includes('sign-in') ? <SignInInPlace>{buttons}</SignInInPlace> : buttons}
      </div>
    </div>
  );
}
