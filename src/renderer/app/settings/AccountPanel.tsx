import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { PlanMeters } from './PlanMeters';
import { PlanStep } from '../plans/PlanStep';
import { billingLineOf } from './plan-meters';
import { blocksCheckout } from '../plans/plan-step';
import type { AccountStatus, ProviderInfo } from '../../../shared/types';
import { isAccountProviderId } from '../../../shared/providers';
import { Mark } from '../../common/design/Icon';
import { cleanIpcError } from '../../common/format';
import { SettingsGroup } from './controls';
import { ACCOUNT_BANNERS } from '../account/account-view';
import {
  SIGN_IN_LABEL,
  endsSignIn,
  signInLabel,
  CODE_MAX_LENGTH,
  focusRequest,
  settleFocusRequest,
  type FocusRequest,
  codeToSend,
  accountLine,
  codeErrorSentence,
  unavailableSentence,
  nextSignInProgress,
  watchSignInExpiry,
  type SignInEvent,
  type SignInProgress,
  planStepOpen,
} from './account-flow';

/** Whether the provider list has the account: main lists it in the Store build only, so the GitHub build never draws any of this. */
export const hasAccountProvider = (providers: readonly ProviderInfo[]): boolean =>
  providers.some((p) => isAccountProviderId(p.id));

export interface AccountPanelViewProps {
  /** Null until the first answer from main. */
  status: AccountStatus | null;
  /** Why the state could not be read, or null. */
  statusError: string | null;
  code: string;
  onCode: (v: string) => void;
  /** Why the last code was refused, or null. */
  codeError: string | null;
  /** A request is on its way (a sign-in, a code, a sign-out). */
  busy: boolean;
  /** An error from the sign-in, sign-out or opening a page of the website. */
  actionError: string | null;
  /** The sign-in was started and the person may paste the code. */
  signInStarted: boolean;
  /** The sign-in is over (its code was refused or it ran out of time): `codeError` says why and the sign-in button starts a new one. */
  signInEnded?: boolean;
  /** What the button that starts a sign-in says: Sign in, or Create account when that was the intent. */
  signInLabel?: string;
  /** A link beside the sign-in button (Back on the welcome page, Cancel in a banner). */
  back?: { label: string; onClick: () => void; testId?: string };
  openAgainRef?: React.Ref<HTMLButtonElement>;
  onSignIn: () => void;
  onUseCode: () => void;
  onSignOut: () => void;
  /** Asks for the state again. */
  onRetry: () => void;
  signOutRef?: React.Ref<HTMLButtonElement>;
  signInRef?: React.Ref<HTMLButtonElement>;
  /** `settings` (the default) draws the panel as a group of fields; `plain` is first-run setup's sign-in on the welcome page, with no group or field grid. */
  layout?: 'settings' | 'plain';
  /** Opens the plan step. Given, a pending account is offered Choose a plan. */
  onChoosePlan?: () => void;
  /** Opens the account page on the website. Given, an account with a subscription is offered Manage account. */
  onManageAccount?: () => void;
  /** The plan step, drawn in the panel while it is open. */
  planStep?: React.ReactNode;
  choosePlanRef?: React.Ref<HTMLButtonElement>;
  manageAccountRef?: React.Ref<HTMLButtonElement>;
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

/** A button that is busy keeps focus: it is marked aria-disabled and does nothing, instead of being disabled (which drops focus to the page). */
const busyProps = (busy: boolean, onClick: () => void): React.ButtonHTMLAttributes<HTMLButtonElement> => ({
  'aria-disabled': busy ? true : undefined,
  onClick: busy ? undefined : onClick,
});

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

  const back = p.back && (
    <button
      type="button"
      className="hd-btn hd-btn--link hd-btn--sm"
      data-testid={p.back.testId}
      onClick={p.back.onClick}
    >
      {p.back.label}
    </button>
  );
  if (status === null) {
    return frame(
      '',
      <>
        {p.statusError ? (
          <>
            <ErrorLine text={p.statusError} />
            {field(
              <button className="hd-btn hd-btn--secondary hd-btn--sm" {...busyProps(p.busy, p.onRetry)}>
                Try again
              </button>,
            )}
          </>
        ) : (
          <p className="body-s hd-muted">Loading the account.</p>
        )}
        {back && field(<div className="row">{back}</div>)}
      </>,
    );
  }

  if (!status.signedIn) {
    const label = p.signInLabel ?? SIGN_IN_LABEL;
    const waiting = p.signInStarted;
    const ended = !waiting && p.signInEnded === true && p.codeError !== null;
    return frame(
      waiting ? 'Waiting for your browser.' : ended ? p.codeError! : '',
      <>
        {!p.hideIntro && !waiting && (
          <p className="body-s hd-muted">
            Sign in to answer questions through your Howdunnit account, with no API key of your own.
          </p>
        )}
        {waiting ? (
          <>
            <p className="app-account__waiting body-s">
              <span className="app-account__dot" aria-hidden="true" />
              Finish signing in in your browser.
            </p>
            {field(
              <div className="row">
                <button
                  ref={p.openAgainRef}
                  type="button"
                  className="hd-btn hd-btn--link hd-btn--sm"
                  {...busyProps(p.busy, p.onSignIn)}
                >
                  Open the sign-in page again
                </button>
                {back}
              </div>,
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
                    disabled={p.code.trim() === ''}
                    {...busyProps(p.busy, p.onUseCode)}
                  >
                    Use code
                  </button>
                </div>
                <ErrorLine id={codeErrorId} text={p.codeError} />
              </>,
            )}
          </>
        ) : (
          <>
            {ended && <ErrorLine id={codeErrorId} text={p.codeError} />}
            {field(
              <div className="row">
                <button
                  ref={p.signInRef}
                  className="hd-btn hd-btn--primary hd-btn--sm"
                  aria-describedby={ended ? codeErrorId : undefined}
                  {...busyProps(p.busy, p.onSignIn)}
                >
                  {label}
                </button>
                {back}
              </div>,
            )}
          </>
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
            <button className="hd-btn hd-btn--secondary hd-btn--sm" {...busyProps(p.busy, p.onRetry)}>
              Try again
            </button>
            <button
              ref={p.signOutRef}
              className="hd-btn hd-btn--secondary hd-btn--sm"
              {...busyProps(p.busy, p.onSignOut)}
            >
              Sign out
            </button>
          </div>,
        )}
        <ErrorLine text={p.actionError} />
      </>,
    );
  }

  // A stopped account: say so, and offer Sign out. Answers go through the account, so nothing else is on offer.
  if (status.status === 'stopped') {
    return frame(
      ACCOUNT_BANNERS.stopped.text,
      <>
        <p className="body-s">
          Signed in as <strong>{status.email}</strong>
        </p>
        <p className="body-s" data-testid="account-stopped">
          {ACCOUNT_BANNERS.stopped.text}
        </p>
        <div className="row">
          <button
            ref={p.signOutRef}
            className="hd-btn hd-btn--secondary hd-btn--sm"
            {...busyProps(p.busy, p.onSignOut)}
          >
            Sign out
          </button>
        </div>
        <ErrorLine text={p.actionError} />
      </>,
    );
  }

  const billing = billingLineOf(status.billing);
  return frame(
    'Signed in.',
    <>
      <p className="body-s">
        Signed in as <strong>{status.email}</strong>
      </p>
      <p className="body-s hd-muted">{`Account: ${accountLine(status.status)}`}</p>
      {status.status === 'active' ? <PlanMeters status={status} /> : null}
      {status.status === 'pending' && blocksCheckout({ ...status }) && (
        <p className="body-s" data-testid="plan-subscribed">
          This account has a subscription. Use Manage account to manage it.
        </p>
      )}
      {billing && (
        <p className="body-s plan-billing" data-testid="plan-billing">
          {billing.label} <time dateTime={billing.iso}>{billing.date}</time>
        </p>
      )}
      {field(
        <>
          <div className="row">
            {status.status === 'pending' && p.onChoosePlan && !blocksCheckout({ ...status }) && (
              <button
                ref={p.choosePlanRef}
                className="hd-btn hd-btn--primary hd-btn--sm"
                {...busyProps(p.busy, p.onChoosePlan)}
              >
                Choose a plan
              </button>
            )}
            {status.billing && p.onManageAccount && (
              <button
                ref={p.manageAccountRef}
                className="hd-btn hd-btn--secondary hd-btn--sm"
                {...busyProps(p.busy, p.onManageAccount)}
              >
                Manage account
              </button>
            )}
            <button
              ref={p.signOutRef}
              className="hd-btn hd-btn--secondary hd-btn--sm"
              {...busyProps(p.busy, p.onSignOut)}
            >
              Sign out
            </button>
          </div>
        </>,
      )}
      <ErrorLine text={p.actionError} />
      {p.planStep}
    </>,
  );
}

/**
 * The Howdunnit account in Settings, Answers: sign in, paste a code, see the account and its plan. Answers always go through it.
 * Draws nothing unless the build offers the account.
 */
export function AccountPanel({
  providers,
  listed,
  onStatus,
  layout,
  startIntent,
  hideIntro,
  back,
}: {
  /** The provider list, which says whether the account is offered. Left out when `listed` says so. */
  providers?: readonly ProviderInfo[];
  /** Whether the account is offered, when the caller knows it without the list (first-run setup, from the build). */
  listed?: boolean;
  /** First-run setup draws the panel plain; Settings leaves this out. */
  layout?: 'settings' | 'plain';
  /** First-run setup: once, when the panel first reads that nobody is signed in, starts the sign-in with this intent. */
  startIntent?: 'sign-up' | 'sign-in';
  /** First-run setup: the page around the panel already says what signing in does. */
  hideIntro?: boolean;
  /** A link in the action row beside the sign-in button (Back on the welcome page, Cancel in a banner). */
  back?: { label: string; onClick: () => void; testId?: string };
  /** Told the account state as it is read (null until the first answer), so first-run setup knows when it may go on. */
  onStatus?: (status: AccountStatus | null) => void;
}): React.JSX.Element | null {
  const available = listed ?? hasAccountProvider(providers ?? []);
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<SignInProgress>('idle');
  const step = (e: SignInEvent): void => setProgress((p) => nextSignInProgress(p, e));
  const signOutButton = useRef<HTMLButtonElement>(null);
  const signInButton = useRef<HTMLButtonElement>(null);
  const openAgainButton = useRef<HTMLButtonElement>(null);
  const choosePlanButton = useRef<HTMLButtonElement>(null);
  const manageAccountButton = useRef<HTMLButtonElement>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const label = signInLabel(startIntent);
  const [pendingFocus, setPendingFocus] = useState<FocusRequest | null>(null);
  const [settled, setSettled] = useState(0);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const read = await window.howdunnit.accountStatus();
      // The hand-back can arrive before the sign-in call has returned: a read that shows signed in ends the waiting.
      step(read.signedIn ? 'read-signed-in' : 'read-signed-out');
      if (!read.signedIn && read.signInFailed) {
        setCodeError(codeErrorSentence(read.signInFailed, label));
        step('code-spent'); // the browser handed the sign-in back and it failed: only a new sign-in can work
      }
      setStatus(read);
      setStatusError(null);
    } catch (err) {
      setStatusError(cleanIpcError(err));
    } finally {
      setSettled((n) => n + 1);
    }
  }, [label]);

  useEffect(() => {
    onStatus?.(status);
  }, [status]);

  // A sign-out ends the plan step for good: a later sign-in must not find it open.
  useEffect(() => {
    if (planOpen && !planStepOpen(planOpen, status)) setPlanOpen(false);
  }, [planOpen, status]);

  // Focus the control that stands in for the one that was pressed, once the panel has drawn it.
  useEffect(() => {
    const r = focusRequest(
      pendingFocus,
      {
        signOut: signOutButton.current !== null,
        signIn: signInButton.current !== null,
        plan: (choosePlanButton.current ?? manageAccountButton.current) !== null,
      },
      settled,
    );
    if (r.focus === 'plan') (choosePlanButton.current ?? manageAccountButton.current)?.focus();
    else if (r.focus) (r.focus === 'sign-out' ? signOutButton : signInButton).current?.focus();
    // Clear what this draw saw, not what is held by now: a request made after this draw began is for the next one.
    setPendingFocus((now) => settleFocusRequest(now, pendingFocus, r.keep));
  }, [pendingFocus, status, settled]);

  // The control that was pressed is gone when the panel changes state (Sign in becomes the waiting row, Use code leaves with the field):
  // focus goes to what stands in its place, never to the page body. Focus the person moved elsewhere is left where it is.
  const shownProgress = useRef(progress);
  useEffect(() => {
    const was = shownProgress.current;
    shownProgress.current = progress;
    if (was === progress) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    if (progress === 'waiting') openAgainButton.current?.focus();
    else if (progress === 'ended') signInButton.current?.focus();
  }, [progress]);

  // Focus that moves anywhere else (the person's own move) cancels the request.
  useEffect(() => {
    if (!pendingFocus) return;
    const drop = (): void => setPendingFocus((now) => settleFocusRequest(now, pendingFocus, false));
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
      step('started'); // the call returns only once the browser has opened, which takes seconds when it was not running
      try {
        const started = intent ? await window.howdunnit.accountSignIn(intent) : await window.howdunnit.accountSignIn();
        expiry.current?.();
        expiry.current = watchSignInExpiry(started.expiresInMs, () => {
          setCodeError(codeErrorSentence('expired', label));
          step('expired');
        });
      } catch (err) {
        step('start-failed'); // a refused or failed sign-in leaves the waiting state
        throw err;
      }
      step('started');
      await refresh(); // the hand-back can fail before this call has returned, as it can succeed: ask how it stands now
    });

  // Setup asks for a sign-in on arrival: once per mount, after the first read shows nobody is signed in.
  const startedIntent = useRef(false);
  useEffect(() => {
    if (!available || !startIntent || startedIntent.current || status === null) return;
    startedIntent.current = true;
    if (!status.signedIn) void signIn(startIntent);
  }, [available, startIntent, status]);

  if (!available) return null;

  const useCode = (): Promise<void> =>
    act(async () => {
      setCodeError(null);
      const r = await window.howdunnit.accountPasteCode(codeToSend(code));
      if (r.ok) {
        setCode('');
        step('read-signed-in'); // a good code means signed in, even if the read below fails
        setPendingFocus({ target: 'sign-out', since: settled });
        await refresh();
      } else {
        setCodeError(codeErrorSentence(r.reason, label));
        if (endsSignIn(r.reason)) step('code-spent'); // the code is spent: only a new sign-in can work
      }
    });

  /** The plan step is over: paid for (the state is read again, so the panel shows the plan) or left. Focus goes to what stands in the opener's place. */
  const closePlan = async (paid: boolean): Promise<void> => {
    setPlanOpen(false);
    // Focus waits for the read to settle and the panel to draw its result (see focusRequest), so it lands on a control that stays.
    setPendingFocus({ target: 'plan', since: paid ? settled : settled - 1 });
    if (paid) await refresh();
  };

  return (
    <AccountPanelView
      status={status}
      statusError={statusError}
      code={code}
      onCode={(v) => {
        setCode(v);
        setCodeError(null);
      }}
      codeError={codeError}
      busy={busy}
      actionError={actionError}
      signInStarted={progress === 'waiting'}
      signInEnded={progress === 'ended'}
      signInLabel={label}
      back={back}
      openAgainRef={openAgainButton}
      onSignIn={() => void signIn(startIntent)}
      layout={layout}
      hideIntro={hideIntro}
      onUseCode={() => void useCode()}
      onSignOut={() =>
        void act(() => {
          step('signed-out');
          setCodeError(null);
          setPendingFocus({ target: 'sign-in', since: settled });
          return window.howdunnit.accountSignOut().then(() => refresh());
        })
      }
      onRetry={() => void act(() => refresh())}
      signOutRef={signOutButton}
      signInRef={signInButton}
      {...(layout === 'plain'
        ? {}
        : {
            onChoosePlan: () => setPlanOpen(true),
            onManageAccount: () => void act(() => window.howdunnit.accountOpenWeb('account')),
            choosePlanRef: choosePlanButton,
            manageAccountRef: manageAccountButton,
            planStep: planStepOpen(planOpen, status) ? (
              <PlanStep onFunded={() => void closePlan(true)} onCancel={() => void closePlan(false)} />
            ) : null,
          })}
    />
  );
}
