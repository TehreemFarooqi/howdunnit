import React from 'react';
import { Mark } from '../../common/design/Icon';
import { PROGRESS_NOTE, type ProgressView, type RowView } from './progress-rows';

const MARK_WORDS: Record<RowView['state'], string> = { done: 'Done', running: 'In progress', waiting: 'Waiting' };

/** The mark of a row: the tick for a finished step, the green square for the one that runs, nothing for one that waits. The picture is hidden from screen readers and the word stands in for it. */
function RowMark({ state }: { state: RowView['state'] }): React.JSX.Element {
  return (
    <span className="progress-rows__mark">
      <span className="progress-rows__picture" aria-hidden="true">
        {state === 'done' && <Mark kind="tick" size={14} />}
        {state === 'running' && <span className="progress-rows__square" />}
      </span>
      <span className="hd-visually-hidden">{MARK_WORDS[state]}</span>
    </span>
  );
}

export interface ProgressRowsProps {
  view: ProgressView;
}

/** What a read or a build before ready looks like: the time left, one row per stage and the note. It decides nothing: `view` holds every word. The cost line and Stop are the card's foot. */
export function ProgressRows({ view }: ProgressRowsProps): React.JSX.Element {
  return (
    <div className="progress-rows" data-testid="connect-progress">
      {view.left && (
        <p className="body-s hd-muted progress-rows__left" data-testid="progress-left">
          {`${view.left} `}
          <span>(an estimate)</span>
        </p>
      )}
      {view.rows.length > 0 && (
        <ol className="progress-rows__list">
          {view.rows.map((r) => (
            <li
              key={r.key}
              className={`progress-rows__row progress-rows__row--${r.state}`}
              data-testid={`progress-row-${r.key}`}
            >
              <RowMark state={r.state} />
              <span className="body-s progress-rows__label">{r.label}</span>
              <span className="progress-rows__figure progress-rows__count">{r.detail}</span>
              <span className="progress-rows__figure progress-rows__time">{r.time || r.estimate}</span>
            </li>
          ))}
        </ol>
      )}
      {view.note && (
        <p className="body-s hd-muted progress-rows__note" data-testid="progress-note">
          {PROGRESS_NOTE}
        </p>
      )}
    </div>
  );
}
