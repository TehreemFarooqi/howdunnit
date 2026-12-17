import React, { useState } from 'react';
import { AccountPanel } from '../settings/AccountPanel';

/**
 * Sign in without leaving the screen: the Sign in button, and once it is pressed the account panel in a compact column beneath it,
 * which starts the sign-in at once and shows its waiting state, the code field and its errors. Cancel puts the button back. When the
 * sign-in lands, main tells the page the account changed and whoever draws this stops drawing it.
 */
export function SignInInPlace({
  children,
}: {
  /** Other buttons that sit beside Sign in while no sign-in is running. */
  children?: React.ReactNode;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  if (open) {
    return (
      <div className="home__signin" data-testid="signin-in-place">
        <AccountPanel
          listed
          chosen
          inUse
          layout="plain"
          startIntent="sign-in"
          autoUse
          hideIntro
          back={{ label: 'Cancel', onClick: () => setOpen(false) }}
        />
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        className="hd-btn hd-btn--primary hd-btn--sm"
        data-testid="account-sign-in"
        onClick={() => setOpen(true)}
      >
        Sign in
      </button>
      {children}
    </>
  );
}
