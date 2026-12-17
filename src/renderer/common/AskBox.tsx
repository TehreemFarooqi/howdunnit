import React, { useId, useState } from 'react';
import { AnswerView, StatusLive } from './AnswerView';
import { STATUS_WORKING } from './ask-state';
import { useAsk } from './useAsk';

/** The typed question box of the main window's Ask view. The meeting bar has its own row of buttons and drives `useAsk` itself. */
export function AskBox({
  projectId,
  idleHint,
  disabled = false,
  describedBy,
}: {
  projectId: string | null;
  /** One plain sentence shown while there is no answer yet (the main window's Ask view). */
  idleHint?: string;
  /** No usable answers provider: the field and the button wait (the view above says why). */
  disabled?: boolean;
  /** The id of the sentence that says why the field waits, for the field and the button to point at. */
  describedBy?: string;
}): React.JSX.Element {
  const { state, ask, blocked, cancel, elapsedMs, asked } = useAsk();
  const [question, setQuestion] = useState('');
  const inputId = useId();
  const working = state.status === 'working';

  const submit = (): void => {
    const q = question.trim();
    if (q && projectId && !blocked && !disabled) ask(projectId, q);
  };

  return (
    <div className="ask-box">
      <label className="hd-label" htmlFor={inputId}>
        Ask about this project
      </label>
      <div className="hd-ask ask-bar">
        <input
          id={inputId}
          data-testid="ask-input"
          value={question}
          maxLength={2000}
          disabled={!projectId || disabled}
          aria-describedby={describedBy}
          placeholder={projectId ? 'So… how does auth actually work?' : 'Connect a project first'}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
        <button
          className="hd-btn hd-btn--primary"
          data-testid="ask-submit"
          disabled={!projectId || disabled || blocked || !question.trim()}
          aria-describedby={describedBy}
          onMouseDown={(e) => e.preventDefault()}
          onClick={submit}
        >
          {blocked ? STATUS_WORKING : 'Ask'}
        </button>
      </div>
      {working && (
        <div className="ask-row ask-actions">
          <button className="hd-btn hd-btn--link hd-btn--sm" data-testid="ask-cancel" onClick={cancel}>
            Cancel answer
          </button>
        </div>
      )}
      {idleHint && state.status === 'idle' && (
        <p className="hd-label" data-testid="ask-empty">
          {idleHint}
        </p>
      )}
      <StatusLive status={state.status} notFound={state.notFound} elapsedMs={elapsedMs} cutShort={state.cutShort} />
      <AnswerView state={state} question={asked ?? undefined} elapsedMs={elapsedMs} />
    </div>
  );
}
