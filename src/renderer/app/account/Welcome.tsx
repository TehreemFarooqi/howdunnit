import React, { useEffect, useRef, useState } from 'react';
import { isAccountProviderId } from '../../../shared/providers';
import { afterSetupMove } from '../focus';
import { Strip } from '../home/EmptyHome';
import { AccountPanel } from '../settings/AccountPanel';
import { setupAccountStatus, type SetupAccountStatus } from '../settings/account-flow';
import { PANEL_CLOSED, finishesSetup } from '../setup/setup-steps';

/** Focuses the first control inside `root` once it is drawn (the panel reads the account first), trying again for a short while. */
function focusFirstControl(root: () => HTMLElement | null): void {
  let tries = 0;
  const attempt = (): void => {
    const target = root()?.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled])');
    if (target) {
      target.focus();
      return;
    }
    if (++tries < 60) requestAnimationFrame(attempt);
  };
  attempt();
}

/**
 * The welcome page: the film strip, Create account, Sign in, and "Use your own API keys". First-run setup shows it first, and Home shows
 * it when the account is the answers provider, nobody is signed in and there is no project to list. Sign-in runs on the page; once the
 * account is active (or pending) and answers use it, `onSignedIn` is called once and the caller moves on.
 */
export function Welcome({
  provider,
  onSignedIn,
  onOwnKeys,
  initialIntent,
  extra = null,
  testId = 'setup',
}: {
  /** The stored answers provider, to know whether answers already use the account. */
  provider: string;
  onSignedIn: () => void;
  onOwnKeys: () => void;
  /** Tests: open with the sign-in panel already in place. */
  initialIntent?: 'sign-up' | 'sign-in';
  /** Shown under the panel (setup's save error). */
  extra?: React.ReactNode;
  testId?: string;
}): React.JSX.Element {
  /** Set once Create account or Sign in was pressed: the panel then stands in place of the buttons. */
  const [intent, setIntent] = useState<'sign-up' | 'sign-in' | undefined>(initialIntent);
  const [account, setAccount] = useState<SetupAccountStatus>('signed-out');
  const signInButton = useRef<HTMLButtonElement>(null);
  const panelRoot = useRef<HTMLDivElement>(null);
  const inUse = isAccountProviderId(provider);

  const closePanel = (): void => {
    setIntent(PANEL_CLOSED.intent);
    setAccount(PANEL_CLOSED.account);
  };

  // A signed-in account ends the page: the caller goes on. Once only.
  const done = useRef(false);
  const accountDone = finishesSetup({ status: account, inUse });
  useEffect(() => {
    if (!accountDone || done.current) return;
    done.current = true;
    onSignedIn();
  }, [accountDone]);

  const panel = intent !== undefined;
  const moved = useRef<{ step: number; panel: boolean } | null>(null);
  useEffect(() => {
    const here = { step: 0, panel };
    const move = afterSetupMove(moved.current, here);
    if (move === 'panel')
      focusFirstControl(() => panelRoot.current?.querySelector<HTMLElement>('.app-account') ?? null);
    else if (move === 'sign-in') signInButton.current?.focus();
    moved.current = here;
  }, [panel]);

  return (
    <div className="home-empty" data-testid={testId}>
      <div className="home-empty__text">
        <h1 className="display-l" tabIndex={-1} data-view-heading>
          You dunnit. Now for the how.
        </h1>
        <p className="body hd-muted">
          Sign in and Howdunnit reads your project&apos;s code and its Claude Code and Cursor history, writes project
          notes, and answers questions about the project in your meetings. Your code is read on this PC; redacted parts
          go through Howdunnit&apos;s server to Anthropic.
        </p>
        {intent === undefined ? (
          <>
            <div className="app-setup__welcome">
              <button
                className="hd-btn hd-btn--primary"
                data-testid="welcome-create"
                onClick={() => setIntent('sign-up')}
              >
                Create account
              </button>
              <button
                ref={signInButton}
                className="hd-btn hd-btn--secondary"
                data-testid="welcome-sign-in"
                onClick={() => setIntent('sign-in')}
              >
                Sign in
              </button>
            </div>
            <button className="hd-btn hd-btn--link" data-testid="welcome-own-keys" onClick={onOwnKeys}>
              Use your own API keys
            </button>
          </>
        ) : (
          <div ref={panelRoot} className="home-empty__panel">
            <AccountPanel
              listed
              chosen
              inUse={inUse}
              layout="plain"
              startIntent={intent}
              autoUse
              hideIntro
              onStatus={(s) => setAccount(setupAccountStatus(s))}
            />
            {extra}
            <button className="hd-btn hd-btn--link" data-testid="welcome-back" onClick={closePanel}>
              Back
            </button>
          </div>
        )}
      </div>
      <Strip />
    </div>
  );
}
