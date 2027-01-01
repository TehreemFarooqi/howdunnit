import React, { useEffect, useId, useRef } from 'react';
import type { PrepareDisclosure } from '../../../shared/types';
import { Icon, Mark } from '../../common/design/Icon';
import { PrivacyLink } from '../../common/PrivacyLink';
import { cycleIndex } from './prepare-flow';

export interface PrepareSheetProps {
  /** Everything shown comes from main; this component only lays it out. */
  disclosure: PrepareDisclosure;
  error: string | null;
  submitting: boolean;
  onPrepare: () => void;
  onCancel: () => void;
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), summary, [tabindex="0"]';

/**
 * The screen a person agrees on, drawn inside the window over a dimmed layer, in layers: a fixed heading, a body that scrolls if it must
 * (the four-sentence summary, then the full list in a closed details element), and a fixed footer with the estimate block (what preparing costs and takes, in words) and the buttons,
 * so the button that sends the agreement is always in view. The words are the disclosure main wrote; they come before that button.
 * Focus goes to the heading on open and is trapped while the sheet is open; Escape cancels. The caller returns focus to what opened the sheet.
 */
export function PrepareSheet({
  disclosure: d,
  error,
  submitting,
  onPrepare,
  onCancel,
}: PrepareSheetProps): React.JSX.Element {
  const titleId = useId();
  const root = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  // Focus goes to the heading on open. Escape and Tab are handled on the document so they work even when focus has slipped to the page.
  const latest = useRef({ submitting, onCancel });
  latest.current = { submitting, onCancel };
  useEffect(() => {
    heading.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!latest.current.submitting) latest.current.onCancel();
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

  return (
    <div className="prepare-layer">
      <section
        ref={root}
        className="hd-card prepare-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="prepare-sheet"
      >
        <h2 ref={heading} id={titleId} className="title prepare-sheet__title" tabIndex={-1}>
          {`Prepare ${d.projectName}`}
        </h2>

        {/* The body scrolls when it must; the heading above and the footer below never leave the sheet. */}
        <div
          className="prepare-sheet__body"
          data-testid="prepare-body"
          tabIndex={0}
          role="region"
          aria-label="What is read and where it goes"
        >
          <h3 className="hd-label prepare-sheet__section">What is read and where it goes</h3>
          <ul className="prepare-sheet__summary body-s" data-testid="disclosure-summary">
            {d.summary.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <details className="prepare-sheet__details" data-testid="disclosure-details">
            <summary className="body-s">
              Everything that is sent and kept
              <Icon name="chevron-down" size={16} />
            </summary>
            <ul className="prepare-sheet__lines body-s" data-testid="disclosure-lines">
              {d.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
          <PrivacyLink />
        </div>

        <div className="prepare-sheet__footer" data-testid="prepare-footer">
          <div className="body-s prepare-sheet__facts" data-testid="disclosure-estimate">
            <p data-testid="disclosure-lead">{d.estimate.lead}</p>
            <ul className="prepare-sheet__summary" data-testid="disclosure-estimate-items">
              {d.estimate.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p className="hd-muted" data-testid="disclosure-note">
              {d.estimate.note}
            </p>
          </div>

          {d.blocked !== null && (
            <p className="body-s hd-muted" data-testid="prepare-blocked">
              {d.blocked}
            </p>
          )}
          {error && (
            <p className="body-s hd-error prepare-sheet__error" role="alert" data-testid="connect-error">
              <Mark kind="cross" size={14} />
              <span>{error}</span>
            </p>
          )}

          <div className="prepare-sheet__actions">
            <button
              className="hd-btn hd-btn--primary"
              data-testid="prepare-project"
              disabled={d.blocked !== null || submitting}
              onClick={onPrepare}
            >
              Prepare project
            </button>
            <button
              className="hd-btn hd-btn--link"
              data-testid="prepare-cancel"
              disabled={submitting}
              onClick={onCancel}
            >
              Cancel
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
