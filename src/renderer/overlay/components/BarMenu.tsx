import React, { useId, useRef } from 'react';
import { Switch } from '../../common/Switch';
import { FONT_SIZE_RANGE, OPACITY_RANGE, clampFontSize, opacityShown } from '../../common/meeting-bar';
import { CommitRange } from '../../common/CommitRange';
import { useDismiss } from '../../common/useDismiss';

export interface BarMenuProps {
  /** Automatic answers: the setting, a live switch. */
  autoOn: boolean;
  /** The stored opacity; the control shows it inside its range. */
  opacity: number;
  fontSize: number;
  onAuto: (next: boolean) => void;
  /** Called with the value on release, like the Settings controls. */
  onOpacity: (value: number) => void;
  onFontSize: (value: number) => void;
  onOpenMain: () => void;
  onEnd: () => void;
  onClose: () => void;
  /** Why the last change was not saved, or null. */
  saveError?: string | null;
  /** The button that opened the panel: a press on it is not a press outside. */
  anchorRef?: React.RefObject<HTMLElement | null>;
}

/** The small panel under the bar's right end. It closes on a press outside it and on Escape. */
export function BarMenu(p: BarMenuProps): React.JSX.Element {
  const panel = useRef<HTMLDivElement>(null);
  const labelId = useId();
  useDismiss(p.onClose, { inside: [panel, p.anchorRef], escape: true });
  return (
    <div className="bar-menu bar-nodrag" data-testid="bar-menu-panel" ref={panel}>
      <div className="bar-menu__row">
        <span id={labelId} className="bar-menu__label">
          Auto answer
        </span>
        <Switch
          checked={p.autoOn}
          onChange={p.onAuto}
          label="Auto answer"
          labelledBy={labelId}
          testId="menu-auto-answer"
        />
      </div>
      <CommitRange
        look="bar"
        {...OPACITY_RANGE}
        value={opacityShown(p.opacity)}
        stored={p.opacity}
        onCommit={p.onOpacity}
      />
      <CommitRange
        look="bar"
        {...FONT_SIZE_RANGE}
        value={clampFontSize(p.fontSize)}
        stored={p.fontSize}
        onCommit={p.onFontSize}
      />
      {p.saveError && (
        <p className="bar-menu__text hd-error" role="alert" data-testid="bar-save-error">
          {p.saveError}
        </p>
      )}
      <div className="bar-menu__actions">
        <button type="button" className="hd-btn hd-btn--link hd-btn--sm" data-testid="open-main" onClick={p.onOpenMain}>
          Open Howdunnit
        </button>
        <button type="button" className="hd-btn hd-btn--secondary hd-btn--sm" data-testid="menu-end" onClick={p.onEnd}>
          End meeting
        </button>
      </div>
    </div>
  );
}
