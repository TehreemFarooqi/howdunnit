import React, { useEffect, useId, useRef } from 'react';
import { Mark } from '../../common/design/Icon';
import { DEEPGRAM } from '../../../shared/stt-providers';
import { modalKey, type HostedProject } from './account-flow';

const FOCUSABLE = 'button:not(:disabled), [tabindex="0"]';

export interface HostedConfirmProps {
  /** The prepared projects whose notes and questions would go through Howdunnit's server, as main listed them. */
  projects: HostedProject[];
  /** A line shown above the list, such as the list having changed. */
  notice: string | null;
  error: string | null;
  submitting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Changes each time the heading should take focus again (see confirmOpenCount). */
  focusKey: number;
}

/**
 * The confirmation before answers go through the account: it lists the prepared projects by name and says where their notes and questions
 * go. A dialog drawn over a dimmed layer, like the prepare sheet: focus moves to its heading on open and stays inside while it is open;
 * Escape cancels. The caller returns focus to the control that opened it.
 */
export function HostedConfirm({
  projects,
  notice,
  error,
  submitting,
  onConfirm,
  onCancel,
  focusKey,
}: HostedConfirmProps): React.JSX.Element {
  const titleId = useId();
  const descId = useId();
  const root = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const latest = useRef({ submitting, onCancel });
  latest.current = { submitting, onCancel };

  useEffect(() => {
    heading.current?.focus();
  }, [focusKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const items = Array.from(root.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
      const action = modalKey({
        key: e.key,
        shift: e.shiftKey,
        count: items.length,
        current: items.indexOf(document.activeElement as HTMLElement),
        submitting: latest.current.submitting,
      });
      if (!action) return;
      e.preventDefault();
      if (action.type === 'cancel') latest.current.onCancel();
      else items[action.index]?.focus();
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
        aria-describedby={descId}
        data-testid="hosted-confirm"
      >
        <h2 ref={heading} id={titleId} className="title prepare-sheet__title" tabIndex={-1}>
          Use Howdunnit account
        </h2>
        <div className="prepare-sheet__body" tabIndex={0} role="region" aria-label="Prepared projects">
          <div id={descId}>
            <p className="body-s">
              The notes of these projects, and the questions you ask about them, will go through Howdunnit&apos;s server
              to Anthropic.
            </p>
            <p className="body-s">
              When project notes are built or caught up, redacted code and your Claude Code and Cursor history go the
              same way. When you ask a question, it goes with the project notes.
            </p>
            <p className="body-s">
              Meeting audio goes to {DEEPGRAM.name} on Howdunnit&apos;s account: Howdunnit&apos;s server hands each
              audio stream a short-lived pass and counts the minutes, and the audio goes from this PC straight to{' '}
              {DEEPGRAM.name}.
            </p>
          </div>
          {notice && (
            <p className="body-s hd-muted" role="status">
              {notice}
            </p>
          )}
          {projects.length > 0 ? (
            <ul className="prepare-sheet__summary body-s">
              {projects.map((p) => (
                <li key={p.id}>{p.name}</li>
              ))}
            </ul>
          ) : (
            <p className="body-s hd-muted">No project is prepared yet.</p>
          )}
        </div>
        <div className="prepare-sheet__footer">
          {error && (
            <p className="body-s hd-error prepare-sheet__error" role="alert">
              <Mark kind="cross" size={14} />
              <span>{error}</span>
            </p>
          )}
          <div className="prepare-sheet__actions">
            <button className="hd-btn hd-btn--primary" disabled={submitting} onClick={onConfirm}>
              Use Howdunnit account
            </button>
            <button className="hd-btn hd-btn--link" disabled={submitting} onClick={onCancel}>
              Cancel
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
