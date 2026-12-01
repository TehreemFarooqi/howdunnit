import React from 'react';
import { Logo } from '../../common/design/Logo';
import { LiveDot, Meter } from './Bar';

export interface TileProps {
  /** The meter's step, 0 to 3: the same one the bar shows, so it keeps moving while the bar is small. */
  level: number;
  /** Audio is being captured now: the tile shows the listening dot and its name says Listening, so a quiet meeting does not look idle. */
  capturing: boolean;
  onExpand: () => void;
}

/**
 * The collapsed bar: the logo mark, the level meter and, while audio is captured, the listening dot; nothing that was heard. The whole tile is one button that brings the
 * bar back. It cannot end the meeting and shows nothing that was heard. Like the bar's buttons it keeps the focus where it is on press.
 */
export function Tile({ level, capturing, onExpand }: TileProps): React.JSX.Element {
  return (
    <button
      type="button"
      className="bar-tile bar-nodrag"
      data-testid="bar-tile"
      aria-label={capturing ? 'Show the meeting bar. Listening.' : 'Show the meeting bar'}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onExpand}
    >
      <Logo size={20} />
      <Meter level={level} />
      {capturing && <LiveDot />}
    </button>
  );
}
