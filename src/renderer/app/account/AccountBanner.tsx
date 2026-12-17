import React from 'react';
import { Mark } from '../../common/design/Icon';
import { ACCOUNT_BANNERS, type AccountBlock, type BannerAction } from './account-view';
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
  onRetry: () => void;
  /** An id on the sentence, for a control that is greyed out by it to point at. */
  textId?: string;
}): React.JSX.Element {
  const { text, actions } = ACCOUNT_BANNERS[block];
  const press = (a: Exclude<BannerAction, 'sign-in'>): (() => void) =>
    a === 'own-keys' ? onUseOwnKeys : a === 'retry' ? onRetry : () => void window.howdunnit.accountSignOut();
  const buttons = actions
    .filter((a): a is Exclude<BannerAction, 'sign-in'> => a !== 'sign-in')
    .map((a) => (
      <button
        key={a}
        type="button"
        className={a === 'own-keys' ? 'hd-btn hd-btn--link hd-btn--sm' : 'hd-btn hd-btn--secondary hd-btn--sm'}
        data-testid={`account-${a}`}
        onClick={press(a)}
      >
        {LABELS[a]}
      </button>
    ));
  return (
    <div className="home__key home__key--account" data-testid="account-banner" data-block={block}>
      <p className="body-s hd-error home__key-text" role="alert" id={textId} data-testid="account-banner-text">
        <Mark kind="cross" size={14} />
        <span>{text}</span>
      </p>
      <div className="home__key-actions">
        {actions.includes('sign-in') ? <SignInInPlace>{buttons}</SignInInPlace> : buttons}
      </div>
    </div>
  );
}
