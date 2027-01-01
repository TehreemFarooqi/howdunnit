import { useId, type CSSProperties } from 'react';
import type { AccountStatus } from '../../../shared/types';
import { metersOf, resetOf, usedUpLines } from './plan-meters';

type Readable = Extract<AccountStatus, { email: string }>;

export function PlanMeters({ status }: { status: Readable }) {
  const base = useId();
  const meters = metersOf(status);
  if (meters.length === 0 || status.plan === null) return null;
  const reset = status.resetsAt === null ? null : resetOf(status.resetsAt);
  return (
    <section className="plan-meters" data-testid="plan-meters">
      <h3 className="plan-meters__title">{status.plan.name}</h3>
      <ul className="plan-meters__list">
        {meters.map((m) => {
          const id = `${base}-${m.key}`;
          return (
            <li key={m.key} className="plan-meter">
              <span id={id} className="plan-meter__label">
                {m.label}
              </span>
              <div
                className="plan-meter__track"
                role="meter"
                aria-labelledby={id}
                aria-valuemin={0}
                aria-valuemax={m.max}
                aria-valuenow={Math.min(m.now, m.max)}
                aria-valuetext={m.text}
              >
                <div className="plan-meter__fill" style={{ '--fill': `${m.fill}%` } as CSSProperties} />
              </div>
              <span className="plan-meter__text" aria-hidden="true">
                {m.text}
              </span>
            </li>
          );
        })}
      </ul>
      {usedUpLines(status).map((line) => (
        <p key={line} className="plan-meters__reset" data-testid="plan-used-up">
          {line}
        </p>
      ))}
      {reset || !status.billing?.endsAt ? (
        <p className="plan-meters__reset">
          {reset ? (
            <>
              Your next month starts on <time dateTime={reset.iso}>{reset.label}</time>.
            </>
          ) : (
            'Your next month starts once your plan has renewed.'
          )}
        </p>
      ) : null}
    </section>
  );
}
