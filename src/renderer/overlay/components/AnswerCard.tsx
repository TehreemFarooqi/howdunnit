import React from 'react';
import type { AskState } from '../../common/ask-state';
import { AiNotice, AnswerView, StatusLive } from '../../common/AnswerView';
import { Icon } from '../../common/design/Icon';

/**
 * The answer card under the bar. It is open while an answer is being written or shown, and closed (renders nothing) otherwise.
 * It uses the shared answer view, so the status line, the question, the answer, the source tags and Copy answer are the main
 * window's. The close button is for the user: the page cancels a running answer when it is pressed.
 */
export function AnswerCard({
  state,
  question,
  elapsedMs,
  maxHeight,
  onClose,
}: {
  state: AskState;
  question: string | undefined;
  elapsedMs: number | null;
  /** Set when main limits the window: the card then scrolls inside itself. */
  maxHeight?: number;
  onClose: () => void;
}): React.JSX.Element | null {
  if (state.status === 'idle') return null;
  return (
    <div
      className="bar-card bar-nodrag"
      data-testid="answer-card"
      style={maxHeight === undefined ? undefined : { maxHeight }}
    >
      <StatusLive status={state.status} notFound={state.notFound} elapsedMs={elapsedMs} cutShort={state.cutShort} />
      <button
        type="button"
        className="hd-iconbtn bar-card__close"
        data-testid="answer-close"
        aria-label="Close answer"
        onClick={onClose}
      >
        <Icon name="close" size={16} />
      </button>
      <AnswerView state={state} question={question} elapsedMs={elapsedMs} />
      {state.status === 'done' && <AiNotice />}
    </div>
  );
}
