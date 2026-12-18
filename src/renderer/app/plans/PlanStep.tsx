import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { BillingPeriod, PlanList } from '../../../shared/payments';
import { Mark } from '../../common/design/Icon';
import { cleanIpcError } from '../../common/format';
import { cycleIndex } from '../home/prepare-flow';
import { blocksCheckout, fundedStatus, limitLines, priceLine, watchForPlan } from './plan-step';

const FOCUSABLE = 'button:not(:disabled), [tabindex="0"]';

export type PlanLoad = { kind: 'loading' } | { kind: 'ready'; list: PlanList } | { kind: 'failed'; message: string };

export interface PlanStepViewProps {
  load: PlanLoad;
  period: BillingPeriod;
  /** `choose`: the cards. `waiting`: the browser holds the payment. `gave-up`: the wait ran out. */
  phase: 'choose' | 'waiting' | 'gave-up';
  /** The plan whose checkout is being started, or null. */
  busyPlan: string | null;
  error: string | null;
  /** The account already has a subscription: the cards are replaced by a line and Manage billing. */
  subscribed?: boolean;
  onManageBilling?: () => void;
  onPeriod: (p: BillingPeriod) => void;
  onChoose: (planId: string) => void;
  onRetry: () => void;
  /** Cancel while choosing closes the step; Cancel while waiting goes back to the cards. */
  onCancel: () => void;
  headingRef?: React.Ref<HTMLHeadingElement>;
  rootRef?: React.Ref<HTMLElement>;
}

const PERIODS: { id: BillingPeriod; label: string; absent: string }[] = [
  { id: 'month', label: 'Monthly', absent: 'Not offered monthly' },
  { id: 'year', label: 'Yearly', absent: 'Not offered yearly' },
];

/** What the plan step shows, drawn from its inputs only. */
export function PlanStepView(p: PlanStepViewProps): React.JSX.Element {
  const titleId = useId();
  const periodId = useId();
  const waiting = p.phase !== 'choose';
  const title = waiting ? 'Waiting for your payment' : 'Choose a plan';
  const starting = p.busyPlan !== null;
  const list = p.load.kind === 'ready' ? p.load.list : null;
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
              This account already has a subscription. Use Manage billing to manage it.
            </p>
            <div className="plan-step__actions">
              <button type="button" className="hd-btn hd-btn--primary hd-btn--sm" onClick={p.onManageBilling}>
                Manage billing
              </button>
            </div>
          </>
        )}
        {p.phase === 'choose' && !p.subscribed && p.load.kind === 'loading' && (
          <p className="body-s hd-muted" role="status">
            Loading the plans.
          </p>
        )}
        {p.phase === 'choose' && !p.subscribed && p.load.kind === 'failed' && (
          <>
            <p className="body-s hd-error plan-step__error" role="alert">
              <Mark kind="cross" size={14} />
              <span>{p.load.message}</span>
            </p>
            <div className="plan-step__actions">
              <button type="button" className="hd-btn hd-btn--secondary hd-btn--sm" onClick={p.onRetry}>
                Try again
              </button>
            </div>
          </>
        )}
        {p.phase === 'choose' && !p.subscribed && list && (
          <>
            <div className="plan-step__period" role="group" aria-label="Billing period" id={periodId}>
              {PERIODS.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  className="hd-btn hd-btn--secondary hd-btn--sm plan-step__choice"
                  aria-pressed={p.period === x.id}
                  onClick={() => p.onPeriod(x.id)}
                >
                  {x.label}
                </button>
              ))}
            </div>
            <ul className="plan-step__cards" data-testid="plan-cards">
              {list.plans.map((plan) => {
                const price = priceLine(plan, p.period, list.currency);
                const absent = PERIODS.find((x) => x.id === p.period)!.absent;
                return (
                  <li key={plan.id} className="hd-card plan-card" data-testid={`plan-card-${plan.id}`}>
                    <h3 className="plan-card__name">{plan.name}</h3>
                    <p className="plan-card__price">{price ?? absent}</p>
                    <ul className="plan-card__limits body-s">
                      {limitLines(plan.limits).map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      className="hd-btn hd-btn--primary hd-btn--sm plan-card__choose"
                      disabled={price === null}
                      aria-disabled={starting ? true : undefined}
                      onClick={starting ? undefined : () => p.onChoose(plan.id)}
                    >
                      {`Choose ${plan.name}`}
                    </button>
                  </li>
                );
              })}
            </ul>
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
 * The plan step: the plans from the account server, a Monthly / Yearly switch and a Choose button per plan. Choosing opens the payment page in
 * the person's browser and the step waits for the account to be paid for, reading it every few seconds; `onFunded` is called once when it is.
 * Focus goes to the heading when the step opens and when it changes phase, and is trapped while it is open; Escape does what Cancel does.
 */
export function PlanStep({ onFunded, onCancel }: { onFunded: () => void; onCancel: () => void }): React.JSX.Element {
  const [load, setLoad] = useState<PlanLoad>({ kind: 'loading' });
  const [period, setPeriod] = useState<BillingPeriod>('month');
  const [phase, setPhase] = useState<PlanStepViewProps['phase']>('choose');
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const root = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const latest = useRef({ phase, busyPlan, onCancel, onFunded });
  latest.current = { phase, busyPlan, onCancel, onFunded };

  const loadPlans = useCallback((): void => {
    setLoad({ kind: 'loading' });
    window.howdunnit.accountPlans().then(
      (list) => setLoad({ kind: 'ready', list }),
      (err: unknown) => setLoad({ kind: 'failed', message: cleanIpcError(err) }),
    );
  }, []);
  useEffect(loadPlans, [loadPlans]);

  // An account that already has a subscription is not offered plans: the server would refuse the checkout.
  useEffect(() => {
    let live = true;
    window.howdunnit.accountStatus().then(
      (s) => live && setSubscribed(blocksCheckout(s)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  const manageBilling = (): void => {
    setError(null);
    window.howdunnit.accountBilling().catch((err: unknown) => setError(cleanIpcError(err)));
  };

  // Cancel while waiting goes back to the cards; Cancel on the cards closes the step.
  const cancel = useCallback((): void => {
    if (latest.current.phase === 'choose') latest.current.onCancel();
    else {
      setError(null);
      setPhase('choose');
    }
  }, []);

  useEffect(() => {
    heading.current?.focus();
  }, [phase]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (latest.current.busyPlan === null) cancel();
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
  }, [cancel]);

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

  const choose = (planId: string): void => {
    if (latest.current.busyPlan !== null) return;
    setError(null);
    setBusyPlan(planId);
    window.howdunnit.accountCheckout(planId, period).then(
      () => {
        setBusyPlan(null);
        setPhase('waiting');
      },
      (err: unknown) => {
        setBusyPlan(null);
        setError(cleanIpcError(err));
      },
    );
  };

  return (
    <PlanStepView
      load={load}
      period={period}
      phase={phase}
      busyPlan={busyPlan}
      error={error}
      subscribed={subscribed}
      onManageBilling={manageBilling}
      onPeriod={setPeriod}
      onChoose={choose}
      onRetry={loadPlans}
      onCancel={cancel}
      headingRef={heading}
      rootRef={root}
    />
  );
}
