import React, { useId, useReducer, useState } from 'react';
import type { FeedbackRating, Reference } from '../../shared/types';
import { accountAvailable } from '../../shared/flavour';
import { Icon, Mark } from './design/Icon';
import { holdBack, liveStatus, statusLine, STATUS_CUT_SHORT, type AskState, type AskStatus } from './ask-state';
import { answerCopyText, cleanIpcError } from './format';
import { feedbackReducer, NO_FEEDBACK, type FeedbackState } from './feedback-state';
import { renderMarkdown } from './markdown';
import { useCopyTick } from './copy-tick';
import { shownError, sourceLines, sourcesKey, type SourceLine } from './sources';

/** A failed copy, with a count of how many there have been: the sentence is drawn as a new element each time, so a screen reader announces a repeated failure again. */
export interface CopyFailure {
  text: string;
  count: number;
}

export function nextCopyFailure(previous: CopyFailure | null, text: string): CopyFailure {
  return { text, count: (previous?.count ?? 0) + 1 };
}

/**
 * The copy button and what it says. The icon is the copy icon; for about a second after a successful copy it is the green tick, and the
 * button's name is "Copied". A visually hidden live region says "Copied" again for each copy. A failed copy shows the red cross and the sentence.
 */
export function CopyActionsView({
  ticking,
  count,
  failure,
  onCopy,
}: {
  ticking: boolean;
  count: number;
  failure: CopyFailure | null;
  onCopy: () => void;
}): React.JSX.Element {
  const name = ticking ? 'Copied' : 'Copy answer';
  return (
    <div className="ask-copy-actions">
      <button
        className="hd-btn hd-btn--link hd-btn--sm ask-copy-button"
        data-testid="copy-answer"
        aria-label={name}
        title={name}
        onClick={onCopy}
      >
        {ticking ? <Mark kind="tick" size={20} /> : <Icon name="copy" size={20} />}
      </button>
      <span className="hd-visually-hidden" role="status" aria-live="polite">
        {ticking ? <span key={count}>Copied</span> : null}
      </span>
      {failure && (
        <span key={failure.count} className="hd-error body-s" role="alert" data-testid="copy-error">
          <Mark kind="cross" size={14} /> {failure.text}
        </span>
      )}
    </div>
  );
}

/** The words of the notice, in the Store build whatever the provider. */
export const AI_NOTICE = 'Answers are written by AI and can be wrong.';

/** One short muted line, in the Store build only. */
export function AiNotice(): React.JSX.Element | null {
  if (!accountAvailable()) return null;
  return (
    <p className="hd-label ask-ai-notice" data-testid="ai-notice">
      {AI_NOTICE}
    </p>
  );
}

const THUMBS: { rating: FeedbackRating; name: string; icon: 'thumb-up' | 'thumb-down' }[] = [
  { rating: 'up', name: 'Good answer', icon: 'thumb-up' },
  { rating: 'down', name: 'Bad answer', icon: 'thumb-down' },
];

/**
 * The two thumbs under a finished answer. The chosen one shows pressed from the click on (`aria-pressed`); both are disabled while the
 * rating travels; the tick and its accessible text appear once the server has it. The status region stays mounted so its text is announced.
 */
export function FeedbackView({
  state,
  onRate,
}: {
  state: FeedbackState;
  onRate: (rating: FeedbackRating) => void;
}): React.JSX.Element {
  const shown = state.sending ?? state.confirmed;
  const sent = state.sending === null && state.confirmed !== null;
  return (
    <div className="ask-feedback" data-testid="answer-feedback">
      {THUMBS.map((t) => (
        <button
          key={t.rating}
          type="button"
          className="hd-iconbtn ask-feedback__btn"
          data-testid={`feedback-${t.rating}`}
          aria-label={t.name}
          title={t.name}
          aria-pressed={shown === t.rating}
          // aria-disabled, not disabled: a disabled button drops keyboard focus, and the click is ignored while a rating travels.
          aria-disabled={state.sending !== null ? true : undefined}
          onClick={() => {
            if (state.sending === null) onRate(t.rating);
          }}
        >
          <Icon name={t.icon} size={18} />
        </button>
      ))}
      <span role="status" className="ask-feedback__sent" data-testid="feedback-sent">
        {sent && (
          <>
            <Icon name="check" size={18} />
            <span className="hd-visually-hidden">Thanks, sent</span>
          </>
        )}
      </span>
    </div>
  );
}

/** Sends the rating through main, which looks the answer up by this id. A failure shows nothing new: the buttons are enabled again. */
function AnswerFeedback({ feedbackId }: { feedbackId: string }): React.JSX.Element {
  const [state, dispatch] = useReducer(feedbackReducer, NO_FEEDBACK);
  return (
    <FeedbackView
      state={state}
      onRate={(rating) => {
        if (state.sending !== null || state.confirmed === rating) return;
        dispatch({ type: 'send', rating });
        window.howdunnit.answerFeedback(feedbackId, rating).then(
          () => dispatch({ type: 'sent', rating }),
          () => dispatch({ type: 'failed' }),
        );
      }}
    />
  );
}

function CopyAnswer({ text, cutShort }: { text: string; cutShort: boolean }): React.JSX.Element {
  const tick = useCopyTick();
  const [failure, setFailure] = useState<CopyFailure | null>(null);
  return (
    <CopyActionsView
      ticking={tick.state.ticking}
      count={tick.state.count}
      failure={failure}
      onCopy={() => {
        window.howdunnit.answerCopy(answerCopyText(text, cutShort ? STATUS_CUT_SHORT : undefined)).then(
          () => {
            setFailure(null);
            tick.copied();
          },
          (err: unknown) => {
            tick.reset();
            setFailure((f) => nextCopyFailure(f, `Copy failed: ${cleanIpcError(err)}`));
          },
        );
      }}
    />
  );
}

/**
 * The sources under an answer: a small label and a plain list, one source per line (see `sourceLines`). Everything in it
 * is text: model output, titles and paths never become markup, an href or a class name. A file line is a text link that
 * shows the file in its folder through the existing reveal call; it never opens or runs a file. This app's rule for
 * sources (plain links, no tags) replaces the design system's source tag (`hd-tag`) in the app: it is not used here.
 */
export function SourcesView({
  lines,
  projectId,
  error,
  onReveal,
}: {
  lines: SourceLine[];
  projectId: string | null;
  error: string | null;
  onReveal: (path: string) => void;
}): React.JSX.Element | null {
  const labelId = useId();
  if (lines.length === 0) return null;
  return (
    <>
      <div className="hd-label ask-sources__label" id={labelId}>
        Sources
      </div>
      <ul className="ask-sources" data-testid="answer-sources" aria-labelledby={labelId}>
        {lines.map((line) => (
          <li key={line.key} data-testid={`source-${line.kind}`}>
            {line.path !== null && projectId !== null ? (
              <button
                type="button"
                className="hd-btn hd-btn--link ask-source-link"
                data-testid="reveal-reference"
                aria-label={`Show ${line.text} in folder`}
                onClick={() => onReveal(line.path as string)}
              >
                {line.text}
              </button>
            ) : (
              line.text
            )}
          </li>
        ))}
      </ul>
      {error && (
        <div role="alert" className="hd-error ask-source-error" data-testid="source-error">
          {error}
        </div>
      )}
    </>
  );
}

function Sources({
  references,
  projectId,
}: {
  references: Reference[];
  projectId: string | null;
}): React.JSX.Element | null {
  // The error is kept with the list it was raised on, so it is gone as soon as the sources change (a later answer, another project).
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const lines = sourceLines(references, projectId !== null);
  const key = sourcesKey(lines, projectId);
  return (
    <SourcesView
      lines={lines}
      projectId={projectId}
      error={shownError(error, key)}
      onReveal={(path) => {
        if (projectId === null) return;
        window.howdunnit.referenceReveal(projectId, path).then(
          () => setError((e) => (e !== null && e.key === key ? null : e)),
          (err: unknown) => setError({ key, message: cleanIpcError(err) }),
        );
      }}
    />
  );
}
/** The visible status line ("Thinking…", "Dunnit in 1.4s"): the first line inside the answer card. It has no live-region role; see StatusLive. */
export function StatusLine({
  status,
  notFound,
  elapsedMs,
}: {
  status: AskStatus;
  notFound: string | null;
  elapsedMs: number | null;
}): React.JSX.Element | null {
  const text = statusLine(status, notFound, elapsedMs);
  if (!text) return null;
  return (
    <div className={`hd-label${status === 'done' ? ' hd-label--edge' : ''}`} data-testid="ask-status">
      {text}
    </div>
  );
}

/**
 * What assistive technology hears: the same status text in one always-mounted, visually hidden live region, empty when
 * idle, so each change is announced. The streamed answer text is never in it.
 */
export function StatusLive({
  status,
  notFound,
  elapsedMs,
  cutShort = false,
}: {
  status: AskStatus;
  notFound: string | null;
  elapsedMs: number | null;
  cutShort?: boolean;
}): React.JSX.Element {
  return (
    <div className="hd-visually-hidden" role="status" aria-live="polite" data-testid="ask-status-live">
      {liveStatus(status, notFound, elapsedMs, cutShort)}
    </div>
  );
}

export function AnswerView({
  state,
  question,
  elapsedMs = null,
}: {
  state: AskState;
  question?: string;
  elapsedMs?: number | null;
}): React.JSX.Element | null {
  if (state.status === 'idle') return null;
  const waiting = state.status === 'working' && holdBack(state.text);
  return (
    <div className="hd-answer" role="region" aria-label="Answer" data-testid="ask-answer">
      <StatusLine status={state.status} notFound={state.notFound} elapsedMs={elapsedMs} />
      {question && <p className="hd-answer__q">{question}</p>}
      {state.notFound !== null && (
        <div className="ask-notfound" data-testid="not-found">
          Not found in this project&apos;s code or history. I understood the question as: {state.notFound}
        </div>
      )}
      {state.notFound === null && !waiting && state.text && (
        // renderMarkdown escapes all model output before injecting: no tags, links or images.
        <div
          className="hd-answer__a ask-body"
          data-testid="answer-text"
          dangerouslySetInnerHTML={{ __html: renderMarkdown(state.text) }}
        />
      )}
      {state.status === 'done' && state.cutShort && state.notFound === null && (
        // Text, not colour: the notice names what happened, and StatusLive announces it.
        <div className="ask-notfound" data-testid="cut-short">
          {STATUS_CUT_SHORT}
        </div>
      )}
      {state.error && (
        <div role="alert" className="hd-error ask-error" data-testid="ask-error">
          <Mark kind="cross" />
          <span>{state.error}</span>
        </div>
      )}
      <Sources references={state.references} projectId={state.projectId} />
      {state.status === 'done' && (state.feedbackId !== null || (state.notFound === null && state.text)) && (
        <div className="ask-answer-actions">
          {state.notFound === null && state.text && (
            <CopyAnswer key={state.text} text={state.text} cutShort={state.cutShort} />
          )}
          {state.feedbackId !== null && <AnswerFeedback key={state.feedbackId} feedbackId={state.feedbackId} />}
        </div>
      )}
      {state.status === 'done' && state.cost !== null && (
        <div className="hd-label">~${state.cost.toFixed(4)} (estimate)</div>
      )}
    </div>
  );
}
