import React, { useEffect, useId, useRef, useState } from 'react';
import { Mark } from '../../common/design/Icon';
import { cleanIpcError } from '../../common/format';
import { cycleIndex } from '../home/prepare-flow';
import { blocksCheckout, createPricingOpener, fundedStatus, watchForPlan } from './plan-step';

const FOCUSABLE = 'button:not(:disabled), [tabindex="0"]';

export interface PlanStepViewProps {
  /** `choose`: the one action. `waiting`: the browser holds the payment. `gave-up`: the wait ran out. */
  phase: 'choose' | 'waiting' | 'gave-up';
  /** The account the person is signed in with, shown so they buy with the same one. */
  email: string | null;
  /** The pricing page is being opened. */
  opening: boolean;
  error: string | null;
  /** The account already has a subscription: the action is replaced by a line and Manage account. */
  subscribed?: boolean;
  onOpenPricing: () => void;
  onManageAccount?: () => void;
  /** Cancel while choosing closes the step; Cancel while waiting goes back to the action. */
  onCancel: () => void;
  headingRef?: React.Ref<HTMLHeadingElement>;
  rootRef?: React.Ref<HTMLElement>;
}

/** What the plan step shows, drawn from its inputs only. */
export function PlanStepView(p: PlanStepViewProps): React.JSX.Element {
  const titleId = useId();
  const waiting = p.phase !== 'choose';
  const title = waiting ? 'Waiting for your payment' : 'Choose a plan';
  return (
    <div className="prepare-layer">
      <section
        ref={p.rootRef}
        className="hd-card plan-step"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="plan-step"
      >
        <h2 ref={p.headingRef} id={titleId} className="title plan-step__title" tabIndex={-1}>
          {title}
        </h2>

        {p.phase === 'waiting' && (
          <p className="plan-step__waiting body-s" role="status" data-testid="plan-waiting">
            <span className="app-account__dot" aria-hidden="true" />
            Finish paying in your browser. Howdunnit carries on when the payment arrives.
          </p>
        )}
        {p.phase === 'gave-up' && (
          <p className="body-s" role="status" data-testid="plan-gave-up">
            Howdunnit has not seen a payment yet. Cancel, then choose a plan again if you still want to pay.
          </p>
        )}

        {p.phase === 'choose' && p.subscribed && (
          <>
            <p className="body-s" role="status" data-testid="plan-subscribed">
              This account already has a subscription. Use Manage account to manage it.
            </p>
            <div className="plan-step__actions">
              <button type="button" className="hd-btn hd-btn--primary hd-btn--sm" onClick={p.onManageAccount}>
                Manage account
              </button>
            </div>
          </>
        )}
        {p.phase === 'choose' && !p.subscribed && (
          <>
            <p className="body-s" data-testid="plan-where">
              Plans are bought on the Howdunnit website.{' '}
              {p.email ? (
                <>
                  Sign in there with the account you use here: <strong>{p.email}</strong>.
                </>
              ) : (
                'Sign in there with the account you use here.'
              )}{' '}
              Howdunnit carries on when the payment arrives.
            </p>
            <div className="plan-step__actions">
              <button
                type="button"
                className="hd-btn hd-btn--primary hd-btn--sm"
                aria-disabled={p.opening ? true : undefined}
                onClick={p.opening ? undefined : p.onOpenPricing}
              >
                Open the pricing page
              </button>
            </div>
          </>
        )}

        {p.phase === 'choose' && p.error && (
          <p className="body-s hd-error plan-step__error" role="alert" data-testid="plan-error">
            <Mark kind="cross" size={14} />
            <span>{p.error}</span>
          </p>
        )}

        <div className="plan-step__actions">
          <button type="button" className="hd-btn hd-btn--link" data-testid="plan-cancel" onClick={p.onCancel}>
            Cancel
          </button>
        </div>
      </section>
    </div>
  );
}

/**
 * The plan step: one action that opens the website's pricing page in the person's browser, where the plan is bought with the same account.
 * The step then waits for the account to be paid for, reading it every few seconds; `onFunded` is called once when it is. Focus goes to the
 * heading when the step opens and when it changes phase, and is trapped while it is open; Escape does what Cancel does.
 */
export function PlanStep({ onFunded, onCancel }: { onFunded: () => void; onCancel: () => void }): React.JSX.Element {
  const [phase, setPhase] = useState<PlanStepViewProps['phase']>('choose');
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const root = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const latest = useRef({ phase, opening, onCancel, onFunded });
  latest.current = { phase, opening, onCancel, onFunded };

  // An account that already has a subscription is not sent to buy again: the website would refuse the checkout.
  useEffect(() => {
    let live = true;
    window.howdunnit.accountStatus().then(
      (s) => {
        if (!live) return;
        setSubscribed(blocksCheckout(s));
        setEmail(s.signedIn && s.unavailable === undefined ? s.email : null);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  const manageAccount = (): void => {
    setError(null);
    window.howdunnit.accountOpenWeb('account').catch((err: unknown) => setError(cleanIpcError(err)));
  };

  // Cancel while waiting goes back to the action; Cancel on the action closes the step.
  const cancel = (): void => {
    if (latest.current.phase === 'choose') latest.current.onCancel();
    else {
      setError(null);
      setPhase('choose');
    }
  };
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;

  useEffect(() => {
    heading.current?.focus();
  }, [phase]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!latest.current.opening) cancelRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      e.preventDefault();
      const items = Array.from(root.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
      if (items.length === 0) return;
      items[cycleIndex(items.length, items.indexOf(document.activeElement as HTMLElement), e.shiftKey)]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // While the browser holds the payment, the account is read until it is paid for.
  useEffect(() => {
    if (phase !== 'waiting') return;
    return watchForPlan({
      read: () => window.howdunnit.accountStatus(),
      funded: fundedStatus,
      onFunded: () => latest.current.onFunded(),
      onGaveUp: () => setPhase('gave-up'),
      onSignedOut: () => latest.current.onCancel(),
    });
  }, [phase]);

  const openPricing = useRef(
    createPricingOpener(() => window.howdunnit.accountOpenWeb('pricing'), {
      onStart: () => {
        setError(null);
        setOpening(true);
      },
      onOpened: () => {
        setOpening(false);
        setPhase('waiting');
      },
      onError: (err) => {
        setOpening(false);
        setError(cleanIpcError(err));
      },
    }),
  ).current;

  return (
    <PlanStepView
      phase={phase}
      email={email}
      opening={opening}
      error={error}
      subscribed={subscribed}
      onOpenPricing={openPricing}
      onManageAccount={manageAccount}
      onCancel={cancel}
      headingRef={heading}
      rootRef={root}
    />
  );
}
