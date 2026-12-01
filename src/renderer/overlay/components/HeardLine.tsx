import React from 'react';
import type { HeardTurn } from '../../../shared/types';
import { Icon } from '../../common/design/Icon';

/**
 * Row two of the bar: the latest thing heard on one line, with who said it, or (expanded) the last turns main sent. What was
 * heard is plain text, so React escapes it. The turn still being spoken is in the quieter film ink.
 * A long turn on the one line shows its end: the speaker stays at the left and the words are clipped at their left side.
 */
export function HeardLine({
  turns,
  expanded,
  expandLabel,
  onToggle,
}: {
  turns: readonly HeardTurn[];
  expanded: boolean;
  expandLabel: string;
  onToggle: () => void;
}): React.JSX.Element {
  return (
    <div className="bar-heard">
      <div className={`bar-heard__lines${expanded ? ' is-expanded' : ''}`} data-testid="heard">
        {turns.length === 0 ? (
          <span className="bar-heard__empty">Waiting for speech…</span>
        ) : (
          turns.map((t) => (
            // Turn numbers are unique only within one speaker.
            <div
              key={`${t.speaker}-${t.index}`}
              data-testid="turn"
              data-speaker={t.speaker}
              className={t.final ? 'bar-turn' : 'bar-turn is-interim'}
            >
              <span className="bar-turn__who">{t.speaker === 'you' ? 'You:' : 'Others:'}</span>
              <span className="bar-turn__text">
                <span className="bar-turn__words">{t.text}</span>
              </span>
            </div>
          ))
        )}
      </div>
      <button
        type="button"
        className={`hd-iconbtn bar-nodrag bar-heard__expand${expanded ? ' is-open' : ''}`}
        data-testid="heard-expand"
        aria-label={expandLabel}
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <Icon name="chevron-down" size={16} />
      </button>
    </div>
  );
}
