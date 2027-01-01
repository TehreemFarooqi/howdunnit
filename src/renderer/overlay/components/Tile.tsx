import React from 'react';
import { Icon } from '../../common/design/Icon';
import { Logo } from '../../common/design/Logo';
import { LiveDot, Meter } from './Bar';

export interface TileProps {
  /** The meter's step, 0 to 3: the same one the bar shows, so it keeps moving while the bar is small. */
  level: number;
  /** Audio is being captured now: the tile shows the listening dot and its name says Listening, so a quiet meeting does not look idle. */
  capturing: boolean;
  /** The meeting is paused because nobody spoke: the meter gives way to the crossed speaker and the name says it. */
  paused?: boolean;
  onExpand: () => void;
}

/**
 * The collapsed bar: the logo mark, the level meter and, while audio is captured, the listening dot; nothing that was heard. The whole tile is one button that brings the
 * bar back. It cannot end the meeting and shows nothing that was heard. Like the bar's buttons it keeps the focus where it is on press.
 */
export function Tile({ level, capturing, paused, onExpand }: TileProps): React.JSX.Element {
  const state = paused ? '. Not listening.' : capturing ? '. Listening.' : '';
  return (
    <button
      type="button"
      className="bar-tile bar-nodrag"
      data-testid="bar-tile"
      aria-label={`Show the meeting bar${state}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onExpand}
    >
      <Logo size={20} />
      {paused ? <Icon name="speaker-off" size={18} /> : <Meter level={level} />}
      {capturing && <LiveDot />}
    </button>
  );
}
