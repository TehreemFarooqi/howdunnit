import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { AccountStatus, ProviderInfo } from '../../../shared/types';
import { autoUseNow } from '../setup/setup-steps';
import { isAccountProviderId } from '../../../shared/providers';
import { Mark } from '../../common/design/Icon';
import { cleanIpcError } from '../../common/format';
import { SettingsGroup } from './controls';
import { HostedConfirm } from './HostedConfirm';
import {
  CLOSED,
  CODE_ERRORS,
  CODE_MAX_LENGTH,
  afterConfirmClose,
  focusRequest,
  type FocusRequest,
  codeToSend,
  confirmOpenCount,
  accountState,
  codeErrorSentence,
  unavailableSentence,
  confirmUse,
  useAccountAtOnce,
  openConfirm,
  setupAccountStatus,
  SIGNED_OUT,
  nextSignInProgress,
  watchSignInExpiry,
  type SignInEvent,
  type SignInProgress,
  type ConfirmState,
} from './account-flow';

/** Whether the provider list has the account: main lists it in the Store build only, so the GitHub build never draws any of this. */
export const hasAccountProvider = (providers: readonly ProviderInfo[]): boolean =>
  providers.some((p) => isAccountProviderId(p.id));

export interface AccountPanelViewProps {
  /** Null until the first answer from main. */
  status: AccountStatus | null;
  /** Why the state could not be read, or null. */
  statusError: string | null;
  /** Answers already use the account. */
  inUse: boolean;
  code: string;
  onCode: (v: string) => void;
  /** Why the last code was refused, or null. */
  codeError: string | null;
  /** A request is on its way (a sign-in, a code, a sign-out). */
  busy: boolean;
  /** An error from the sign-in, sign-out or opening the confirmation. */
  actionError: string | null;
  /** The sign-in was started and the person may paste the code. */
  signInStarted: boolean;
  /** The sign-in ran out of time before it was finished: the panel says so and Sign in starts a new one. */
  signInExpired?: boolean;
  onSignIn: () => void;
  onUseCode: () => void;
  onSignOut: () => void;
  onUse: () => void;
  /** Asks for the state again. */
  onRetry: () => void;
  /** Where focus returns when the confirmation closes. */
  useButtonRef?: React.Ref<HTMLButtonElement>;
  signOutRef?: React.Ref<HTMLButtonElement>;
  signInRef?: React.Ref<HTMLButtonElement>;
  /** `settings` (the default) draws the panel as a group of fields; `plain` is first-run setup's sign-in on the welcome page, with no group or field grid. */
  layout?: 'settings' | 'plain';
  /** Leaves out the line that tells a signed-out person what signing in does, where the page already says it (the welcome page). */
  hideIntro?: boolean;
}

/** The panel's frame: Settings' titled group, or a plain column in first-run setup. */
function Frame({ plain, children }: { plain: boolean; children: React.ReactNode }): React.JSX.Element {
  return plain ? (
    <div className="app-account">{children}</div>
  ) : (
    <SettingsGroup title="Howdunnit account">{children}</SettingsGroup>
  );
}

function ErrorLine({ id, text }: { id?: string; text: string | null }): React.JSX.Element | null {
  if (!text) return null;
  return (
    <p id={id} className="hd-error body-s key-error" role="alert">
      <Mark kind="cross" size={14} /> {text}
    </p>
  );
}

/** What the account panel shows, drawn from its inputs only. */
export function AccountPanelView(p: AccountPanelViewProps): React.JSX.Element {
  const codeId = useId();
  const codeErrorId = useId();
  const reasonId = useId();
  const { status } = p;
  const plain = p.layout === 'plain';
  /** A control on its own line: the settings grid's field, or bare in the plain layout. */
  const field = (node: React.ReactNode): React.ReactNode => (plain ? node : <div className="field">{node}</div>);
  // One live region, the same element in every state and always in the same place, so a change inside it is announced.
  // It holds a short announcement and is not drawn; what the eye reads is drawn in the group.
  const frame = (announce: string, rest: React.ReactNode): React.JSX.Element => (
    <Frame plain={plain}>
      <span className="hd-visually-hidden" role="status" aria-live="polite">
        {announce}
      </span>
      {rest}
    </Frame>
  );

  if (status === null) {
    return frame(
      '',
      <>
        {p.statusError ? (
          <>
            <ErrorLine text={p.statusError} />
            {field(
              <button className="hd-btn hd-btn--secondary hd-btn--sm" disabled={p.busy} onClick={p.onRetry}>
                Try again
              </button>,
            )}
          </>
        ) : (
          <p className="body-s hd-muted">Loading the account.</p>
        )}
      </>,
    );
  }

  if (!status.signedIn) {
    return frame(
      p.signInExpired ? CODE_ERRORS.expired : p.signInStarted ? 'Waiting for your browser.' : '',
      <>
        {!p.hideIntro && (
          <p className="body-s hd-muted">
            Sign in to answer questions through your Howdunnit account, with no API key of your own.
          </p>
        )}
        {field(
          <button
            ref={p.signInRef}
            className="hd-btn hd-btn--primary hd-btn--sm"
            disabled={p.busy}
            onClick={p.onSignIn}
          >
            {p.signInStarted && !p.signInExpired ? 'Open the sign-in page again' : 'Sign in'}
          </button>,
        )}
        {p.signInExpired && <ErrorLine text={CODE_ERRORS.expired} />}
        {p.signInStarted && !p.signInExpired && (
          <p className="body-s hd-muted">
            Waiting for you to finish in your browser. If this window does not pick it up, paste the code below.
          </p>
        )}
        {field(
          <>
            {!plain && (
              <label className="hd-label" htmlFor={codeId}>
                Paste code
              </label>
            )}
            <div className={plain ? 'row app-account__code' : 'row'}>
              {plain && (
                <label className="hd-label" htmlFor={codeId}>
                  Paste code
                </label>
              )}
              <input
                id={codeId}
                className="hd-field"
                type="text"
                maxLength={CODE_MAX_LENGTH}
                autoComplete="off"
                spellCheck={false}
                value={p.code}
                aria-invalid={p.codeError ? true : undefined}
                aria-describedby={p.codeError ? codeErrorId : undefined}
                onChange={(e) => p.onCode(e.target.value)}
              />
              <button
                className="hd-btn hd-btn--secondary hd-btn--sm"
                disabled={p.code.trim() === '' || p.busy}
                onClick={p.onUseCode}
              >
                Use code
              </button>
            </div>
            <ErrorLine id={codeErrorId} text={p.codeError} />
          </>,
        )}
        <ErrorLine text={p.actionError} />
      </>,
    );
  }

  // A session is stored but its state could not be read (a pause, a refusal, no network): Sign out stays, so nobody is stuck with it.
  if (status.unavailable !== undefined) {
    return frame(
      unavailableSentence(status.unavailable),
      <>
        <p className="body-s hd-muted">{unavailableSentence(status.unavailable)}</p>
        {field(
          <div className="row">
            <button className="hd-btn hd-btn--secondary hd-btn--sm" disabled={p.busy} onClick={p.onRetry}>
              Try again
            </button>
            <button
              ref={p.signOutRef}
              className="hd-btn hd-btn--secondary hd-btn--sm"
              disabled={p.busy}
              onClick={p.onSignOut}
            >
              Sign out
            </button>
          </div>,
        )}
        <ErrorLine text={p.actionError} />
      </>,
    );
  }

  const state = accountState(status.status);
  return frame(
    'Signed in.',
    <>
      <p className="body-s">
        Signed in as <strong>{status.email}</strong>
      </p>
      <p className="body-s hd-muted">{`Account: ${state.line}`}</p>
      {p.inUse && <p className="body-s hd-muted">Answers use this account.</p>}
      {field(
        <>
          <div className="row">
            {!p.inUse && (
              <button
                ref={p.useButtonRef}
                className="hd-btn hd-btn--primary hd-btn--sm"
                disabled={!state.canUse || p.busy}
                aria-describedby={state.reason ? reasonId : undefined}
                onClick={p.onUse}
              >
                Use Howdunnit account for answers
              </button>
            )}
            <button
              ref={p.signOutRef}
              className="hd-btn hd-btn--secondary hd-btn--sm"
              disabled={p.busy}
              onClick={p.onSignOut}
            >
              Sign out
            </button>
          </div>
          {!p.inUse && state.reason && (
            <p id={reasonId} className="hint">
              {state.reason}
            </p>
          )}
        </>,
      )}
      <ErrorLine text={p.actionError} />
    </>,
  );
}

/**
 * The Howdunnit account in Settings, Answers: sign in, paste a code, see the account, and switch answers to it after the confirmation.
 * Draws nothing unless the provider list has the account and it is the provider chosen on this screen.
 */
export function AccountPanel({
  providers,
  listed,
  chosen,
  inUse,
  onStatus,
  layout,
  startIntent,
  autoUse,
  hideIntro,
}: {
  /** The provider list, which says whether the account is offered. Left out when `listed` says so. */
  providers?: readonly ProviderInfo[];
  /** Whether the account is offered, when the caller knows it without the list (first-run setup, from the build). */
  listed?: boolean;
  chosen: boolean;
  inUse: boolean;
  /** First-run setup draws the panel plain; Settings leaves this out. */
  layout?: 'settings' | 'plain';
  /** First-run setup: once, when the panel first reads that nobody is signed in, starts the sign-in with this intent. */
  startIntent?: 'sign-up' | 'sign-in';
  /** First-run setup: when the account is active and answers do not use it yet, use it at once if no project is prepared. */
  autoUse?: boolean;
  /** First-run setup: the page around the panel already says what signing in does. */
  hideIntro?: boolean;
  /** Told the account state as it is read (null until the first answer), so first-run setup knows when it may go on. */
  onStatus?: (status: AccountStatus | null) => void;
}): React.JSX.Element | null {
  const available = (listed ?? hasAccountProvider(providers ?? [])) && chosen;
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<SignInProgress>('idle');
  const step = (e: SignInEvent): void => setProgress((p) => nextSignInProgress(p, e));
  const [confirm, setConfirm] = useState<ConfirmState>(CLOSED);
  const [openCount, setOpenCount] = useState(0);
  const useButton = useRef<HTMLButtonElement>(null);
  const signOutButton = useRef<HTMLButtonElement>(null);
  const signInButton = useRef<HTMLButtonElement>(null);
  const [pendingFocus, setPendingFocus] = useState<FocusRequest | null>(null);
  const [settled, setSettled] = useState(0);
  const show = (next: ConfirmState): void => {
    setOpenCount((n) => confirmOpenCount(n, confirm, next));
    setConfirm(next);
  };

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const read = await window.howdunnit.accountStatus();
      // The hand-back can arrive before the sign-in call has returned: a read that shows signed in ends the waiting.
      step(read.signedIn ? 'read-signed-in' : 'read-signed-out');
      setStatus(read);
      setStatusError(null);
    } catch (err) {
      setStatusError(cleanIpcError(err));
    } finally {
      setSettled((n) => n + 1);
    }
  }, []);

  useEffect(() => {
    onStatus?.(status);
  }, [status]);

  // Focus the control that stands in for the one that opened the dialog, once the panel has drawn it.
  useEffect(() => {
    const r = focusRequest(
      pendingFocus,
      { signOut: signOutButton.current !== null, signIn: signInButton.current !== null },
      settled,
    );
    if (r.focus) (r.focus === 'sign-out' ? signOutButton : signInButton).current?.focus();
    if (!r.keep) setPendingFocus(null);
  }, [pendingFocus, status, inUse, settled]);

  // Focus that moves anywhere else (the person's own move) cancels the request.
  useEffect(() => {
    if (!pendingFocus) return;
    const drop = (): void => setPendingFocus(null);
    document.addEventListener('focusin', drop);
    return () => document.removeEventListener('focusin', drop);
  }, [pendingFocus]);

  useEffect(() => {
    if (!available) return;
    void refresh();
    return window.howdunnit.onAccountChanged(() => void refresh());
  }, [available, refresh]);

  /** Runs one account request: busy while it is on its way, its failure shown as a sentence. */
  const act = async (run: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setActionError(null);
    try {
      await run();
    } catch (err) {
      setActionError(cleanIpcError(err));
    } finally {
      setBusy(false);
    }
  };

  // Counts down the time main gave this sign-in; a newer sign-in, a sign-in that finished and leaving the page all end it.
  const expiry = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (progress !== 'waiting') {
      expiry.current?.();
      expiry.current = null;
    }
  }, [progress]);
  useEffect(() => () => expiry.current?.(), []);

  const signIn = (intent?: 'sign-up' | 'sign-in'): Promise<void> =>
    act(async () => {
      setCodeError(null);
      try {
        const started = intent ? await window.howdunnit.accountSignIn(intent) : await window.howdunnit.accountSignIn();
        expiry.current?.();
        expiry.current = watchSignInExpiry(started.expiresInMs, () => step('expired'));
      } catch (err) {
        step('start-failed'); // a refused or failed sign-in leaves the waiting state
        throw err;
      }
      step('started');
    });

  // Setup asks for a sign-in on arrival: once per mount, after the first read shows nobody is signed in.
  const startedIntent = useRef(false);
  useEffect(() => {
    if (!available || !startIntent || startedIntent.current || status === null) return;
    startedIntent.current = true;
    if (!status.signedIn) void signIn(startIntent);
  }, [available, startIntent, status]);

  const afterUsed = (outcome: Awaited<ReturnType<typeof confirmUse>>): void | Promise<void> => {
    if (outcome.kind === 'stay') return;
    setPendingFocus({
      target: afterConfirmClose(outcome.kind === 'used' ? 'used' : 'signed-out') as 'sign-out' | 'sign-in',
      since: settled,
    });
    if (outcome.kind === 'signed-out') {
      setActionError(SIGNED_OUT);
      return refresh();
    }
  };

  // Setup uses the account at once when no prepared project would be sent through it; otherwise the button and its dialog stay.
  const triedUse = useRef(false);
  useEffect(() => {
    if (!available || !autoUse) return;
    const s = setupAccountStatus(status);
    if (s !== 'active' && s !== 'pending') {
      triedUse.current = false;
      return;
    }
    if (!autoUseNow({ status: s, inUse, tried: triedUse.current })) return;
    triedUse.current = true;
    void act(async () => {
      const outcome = await useAccountAtOnce(window.howdunnit);
      if (outcome.kind === 'needs-confirmation') return;
      if (outcome.kind === 'stay') {
        const st = outcome.state;
        setActionError((st.step === 'open' && (st.error ?? st.notice)) || null);
      } else if (outcome.kind !== 'used') await afterUsed(outcome);
    });
  }, [available, autoUse, status, inUse]);

  if (!available) return null;

  const useCode = (): Promise<void> =>
    act(async () => {
      setCodeError(null);
      const r = await window.howdunnit.accountPasteCode(codeToSend(code));
      if (r.ok) {
        setCode('');
        step('read-signed-in'); // a good code means signed in, even if the read below fails
        await refresh();
      } else setCodeError(codeErrorSentence(r.reason));
    });

  const closeConfirm = (): void => {
    setConfirm(CLOSED);
    if (afterConfirmClose('cancelled') === 'opener') useButton.current?.focus();
  };

  const openUse = (): Promise<void> =>
    act(async () => {
      const r = await openConfirm(window.howdunnit);
      if ('error' in r) setActionError(r.error);
      else show(r.state);
    });

  const confirmed = async (): Promise<void> => {
    if (confirm.step !== 'open') return;
    const shown = confirm.projects;
    setConfirm({ step: 'submitting', projects: shown });
    const outcome = await confirmUse(window.howdunnit, shown);
    if (outcome.kind === 'stay') show(outcome.state);
    else {
      setConfirm(CLOSED);
      await afterUsed(outcome);
    }
  };

  return (
    <>
      <AccountPanelView
        status={status}
        statusError={statusError}
        inUse={inUse}
        code={code}
        onCode={(v) => {
          setCode(v);
          setCodeError(null);
        }}
        codeError={codeError}
        busy={busy}
        actionError={actionError}
        signInStarted={progress === 'waiting'}
        signInExpired={progress === 'expired'}
        onSignIn={() => void signIn(startIntent)}
        layout={layout}
        hideIntro={hideIntro}
        onUseCode={() => void useCode()}
        onSignOut={() =>
          void act(() => {
            step('signed-out');
            return window.howdunnit.accountSignOut().then(() => refresh());
          })
        }
        onUse={() => void openUse()}
        onRetry={() => void act(() => refresh())}
        useButtonRef={useButton}
        signOutRef={signOutButton}
        signInRef={signInButton}
      />
      {confirm.step !== 'closed' && (
        <HostedConfirm
          projects={confirm.projects}
          notice={confirm.step === 'open' ? confirm.notice : null}
          error={confirm.step === 'open' ? confirm.error : null}
          submitting={confirm.step === 'submitting'}
          onConfirm={() => void confirmed()}
          onCancel={closeConfirm}
          focusKey={openCount}
        />
      )}
    </>
  );
}
