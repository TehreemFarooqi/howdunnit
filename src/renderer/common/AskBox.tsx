import React, { useEffect, useId, useRef, useState } from 'react';
import { AiNotice, AnswerView, StatusLive } from './AnswerView';
import { STATUS_WORKING } from './ask-state';
import { useAsk } from './useAsk';
import { answerEnd } from './answer-end';

/** The typed question box of the main window's Ask view. The meeting bar has its own row of buttons and drives `useAsk` itself. */
export function AskBox({
  projectId,
  idleHint,
  disabled = false,
  describedBy,
  visible = true,
  note,
  onAnswerEnd,
}: {
  projectId: string | null;
  /** One plain sentence shown while there is no answer yet (the main window's Ask view). */
  idleHint?: string;
  /** No usable answers provider: the field and the button wait (the view above says why). */
  disabled?: boolean;
  /** The id of the sentence that says why the field waits, for the field and the button to point at. */
  describedBy?: string;
  /** Whether the view holding this box is on screen. Coming back to it, a refusal left over from before is gone. */
  visible?: boolean;
  /** A quiet line under the field. */
  note?: string | null;
  /** An answer stopped being written. `done` is false when it was refused or failed, was cancelled, or its box went. */
  onAnswerEnd?: (done: boolean) => void;
}): React.JSX.Element {
  const { state, ask, blocked, cancel, dismiss, asked } = useAsk();
  const wasVisible = useRef(visible);
  useEffect(() => {
    if (visible && !wasVisible.current && state.status === 'error') dismiss();
    wasVisible.current = visible;
  }, [visible, state.status, dismiss]);
  const [question, setQuestion] = useState('');
  const inputId = useId();
  const noteId = useId();
  const fieldDescribedBy = [describedBy, note ? noteId : undefined].filter(Boolean).join(' ') || undefined;
  const input = useRef<HTMLInputElement>(null);
  const working = state.status === 'working';
  const end = useRef(answerEnd());
  const onEnd = useRef(onAnswerEnd);
  onEnd.current = onAnswerEnd;
  useEffect(() => end.current.status(state.status, onEnd.current), [state.status]);
  useEffect(() => {
    const answer = end.current;
    return () => answer.gone(onEnd.current);
  }, []);
  // Cancel goes away when the answer ends by itself too. Focus it held falls to the page, so the question field takes it.
  const cancelFocused = useRef(false);
  useEffect(() => {
    if (working || !cancelFocused.current) return;
    cancelFocused.current = false;
    if (document.activeElement === document.body) input.current?.focus();
  }, [working]);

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
          ref={input}
          id={inputId}
          data-testid="ask-input"
          value={question}
          maxLength={2000}
          disabled={!projectId || disabled}
          aria-describedby={fieldDescribedBy}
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
      {note && (
        <p id={noteId} className="hd-label" data-testid="ask-note">
          {note}
        </p>
      )}
      {working && (
        <div className="ask-row ask-actions">
          <button
            className="hd-btn hd-btn--link hd-btn--sm"
            data-testid="ask-cancel"
            onFocus={() => (cancelFocused.current = true)}
            onBlur={(e) => {
              if (e.currentTarget.isConnected) cancelFocused.current = false;
            }}
            // The button goes with the answer it cancels: the question field takes the focus.
            onClick={() => {
              cancel();
              input.current?.focus();
            }}
          >
            Cancel answer
          </button>
        </div>
      )}
      {idleHint && state.status === 'idle' && (
        <p className="hd-label" data-testid="ask-empty">
          {idleHint}
        </p>
      )}
      <StatusLive status={state.status} notFound={state.notFound} cutShort={state.cutShort} />
      <AnswerView state={state} question={asked ?? undefined} />
      <AiNotice />
    </div>
  );
}
